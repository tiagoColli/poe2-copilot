# The image for Fly Machines: the job worker by default, the HTTP server and
# the chat server with their fly.*.toml commands. Packages run their TypeScript
# sources directly, so the image keeps the workspace layout. The chat's web app
# is built in its own stage and only its dist is copied.
FROM node:26-slim AS manifests
WORKDIR /app
RUN npm install -g pnpm@12.25.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/jobs/package.json packages/jobs/
COPY packages/market/package.json packages/market/
COPY packages/model/package.json packages/model/
COPY packages/shapes/package.json packages/shapes/
COPY packages/sources/package.json packages/sources/
COPY packages/tools/package.json packages/tools/

FROM manifests AS deps
RUN pnpm install --frozen-lockfile --prod

FROM manifests AS web
RUN pnpm install --frozen-lockfile --filter @poe2/web...
COPY tsconfig.base.json ./
COPY packages/shapes/src packages/shapes/src
COPY apps/web apps/web
RUN pnpm --filter @poe2/web build

FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app ./
COPY apps/server/src apps/server/src
COPY packages/core/src packages/core/src
COPY packages/db/src packages/db/src
COPY packages/db/migrations packages/db/migrations
COPY packages/jobs/src packages/jobs/src
COPY packages/market/src packages/market/src
COPY packages/model/src packages/model/src
COPY packages/shapes/src packages/shapes/src
COPY packages/sources/src packages/sources/src
COPY packages/tools/src packages/tools/src
COPY agent/skills agent/skills
COPY --from=web /app/apps/web/dist apps/web/dist
RUN mkdir -p data/raw && chown node:node data/raw
USER node
CMD ["node", "apps/server/src/worker-main.ts"]
