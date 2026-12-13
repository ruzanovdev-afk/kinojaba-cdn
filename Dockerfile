# Один Dockerfile, два образа: `--target api` и `--target worker`.

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/admin/package.json apps/admin/
RUN npm ci

FROM deps AS admin-build
COPY apps/admin apps/admin
RUN npm run build -w @kcdn/admin

FROM node:22-bookworm-slim AS base
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules node_modules
COPY package.json tsconfig.base.json ./
COPY packages packages

# ── API + админка ────────────────────────────────────────────────
FROM base AS api
COPY apps/api apps/api
COPY --from=admin-build /app/apps/admin/dist apps/admin/dist
EXPOSE 3000
# Миграции идемпотентны — выполняем на старте.
CMD ["sh", "-c", "npm run db:migrate && npm run start:api"]

# ── Воркер: краулер и синхронизации каталога TMDB ───────────────
FROM base AS worker
COPY apps/worker apps/worker
CMD ["npm", "run", "start:worker"]
