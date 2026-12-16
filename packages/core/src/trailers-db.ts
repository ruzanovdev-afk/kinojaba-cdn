import { and, count, eq } from 'drizzle-orm';
import { db } from './db/client.ts';
import { trailers, type Trailer } from './db/schema.ts';
import { env } from './env.ts';
import { sharedRedis } from './queues.ts';
import {
  TRAILERS_COOLDOWN_KEY,
  TRAILERS_PAUSED_KEY,
  trailersDayKey,
  trailerHlsUrl,
} from './trailers.ts';

/** Готовые трейлеры записи для публичной карточки; без PUBLIC_BASE_URL ссылок строить не из чего. */
export async function readyTrailers(kind: string, id: number): Promise<{ language: string; hls: string }[]> {
  const base = env().PUBLIC_BASE_URL;
  if (!base) return [];
  const rows = await db()
    .select({ language: trailers.language })
    .from(trailers)
    .where(and(eq(trailers.tmdbKind, kind as Trailer["tmdbKind"]), eq(trailers.tmdbId, id), eq(trailers.status, 'ready')));
  return publicTrailers(rows, base, kind, id, env().TRAILERS_LANGUAGES);
}

/** Ссылки для карточки: в порядке языков из настройки, затем остальные по алфавиту. Чистая функция. */
export function publicTrailers(
  rows: readonly Pick<Trailer, 'language'>[],
  baseUrl: string,
  kind: string,
  id: number,
  order: readonly string[],
): { language: string; hls: string }[] {
  const rank = (l: string) => {
    const i = order.indexOf(l);
    return i < 0 ? order.length : i;
  };
  return [...rows]
    .sort((a, b) => rank(a.language) - rank(b.language) || a.language.localeCompare(b.language))
    .map((r) => ({ language: r.language, hls: trailerHlsUrl(baseUrl, kind, id, r.language) }));
}

/** Почему трейлеры сейчас не ставятся; null: можно. */
export async function trailersBlocked(opts: { ignoreEnabled?: boolean } = {}): Promise<string | null> {
  if (!opts.ignoreEnabled && !env().TRAILERS_ENABLED) return 'TRAILERS_ENABLED=false';
  const [paused, cooldown] = await sharedRedis().mget(TRAILERS_PAUSED_KEY, TRAILERS_COOLDOWN_KEY);
  if (paused) return 'пауза';
  if (cooldown && Number(cooldown) > Date.now()) return `YouTube блокирует до ${new Date(Number(cooldown)).toISOString()}`;
  return null;
}

/** YouTube заподозрил бота: останавливаем постановку трейлеров на всех воркерах cdn. Возвращает момент окончания, мс. */
export async function startCooldown(): Promise<number> {
  const ms = env().TRAILERS_COOLDOWN_MINUTES * 60_000;
  const until = Date.now() + ms;
  await sharedRedis().set(TRAILERS_COOLDOWN_KEY, String(until), 'PX', ms);
  return until;
}

/** Сколько трейлеров сейчас в работе (поставлены или ждут постановки). */
export async function inflightTrailers(): Promise<number> {
  const [row] = await db().select({ n: count() }).from(trailers).where(eq(trailers.status, 'queued'));
  return row?.n ?? 0;
}

/** Сколько трейлеров поставлено за сутки (UTC). */
export async function trailersToday(): Promise<number> {
  return Number((await sharedRedis().get(trailersDayKey())) ?? 0);
}
