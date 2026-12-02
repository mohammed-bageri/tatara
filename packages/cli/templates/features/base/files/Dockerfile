# syntax=docker/dockerfile:1
# One image for every entrypoint. Default: the API.
# Other processes: override the command, e.g. `node dist/apps/worker/index.mjs`.
# Alpine keeps the image small; features that need glibc override NODE_IMAGE below.
ARG NODE_IMAGE=node:24-alpine
# tatara:slot docker-image
FROM ${NODE_IMAGE} AS base
WORKDIR /app
# tatara:slot docker-base

FROM base AS build
# tatara:slot docker-build

FROM base AS runtime
ENV NODE_ENV=production
# tatara:slot docker-runtime
USER node
EXPOSE 3000
CMD ["node", "dist/apps/api/server.mjs"]
