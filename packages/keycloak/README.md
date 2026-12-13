# @tatara/keycloak

Part of [tatara](https://github.com/mohammed-bageri/tatara).

## Sign in only people Keycloak knows

For staff apps whose Keycloak is internal: users sign in some other way (for example Google), and the server checks each one against the realm.

```ts
import { keycloakDirectory, keycloakSignIn } from "@tatara/keycloak";

const directory = keycloakDirectory({
	url: "http://keycloak:8080", // reached from the server only
	realm: "ejari",
	clientId: "my-app", // confidential client; its service account needs realm-management view-users
	clientSecret: env.KEYCLOAK_CLIENT_SECRET,
});

betterAuth({
	socialProviders: { google: { clientId, clientSecret, hd: "ejari.sa" } },
	plugins: [keycloakSignIn({ directory, logger, roles: ["my-app-admin"] })],
});
```

A sign-in is refused (403, `NOT_A_KEYCLOAK_USER`) when the email is not verified or the realm has no enabled user with it, and (503, `KEYCLOAK_UNAVAILABLE`) when Keycloak can't be asked. Otherwise the listed realm roles (all of them when `roles` is absent) are written to the user's `role`, on the first sign-in and every one after, so a role removed in Keycloak is gone at the next sign-in. Keycloak is checked at sign-in only, so keep sessions short and not sliding (`session: { expiresIn: 60 * 60 * 12, disableSessionRefresh: true }`): a user disabled in Keycloak then loses access when their session ends.
