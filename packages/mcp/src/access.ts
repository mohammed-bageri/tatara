/** What an AI product holds for one person in one organisation, and how to take it away. */
import type { Adapter, Where } from "./orgs.ts";

export interface Held {
	clientId: string;
	userId: string;
	orgId: string | null;
}

export const heldBy = ({ clientId, userId, orgId }: Held): Where[] => [
	{ field: "clientId", value: clientId },
	{ field: "userId", value: userId },
	{ field: "referenceId", value: orgId },
];

/** Deletes its tokens and the sign-in codes it hasn't used; the person's consent stays. */
export async function endAccess(db: Adapter, held: Held): Promise<void> {
	// Better Auth keeps codes as JSON, for two minutes
	const rows = await db.findMany<{ id: string; value: string }>({
		model: "verification",
		where: [
			{ field: "value", operator: "contains", value: `"userId":"${held.userId}"` },
			{ field: "expiresAt", operator: "gt", value: new Date() },
		],
		limit: 1000,
	});
	for (const { id, value } of rows) {
		const code = JSON.parse(value) as {
			type?: string;
			referenceId?: string;
			query?: { client_id?: string };
		};
		const ours =
			code.type === "authorization_code" &&
			code.query?.client_id === held.clientId &&
			(code.referenceId ?? null) === held.orgId;
		if (ours) await db.deleteMany({ model: "verification", where: [{ field: "id", value: id }] });
	}
	for (const model of ["oauthRefreshToken", "oauthAccessToken"]) {
		await db.deleteMany({ model, where: heldBy(held) });
	}
}
