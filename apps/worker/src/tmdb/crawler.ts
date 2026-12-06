import { db, env, getSettings, passesRating, sharedRedis, TMDB_PAUSED_KEY, TMDB_RATE_KEY, tmdbItems } from '@kcdn/core';
import { and, eq } from 'drizzle-orm';
import { TmdbFatal, TmdbNotFound, tmdbFetch } from './client.ts';
import { episodesOf, extractColumns, type ItemRef, itemRequest, seasonsOf } from './extract.ts';
import {
  claimBatch,
  type ClaimedItem,
  markFailed,
  markNotFound,
  release,
  saveFetched,
  upsertEpisodes,
  upsertSeasons,
} from './store.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BATCH = 20;

/** Счётчик обработанных записей по минутам — для скорости и ETA на дашборде. */
async function countDone(): Promise<void> {
  const key = `${TMDB_RATE_KEY}:${Math.floor(Date.now() / 60_000)}`;
  const redis = sharedRedis();
  await redis.incr(key);
  await redis.expire(key, 3 * 3600);
}

/** Парсит одну запись целиком: запрос, колонки, дочерние сезоны/эпизоды. */
export async function processItem(ref: ItemRef & { popularity?: number | null }): Promise<'ok' | 'not_found'> {
  const e = env();
  const { path, params } = itemRequest(ref, { language: e.TMDB_LANGUAGE, imageLanguages: e.TMDB_IMAGE_LANGUAGES });
  let data: Record<string, unknown>;
  try {
    data = await tmdbFetch<Record<string, unknown>>(path, params);
  } catch (err) {
    if (err instanceof TmdbNotFound) {
      await markNotFound(ref);
      return 'not_found';
    }
    throw err;
  }

  const cols = extractColumns(ref.kind, data);
  await saveFetched(ref, data, cols);

  if (ref.kind === 'tv') {
    // Сериал ниже порога рейтинга из админки: только карточка, без сезонов и эпизодов.
    const skip = !passesRating(cols.voteAverage, (await getSettings()).catalogMinRating);
    await db()
      .update(tmdbItems)
      .set({ childrenSkipped: skip })
      .where(and(eq(tmdbItems.kind, 'tv'), eq(tmdbItems.id, ref.id)));
    if (!skip) await upsertSeasons(seasonsOf(ref.id, data));
  } else if (ref.kind === 'season' && ref.parentId != null) {
    await upsertEpisodes(episodesOf(ref.parentId, data, ref.popularity ?? null), e.TMDB_EPISODE_DETAILS);
  }
  return 'ok';
}

export interface Crawler {
  stop(): Promise<void>;
}

/**
 * Непрерывный обход: N параллельных обработчиков забирают пачки pending-записей.
 * Общий лимит запросов — в tmdbFetch (Redis), пауза — флаг в Redis.
 */
export function startCrawler(log: (msg: string) => void): Crawler {
  const concurrency = env().TMDB_CRAWLER_CONCURRENCY;
  let stopped = false;
  let fatalUntil = 0;

  const loop = async (n: number) => {
    while (!stopped) {
      try {
        if (Date.now() < fatalUntil || (await sharedRedis().get(TMDB_PAUSED_KEY))) {
          await sleep(5000);
          continue;
        }
        const batch = await claimBatch(BATCH);
        if (!batch.length) {
          await sleep(10_000);
          continue;
        }
        for (let i = 0; i < batch.length; i++) {
          const item: ClaimedItem = batch[i]!;
          if (stopped) {
            await release(batch.slice(i));
            return;
          }
          try {
            await processItem(item);
          } catch (err) {
            if (err instanceof TmdbFatal) {
              // Без токена всё равно ничего не спарсим: отпускаем записи и ждём минуту.
              log(`краулер: ${err.message} — пауза на минуту`);
              fatalUntil = Date.now() + 60_000;
              await release(batch.slice(i));
              break;
            }
            await markFailed(item, item.attempts, err instanceof Error ? err.message : String(err));
          }
          await countDone();
        }
      } catch (err) {
        log(`краулер #${n}: ${err instanceof Error ? err.message : err}`);
        await sleep(5000);
      }
    }
  };

  const runs = concurrency > 0 ? Array.from({ length: concurrency }, (_, i) => loop(i)) : [];
  if (runs.length) log(`краулер TMDB запущен: ${concurrency} потоков, лимит ${env().TMDB_RPS} запросов/с на все воркеры`);

  return {
    async stop() {
      stopped = true;
      await Promise.all(runs);
    },
  };
}
