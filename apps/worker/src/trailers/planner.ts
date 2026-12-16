import { and, eq, sql } from 'drizzle-orm';
import {
  db,
  env,
  inflightTrailers,
  pickTrailers,
  sharedRedis,
  TRAILERS_PLANNER_LOCK_KEY,
  trailers,
  trailersBlocked,
  trailersDayKey,
  trailersToday,
} from '@kcdn/core';

const CANDIDATES_PER_ROUND = 50;
// За один запуск просматриваем не больше 2000 записей: у безвестных фильмов трейлеров часто нет.
const MAX_ROUNDS = 40;

type Candidate = {
  kind: 'movie' | 'tv';
  id: number;
  videos: Record<string, unknown> | null;
};

/**
 * Подбирает записи каталога с трейлером YouTube и заводит под них строки `trailers` (status=queued, без задачи).
 * Саму задачу оркестратору отправляет сверка (syncTrailers): строка в таблице это намерение, и оно переживает
 * недоступность оркестратора. Так сеть не вызывается внутри транзакции с блокировками строк каталога.
 *
 * Бюджет: не больше TRAILERS_MAX_INFLIGHT в работе и TRAILERS_DAILY_LIMIT за сутки. Записи по популярности,
 * каждая смотрится один раз (повторно, когда TMDB обновил данные). Возвращает число заведённых трейлеров.
 */
export async function planTrailers(log: (msg: string) => void): Promise<number> {
  if (await trailersBlocked()) return 0;

  // Один планировщик на кластер: иначе бюджет посчитают дважды и лимит превысится.
  const redis = sharedRedis();
  const token = `${process.pid}-${Date.now()}`;
  if ((await redis.set(TRAILERS_PLANNER_LOCK_KEY, token, 'PX', 120_000, 'NX')) !== 'OK') return 0;

  try {
    const e = env();
    const dailyLeft = e.TRAILERS_DAILY_LIMIT > 0 ? e.TRAILERS_DAILY_LIMIT - (await trailersToday()) : Infinity;
    let budget = Math.min(e.TRAILERS_MAX_INFLIGHT - (await inflightTrailers()), dailyLeft);
    let created = 0;

    for (let round = 0; budget > 0 && round < MAX_ROUNDS; round++) {
      let added = 0;

      const seen = await db().transaction(async (tx) => {
        const rows = await tx.execute<Candidate>(sql`
          SELECT kind, id, data->'videos' AS videos FROM tmdb_items
          WHERE kind IN ('movie', 'tv') AND state = 'ok'
            AND (trailers_checked_at IS NULL OR trailers_checked_at < fetched_at)
            AND coalesce(popularity, 0) >= ${e.TRAILERS_MIN_POPULARITY}
          ORDER BY popularity DESC NULLS LAST
          LIMIT ${CANDIDATES_PER_ROUND}
          FOR UPDATE SKIP LOCKED
        `);

        for (const item of rows) {
          if (budget <= 0) break;

          const existing = await tx
            .select({ language: trailers.language })
            .from(trailers)
            .where(and(eq(trailers.tmdbKind, item.kind), eq(trailers.tmdbId, item.id)));
          const have = new Set(existing.map((r) => r.language));
          const picks = pickTrailers({ videos: item.videos }, e.TRAILERS_LANGUAGES).filter((p) => !have.has(p.language));
          const take = picks.slice(0, budget);

          for (const p of take) {
            const inserted = await tx
              .insert(trailers)
              .values({ tmdbKind: item.kind, tmdbId: item.id, language: p.language, youtubeKey: p.key })
              .onConflictDoNothing()
              .returning({ id: trailers.id });
            if (inserted.length) {
              added++;
              budget--;
            }
          }

          // Не всё влезло в бюджет: запись досмотрим в следующий раз.
          if (take.length === picks.length) {
            await tx.execute(sql`UPDATE tmdb_items SET trailers_checked_at = now() WHERE kind = ${item.kind} AND id = ${item.id}`);
          }
        }

        return rows.length;
      });

      if (added) {
        await redis.incrby(trailersDayKey(), added);
        await redis.expire(trailersDayKey(), 3 * 24 * 3600);
        created += added;
      }
      if (seen === 0) break; // каталог пройден целиком
    }

    if (created) log(`трейлеры: заведено ${created}`);
    return created;
  } finally {
    if ((await redis.get(TRAILERS_PLANNER_LOCK_KEY)) === token) await redis.del(TRAILERS_PLANNER_LOCK_KEY);
  }
}
