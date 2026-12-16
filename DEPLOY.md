# Развёртывание в продакшене

Схема на одном сервере (старт) — `docker-compose.prod.yml`:

```
Интернет ──443──► Caddy (HTTPS, Let's Encrypt) ──► API + админка
                                                    │
     Воркер (краулер TMDB) ─────────────────────────┤
                                                    ▼
                              Redis (наружу закрыт) │
                                                    ▼ TLS
                       Managed Postgres (у провайдера) ◄── backup → /backups (и S3, опционально)
```

Наружу открыты только 80/443. Postgres — managed-сервис: бэкапы, обновления и отказоустойчивость на стороне провайдера.

## 1. Сервер

| | Старт | Комментарий |
| --- | --- | --- |
| CPU | 2–4 ядра | API и краулер TMDB |
| RAM | 4–8 ГБ | Postgres вынесен к провайдеру |
| Диск | 50–100 ГБ SSD | Локальные дампы |
| Сеть | 100 Мбит/с | Запросы к TMDB |
| ОС | Ubuntu 24.04 LTS | Docker Engine 24+, Compose v2.20+ |

Подготовка:

```bash
curl -fsSL https://get.docker.com | sh
```

```bash
ufw default deny incoming && ufw allow OpenSSH && ufw allow 80,443/tcp && ufw allow 443/udp && ufw enable
```

Docker публикует порты в обход ufw — поэтому Redis в `docker-compose.prod.yml` привязан к `127.0.0.1` (или приватному IP), а не к `0.0.0.0`.

## 2. Managed Postgres

1. Создайте кластер **PostgreSQL 18** (другую версию впишите в `PG_MAJOR`) в регионе ближе к серверу.
2. **Размер диска:** каталог TMDB после полного прохода занимает десятки ГБ вместе с индексами `pg_trgm`. Тарифы с 1–8 ГБ подойдут только для старта.
3. **Сеть:** в allowlist (trusted sources) добавьте IP основного сервера и выносных воркеров. Публичный доступ «отовсюду» не оставляйте.
4. **TLS:** скачайте CA-сертификат кластера в `secrets/db-ca.pem` (каталог в `.gitignore`).
5. **Соединения:** узнайте `max_connections` тарифа. Каждый процесс (API, воркер, каждый выносной воркер) держит до `DATABASE_POOL_MAX` соединений, сумма должна быть меньше лимита с запасом ~5 на служебные.
6. Проверьте подключение и расширение `pg_trgm` (оно создаётся миграцией):

   ```bash
   docker run --rm -v "$PWD/secrets":/s:ro -e PGSSLROOTCERT=/s/db-ca.pem -e PGSSLMODE=verify-full postgres:18-alpine psql "<DATABASE_URL>" -c "CREATE EXTENSION IF NOT EXISTS pg_trgm; SELECT version();"
   ```

Миграции API применяет сам при старте.

## 3. S3 для бэкапов (необязательно)

Если нужны копии дампов вне сервера: создайте приватный бакет, задайте срок хранения lifecycle-правилом (например, 30 дней), впишите `BACKUP_S3_BUCKET` и ключ доступа (`S3_*`) в `.env.prod`.

## 4. Конфигурация

```bash
git clone <репозиторий> /opt/kinojaba-cdn && cd /opt/kinojaba-cdn
```

```bash
cp .env.prod.example .env.prod
```

Заполните все `CHANGE_ME`:

- **Postgres:** `DATABASE_URL` — строка подключения из консоли провайдера с `?sslmode=verify-full`, CA — в `secrets/db-ca.pem` (см. раздел 2).
- **Секреты** (`REDIS_PASSWORD`, `ADMIN_API_KEYS`) — генерируйте `openssl rand -hex 32`, пароль Redis подставьте и в `REDIS_URL`.
- **Пароль админки** — хеш делается локально (`npm install && npm run hash-password -- 'пароль'`) или на сервере:

  ```bash
  docker run --rm -v "$PWD":/app -w /app node:22-slim sh -c "npm ci --silent && npm run -s hash-password -- 'пароль'"
  ```

- **DNS:** A/AAAA-запись `DOMAIN` → IP сервера, иначе Caddy не получит сертификат.
- **Диск для бэкапов:** если он смонтирован отдельно, укажите `BACKUP_PATH` путём на нём.

## 5. Запуск

```bash
./scripts/prod.sh up -d --build
```

```bash
./scripts/prod.sh ps
```

```bash
./scripts/prod.sh logs -f api worker
```

API на старте применяет миграции. Админка — `https://DOMAIN/admin/`.

Затем в «Каталог TMDB → Статус» нажмите «Справочники» и «Выгрузки ID». Дальше краулер работает сам, синхронизации идут по расписанию.

## 6. Обновление

```bash
git pull && ./scripts/prod.sh up -d --build
```

- **Воркер** при остановке ждёт до 30 с. Незавершённые задачи (выгрузки TMDB) BullMQ перезапустит сам примерно через 2–5 минут.
- **Долгие операции:** запланируйте обновление не во время выгрузки ID (09:15 UTC, идёт ~15–30 минут).
## 7. Бэкапы

Провайдер делает свои бэкапы, но на дешёвых тарифах это часто один снапшот на случай аварии без отката на произвольный момент. Поэтому сервис `backup` дополнительно снимает логические дампы из `DATABASE_URL`: они спасают и от собственных ошибок (случайный `DELETE`, кривая миграция), и позволяют переехать к другому провайдеру.

- **Расписание:** сервис `backup` делает `pg_dump` при старте и раз в `BACKUP_INTERVAL_HOURS`.
- **Где хранятся:** в `BACKUP_PATH`, последние `BACKUP_KEEP_LOCAL`, и в `BACKUP_S3_BUCKET`, если задан.
- **Без каталога по умолчанию** (`BACKUP_TMDB_DATA=false`): данные `tmdb_items` не попадают в дамп. Это десятки ГБ, и они восстанавливаются из TMDB. Справочники и настройки сохраняются всегда.

Сделать бэкап вручную:

```bash
./scripts/prod.sh exec backup backup.sh
```

Восстановить (перезаписывает БД):

```bash
./scripts/prod.sh stop api worker
```

```bash
./scripts/prod.sh exec backup restore.sh /backups/kcdn-YYYYmmdd-HHMMSS.dump
```

```bash
./scripts/prod.sh start api worker
```

### Переезд данных в managed Postgres

Если база уже работала в контейнере: снимите дамп старым `backup` (до обновления), затем после перехода:

```bash
./scripts/prod.sh stop api worker
```

```bash
./scripts/prod.sh exec backup restore.sh /backups/kcdn-YYYYmmdd-HHMMSS.dump
```

```bash
./scripts/prod.sh start api worker
```

Старые тома `pg` удаляйте только после проверки: `docker volume rm kcdn_pg`.

Раз в месяц проверяйте восстановление на отдельной машине: бэкап, который ни разу не восстанавливали, — не бэкап.

## 8. Масштабирование: выносные воркеры

Краулер TMDB можно вынести на отдельные серверы (например, в страну, где TMDB доступен) без изменений кода. Postgres managed, поэтому воркеры ходят в него напрямую по TLS; приватная сеть нужна только для Redis.

1. Добавьте IP воркер-сервера в allowlist managed Postgres и скопируйте на него `secrets/db-ca.pem`.
2. Свяжите серверы приватной сетью: VPC провайдера или WireGuard.
3. На основном сервере в `.env.prod` укажите `PRIVATE_BIND_IP=<приватный IP основного>` и перезапустите `redis`.
4. На основном сервере закройте 6379 для всех, кроме приватной сети.
5. На воркер-сервере выполните:

   ```bash
   cp .env.worker.example .env.worker
   ```

   В нём укажите `DATABASE_URL` (как в `.env.prod`), `REDIS_URL` на приватный IP.

6. Запустите воркер:

   ```bash
   docker compose -p kcdn-worker -f docker-compose.worker-node.yml --env-file .env.worker up -d --build
   ```

Лимит `TMDB_RPS` общий для всех узлов: несколько краулеров не превысят его. Основной сервер можно оставить как есть или убрать сервис `worker`.

## 8а. Трейлеры (связка с оркестратором воркеров)

Необязательно. Трейлеры собирает отдельный оркестратор ([kinojaba-worker](https://github.com/ruzanovdev-afk/kinojaba-worker)),
cdn только ставит ему задачи и отдаёт сайту ссылки. Нужно:

1. **Оркестратор с открытым для cdn Control API**: на его сервере в `.env` заданы `CONTROL_DOMAIN` (DNS на этот сервер)
   и `CONTROL_ALLOW_IPS` (IP сервера cdn, **не** `0.0.0.0/0`); токен `CONTROL_TOKEN` обязателен. Подробнее в его
   `deploy/README.md`.
2. **Хранилище с публичным чтением** (или CDN-домен перед ним) и CORS для домена сайта: плеер загружает плейлисты и
   сегменты браузером. Путь файлов: `<PUBLIC_BASE_URL>/trailers/...`.
3. **В `.env.prod`**: `ORCHESTRATOR_URL=https://control.example.com`, `ORCHESTRATOR_TOKEN=<CONTROL_TOKEN>`,
   `PUBLIC_BASE_URL`, затем `TRAILERS_ENABLED=true` и перезапуск воркера: `docker compose -f docker-compose.prod.yml up -d`.
   Планировщик и сверка работают в воркерах, где `TRAILERS_ENABLED=true`; достаточно одного сервера.
4. **Проверка**: `GET /api/admin/trailers/status` (с ключом `ADMIN_API_KEYS`): `orchestrator: true`,
   `publicBaseUrl: true`, затем растут `counts.ready`.

Токен оркестратора это секрет: храните его только в `.env.prod`. При смене токена на оркестраторе обновите его здесь.
Оркестратор хранит задачи в памяти: после его перезапуска незавершённые трейлеры ставятся заново автоматически.

## 9. Мониторинг: что смотреть

- **Место на диске:** бэкапы на сервере; диск managed Postgres — в консоли провайдера. Алерт при заполнении >80%.
- **Очереди:** в «Каталог TMDB → Статус» — скорость, ошибки, упавшие задачи синхронизации.
- **Логи:**

  ```bash
  ./scripts/prod.sh logs --since 1h worker | grep -i ошибк
  ```

- **Сертификат:** Caddy продлевает его сам. Если 80/443 закрыты, продление сломается.
- **Внешний пинг:** `https://DOMAIN/healthz` — подойдёт любой uptime-монитор.

## 10. Чек-лист безопасности

- [ ] Все `CHANGE_ME` заменены, секреты уникальные; `.env.prod` не в git (он в `.gitignore`).
- [ ] Наружу открыты только 22, 80, 443; вход по SSH — по ключам.
- [ ] Managed Postgres доступен только с IP из allowlist, `DATABASE_URL` с `sslmode=verify-full`.
- [ ] `ADMIN_ALLOW_IPS` ограничен вашими адресами или VPN, если это возможно.
- [ ] Бэкапы (при желании — в отдельный приватный бакет) проверены восстановлением.
