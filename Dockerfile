# syntax=docker/dockerfile:1

# The bundle and the web SPA are platform independent, so the builder always runs
# natively and only the runtime stage is built per target architecture.
FROM --platform=$BUILDPLATFORM oven/bun:1-slim AS builder
WORKDIR /src

# Manifests first, so dependency installation is cached across source edits.
COPY package.json bun.lock bunfig.toml tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/acme/package.json packages/acme/
COPY packages/cli/package.json packages/cli/
COPY packages/contract/package.json packages/contract/
RUN bun install --frozen-lockfile

COPY apps/ apps/
COPY packages/ packages/
RUN bun run --cwd apps/web build \
  && bun build apps/server/src/index.ts --target=bun --outfile=/out/graft-server.js

FROM oven/bun:1-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && install -d -o bun -g bun -m 0700 /data

WORKDIR /app
COPY --from=builder /out/graft-server.js /app/graft-server.js
COPY --from=builder /src/apps/web/dist /app/web

ENV HOST=0.0.0.0 \
  PORT=4000 \
  GRAFT_DATA_DIR=/data \
  GRAFT_WEB_DIR=/app/web

USER bun
EXPOSE 4000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bun", "--no-env-file", "--no-install", "--config=/dev/null", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/health`).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

ENTRYPOINT ["bun", "--no-env-file", "--no-install", "--config=/dev/null", "/app/graft-server.js"]
