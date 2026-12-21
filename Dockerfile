# syntax=docker/dockerfile:1.7
# The deployed app: dist/ served by scripts/serve.ts (docs/specs/17-deploy.md). CI builds it for
# linux/arm64 on every app change on main and pushes ghcr.io/<owner>/fjader:sha-<commit>.
#
#   docker build --build-arg FJADER_BUILD_ID=$(git rev-parse --short=7 HEAD) -t fjader .

# The Bun of package.json (packageManager); CI passes it, scripts/dockerfile.test.ts checks it.
ARG BUN_VERSION=1.5.0

FROM oven/bun:${BUN_VERSION} AS build
WORKDIR /app
# Dependencies before the source, so that this layer is reused when only the source changes.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
# The image has no .git, so the build id comes from here (scripts/build-id.ts).
ARG FJADER_BUILD_ID
RUN test -n "$FJADER_BUILD_ID" || { echo "set --build-arg FJADER_BUILD_ID" >&2; exit 1; }
RUN bun run build

FROM oven/bun:${BUN_VERSION}-slim AS runtime
ARG FJADER_BUILD_ID
# CI adds the source and revision labels.
LABEL org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.title="fjader" \
      org.opencontainers.image.version="${FJADER_BUILD_ID}"
WORKDIR /app
# --chmod would also apply to the created scripts/ directory and make it untraversable.
COPY --from=build /app/scripts/serve.ts /app/scripts/check-deploy.ts ./scripts/
COPY --from=build /app/dist ./dist
ENV NODE_ENV=production \
    PORT=8080 \
    BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
# The bun user of the base image (uid 1000); it owns nothing in /app.
USER 1000:1000
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["bun", "scripts/serve.ts", "dist"]
