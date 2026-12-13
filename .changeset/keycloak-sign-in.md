---
"@tatara/keycloak": minor
---

Add `keycloakDirectory()` and the `keycloakSignIn()` better-auth plugin: only people with an enabled user in the Keycloak realm can sign in (with Google or any other method), matched by email, and their realm roles become the user's `role` on every sign-in. Keycloak is reached from the server only, through the admin API with a service-account client.
