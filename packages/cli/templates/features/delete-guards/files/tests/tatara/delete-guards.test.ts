import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "#core/db/client";
import { assertDeletable, defineDeleteGuard, guardedResources, setDeleteGuardsForTesting } from "#core/delete-guards/index";
import { deleteGuards } from "#generated/deleteGuards";
import { createProject, getProject, removeProject } from "#modules/projects/services/project.service";
import { resetDatabase } from "#tests/helpers/db";

describe("delete guards", () => {
	beforeEach(async () => {
		await resetDatabase();
	});
	afterEach(() => setDeleteGuardsForTesting(null));

	it("loads the guards tatara sync discovered", async () => {
		expect(await guardedResources()).toEqual([...new Set(deleteGuards.map((g) => g.resource))].sort());
	});

	it("refuses a delete with every guard's reason, and allows it once none refuses", async () => {
		const project = await createProject({ name: "Kept" });
		let pinned = true;
		setDeleteGuardsForTesting([
			defineDeleteGuard("project", (id, { executor }) => (pinned && executor === db && id === project.id ? "example.pinned" : null), {
				name: "example.pinned",
			}),
			defineDeleteGuard("project", () => (pinned ? { code: "example.in_use", message: "Still in use" } : null), {
				name: "example.in_use",
			}),
		]);
		await expect(removeProject(project.id)).rejects.toMatchObject({
			status: 409,
			code: "DELETE_BLOCKED",
			details: {
				resource: "project",
				refusals: [
					expect.objectContaining({ guard: "example.pinned", code: "example.pinned" }),
					expect.objectContaining({ guard: "example.in_use", message: "Still in use" }),
				],
			},
		});
		expect((await getProject(project.id)).id).toBe(project.id);
		pinned = false;
		await removeProject(project.id);
		await expect(assertDeletable("project", project.id, { executor: db })).resolves.toBeUndefined();
	});
});
