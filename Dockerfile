# syntax=docker/dockerfile:1
#
# Production image for services/api-v2 (the Express + MySQL API).
# Build from the REPO ROOT (npm workspaces + one lockfile live there):
#
#   docker build -t nordcart-api .
#
# Two stages: "build" has the compilers and dev tools; "runtime" gets only
# the bundled JavaScript plus production dependencies. Smaller image, fewer
# packages for an attacker (or a CVE scanner) to find.

ARG NODE_IMAGE=node:24-bookworm-slim

# ---------------------------------------------------------------- 1. build
FROM ${NODE_IMAGE} AS build
WORKDIR /app

# Manifests first, source later: Docker caches each step, so `npm ci` only
# re-runs when a package.json or the lockfile changes, not on every code edit.
# Every workspace's package.json is needed: the lockfile describes all of them.
COPY package.json package-lock.json ./
COPY services/api-v2/package.json services/api-v2/
COPY packages/shared/package.json packages/shared/
COPY apps/admin/package.json apps/admin/
COPY apps/storefront/package.json apps/storefront/
# `ci`: exactly the lockfile, fail if it doesn't match package.json.
# --ignore-scripts: no package gets to run code at install time (supply-chain
# defence); our native module (argon2) ships prebuilt binaries instead.
RUN npm ci --workspace services/api-v2 --ignore-scripts

COPY tsconfig.base.json ./
COPY packages/shared/src packages/shared/src
COPY services/api-v2 services/api-v2
RUN npm run build --workspace services/api-v2

# -------------------------------------------------------------- 2. runtime
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
COPY services/api-v2/package.json services/api-v2/
COPY packages/shared/package.json packages/shared/
COPY apps/admin/package.json apps/admin/
COPY apps/storefront/package.json apps/storefront/
# Production dependencies only: no TypeScript, vitest, esbuild... in the image.
RUN npm ci --workspace services/api-v2 --omit=dev --ignore-scripts \
 && npm cache clean --force

COPY --from=build /app/services/api-v2/dist services/api-v2/dist
COPY services/api-v2/migrations services/api-v2/migrations

WORKDIR /app/services/api-v2
# Files above are owned by root and only READABLE by `node`: if the app is
# ever compromised, it cannot rewrite its own code.
USER node
EXPOSE 4001

# Docker (and compose's depends_on: service_healthy) asks this every 10 s.
# /health/ready also checks the database. The slim image has no curl, but node has fetch.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 4001) + '/health/ready').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# Exec form (a JSON array): node is PID 1 and receives SIGTERM directly, so
# `docker stop` triggers our graceful shutdown instead of a kill after 10 s.
CMD ["node", "--enable-source-maps", "dist/server.js"]
