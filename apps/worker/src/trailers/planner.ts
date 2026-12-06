import { and, count, eq, inArray, sql } from 'drizzle-orm';
import {
  db,
  enqueueIngest,
  env,
  getSettings,
  newVideoId,
  sharedRedis,
  TRAILERS_COOLDOWN_KEY,
  TRAILERS_PAUSED_KEY,
  trailersDayKey,
  videos,
  type VideoStatus,
} from '@kcdn/core';
import { pickTrailers, youtubeUrl } from './select.ts';

/** Статусы, в которых трейлер занимает место в конвейере. */
export const TRAILER_INFLIGHT: VideoStatus[] = ['downloading', 'queued', 'transcoding'];

const LOCK_KEY = 'kcdn:trailers:planner-lock';
const CANDIDATES_PER_ROUND = 50;
// За один запуск просматриваем не больше 2000 записей: у безвестных фильмов трейлеров часто нет.
const MAX_ROUNDS = 40;

/** Почему трейлеры сейчас не ставятся; null — можно. */
export async function trailersBlocked(opts: { ignoreEnabled?: boolean } = {}): Promise<string | null> {
  if (!opts.ignoreEnabled && !env().TRAILERS_ENABLED) return 'TRAILERS_ENABLED=false';
  const [paused, cooldown] = await sharedRedis().mget(TRAILERS_PAUSED_KEY, TRAILERS_COOLDOWN_KEY);
  if (paused) return 'пауза';
  if (cooldown && Number(cooldown) > Date.now()) return `YouTube блокирует до ${new Date(Number(cooldown)).toISOString()}`;
  return null;
}

/** До какого момента откладывать трейлер при паузе/блокировке. */
export async function trailersResumeAt(): Promise<number> {
  const cooldown = Number((await sharedRedis().get(TRAILERS_COOLDOWN_KEY)) ?? 0);
  // Небольшой разброс, чтобы после паузы воркеры не ломились в YouTube одновременно.
  return Math.max(cooldown, Date.now() + 5 * 60_000) + Math.floor(Math.random() * 60_000);
}

/** YouTube заподозрил бота — останавливаем скачивание трейлеров на всех воркерах. */
export async function startCooldown(): Promise<number> {
  const ms = env().TRAILERS_COOLDOWN_MINUTES * 60_000;
  const until = Date.now() + ms;
  await sharedRedis().set(TRAILERS_COOLDOWN_KEY, String(until), 'PX', ms);
  return until;
}

export async function inflightTrailers(): Promise<number> {
  const [row] = await db()
    .select({ n: count() })
    .from(videos)
    .where(and(eq(videos.kind, 'trailer'), inArray(videos.status, TRAILER_INFLIGHT)));
  return row?.n ?? 0;
}

export async function trailersToday(): Promise<number> {
  return Number((await sharedRedis().get(trailersDayKey())) ?? 0);
}

type Candidate = {
  kind: 'movie' | 'tv';
  id: number;
  title: string | null;
  videos: Record<string, unknown> | null;
};

/**
 * Доливает конвейер трейлерами до лимитов: не больше TRAILERS_MAX_INFLIGHT в работе
 * и TRAILERS_DAILY_LIMIT за сутки. Записи — по популярности, каждая смотрится один раз
 * (повторно — когда TMDB обновил данные). Возвращает число поставленных трейлеров.
 */
export async function planTrailers(log: (msg: string) => void): Promise<number> {
  const blocked = await trailersBlocked();
  if (blocked) return 0;

  // Один планировщик на кластер: иначе бюджет посчитают дважды и лимит превысится.
  const redis = sharedRedis();
  const token = `${process.pid}-${Date.now()}`;
  if ((await redis.set(LOCK_KEY, token, 'PX', 120_000, 'NX')) !== 'OK') return 0;

  try {
    const e = env();
    const { trailersMinRating } = await getSettings();
    const dailyLeft = e.TRAILERS_DAILY_LIMIT > 0 ? e.TRAILERS_DAILY_LIMIT - (await trailersToday()) : Infinity;
    let budget = Math.min(e.TRAILERS_MAX_INFLIGHT - (await inflightTrailers()), dailyLeft);
    let created = 0;

    for (let round = 0; budget > 0 && round < MAX_ROUNDS; round++) {
      const ids: string[] = [];
      const candidates = await db().transaction(async (tx) => {
        const rows = await tx.execute<Candidate>(sql`
          SELECT kind, id, title, data->'videos' AS videos FROM tmdb_items
          WHERE kind IN ('movie', 'tv') AND state = 'ok'
            AND (trailers_checked_at IS NULL OR trailers_checked_at < fetched_at)
            AND coalesce(popularity, 0) >= ${e.TRAILERS_MIN_POPULARITY}
            AND coalesce(vote_average, 0) >= ${trailersMinRating}
          ORDER BY popularity DESC NULLS LAST
          LIMIT ${CANDIDATES_PER_ROUND}
          FOR UPDATE SKIP LOCKED
        `);

        for (const item of rows) {
          if (budget <= 0) break;
          const existing = await tx
            .select({ language: videos.language })
            .from(videos)
            .where(and(eq(videos.kind, 'trailer'), eq(videos.tmdbKind, item.kind), eq(videos.tmdbId, item.id)));
          const have = new Set(existing.map((r) => r.language));
          const picks = pickTrailers({ videos: item.videos }, e.TRAILERS_LANGUAGES).filter((p) => !have.has(p.language));
          const take = picks.slice(0, budget);

          for (const p of take) {
            const id = newVideoId();
            const inserted = await tx
              .insert(videos)
              .values({
                id,
                kind: 'trailer',
                title: `${item.title ?? `${item.kind} ${item.id}`} — трейлер (${p.language.toUpperCase()})`,
                sourceType: 'youtube',
                sourceUrl: youtubeUrl(p.key),
                status: 'downloading',
                tmdbKind: item.kind,
                tmdbId: item.id,
                language: p.language,
                externalKey: p.key,
              })
              .onConflictDoNothing()
              .returning({ id: videos.id });
            if (inserted.length) {
              ids.push(id);
              budget--;
            }
          }
          // Не всё влезло в бюджет — запись досмотрим в следующий раз.
          if (take.length === picks.length) {
            await tx.execute(sql`UPDATE tmdb_items SET trailers_checked_at = now() WHERE kind = ${item.kind} AND id = ${item.id}`);
          }
        }
        return rows.length;
      });

      // Ставим в очередь только после коммита: иначе воркер может не увидеть запись.
      for (const id of ids) await enqueueIngest(id, 'trailer');
      if (ids.length) {
        await redis.incrby(trailersDayKey(), ids.length);
        await redis.expire(trailersDayKey(), 3 * 24 * 3600);
        created += ids.length;
      }
      if (candidates === 0) break; // каталог пройден целиком
    }

    if (created) log(`трейлеры: поставлено ${created}`);
    return created;
  } finally {
    if ((await redis.get(LOCK_KEY)) === token) await redis.del(LOCK_KEY);
  }
}
