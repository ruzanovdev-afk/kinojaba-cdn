# kinojaba-cdn

Видеохостинг: загрузка видео (файл или ссылка YouTube) → асинхронная очередь → HLS в S3 → ссылка по ID.

```
Админка (SPA) ──► API (Fastify) ──► Postgres (видео, статусы)
     │                 │
     │ presigned       └──► Redis/BullMQ: очереди ingest, transcode
     ▼ multipart                     │
   S3 ◄──────────── Worker(ы): yt-dlp, ffprobe, ffmpeg
   ├─ originals/originals/{id}/source.*   приватный бакет, «холодный» класс
   └─ media/hls/{id}/master.m3u8, {240p…2160p}/…, poster.jpg   публичный бакет
                       ▲
Клиент: GET /v1/videos/{id} → PUBLIC_BASE_URL/hls/{id}/master.m3u8
```

Большие файлы никогда не идут через API: браузер грузит их по частям прямо в S3 по presigned-ссылкам, воркер сам читает и пишет S3.

Продакшен-развёртывание (HTTPS, бэкапы, выносные воркеры) — [DEPLOY.md](DEPLOY.md).

## Структура

| Путь | Что внутри |
| --- | --- |
| `packages/core` | env (zod), схема БД и миграции (Drizzle), S3-клиент и настройка бакетов, очереди BullMQ, лесенка качеств, `playbackUrl()` |
| `apps/api` | Fastify: публичный `/v1`, админский `/api/admin`, раздача собранной админки на `/admin/` |
| `apps/worker` | процессоры очередей `ingest` (yt-dlp / HTTP), `transcode` (ffmpeg → HLS), краулер TMDB и планировщик трейлеров |
| `apps/admin` | Vite + React: список, загрузка, добавление по ссылке, карточка с плеером hls.js |

## Быстрый старт (всё в Docker)

```bash
cp .env.example .env
npm install
npm run hash-password -- 'ваш пароль'   # результат → ADMIN_PASSWORD_HASH в .env
docker compose up --build
```

Админка — http://localhost:3000/admin/. Локальный S3 — SeaweedFS на :9000 (MinIO больше не публикует community-образы; в проде подойдёт любой S3).

## Разработка без Docker для приложений

```bash
docker compose up -d postgres redis s3   # только инфраструктура
npm run db:migrate && npm run s3:setup
npm run dev:api      # :3000
npm run dev:worker   # нужны ffmpeg, ffprobe, yt-dlp (и deno для YouTube) в PATH
npm run dev:admin    # :5173/admin/ с прокси на API
```

Проверить транскодинг на локальном файле без БД и S3:

```bash
npm run transcode-file -w @kcdn/worker -- input.mp4 out-dir
```

Проверки: `npm run typecheck`, `npm test`.

## Жизненный цикл видео

`awaiting_upload` → (`downloading`) → `queued` → `transcoding` → `ready` | `failed`

- **Файл:** `POST /api/admin/videos {source:"upload"}` создаёт multipart-загрузку → `…/upload/parts` выдаёт presigned-ссылки на части по 64 МБ → браузер PUT-ит части в S3 → `…/upload/complete` ставит транскодинг.
- **Ссылка:** `POST /api/admin/videos {source:"url", url}` → очередь `ingest`. Для YouTube: `yt-dlp -f "bv*+ba/b"` (лучшее видео + лучшее аудио, без ограничений по разрешению), склейка в mkv. Прямые ссылки качаются по HTTP.
- **Транскодинг:** ffprobe → лесенка без апскейла (240p…2160p по короткой стороне, ×1.5 битрейт для >40 fps) → один проход ffmpeg, H.264 + AAC, fMP4-сегменты по 4 с с выровненными ключевыми кадрами → постер → заливка в S3 (master-плейлист последним).
- **Ретраи:** 3 попытки с экспоненциальной паузой; после последней — `failed` с текстом ошибки. Из админки можно перезапустить или перекодировать готовое видео.

## API

Публичный (без авторизации, CORS `*`):

- `GET /v1/videos/:id` → `{ id, title, status, durationSec, width, height, hlsUrl, posterUrl, renditions }`. Ссылки есть только у `ready`.
- `GET /v1/videos/:id/master.m3u8` → 302 на HLS: эту ссылку можно сразу вставлять в плеер.
- `GET /v1/trailers?tmdbKind=movie&tmdbId=550` → `{ items: [...] }` — готовые трейлеры фильма или сериала (у каждого есть `language`).

Админский (`/api/admin`, cookie-сессия после `POST /login` или `Authorization: Bearer <ADMIN_API_KEYS>`):

| Метод | Путь | |
| --- | --- | --- |
| POST | `/videos` | `{source:"upload", filename, size, contentType?, title?}` или `{source:"url", url, title?}` |
| POST | `/videos/:id/upload/parts` | `{partNumbers:[1,2,…]}` → presigned-ссылки (до 100 за раз) |
| POST | `/videos/:id/upload/complete` | `{parts:[{partNumber, etag}]}` |
| POST | `/videos/:id/upload/abort` | отменить загрузку и удалить запись |
| GET | `/videos?status=&kind=&limit=&offset=` | список (`kind`: `main` или `trailer`) |
| GET / PATCH | `/videos/:id` | карточка / `{title}` |
| POST | `/videos/:id/retry` | перезапуск (`failed`) или перекодирование (`ready`) |
| DELETE | `/videos/:id[?force=true]` | удаляет запись, HLS и оригинал |

## Каталог TMDB

В админке «Каталог TMDB» — полный каталог: фильмы, сериалы → сезоны → эпизоды, персоны, коллекции, компании, сети, ключевые слова и справочники. Каждая запись хранит **полный ответ TMDB** (`tmdb_items.data`) со всеми `append_to_response`: актёры и группа, картинки, видео, релизы и рейтинги по странам, переводы, альтернативные названия, ключевые слова, внешние ID, провайдеры, рекомендации, похожие, отзывы, списки. В карточке есть разобранные секции и JSON-дерево всего ответа.

- **Откуда берутся ID:** ежедневные выгрузки `files.tmdb.org/p/exports/*_ids_*.json.gz` (≈1 млн фильмов, ≈4 млн персон и т. д.).
- **Очередь — сама таблица:** `state='pending'`; воркеры забирают пачки через `FOR UPDATE SKIP LOCKED` с арендой на 10 минут, поэтому любое число воркеров работает без дублей, а упавший воркер ничего не теряет.
- **Порядок:** по популярности среди всех видов — хиты и их сезоны раньше безвестного.
- **Лимит:** общий на все воркеры `TMDB_RPS` (по умолчанию 40/с) через Redis; 429 — пауза и повтор; 5 неудач — `error`.
- **Обновления:** выгрузки ежедневно в 09:15 UTC, изменения (`/movie|tv|person/changes`) каждые 6 часов, справочники по понедельникам. Сериал при обновлении перепроверяет сезоны, сезон — эпизоды (по хешу); идущий сезон перепарсивается всегда.
- **Объём:** первый проход — порядка 11 млн запросов (≈3 суток при 40/с), БД — десятки ГБ. `TMDB_EPISODE_DETAILS=false` экономит ~5 млн запросов: эпизоды берутся из ответа сезона.
- **Связь с видео:** в карточке видео — поиск по каталогу и привязка к фильму/сериалу/сезону/эпизоду; `GET /v1/videos/:id` отдаёт `tmdb: { kind, id }`.

Админ-API каталога — `/api/admin/tmdb`: `items` (список и поиск по названию, TMDB ID и IMDb ID), `items/:kind/:id` (полная запись), `items/:kind/:id/refresh`, `status`, `sync/{exports|changes|reference}`, `crawler/{pause|resume}`, `reference`.

## Трейлеры с YouTube

Воркер с ролью `trailers` сам качает трейлеры фильмов и сериалов из каталога TMDB, начиная с самых популярных. Включается `TRAILERS_ENABLED=true`.

```
планировщик (каждые 10 мин и сразу, как освободилось место)
   │  берёт movie/tv по популярности, выбирает лучший трейлер YouTube на каждый язык TRAILERS_LANGUAGES
   ▼  создаёт видео kind=trailer, привязанное к записи каталога
trailer-ingest (yt-dlp, TRAILER_INGEST_CONCURRENCY=3) ─► trailer-transcode (ffmpeg, TRAILER_TRANSCODE_CONCURRENCY=1) ─► ready
```

- **Отдельные очереди:** трейлеры не задерживают ручные загрузки и могут жить на своих серверах (`WORKER_ROLES=trailers`). Скачивание и транскодинг — разные очереди, поэтому yt-dlp качает следующие трейлеры, пока ffmpeg кодирует текущий.
- **Лимиты на весь кластер:** не больше `TRAILERS_MAX_INFLIGHT` (20) трейлеров одновременно в работе и `TRAILERS_DAILY_LIMIT` (300) новых за сутки; `TRAILERS_MIN_POPULARITY` отсекает безвестные записи. Планировщик один на кластер (блокировка в Redis), поэтому лимиты не превышаются при любом числе воркеров.
- **Выбор:** трейлер важнее тизера, затем официальный, затем больший размер и свежесть. Один трейлер на запись и язык (уникальный индекс). Запись просматривается один раз; повторно — когда TMDB обновил её данные (так подтягивается появившийся позже русский трейлер).
- **Защита от бана:** «подтвердите, что вы не бот» или 429 от YouTube ставит паузу всем трейлерным воркерам на `TRAILERS_COOLDOWN_MINUTES` (60), задачи откладываются без траты попыток. Удалённые и приватные ролики сразу помечаются `failed`.
- **Управление:** «Каталог TMDB» → блок «Трейлеры»: в работе, за сутки, ошибки, пауза/продолжить, «добавить в очередь сейчас». В списке видео — фильтр «Только трейлеры». Админ-API: `/api/admin/trailers/{status|pause|resume|plan}`.
- Качество — как у обычных видео (до 2160p). Удалённый вручную трейлер планировщик заново не скачает, пока TMDB не обновит запись.

## Хранилище

- **Публичный бакет** (`S3_MEDIA_BUCKET`): `hls/{id}/…`, все объекты с `Cache-Control: public, max-age=31536000, immutable` — ключи неизменяемы.
- **Приватный бакет оригиналов** (`S3_ORIGINALS_BUCKET`): холодное хранение задаётся либо сразу (`ORIGINALS_STORAGE_CLASS`, например `STANDARD_IA` или `COLD`), либо lifecycle-переходом через `ORIGINALS_TRANSITION_DAYS` (`ORIGINALS_TRANSITION_CLASS`). Архивные классы вроде Glacier не рекомендуются: перед перекодированием их нужно восстанавливать, воркер в этом случае падает с понятной ошибкой.
- `npm run s3:setup` идемпотентно создаёт бакеты, открывает чтение медиа, настраивает CORS (GET/Range для плеера, PUT + ExposeHeaders ETag для загрузки) и lifecycle (удаление брошенных multipart через сутки). Шаги, которые провайдер не поддерживает, только предупреждают — их нужно сделать в его консоли.

## Подключение CDN

Все публичные ссылки строит одна функция `playbackUrl()` из `PUBLIC_BASE_URL`, поэтому код менять не нужно:

1. Создайте CDN-ресурс с origin = публичный бакет (или его website-endpoint).
2. Кэширование — по заголовкам origin (они уже «навсегда»); пробрасывайте `Range` и CORS-заголовки.
3. Поменяйте `PUBLIC_BASE_URL` на домен CDN и перезапустите API.
4. При удалении видео делайте purge по префиксу `hls/{id}/` (если CDN кэширует 404 — тоже).

Подписанные ссылки (защита от хотлинкинга) добавляются там же, в `playbackUrl()`.

## Эксплуатация

- Масштабирование транскодинга: `docker compose up --scale worker=N` (по умолчанию одна задача на контейнер — ffmpeg занимает все ядра). Скорость/качество: `X264_PRESET`.
- YouTube регулярно ломает скачивание: держите yt-dlp свежим (`YTDLP_VERSION` в Dockerfile). Для роликов с ограничениями передайте cookies через `YTDLP_EXTRA_ARGS="--cookies /secrets/cookies.txt"`. Скачивание с YouTube противоречит его условиям использования — используйте только для контента, на который у вас есть права.
- Redis должен работать с `maxmemory-policy noeviction` (так требует BullMQ).
