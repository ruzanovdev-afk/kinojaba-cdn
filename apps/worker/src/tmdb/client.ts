import { env, sharedRedis } from '@kcdn/core';

export const TMDB_API = 'https://api.themoviedb.org/3';
const TIMEOUT = 20_000;
const RETRIES = 4;

export class TmdbNotFound extends Error {}
/** Ошибка, при которой продолжать бессмысленно (нет или неверный токен). */
export class TmdbFatal extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Общий на все воркеры лимит запросов: счётчик в Redis на каждую секунду.
 * Если слот исчерпан — ждём начала следующей секунды.
 */
async function acquireSlot(): Promise<void> {
  const rps = env().TMDB_RPS;
  const redis = sharedRedis();
  for (;;) {
    const now = Date.now();
    const key = `kcdn:tmdb:rl:${Math.floor(now / 1000)}`;
    const n = await redis.incr(key);
    if (n === 1) await redis.expire(key, 3);
    if (n <= rps) return;
    await sleep(1000 - (now % 1000) + Math.random() * 25);
  }
}

export function tmdbUrl(path: string, params: Record<string, string | undefined> = {}): URL {
  const url = new URL(TMDB_API + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') url.searchParams.set(k, v);
  return url;
}

export async function tmdbFetch<T>(path: string, params: Record<string, string | undefined> = {}): Promise<T> {
  const token = env().TMDB_TOKEN;
  if (!token) throw new TmdbFatal('TMDB_TOKEN не задан');
  const url = tmdbUrl(path, params);

  for (let attempt = 0; ; attempt++) {
    await acquireSlot();
    let status = 0;
    let retryAfter = 0;
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT),
      });
      status = res.status;
      if (res.ok) return (await res.json()) as T;
      if (status === 404) throw new TmdbNotFound(path);
      if (status === 401) throw new TmdbFatal('TMDB 401: неверный TMDB_TOKEN');
      retryAfter = Number(res.headers.get('retry-after') ?? 0) * 1000;
      await res.body?.cancel();
    } catch (err) {
      if (err instanceof TmdbNotFound || err instanceof TmdbFatal) throw err;
      // Сетевые ошибки и таймауты повторяем ниже.
    }
    if (attempt >= RETRIES) throw new Error(`TMDB ${status || 'нет ответа'}: ${path}`);
    await sleep(status === 429 ? Math.max(retryAfter, 2000) : 1000 * 2 ** attempt);
  }
}
