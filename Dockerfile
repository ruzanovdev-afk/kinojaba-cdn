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
# Миграции и настройка бакетов идемпотентны — выполняем на старте.
# S3_SETUP_ON_START=false — если бакеты настроены в консоли провайдера, а у ключа нет прав на это.
CMD ["sh", "-c", "npm run db:migrate && { [ \"$S3_SETUP_ON_START\" = false ] || npm run s3:setup; } && npm run start:api"]

# ── Воркер: ffmpeg + yt-dlp + deno (JS-рантайм, который нужен yt-dlp для YouTube) ──
FROM base AS worker
ARG YTDLP_VERSION=2026.12.06
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
  && rm -rf /var/lib/apt/lists/* \
  && ARCH="$(dpkg --print-architecture)" \
  && case "$ARCH" in amd64) YT=yt-dlp_linux ;; arm64) YT=yt-dlp_linux_aarch64 ;; *) echo "unsupported $ARCH"; exit 1 ;; esac \
  && curl -fsSL -o /usr/local/bin/yt-dlp "https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}/${YT}" \
  && chmod +x /usr/local/bin/yt-dlp
COPY --from=denoland/deno:bin-2.5.6 /deno /usr/local/bin/deno
COPY apps/worker apps/worker
ENV SCRATCH_DIR=/scratch
VOLUME /scratch
CMD ["npm", "run", "start:worker"]
