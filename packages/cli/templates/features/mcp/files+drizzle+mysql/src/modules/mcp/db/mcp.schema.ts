import { boolean, index, int, mysqlTable, text, timestamp, varchar } from "drizzle-orm/mysql-core";
import { sessions, users } from "#modules/users/db/auth.schema";

const id = () => varchar({ length: 36 });
/** A client or address that can be a web address; short enough for an index */
const webId = () => varchar({ length: 512 });
const ts = () => timestamp({ fsp: 3, mode: "date" });

/** Better Auth's tables for the AI products people connect: who may ask, for which address, and what a person allowed. */
export const jwks = mysqlTable("jwks", {
	id: id().primaryKey(),
	publicKey: text().notNull(),
	privateKey: text().notNull(),
	createdAt: ts().notNull(),
	expiresAt: ts(),
	alg: varchar({ length: 32 }),
	crv: varchar({ length: 32 }),
});

export const oauthClients = mysqlTable("oauth_clients", {
	id: id().primaryKey(),
	clientId: webId().notNull().unique(),
	clientSecret: text(),
	clientDiscoveryId: varchar({ length: 255 }),
	disabled: boolean(),
	skipConsent: boolean(),
	enableEndSession: boolean(),
	subjectType: varchar({ length: 32 }),
	scopes: text(),
	clientCredentialsScopes: text(),
	userId: id().references(() => users.id, { onDelete: "cascade" }),
	createdAt: ts(),
	updatedAt: ts(),
	name: varchar({ length: 255 }),
	uri: text(),
	icon: text(),
	contacts: text(),
	tos: text(),
	policy: text(),
	softwareId: varchar({ length: 255 }),
	softwareVersion: varchar({ length: 255 }),
	softwareStatement: text(),
	redirectUris: text().notNull(),
	postLogoutRedirectUris: text(),
	backchannelLogoutUri: text(),
	backchannelLogoutSessionRequired: boolean(),
	tokenEndpointAuthMethod: varchar({ length: 64 }),
	applicationType: varchar({ length: 32 }),
	jwks: text(),
	jwksUri: text(),
	grantTypes: text(),
	responseTypes: text(),
	requirePKCE: boolean(),
	dpopBoundAccessTokens: boolean(),
	referenceId: varchar({ length: 36 }),
	metadata: text(),
}, (t) => [
		index("oauth_clients_user_id").on(t.userId),
]);

export const oauthResources = mysqlTable("oauth_resources", {
	id: id().primaryKey(),
	identifier: webId().notNull().unique(),
	name: varchar({ length: 255 }).notNull(),
	accessTokenTtl: int(),
	refreshTokenTtl: int(),
	signingAlgorithm: varchar({ length: 32 }),
	signingKeyId: varchar({ length: 255 }),
	allowedScopes: text(),
	customClaims: text(),
	dpopBoundAccessTokensRequired: boolean(),
	disabled: boolean(),
	createdAt: ts(),
	updatedAt: ts(),
	policyVersion: int(),
	metadata: text(),
});

export const oauthClientResources = mysqlTable("oauth_client_resources", {
	id: id().primaryKey(),
	clientId: webId().notNull().references(() => oauthClients.clientId, { onDelete: "cascade" }),
	resourceId: webId().notNull().references(() => oauthResources.identifier, { onDelete: "cascade" }),
	metadata: text(),
	createdAt: ts(),
}, (t) => [
		index("oauth_client_resources_client_id").on(t.clientId),
		index("oauth_client_resources_resource_id").on(t.resourceId),
]);

export const oauthRefreshTokens = mysqlTable("oauth_refresh_tokens", {
	id: id().primaryKey(),
	token: varchar({ length: 255 }).notNull().unique(),
	clientId: webId().notNull().references(() => oauthClients.clientId, { onDelete: "cascade" }),
	sessionId: id().references(() => sessions.id, { onDelete: "set null" }),
	userId: id().notNull().references(() => users.id, { onDelete: "cascade" }),
	referenceId: varchar({ length: 36 }),
	authorizationCodeId: varchar({ length: 255 }),
	resources: text(),
	requestedUserInfoClaims: text(),
	expiresAt: ts(),
	createdAt: ts(),
	revoked: ts(),
	rotatedAt: ts(),
	rotationReplayResponse: text(),
	rotationReplayExpiresAt: ts(),
	authTime: ts(),
	confirmation: text(),
	scopes: text().notNull(),
}, (t) => [
		index("oauth_refresh_tokens_client_id").on(t.clientId),
		index("oauth_refresh_tokens_session_id").on(t.sessionId),
		index("oauth_refresh_tokens_user_id").on(t.userId),
		index("oauth_refresh_tokens_authorization_code_id").on(t.authorizationCodeId),
]);

export const oauthAccessTokens = mysqlTable("oauth_access_tokens", {
	id: id().primaryKey(),
	token: varchar({ length: 255 }).unique(),
	clientId: webId().notNull().references(() => oauthClients.clientId, { onDelete: "cascade" }),
	sessionId: id().references(() => sessions.id, { onDelete: "set null" }),
	userId: id().references(() => users.id, { onDelete: "cascade" }),
	referenceId: varchar({ length: 36 }),
	authorizationCodeId: varchar({ length: 255 }),
	resources: text(),
	requestedUserInfoClaims: text(),
	refreshId: id().references(() => oauthRefreshTokens.id, { onDelete: "cascade" }),
	expiresAt: ts(),
	createdAt: ts(),
	revoked: ts(),
	confirmation: text(),
	scopes: text().notNull(),
}, (t) => [
		index("oauth_access_tokens_client_id").on(t.clientId),
		index("oauth_access_tokens_session_id").on(t.sessionId),
		index("oauth_access_tokens_user_id").on(t.userId),
		index("oauth_access_tokens_authorization_code_id").on(t.authorizationCodeId),
		index("oauth_access_tokens_refresh_id").on(t.refreshId),
]);

export const oauthConsents = mysqlTable("oauth_consents", {
	id: id().primaryKey(),
	clientId: webId().notNull().references(() => oauthClients.clientId, { onDelete: "cascade" }),
	userId: id().references(() => users.id, { onDelete: "cascade" }),
	referenceId: varchar({ length: 36 }),
	resources: text(),
	requestedUserInfoClaims: text(),
	scopes: text().notNull(),
	createdAt: ts(),
	updatedAt: ts(),
}, (t) => [
		index("oauth_consents_client_id").on(t.clientId),
		index("oauth_consents_user_id").on(t.userId),
		index("oauth_consents_reference_id").on(t.referenceId),
]);

export const oauthClientAssertions = mysqlTable("oauth_client_assertions", {
	id: varchar({ length: 255 }).primaryKey(),
	expiresAt: ts().notNull(),
});
