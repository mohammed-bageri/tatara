# syntax=docker/dockerfile:1
# One image for every entrypoint. Default: the API.
# Other processes: override the command, e.g. `node dist/apps/worker/index.mjs`; for ones
# without HTTP set HEALTHCHECK_URL= (empty) or run with --no-healthcheck.
# Alpine keeps the image small; features that need glibc override NODE_IMAGE below.
ARG NODE_IMAGE=node:24-alpine
# tatara:slot docker-image
FROM ${NODE_IMAGE} AS base
WORKDIR /app
# tatara:slot docker-base

FROM base AS build
# tatara:slot docker-build

# production dependencies only, installed in parallel with the build
FROM base AS deps
ENV NODE_ENV=production
# tatara:slot docker-deps
# type declarations and source maps aren't read at runtime
RUN find node_modules -type f \( -name "*.d.ts" -o -name "*.d.mts" -o -name "*.d.cts" -o -name "*.map" \) -delete

# the plain Node image: no package manager or build tooling from the stages above
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# tatara:slot docker-runtime
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=3 \
	CMD NODE_OPTIONS= node -e "const u=process.env.HEALTHCHECK_URL??'http://127.0.0.1:'+(process.env.PORT||3000)+'/ready';if(!u)process.exit(0);fetch(u,{signal:AbortSignal.timeout(2500)}).then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/apps/api/server.mjs"]
