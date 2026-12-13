import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATABASE_URL: z.string().min(1),
  // CA-сертификат managed-Postgres (путь к PEM). Задан — TLS с проверкой сертификата и имени хоста.
  // Без него TLS задаётся параметром sslmode в DATABASE_URL (require, verify-full с системными CA).
  DATABASE_CA_CERT: z.string().optional(),
  // Соединений в пуле на процесс. Сумма по всем процессам должна быть меньше max_connections тарифа.
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),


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
