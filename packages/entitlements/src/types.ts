/** What a plan or an override says about one key. `limit` is meaningful for limits only; null = unlimited. */
export interface Grant {
	key: string;
	enabled: boolean;
	limit: number | null;
}

/** A per-org grant, revoke or limit change that wins over the plan until it expires. */
export interface OverrideRow extends Grant {
	orgId: string;
	note: string | null;
	/** null: permanent */
	expiresAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
}

export type OverrideWrite = Omit<OverrideRow, "createdAt" | "updatedAt">;

/** An org's resolved entitlements. JSON-safe, so it can live in a shared cache. */
export interface EffectiveEntitlements<F extends string = string, L extends string = string> {
	orgId: string;
	plan: string | null;
	/** enabled feature keys */
	features: F[];
	/** every limit in the catalog; null = unlimited */
	limits: Record<L, number | null>;
	/** epoch ms when the earliest live override expires: the value is stale from then on */
	validUntil: number | null;
}

/** Everything entitlements reads and writes; implemented for each ORM. */
export interface EntitlementsStore {
	planGrants(plan: string): Promise<Grant[]>;
	/** every plan that has grants, with them */
	listPlans(): Promise<{ plan: string; grants: Grant[] }[]>;
	/** insert or replace the plan's grant for `grant.key` */
	setPlanGrant(plan: string, grant: Grant): Promise<void>;
	removePlanGrant(plan: string, key: string): Promise<boolean>;
	orgPlan(orgId: string): Promise<string | null>;
	/** null removes the org's plan */
	setOrgPlan(orgId: string, plan: string | null): Promise<void>;
	/** every override of the org, expired ones too */
	listOverrides(orgId: string): Promise<OverrideRow[]>;
	/** insert or replace the org's override for `input.key` */
	setOverride(input: OverrideWrite): Promise<OverrideRow>;
	removeOverride(orgId: string, key: string): Promise<boolean>;
}
