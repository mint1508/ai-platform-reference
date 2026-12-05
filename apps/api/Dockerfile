# Build context is the repo root (pnpm workspace + lockfile).
FROM node:24-bookworm-slim AS base
RUN npm install -g pnpm@11.9.0
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/

FROM base AS build
RUN pnpm install --frozen-lockfile --filter @platform/api
COPY apps/api apps/api
RUN pnpm --filter @platform/api build

FROM base AS prod-deps
RUN pnpm install --frozen-lockfile --prod --filter @platform/api

FROM node:24-bookworm-slim
ENV NODE_ENV=production
WORKDIR /repo
COPY --from=prod-deps /repo/node_modules ./node_modules
COPY --from=prod-deps /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /repo/apps/api/dist ./apps/api/dist
COPY apps/api/seed-data ./apps/api/seed-data
COPY apps/api/package.json ./apps/api/
WORKDIR /repo/apps/api
USER node
EXPOSE 3001
CMD ["node", "dist/main.js"]
