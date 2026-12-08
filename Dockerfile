# The image for Fly Machines: the job worker by default, the HTTP server with
# fly.server.toml's command. Packages run their TypeScript sources directly,
# so the image keeps the workspace layout.
FROM node:26-slim AS deps
WORKDIR /app
RUN npm install -g pnpm@12.25.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/jobs/package.json packages/jobs/
COPY packages/market/package.json packages/market/
COPY packages/sources/package.json packages/sources/
COPY packages/tools/package.json packages/tools/
RUN pnpm install --frozen-lockfile --prod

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
COPY packages/sources/src packages/sources/src
COPY packages/tools/src packages/tools/src
RUN mkdir -p data/raw && chown node:node data/raw
USER node
CMD ["node", "apps/server/src/worker-main.ts"]
