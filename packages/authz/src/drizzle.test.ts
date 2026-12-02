import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { boolean, pgTable, text, timestamp, varchar } from "drizzle-orm/pg-core";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzleAuthzStore } from "./drizzle.ts";

// runs against a real Postgres when set (CI, local docker); each run gets its own database
const DATABASE_URL = process.env.TATARA_TEST_DATABASE_URL;
const ts = () => timestamp({ withTimezone: true, mode: "date" });

// the generated app's tables (authz.schema.ts)
const tables = {
	authzRoles: pgTable("authz_roles", {
		id: text().primaryKey(),
		orgId: text().notNull().default(""),
		key: varchar({ length: 64 }).notNull(),
		name: varchar({ length: 120 }).notNull(),
		description: text(),
		labels: text(),
		isSystem: boolean().notNull().default(false),
		createdAt: ts().notNull().defaultNow(),
		updatedAt: ts().notNull().defaultNow(),
	}),
	authzRolePermissions: pgTable("authz_role_permissions", {
		id: text().primaryKey(),
		roleId: text().notNull(),
		resource: varchar({ length: 64 }).notNull(),
		action: varchar({ length: 64 }).notNull(),
		scope: varchar({ length: 16 }).notNull().default(""),
	}),
	authzMemberRoles: pgTable("authz_member_roles", {
		id: text().primaryKey(),
		orgId: text().notNull(),
		userId: text().notNull(),
		roleId: text().notNull(),
		assignedBy: text(),
		assignedAt: ts().notNull().defaultNow(),
	}),
	authzOverlays: pgTable("authz_overlays", {
		id: text().primaryKey(),
		orgId: text().notNull(),
		userId: text().notNull(),
		resource: varchar({ length: 64 }).notNull(),
		action: varchar({ length: 64 }).notNull(),
		scope: varchar({ length: 16 }).notNull().default(""),
		effect: varchar({ length: 8 }).notNull(),
		grantedBy: text(),
		reason: text(),
		expiresAt: ts(),
		createdAt: ts().notNull().defaultNow(),
	}),
	authzAuditLog: pgTable("authz_audit_log", {
		id: text().primaryKey(),
		orgId: text().notNull(),
		actorId: text().notNull(),
		targetUserId: text(),
		changeType: varchar({ length: 48 }).notNull(),
		before: text(),
		after: text(),
		at: ts().notNull().defaultNow(),
	}),
};

const DDL = `
create table authz_roles (id text primary key, org_id text not null default '', key varchar(64) not null,
	name varchar(120) not null, description text, labels text, is_system boolean not null default false,
	created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table authz_role_permissions (id text primary key,
	role_id text not null references authz_roles(id) on delete cascade, resource varchar(64) not null,
	action varchar(64) not null, scope varchar(16) not null default '');
create table authz_member_roles (id text primary key, org_id text not null, user_id text not null,
	role_id text not null references authz_roles(id) on delete cascade, assigned_by text,
	assigned_at timestamptz not null default now());
create unique index authz_member_roles_member_role on authz_member_roles (org_id, user_id, role_id);
create table authz_overlays (id text primary key, org_id text not null, user_id text not null,
	resource varchar(64) not null, action varchar(64) not null, scope varchar(16) not null default '',
	effect varchar(8) not null, granted_by text, reason text, expires_at timestamptz,
	created_at timestamptz not null default now());
create table authz_audit_log (id text primary key, org_id text not null, actor_id text not null,
	target_user_id text, change_type varchar(48) not null, before text, after text,
	at timestamptz not null default now());
`;

describe.skipIf(!DATABASE_URL)("the Drizzle Postgres authz store's batch methods", () => {
	const name = `tatara_authz_${randomUUID().replaceAll("-", "")}`;
	let admin: pg.Pool;
	let pool: pg.Pool;
	let store: ReturnType<typeof drizzleAuthzStore>;

	beforeAll(async () => {
		admin = new pg.Pool({ connectionString: DATABASE_URL, max: 1 });
		await admin.query(`create database ${name}`);
		const url = new URL(DATABASE_URL as string);
		url.pathname = `/${name}`;
		pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
		await pool.query(DDL);
		store = drizzleAuthzStore(drizzle({ client: pool, casing: "snake_case" }), tables);
	});

	afterAll(async () => {
		await pool?.end();
		for (let i = 0; i < 100; i++) {
			const { rows } = await admin.query<{ n: number }>(
				"select count(*)::int as n from pg_stat_activity where datname = $1",
				[name],
			);
			if (rows[0]?.n === 0) break;
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		await admin?.query(`drop database if exists ${name} with (force)`);
		await admin?.end();
	});

	it("reads many members' role ids, adds many assignments in one statement, and audits many", async () => {
		const reader = await store.createRole({
			orgId: "org1",
			key: "reader",
			name: "Reader",
			description: null,
			isSystem: false,
			grants: [{ resource: "report", action: "read", scope: "org" }],
		});
		const writer = await store.createRole({
			orgId: "org1",
			key: "writer",
			name: "Writer",
			description: null,
			isSystem: false,
			grants: [],
		});
		await store.assignRole("org1", "u1", reader, "actor");
		await store.addMemberRoles?.(
			"org1",
			[
				{ userId: "u1", roleIds: [writer] },
				{ userId: "u2", roleIds: [reader, writer] },
			],
			"actor",
		);
		const held = await store.memberRoleIds?.("org1", ["u1", "u2", "u3"]);
		expect([...(held?.get("u1") ?? [])].sort()).toEqual([reader, writer].sort());
		expect([...(held?.get("u2") ?? [])].sort()).toEqual([reader, writer].sort());
		expect(held?.get("u3")).toBeUndefined();
		expect((await store.memberRoles("org1", "u2")).map((r) => r.key).sort()).toEqual([
			"reader",
			"writer",
		]);

		// atomic: one existing pair fails the statement, and nothing of it is written
		await expect(
			store.addMemberRoles?.(
				"org1",
				[
					{ userId: "u3", roleIds: [reader] },
					{ userId: "u1", roleIds: [reader] },
				],
				"actor",
			),
		).rejects.toThrow();
		expect(await store.memberRoles("org1", "u3")).toEqual([]);

		await store.writeAudits?.([
			{
				orgId: "org1",
				actorId: "actor",
				targetUserId: "u1",
				changeType: "member_role_assigned",
				before: { roleIds: [reader] },
				after: { roleIds: [reader, writer] },
			},
			{
				orgId: "org1",
				actorId: "actor",
				targetUserId: "u2",
				changeType: "member_role_assigned",
				before: { roleIds: [] },
				after: { roleIds: [reader, writer] },
			},
		]);
		const audit = await store.listAudit("org1", 10);
		expect(audit.map((a) => a.targetUserId).sort()).toEqual(["u1", "u2"]);
		expect(audit.find((a) => a.targetUserId === "u1")?.before).toEqual({ roleIds: [reader] });
	});
});
