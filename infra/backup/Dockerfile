ARG PG_MAJOR=18
FROM postgres:${PG_MAJOR}-alpine
RUN apk add --no-cache aws-cli tzdata
COPY backup.sh restore.sh pg-env.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/backup.sh /usr/local/bin/restore.sh
# Цикл: дамп сразу при старте, дальше раз в BACKUP_INTERVAL_HOURS.
CMD ["sh", "-c", "while true; do backup.sh || echo 'бэкап не удался'; sleep $(( ${BACKUP_INTERVAL_HOURS:-24} * 3600 )); done"]
