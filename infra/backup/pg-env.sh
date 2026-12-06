# Подключение к Postgres для pg_dump/pg_restore — из тех же переменных, что у API.
# Подключается через `. pg-env.sh`.
: "${DATABASE_URL:?нет DATABASE_URL}"
if [ -n "${DATABASE_CA_CERT:-}" ]; then
  # Как в API: TLS с проверкой сертификата по CA провайдера и имени хоста.
  export PGSSLROOTCERT="${DATABASE_CA_CERT}"
  export PGSSLMODE=verify-full
fi
