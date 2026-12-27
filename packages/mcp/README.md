# @tatara/mcp

Part of [tatara](https://github.com/mohammed-bageri/tatara). People connect Claude, ChatGPT and other AI
products to your app and use it with their own permissions. They pay for the AI; you need no AI key.

`tatara add mcp` wires it into an app. It needs Better Auth and a database.

## A tool

```ts
// src/modules/notes/mcp-tools/create-note.ts (discovered by `tatara sync`)
export const tool = defineMcpTool({
	name: "create_note",
	title: "Create a note",
	description: "Creates a note in the person's organization.", // read by the model
	input: z.object({ text: z.string().min(1).max(5000) }),
	output: z.object({ id: z.string(), url: z.url() }),
	permission: "note:create", // null: any signed-in person
	effect: "write", // read | write | destructive
	execute: ({ input, principal, repeatKey }) => createNote(principal, input, repeatKey),
});
```

Add the permission to `scopes` in `src/modules/mcp/services/sign-in.ts`. The app doesn't start without it.

On every call the runner checks the call limit, permission, plan feature, input and output, in that order.

- A tool the person may not use answers like one that doesn't exist.
- An `AppError` below 500 reaches the model in its own words. Any other error is logged and hidden.
- Limits: 60 calls a minute for each person, 600 for each organization, 1 MB in, 200 KB out, 30 seconds.
- `onWrite` records every write that ran, whether it worked or not.
- AI products repeat a call when they lose its answer. `repeatKey` is the same for the same person, app and
  input for up to 10 minutes. If a second write would hurt, store it with a unique index, and look for
  `repeatKey` and `previousRepeatKey` before writing.
- A role taken away stops the next call in the same process. With several processes, add the `cache` add-on:
  others follow within a second, instead of 30.

## Organizations

| `orgs.mode` | Address | |
|---|---|---|
| `none` | `/mcp` | No organizations |
| `pick` | `/mcp` | The person picks one while connecting |
| `address` | `/c/<slug>/mcp` | Each organization has its own; a connection never works at another |

## Pages your frontend needs

Each page gets a signed query string. Send it back exactly as it came: `location.search.slice(1)`.
Better Auth answers `fetch` with `{ url }`; go there with `location.href = url`.

**Sign in** (`MCP_SIGN_IN_URL`): your normal sign-in call with `oauth_query` added to its body.

**Pick an organization** (`MCP_PICK_ORG_URL`, only `pick`):

```ts
await post("/api/auth/organization/set-active", { organizationId });
const { url } = await post("/api/auth/oauth2/continue", { postLogin: true, oauth_query });
```

**Permission** (`MCP_CONSENT_URL`):

```ts
const { data } = await post("/api/connections/request", { oauth_query });
// { clientName, clientHost, redirectHost, organization, permissions, allowed }
const { url } = await post("/api/auth/oauth2/consent", {
	accept: true, // false for "No"
	oauth_query,
	organizationId: data.organization?.id,
});
```

Show `clientHost` and `redirectHost`: anyone can choose any `clientName`. When `allowed` is false the person
isn't in that organization, so offer no "Allow".

These pages use the browser's session cookie, not a bearer token. Someone impersonating a user can't connect.

**Connected apps**: `GET /api/connections`, `DELETE /api/connections/:id`, and with `mcp_connection:manage`
the same under `/api/connections/org`. Disconnecting ends calls and renewal at once.

## Connect

- **Claude**: Settings, Connectors, Add custom connector, then the address.
- **ChatGPT**: turn on developer mode in the connector settings, then add the address.

Both need a public HTTPS address. Their documentation says they identify themselves with a published web address (CIMD). An AI product
without one needs `MCP_ALLOW_DYNAMIC_REGISTRATION=true`, which lets any program register.

## An assistant inside your app

```ts
import { toAITools } from "@tatara/mcp/ai";

await ai.runTools({ messages, tools: await toAITools(toolRunner, principal, { confirm }) });
```

Same checks, limits and records. Destructive tools are left out unless `confirm(tool, input)` asks the person.

## Tests

- `connectTestClient(runner, principal)` from `@tatara/mcp/testing`: the official client, without sign-in.
- `connectThroughSignIn({ fetch, auth, authOptions, cookie })`: the whole sign-in, in process.

## Not supported

- Keycloak sign-in.
- Resources, prompts and long-running tasks. Every answer is text and data.
