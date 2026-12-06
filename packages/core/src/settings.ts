import { and, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from './db/client.ts';
import { appSettings, tmdbItems } from './db/schema.ts';

/** Настройки из админки. Рейтинг — vote_average TMDB (0–10). */
export const settingsSchema = z.object({
  // Сериалы с рейтингом ниже — без сезонов и эпизодов (основная масса запросов краулера).
  catalogMinRating: z.number().min(0).max(10).default(0),
  // Трейлеры скачиваются только у фильмов и сериалов с рейтингом не ниже.
  trailersMinRating: z.number().min(0).max(10).default(0),
});

export type Settings = z.infer<typeof settingsSchema>;
export const DEFAULT_SETTINGS: Settings = settingsSchema.parse({});
export const settingsPatchSchema = settingsSchema.partial().strict();

const CACHE_MS = 30_000;
let cache: { at: number; value: Settings } | undefined;

/** Текущие настройки; в воркерах кэшируются на 30 с, поэтому изменения доходят без перезапуска. */
export async function getSettings(opts: { fresh?: boolean } = {}): Promise<Settings> {
  if (!opts.fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const rows = await db().select().from(appSettings);
  const raw = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  // Неизвестные или битые значения не роняют воркер — берутся значения по умолчанию.
  const parsed = settingsSchema.safeParse(raw);
  const value = parsed.success ? parsed.data : { ...DEFAULT_SETTINGS, ...settingsSchema.partial().catch({}).parse(raw) };
  cache = { at: Date.now(), value };
  return value;
}

export interface ThresholdResult {
  /** Удалено ещё не скачанных сезонов и эпизодов у сериалов ниже порога. */
  droppedChildren: number;
  /** Сериалов, которые теперь проходят порог и снова встали в очередь за сезонами. */
  requeuedShows: number;
}

/**
 * Приводит очередь краулера к порогу рейтинга сериалов: у сериалов ниже порога убирает
 * ещё не скачанные сезоны/эпизоды (уже скачанные остаются), а сериалы, которые теперь
 * проходят порог, ставит на перепарсинг — краулер заведёт им сезоны.
 */
export async function applyCatalogThreshold(minRating: number): Promise<ThresholdResult> {
  return db().transaction(async (tx) => {
    const dropped = await tx.execute(sql`
      WITH low AS (
        UPDATE tmdb_items SET children_skipped = true
        WHERE kind = 'tv' AND state = 'ok' AND coalesce(vote_average, 0) < ${minRating}
        RETURNING id
      )
      DELETE FROM tmdb_items c USING low
      WHERE c.kind IN ('season', 'episode') AND c.state = 'pending' AND c.parent_id = low.id
      RETURNING c.id
    `);
    const requeued = await tx
      .update(tmdbItems)
      .set({ state: 'pending', attempts: 0, lockedUntil: null })
      .where(
        and(
          eq(tmdbItems.kind, 'tv'),
          eq(tmdbItems.childrenSkipped, true),
          eq(tmdbItems.state, 'ok'),
          gte(sql`coalesce(${tmdbItems.voteAverage}, 0)`, minRating),
        ),
      )
      .returning({ id: tmdbItems.id });
    return { droppedChildren: dropped.length, requeuedShows: requeued.length };
  });
}

/** Сохраняет изменённые настройки. Порог каталога сразу применяется к очереди краулера. */
export async function saveSettings(patch: Partial<Settings>): Promise<{ settings: Settings; applied?: ThresholdResult }> {
  const before = await getSettings({ fresh: true });
  const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
  for (const [key, value] of entries) {
    await db()
      .insert(appSettings)
      .values({ key, value })
      .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } });
  }
  const settings = await getSettings({ fresh: true });
  const applied =
    patch.catalogMinRating !== undefined && patch.catalogMinRating !== before.catalogMinRating
      ? await applyCatalogThreshold(settings.catalogMinRating)
      : undefined;
  return { settings, applied };
}

/** Проходит ли сериал порог для парсинга сезонов. */
export const passesRating = (voteAverage: number | null | undefined, min: number) => (voteAverage ?? 0) >= min;
