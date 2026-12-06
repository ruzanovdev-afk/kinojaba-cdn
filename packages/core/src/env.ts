import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATABASE_URL: z.string().min(1),
  // CA-сертификат managed-Postgres (путь к PEM). Задан — TLS с проверкой сертификата и имени хоста.
  // Без него TLS задаётся параметром sslmode в DATABASE_URL (require, verify-full с системными CA).
  DATABASE_CA_CERT: z.string().optional(),
  // Соединений в пуле на процесс. Сумма по всем процессам должна быть меньше max_connections тарифа.
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  // S3-совместимое хранилище. Для MinIO/R2 нужен свой endpoint, для AWS — пусто.
  S3_ENDPOINT: z.string().optional(),
  // Endpoint, который видит браузер (presigned-ссылки подписываются под конкретный хост).
  S3_PUBLIC_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: bool,
  // Публичный бакет с HLS и постерами.
  S3_MEDIA_BUCKET: z.string().default('media'),
  // Приватный бакет с оригиналами («холодное» хранилище).
  S3_ORIGINALS_BUCKET: z.string().default('originals'),
  // Класс хранения оригиналов: STANDARD_IA, COLD, … Пусто — класс бакета по умолчанию.
  ORIGINALS_STORAGE_CLASS: z.string().optional(),
  // Lifecycle-переход оригиналов в холодный класс через N дней (применяется `npm run s3:setup`).
  ORIGINALS_TRANSITION_CLASS: z.string().optional(),
  ORIGINALS_TRANSITION_DAYS: z.coerce.number().int().positive().default(7),

  // База публичных ссылок: эндпоинт бакета сейчас, домен CDN потом.
  PUBLIC_BASE_URL: z.string().url(),

  SCRATCH_DIR: z.string().default('.scratch'),

  // ── TMDB ──
  TMDB_TOKEN: z.string().optional(),
  TMDB_RPS: z.coerce.number().int().positive().default(40),
  TMDB_LANGUAGE: z.string().default('ru-RU'),
  TMDB_IMAGE_LANGUAGES: z.string().default('ru,en,null'),
  TMDB_IMAGE_BASE: z.string().url().default('https://image.tmdb.org/t/p'),
  // Параллельных запросов краулера в процессе воркера; 0 — краулер выключен.
  TMDB_CRAWLER_CONCURRENCY: z.coerce.number().int().min(0).default(16),
  // Детальный запрос каждого эпизода (+5 млн запросов). Без него эпизоды берутся из ответа сезона.
  TMDB_EPISODE_DETAILS: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),

  // ── Трейлеры с YouTube (роль воркера trailers) ──
  TRAILERS_ENABLED: bool,
  // Языки трейлеров по порядку; на запись — до одного трейлера на каждый язык.
  TRAILERS_LANGUAGES: z
    .string()
    .default('ru,en')
    .transform((v) => v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)),
  // Сколько трейлеров одновременно в работе (скачивание + очередь + транскодинг) на весь кластер.
  TRAILERS_MAX_INFLIGHT: z.coerce.number().int().min(1).default(20),
  // Сколько новых трейлеров ставить за сутки (UTC); 0 — без лимита.
  TRAILERS_DAILY_LIMIT: z.coerce.number().int().min(0).default(300),
  // Не брать записи популярнее ниже этого порога.
  TRAILERS_MIN_POPULARITY: z.coerce.number().min(0).default(0),
  // Пауза после блокировки YouTube («подтвердите, что вы не бот», 429).
  TRAILERS_COOLDOWN_MINUTES: z.coerce.number().int().min(1).default(60),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

export function env(): Env {
  if (!cached) {
    const parsed = schema.safeParse(process.env);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
      throw new Error(`Некорректные переменные окружения:\n${issues}`);
    }
    cached = parsed.data;
  }
  return cached;
}
