ARG NODE_VERSION=24.23.0
# Base image is overridable: when Docker Hub direct access is unavailable,
# CI passes a mirror registry reference (SYNC_NODE_IMAGE in .gitlab-ci.yml).
ARG BASE_IMAGE=node:${NODE_VERSION}-bookworm-slim
FROM --platform=$BUILDPLATFORM ${BASE_IMAGE} AS build
WORKDIR /build
COPY server/package.json server/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY vite.sync.config.mts vitest.config.mts tsconfig.json ./
COPY server/*.ts server/console.css server/console-live.js ./server/
COPY src/shared/*.ts ./src/shared/
COPY tests/setup.ts tests/sync-web.test.ts tests/sync-server.test.ts tests/sync-merge.test.ts tests/sync-vault-server.test.ts ./tests/
RUN ./node_modules/.bin/vitest run && ./node_modules/.bin/vite build --config vite.sync.config.mts

FROM ${BASE_IMAGE}
ENV NODE_ENV=production \
    MYSSH_SYNC_HOST=0.0.0.0 \
    MYSSH_SYNC_DIR=/var/lib/postern-sync
WORKDIR /app
COPY --from=build /build/.cache/sync-server/sync.mjs ./
COPY --from=build /build/node_modules/ws/LICENSE ./licenses/ws.txt
COPY --from=build /build/node_modules/zod/LICENSE ./licenses/zod.txt
COPY LICENSE ./LICENSE
RUN install -d -m 0700 -o node -g node "$MYSSH_SYNC_DIR"
USER node
VOLUME ["/var/lib/postern-sync"]
EXPOSE 8787
HEALTHCHECK --interval=10s --timeout=4s --start-period=5s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.POSTERN_SYNC_PORT || process.env.MYSSH_SYNC_PORT || 8787) + '/healthz').then(response => process.exit(response.status === 204 ? 0 : 1)).catch(() => process.exit(1))"]
ENTRYPOINT ["node", "/app/sync.mjs"]
CMD ["serve"]
