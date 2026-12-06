#!/bin/sh
# Восстановление БД из дампа. ПЕРЕЗАПИСЫВАЕТ текущие данные.
#   ./scripts/prod.sh stop api worker
#   ./scripts/prod.sh exec backup restore.sh /backups/kcdn-YYYYmmdd-HHMMSS.dump
#   ./scripts/prod.sh start api worker
set -eu

file="${1:?укажите путь к дампу, например /backups/kcdn-20261206-090000.dump}"
[ -f "${file}" ] || { echo "нет файла ${file}"; exit 1; }

echo "Восстанавливаю ${PGDATABASE} из ${file} (существующие объекты будут пересозданы)…"
pg_restore --clean --if-exists --no-owner --dbname="${PGDATABASE}" "${file}"
echo "Готово. Если в дампе не было данных каталога — запустите в админке «Выгрузки ID»."
