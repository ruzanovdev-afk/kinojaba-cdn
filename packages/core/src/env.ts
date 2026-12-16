import { z } from 'zod';

const bool = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

// Пустая строка из .env (`ORCHESTRATOR_URL=`) означает «не задано».
const emptyAsUndefined = (v: unknown) => (v === '' ? undefined : v);

const heights = z
  .string()
  .default('1080,720,480')
  .transform((v) => v.split(',').map((s) => Number(s.trim())))
  .pipe(z.array(z.number().int().min(144).max(4320)).min(1).max(6));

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

  // ── Оркестратор воркеров (скачивание и перекодирование видео) ──
  // Адрес Control API (например https://control.example.com) и токен администратора (CONTROL_TOKEN оркестратора).
  ORCHESTRATOR_URL: z.preprocess(emptyAsUndefined, z.string().url().optional()),
  ORCHESTRATOR_TOKEN: z.preprocess(emptyAsUndefined, z.string().min(1).optional()),
  // Откуда плеер сайта берёт файлы из хранилища: публичный бакет или CDN-домен перед ним.
  PUBLIC_BASE_URL: z.preprocess(emptyAsUndefined, z.string().url().optional()),

  // ── Трейлеры: ролики YouTube из каталога TMDB, которые собирают воркеры ──
  TRAILERS_ENABLED: bool,
  // Языки трейлеров по порядку; на запись до одного трейлера на язык.
  TRAILERS_LANGUAGES: z
    .string()
    .default('ru,en')
    .transform((v) => v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)),
  // Сколько трейлеров одновременно в работе у воркеров на весь кластер.
  TRAILERS_MAX_INFLIGHT: z.coerce.number().int().min(1).default(20),
  // Сколько новых трейлеров ставить за сутки (UTC); 0 без лимита.
  TRAILERS_DAILY_LIMIT: z.coerce.number().int().min(0).default(300),
  // Не брать записи с популярностью ниже этого порога.
  TRAILERS_MIN_POPULARITY: z.coerce.number().min(0).default(0),
  // Пауза всех постановок после блокировки YouTube («подтвердите, что вы не бот», 429).
  TRAILERS_COOLDOWN_MINUTES: z.coerce.number().int().min(1).default(60),
  // Какого качества берём исходник и какие ступени HLS собираем (не выше исходника).
  TRAILERS_MAX_HEIGHT: z.coerce.number().int().min(144).max(4320).default(1080),
  TRAILERS_HLS_HEIGHTS: heights,
}).superRefine((v, ctx) => {
  if (!v.TRAILERS_ENABLED) return;
  for (const key of ['ORCHESTRATOR_URL', 'ORCHESTRATOR_TOKEN'] as const) {
    if (!v[key]) ctx.addIssue({ code: 'custom', path: [key], message: `нужен при TRAILERS_ENABLED=true` });
  }
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

/** Разбор и проверка переменных окружения; ошибки собираются все сразу. Отдельно от env() ради тестов. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Некорректные переменные окружения:\n${issues}`);
  }
  return parsed.data;
}

export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
