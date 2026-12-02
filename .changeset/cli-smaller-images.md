---
"@tatara/cli": minor
---

Smaller, faster generated Docker images: production dependencies install in a parallel `deps` stage and the runtime is the plain Node image (no package manager, corepack/pnpm or bun), type declarations and source maps are pruned, Temporal keeps only its own platform's core bridge and Prisma only the chosen database's query compiler. Adds a `/ready` HEALTHCHECK (`HEALTHCHECK_URL=` turns it off for processes without HTTP), caches pnpm's corepack download, and keeps tests and local files out of the build context. Measured: full Drizzle app 573 → 353 MB, Prisma 831 → 564 MB, Temporal 974 → 567 MB, bun 582 → 294 MB.
