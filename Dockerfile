ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_IMAGE} AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM base AS builder
ARG APP_VERSION=0.4.102
ENV PCP_VERSION=$APP_VERSION
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ARG PCP_COMPONENT_MODE=standalone
RUN node scripts/component-build.mjs "$PCP_COMPONENT_MODE" && npm run build

FROM base AS runner
ARG APP_VERSION=0.4.102
ARG GIT_COMMIT=""
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    PCP_VERSION=$APP_VERSION \
    PCP_BUILD_COMMIT=$GIT_COMMIT
LABEL org.opencontainers.image.title="personal-context-protocol" \
      org.opencontainers.image.version=$APP_VERSION \
      org.opencontainers.image.revision=$GIT_COMMIT \
      org.opencontainers.image.description="Scoped AI session recording app"

COPY package.json package-lock.json VERSION ./
COPY adapters/chatgpt/userscript/ ./adapters/chatgpt/userscript/
COPY scripts/project-version.js scripts/runtime-check.js scripts/deploy-init.js scripts/database-schema.js scripts/notification-worker.js ./scripts/
COPY scripts/merge-project-aliases.mjs ./scripts/
COPY drizzle/*.sql ./drizzle/
# Fail the image build if a startup migration is absent from the runtime stage.
RUN node -e "const { migrations } = require('./scripts/database-schema.js'); if (!migrations.length) throw Error('Empty migration list'); for (const name of migrations) require('node:fs').accessSync('drizzle/' + name + '.sql')"
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/components.json ./components.json
COPY --from=builder /app/.next ./.next
COPY deploy/jenkins/verify_runtime.js deploy/jenkins/check_component_output.mjs ./deploy/jenkins/
COPY deploy/component-files.json ./deploy/
# The loopback PCP broker (docker-compose.yml service "broker"), no dependencies.
COPY --from=builder /app/.pcp-runtime/ ./
COPY broker/server.js ./broker/server.js

EXPOSE 3000
CMD ["npm", "run", "start"]
