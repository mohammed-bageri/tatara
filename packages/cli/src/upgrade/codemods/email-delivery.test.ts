import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { upgrade } from "../../commands/upgrade.ts";
import { loadProject, type Project } from "../../project/config.ts";
import { hashContent } from "../../project/hashes.ts";
import { emailDelivery } from "./email-delivery.ts";

const SEND = "src/core/email/send.ts";
const NOTIFIER = "src/modules/notifications/services/notifier.ts";
const OLD: Record<string, string> = {
	[SEND]: "export const sendEmail = async () => {};\n",
	[NOTIFIER]: "// email: { send: (message) => sendEmail(message) },\n",
	"src/core/config/env.ts": "export const env = {};\n",
};

function app(
	overrides: Record<string, string> = {},
	options: { orm?: string; database?: string; addons?: string[] } = {},
): Project {
	const root = mkdtempSync(join(tmpdir(), "tatara-email-delivery-"));
	const orm = options.orm ?? "drizzle";
	const files: Record<string, string> = {
		...OLD,
		"package.json": JSON.stringify({
			name: "app",
			dependencies: { "@tatara/email": "^0.4.0" },
			devDependencies: {},
		}),
		"tatara.json": JSON.stringify({
			version: "0.24.0",
			name: "app",
			orm,
			database: options.database ?? "postgres",
			auth: orm === "none" ? "none" : "better-auth",
			authMethods: orm === "none" ? [] : ["password", "orgs"],
			addons: options.addons ?? ["email", "notifications", "jobs", "cache"],
			packageManager: "pnpm",
			generated: {
				cli: "0.24.0",
				files: Object.fromEntries(Object.entries(OLD).map(([p, t]) => [p, hashContent(t)])),
			},
		}),
		...overrides,
	};
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return loadProject(root);
}

const run = (project: Project) =>
	upgrade(project, {
		cliVersion: "0.25.0",
		codemods: [emailDelivery],
		baseline: {
			async isUnchanged(path, content) {
				return project.config.generated?.files[path] === hashContent(content);
			},
		},
		runSync: async () => {},
		runInstall: async () => {},
		formatFile: async () => {},
	});
const read = (project: Project, path: string) => readFileSync(join(project.root, path), "utf8");

describe("0.25.0 email-delivery codemod", () => {
	it("adds the queue, its tables and routes, and rewires unchanged files", async () => {
		const project = app();
		const report = await run(project);
		expect(read(project, SEND)).toContain("emailQueue.enqueue(");
		expect(read(project, NOTIFIER)).toContain("email: { send: sendNotificationEmail }");
		expect(read(project, "src/core/config/env.ts")).toContain("EMAIL_UNSUBSCRIBE_SECRET");
		expect(read(project, "src/core/email/db/email.schema.ts")).toContain(
			'pgTable(\n\t"email_jobs"',
		);
		expect(read(project, "src/core/email/schedules/process.ts")).toContain("email.process");
		expect(read(project, "src/core/email/replay.ts")).toContain("cache");
		const notes = report.notes.join("\n");
		expect(notes).toContain("tatara db generate --name email-delivery");
		expect(notes).not.toContain("customised");
	});

	it("regenerates the notifier without preferences when the app has none", async () => {
		const project = app();
		const report = await run(project);
		const notifier = read(project, NOTIFIER);
		expect(notifier).toContain("email: { send: sendNotificationEmail }");
		expect(notifier).not.toContain("notificationPreferences");
		expect(notifier).not.toContain("services/preferences");
		expect(report.notes.join("\n")).toContain("regenerated without notification preferences");
	});

	it("wires preferences into the notifier when the app has them", async () => {
		const prefs = "src/modules/notifications/services/preferences.ts";
		const project = app({ [prefs]: "export const notificationPreferences = {};\n" });
		await run(project);
		expect(read(project, NOTIFIER)).toContain("preferences: notificationPreferences");
	});

	it("keeps a customised notifier and says what to change", async () => {
		const mine = "// our own senders\n";
		const project = app({ [NOTIFIER]: mine });
		const report = await run(project);
		expect(read(project, NOTIFIER)).toBe(mine);
		expect(read(project, SEND)).toContain("sendNotificationEmail");
		expect(report.notes.join("\n")).toContain(`${NOTIFIER} is customised and was kept`);
	});

	it("leaves a customised api server alone when jobs works the queue", async () => {
		const server = "src/apps/api/server.ts";
		const mine = "// our own server\n";
		const project = app({ [server]: mine });
		const report = await run(project);
		expect(read(project, server)).toBe(mine);
		expect(read(project, "src/core/email/schedules/process.ts")).toContain("email.process");
		expect(report.notes.join("\n")).not.toContain(server);
	});

	it("tells an app without jobs to run the queue in its customised api server", async () => {
		const server = "src/apps/api/server.ts";
		const project = app(
			{ [server]: "// our own server\n" },
			{ addons: ["email", "notifications"] },
		);
		const report = await run(project);
		expect(report.notes.join("\n")).toContain(`${server} is customised and was kept`);
		expect(report.notes.join("\n")).toContain("runEmailQueue(emailQueue");
	});

	it("writes Prisma models for a Prisma app", async () => {
		const project = app({}, { orm: "prisma", database: "mysql" });
		await run(project);
		expect(read(project, "prisma/models/email.prisma")).toContain("model EmailSuppression");
		expect(read(project, "src/core/email/store.ts")).toContain("prismaEmailQueueStore(db)");
	});

	it("gives an app without a database only the mailer", async () => {
		const project = app({}, { orm: "none", database: "none", addons: ["email"] });
		const report = await run(project);
		expect(read(project, "src/core/email/mailer.ts")).toContain("createMailer(");
		expect(read(project, SEND)).toContain("export const { send: sendEmail } = mailer;");
		expect(() => read(project, "src/core/email/queue.ts")).toThrow();
		expect(report.notes).toEqual([]);
	});
});
