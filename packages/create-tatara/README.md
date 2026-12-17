# create-tatara

Create an opinionated [Hono](https://hono.dev) backend with
[tatara](https://github.com/mohammed-bageri/tatara#readme).

```sh
npm create tatara@latest my-app
pnpm create tatara my-app
bun create tatara my-app
```

It asks for an ORM, database, auth and add-ons, or takes them as flags:

```sh
npm create tatara@latest my-app -- --orm drizzle --db postgres --auth better-auth \
  --auth-methods email-otp,password --addons authz,jobs --pm pnpm --yes
```

Then `cd my-app && pnpm dev`. Requires Node 24 or later, and Docker for local services.

## License

MIT
