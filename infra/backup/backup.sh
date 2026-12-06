#!/bin/sh
# Дамп Postgres из DATABASE_URL (custom-формат) → /backups, опционально — копия в S3.
#
#   BACKUP_TMDB_DATA=false  — без данных tmdb_items (каталог восстанавливается из TMDB,
#                             а это десятки ГБ); схема и всё остальное сохраняются.
#   BACKUP_KEEP_LOCAL=7     — сколько дампов держать на диске.
#   BACKUP_S3_BUCKET=…      — бакет для копий (тот же S3-аккаунт: S3_ENDPOINT, S3_ACCESS_KEY_ID…).
#   BACKUP_S3_PREFIX=db/    — префикс ключей. Срок хранения задайте lifecycle-правилом бакета.
set -eu
. pg-env.sh

stamp=$(date -u +%Y%m%d-%H%M%S)
file="/backups/kcdn-${stamp}.dump"
exclude=""
if [ "${BACKUP_TMDB_DATA:-false}" != "true" ]; then
  exclude="--exclude-table-data=tmdb_items"
fi

# Недописанный дамп при ошибке не оставляем.
trap 'rm -f "${file}.part"' EXIT
echo "[$(date -u +%FT%TZ)] дамп → ${file}"
# shellcheck disable=SC2086
pg_dump --dbname="${DATABASE_URL}" --format=custom --compress=6 --no-owner $exclude --file="${file}.part"
mv "${file}.part" "${file}"
echo "размер: $(du -h "${file}" | cut -f1)"

# Ротация локальных копий.
ls -1t /backups/kcdn-*.dump 2>/dev/null | tail -n +"$(( ${BACKUP_KEEP_LOCAL:-7} + 1 ))" | xargs -r rm -f --

if [ -n "${BACKUP_S3_BUCKET:-}" ]; then
  export AWS_ACCESS_KEY_ID="${S3_ACCESS_KEY_ID}"
  export AWS_SECRET_ACCESS_KEY="${S3_SECRET_ACCESS_KEY}"
  export AWS_DEFAULT_REGION="${S3_REGION:-us-east-1}"
  # Новые версии aws-cli шлют checksum-заголовки, которые не понимают многие не-AWS S3.
  export AWS_REQUEST_CHECKSUM_CALCULATION=when_required
  export AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
  endpoint=""
  if [ -n "${S3_ENDPOINT:-}" ]; then endpoint="--endpoint-url ${S3_ENDPOINT}"; fi
  key="${BACKUP_S3_PREFIX:-db/}$(basename "${file}")"
  # shellcheck disable=SC2086
  aws s3 cp $endpoint --only-show-errors "${file}" "s3://${BACKUP_S3_BUCKET}/${key}"
  echo "загружено: s3://${BACKUP_S3_BUCKET}/${key}"
fi
echo "[$(date -u +%FT%TZ)] готово"
