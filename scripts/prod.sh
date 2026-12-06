#!/bin/sh
# Обёртка над docker compose для продакшена:
#   ./scripts/prod.sh up -d --build
#   ./scripts/prod.sh logs -f worker
#   ./scripts/prod.sh exec backup backup.sh
set -eu
cd "$(dirname "$0")/.."
[ -f .env.prod ] || { echo "Нет .env.prod — скопируйте .env.prod.example и заполните"; exit 1; }
exec docker compose -p kcdn -f docker-compose.prod.yml --env-file .env.prod "$@"
