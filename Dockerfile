# Stage 1: Build workspace packages & frontend static bundle
FROM node:22-alpine AS builder

WORKDIR /app
RUN corepack enable

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps

RUN pnpm install --frozen-lockfile && pnpm build

# Stage 2: Minimal production runtime
FROM node:22-alpine AS runner

WORKDIR /app
RUN corepack enable

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/engine-core/package.json ./packages/engine-core/package.json
COPY packages/game-tank/package.json ./packages/game-tank/package.json
COPY apps/server/package.json ./apps/server/package.json

RUN pnpm install --prod --filter @ai-arena/server... --frozen-lockfile

COPY --from=builder /app/packages/engine-core/dist ./packages/engine-core/dist
COPY --from=builder /app/packages/game-tank/dist ./packages/game-tank/dist
COPY --from=builder /app/apps/server/dist ./apps/server/dist
COPY --from=builder /app/apps/web/dist ./apps/web/dist
COPY NOTICE README.md ./

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV ALLOW_PRIVATE_MODEL_URL=false

EXPOSE 3000

CMD ["node", "apps/server/dist/main.js"]
