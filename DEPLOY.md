# Развёртывание в продакшене

Схема на одном сервере (старт) — `docker-compose.prod.yml`:

```
Интернет ──443──► Caddy (HTTPS, Let's Encrypt) ──► API + админка
                                                    │
     Воркер (ffmpeg, yt-dlp, краулер TMDB) ─────────┤
                                                    ▼
                              Redis (наружу закрыт) │
                                                    ▼ TLS
                       Managed Postgres (у провайдера) ◄── backup → /backups и S3
Зрители ──► CDN ──► S3 (публичный бакет с HLS)
```

Наружу открыты только 80/443. Видео через сервер не идут: HLS раздаёт CDN из S3. Postgres — managed-сервис: бэкапы, обновления и отказоустойчивость на стороне провайдера.

## 1. Сервер

| | Старт | Комментарий |
| --- | --- | --- |
| CPU | 8–16 ядер (AMD EPYC/Ryzen) | Транскодинг занимает все ядра |
| RAM | 16–32 ГБ | Postgres вынесен к провайдеру |
| Диск | 1–2 ТБ NVMe | Временные файлы 100–200 ГБ, локальные дампы |
| Сеть | 1 Гбит/с, безлимит | Видео идут из S3/CDN, сервер качает исходники |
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

## 3. S3 и CDN

1. Создайте два бакета:
   - `kcdn-media` — публичное чтение: HLS и постеры;
   - `kcdn-originals` — приватный: оригиналы, холодный класс хранения.
2. Для бэкапов — третий приватный бакет; срок хранения задайте lifecycle-правилом, например 30 дней.
3. Создайте ключ доступа с правами на эти бакеты. Если у ключа нет прав на настройку бакетов, укажите `S3_SETUP_ON_START=false` и в консоли провайдера настройте:
   - публичное чтение `kcdn-media`;
   - CORS на `kcdn-media`: `GET`, `HEAD`, заголовок `Range`, `ExposeHeaders: Content-Length, Content-Range, ETag`;
   - CORS на `kcdn-originals`: `PUT` с домена админки, `ExposeHeaders: ETag` — без этого не работает загрузка из браузера;
   - lifecycle на `kcdn-originals`: удалять незавершённые multipart через 1 день и, при желании, переводить в холодный класс через 7 дней.
4. Создайте CDN-ресурс с origin = `kcdn-media`. Кэширование — по заголовкам origin (они уже «навсегда»). Включите проброс `Range` и CORS-заголовков. Домен CDN впишите в `PUBLIC_BASE_URL`.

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
- **Быстрые диски:** если NVMe смонтирован отдельно, укажите `SCRATCH_PATH` и `BACKUP_PATH` путями на нём.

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

API на старте применяет миграции и (если `S3_SETUP_ON_START=true`) настраивает бакеты. Админка — `https://DOMAIN/admin/`.

Затем в «Каталог TMDB → Статус» нажмите «Справочники» и «Выгрузки ID». Дальше краулер работает сам, синхронизации идут по расписанию.

## 6. Обновление

```bash
git pull && ./scripts/prod.sh up -d --build
```

- **Воркер** при остановке ждёт до 60 с. Незавершённые задачи (транскодинг, выгрузки TMDB) BullMQ перезапустит сам примерно через 2–5 минут.
- **Долгие операции:** запланируйте обновление не во время выгрузки ID (09:15 UTC, идёт ~15–30 минут).
- **yt-dlp** закреплён в `Dockerfile` (`YTDLP_VERSION`). YouTube часто ломает скачивание, поэтому обновляйте его при первых ошибках:

  ```bash
  ./scripts/prod.sh build --build-arg YTDLP_VERSION=<новая версия> worker && ./scripts/prod.sh up -d worker
  ```

## 7. Бэкапы

Провайдер делает свои бэкапы, но на дешёвых тарифах это часто один снапшот на случай аварии без отката на произвольный момент. Поэтому сервис `backup` дополнительно снимает логические дампы из `DATABASE_URL`: они спасают и от собственных ошибок (случайный `DELETE`, кривая миграция), и позволяют переехать к другому провайдеру.

- **Расписание:** сервис `backup` делает `pg_dump` при старте и раз в `BACKUP_INTERVAL_HOURS`.
- **Где хранятся:** в `BACKUP_PATH`, последние `BACKUP_KEEP_LOCAL`, и в `BACKUP_S3_BUCKET`, если задан.
- **Без каталога по умолчанию** (`BACKUP_TMDB_DATA=false`): данные `tmdb_items` не попадают в дамп. Это десятки ГБ, и они восстанавливаются из TMDB. Видео, привязки и справочники сохраняются всегда.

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

Транскодинг и скачивание выносятся на отдельные серверы без изменений кода. Postgres managed, поэтому воркеры ходят в него напрямую по TLS; приватная сеть нужна только для Redis.

1. Добавьте IP воркер-сервера в allowlist managed Postgres и скопируйте на него `secrets/db-ca.pem`.
2. Свяжите серверы приватной сетью: VPC провайдера или WireGuard.
3. На основном сервере в `.env.prod` укажите `PRIVATE_BIND_IP=<приватный IP основного>` и перезапустите `redis`.
4. На основном сервере закройте 6379 для всех, кроме приватной сети.
5. На воркер-сервере выполните:

   ```bash
   cp .env.worker.example .env.worker
   ```

   В нём укажите `DATABASE_URL` (как в `.env.prod`), `REDIS_URL` на приватный IP и `WORKER_ROLES`.

6. Запустите воркер:

   ```bash
   docker compose -p kcdn-worker -f docker-compose.worker-node.yml --env-file .env.worker up -d --build
   ```

Типовые роли:

- **`WORKER_ROLES=transcode`** — CPU-серверы (или GPU в будущем). Задачи переживают падения, поэтому подходят дешёвые прерываемые машины.
- **`WORKER_ROLES=ingest`** — сервер в стране, где YouTube доступен без ограничений. Для роликов с ограничениями добавьте cookies или прокси в `YTDLP_EXTRA_ARGS`.
- **`WORKER_ROLES=trailers`** — автозагрузка трейлеров: свои очереди скачивания и транскодинга, не мешает ручным загрузкам. Объём задают `TRAILERS_MAX_INFLIGHT` и `TRAILERS_DAILY_LIMIT` — они общие на весь кластер, поэтому узлы можно добавлять без риска завалить YouTube запросами. Лучше держать такой узел в стране, где YouTube доступен, и не на том же IP, что основной ingest.
- **`WORKER_ROLES=tmdb`** — краулер каталога. Лимит `TMDB_RPS` общий для всех узлов: несколько краулеров не превысят его.

На основном сервере при этом можно оставить `WORKER_ROLES=tmdb` или убрать сервис `worker`.

## 9. Мониторинг: что смотреть

- **Место на диске:** временные файлы и бэкапы на сервере; диск managed Postgres — в консоли провайдера. Алерт при заполнении >80%.
- **Очереди:** в админке «Видео» — зависшие `queued`/`failed`; в «Каталог TMDB → Статус» — скорость, ошибки, упавшие задачи синхронизации.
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
- [ ] Бакет оригиналов приватный; публичен только `kcdn-media`.
- [ ] Бэкапы уходят в отдельный бакет и проверены восстановлением.
- [ ] Права на контент: скачивание с YouTube противоречит его условиям использования, загружайте только то, на что есть права.
