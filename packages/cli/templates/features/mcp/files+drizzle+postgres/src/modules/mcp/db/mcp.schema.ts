import { boolean, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sessions, users } from "#modules/users/db/auth.schema";

const ts = () => timestamp({ withTimezone: true, mode: "date" });

/** Better Auth's tables for the AI products people connect: who may ask, for which address, and what a person allowed. */
export const jwks = pgTable("jwks", {
	id: text().primaryKey(),
	publicKey: text().notNull(),
	privateKey: text().notNull(),
	createdAt: ts().notNull(),
	expiresAt: ts(),
	alg: text(),
	crv: text(),
});

export const oauthClients = pgTable("oauth_clients", {
	id: text().primaryKey(),
	clientId: text().notNull().unique(),
	clientSecret: text(),
	clientDiscoveryId: text(),
	disabled: boolean(),
	skipConsent: boolean(),
	enableEndSession: boolean(),
	subjectType: text(),
	scopes: text().array(),
	clientCredentialsScopes: text().array(),
	userId: text().references(() => users.id, { onDelete: "cascade" }),
	createdAt: ts(),
	updatedAt: ts(),
	name: text(),
	uri: text(),
	icon: text(),
	contacts: text().array(),
	tos: text(),
	policy: text(),
	softwareId: text(),
	softwareVersion: text(),
	softwareStatement: text(),
	redirectUris: text().array().notNull(),
	postLogoutRedirectUris: text().array(),
	backchannelLogoutUri: text(),
	backchannelLogoutSessionRequired: boolean(),
	tokenEndpointAuthMethod: text(),
	applicationType: text(),
	jwks: text(),
	jwksUri: text(),
	grantTypes: text().array(),
	responseTypes: text().array(),
	requirePKCE: boolean(),
	dpopBoundAccessTokens: boolean(),
	referenceId: text(),
	metadata: jsonb(),
}, (t) => [
		index("oauth_clients_user_id").on(t.userId),
]);

export const oauthResources = pgTable("oauth_resources", {
	id: text().primaryKey(),
	identifier: text().notNull().unique(),
	name: text().notNull(),
	accessTokenTtl: integer(),
	refreshTokenTtl: integer(),
	signingAlgorithm: text(),
	signingKeyId: text(),
	allowedScopes: text().array(),
	customClaims: jsonb(),
	dpopBoundAccessTokensRequired: boolean(),
	disabled: boolean(),
	createdAt: ts(),
	updatedAt: ts(),
	policyVersion: integer(),
	metadata: jsonb(),
});

export const oauthClientResources = pgTable("oauth_client_resources", {
	id: text().primaryKey(),
	clientId: text().notNull().references(() => oauthClients.clientId, { onDelete: "cascade" }),
	resourceId: text().notNull().references(() => oauthResources.identifier, { onDelete: "cascade" }),
	metadata: jsonb(),
	createdAt: ts(),
}, (t) => [
		index("oauth_client_resources_client_id").on(t.clientId),
		index("oauth_client_resources_resource_id").on(t.resourceId),
]);

export const oauthRefreshTokens = pgTable("oauth_refresh_tokens", {
	id: text().primaryKey(),
	token: text().notNull().unique(),
	clientId: text().notNull().references(() => oauthClients.clientId, { onDelete: "cascade" }),
	sessionId: text().references(() => sessions.id, { onDelete: "set null" }),
	userId: text().notNull().references(() => users.id, { onDelete: "cascade" }),
	referenceId: text(),
	authorizationCodeId: text(),
	resources: text().array(),
	requestedUserInfoClaims: text().array(),
	expiresAt: ts(),
	createdAt: ts(),
	revoked: ts(),
	rotatedAt: ts(),
	rotationReplayResponse: text(),
	rotationReplayExpiresAt: ts(),
	authTime: ts(),
	confirmation: jsonb(),
	scopes: text().array().notNull(),
}, (t) => [
		index("oauth_refresh_tokens_client_id").on(t.clientId),
		index("oauth_refresh_tokens_session_id").on(t.sessionId),
		index("oauth_refresh_tokens_user_id").on(t.userId),
		index("oauth_refresh_tokens_authorization_code_id").on(t.authorizationCodeId),
]);

export const oauthAccessTokens = pgTable("oauth_access_tokens", {
	id: text().primaryKey(),
	token: text().unique(),
	clientId: text().notNull().references(() => oauthClients.clientId, { onDelete: "cascade" }),
	sessionId: text().references(() => sessions.id, { onDelete: "set null" }),
	userId: text().references(() => users.id, { onDelete: "cascade" }),
	referenceId: text(),
	authorizationCodeId: text(),
	resources: text().array(),
	requestedUserInfoClaims: text().array(),
	refreshId: text().references(() => oauthRefreshTokens.id, { onDelete: "cascade" }),
	expiresAt: ts(),
	createdAt: ts(),
	revoked: ts(),
	confirmation: jsonb(),
	scopes: text().array().notNull(),
}, (t) => [
		index("oauth_access_tokens_client_id").on(t.clientId),
		index("oauth_access_tokens_session_id").on(t.sessionId),
		index("oauth_access_tokens_user_id").on(t.userId),
		index("oauth_access_tokens_authorization_code_id").on(t.authorizationCodeId),
		index("oauth_access_tokens_refresh_id").on(t.refreshId),
]);

export const oauthConsents = pgTable("oauth_consents", {
	id: text().primaryKey(),
	clientId: text().notNull().references(() => oauthClients.clientId, { onDelete: "cascade" }),
	userId: text().references(() => users.id, { onDelete: "cascade" }),
	referenceId: text(),
	resources: text().array(),
	requestedUserInfoClaims: text().array(),
	scopes: text().array().notNull(),
	createdAt: ts(),
	updatedAt: ts(),
}, (t) => [
		index("oauth_consents_client_id").on(t.clientId),
		index("oauth_consents_user_id").on(t.userId),
		index("oauth_consents_reference_id").on(t.referenceId),
]);

export const oauthClientAssertions = pgTable("oauth_client_assertions", {
	id: text().primaryKey(),
	expiresAt: ts().notNull(),
});
