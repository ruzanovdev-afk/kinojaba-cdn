import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, type NewTmdbItem, type TmdbKind, tmdbItems } from '@kcdn/core';
import type { ChildRow, Extracted, ItemRef } from './extract.ts';

/** Сколько попыток даём записи, прежде чем пометить её error. */
export const MAX_ATTEMPTS = 5;

/** Аренда записи краулером: если воркер умер, через это время запись заберёт другой. */
export const LEASE_MINUTES = 10;

export interface ClaimedItem extends ItemRef {
  attempts: number;
  popularity: number | null;
}

/** Забирает пачку задач без пересечений между воркерами (SKIP LOCKED + аренда). */
export async function claimBatch(limit: number): Promise<ClaimedItem[]> {
  const rows = await db().execute<{
    kind: TmdbKind;
    id: number;
    parent_id: number | null;
    season_number: number | null;
    episode_number: number | null;
    attempts: number;
    popularity: number | null;
  }>(sql`
    UPDATE tmdb_items t
    SET locked_until = now() + make_interval(mins => ${LEASE_MINUTES})
    FROM (
      SELECT kind, id FROM tmdb_items
      WHERE state = 'pending' AND (locked_until IS NULL OR locked_until < now())
      ORDER BY popularity DESC NULLS LAST, priority
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    ) c
    WHERE t.kind = c.kind AND t.id = c.id
    RETURNING t.kind, t.id, t.parent_id, t.season_number, t.episode_number, t.attempts, t.popularity
  `);
  return rows.map((r) => ({
    kind: r.kind,
    id: r.id,
    parentId: r.parent_id,
    seasonNumber: r.season_number,
    episodeNumber: r.episode_number,
    attempts: r.attempts,
    popularity: r.popularity,
  }));
}

const where = (ref: ItemRef) => and(eq(tmdbItems.kind, ref.kind), eq(tmdbItems.id, ref.id));

export async function saveFetched(ref: ItemRef, data: Record<string, unknown>, cols: Extracted): Promise<void> {
  await db()
    .update(tmdbItems)
    .set({
      ...cols,
      // В деталях коллекций/компаний нет популярности — не затираем значение из выгрузки.
      popularity: cols.popularity ?? sql`${tmdbItems.popularity}`,
      data,
      state: 'ok',
      attempts: 0,
      error: null,
      lockedUntil: null,
      fetchedAt: new Date(),
    })
    .where(where(ref));
}

export async function markNotFound(ref: ItemRef): Promise<void> {
  await db()
    .update(tmdbItems)
    .set({ state: 'not_found', error: null, lockedUntil: null, fetchedAt: new Date() })
    .where(where(ref));
}

/** Ошибка: повтор с растущей паузой через locked_until, после MAX_ATTEMPTS — state=error. */
export async function markFailed(ref: ItemRef, attempts: number, message: string): Promise<void> {
  const next = attempts + 1;
  const final = next >= MAX_ATTEMPTS;
  await db()
    .update(tmdbItems)
    .set({
      attempts: next,
      error: message.slice(0, 2000),
      state: final ? 'error' : 'pending',
      lockedUntil: final ? null : new Date(Date.now() + next * next * 60_000),
    })
    .where(where(ref));
}

/** Освободить аренду без изменений (например, краулер на паузе или нет токена). */
export async function release(refs: ItemRef[]): Promise<void> {
  for (const ref of refs) await db().update(tmdbItems).set({ lockedUntil: null }).where(where(ref));
}

const CHUNK = 1000;
function chunks<T>(arr: T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** Колонки, которые обновляются из заглушки родителя. */
const childSet = {
  parentId: sql`excluded.parent_id`,
  seasonNumber: sql`excluded.season_number`,
  episodeNumber: sql`excluded.episode_number`,
  popularity: sql`coalesce(excluded.popularity, ${tmdbItems.popularity})`,
  sourceHash: sql`excluded.source_hash`,
};

/** Сезоны сериала: новые и изменившиеся — в очередь, «идущий» последний — всегда. */
export async function upsertSeasons(rows: ChildRow[]): Promise<void> {
  for (const part of chunks(rows)) {
    await db()
      .insert(tmdbItems)
      .values(part.map((r) => ({ ...r.item, state: 'pending' as const })))
      .onConflictDoUpdate({
        target: [tmdbItems.kind, tmdbItems.id],
        set: {
          ...childSet,
          title: sql`coalesce(${tmdbItems.title}, excluded.title)`,
          imagePath: sql`coalesce(excluded.image_path, ${tmdbItems.imagePath})`,
          state: sql`CASE WHEN ${tmdbItems.sourceHash} IS DISTINCT FROM excluded.source_hash THEN 'pending'::tmdb_state ELSE ${tmdbItems.state} END`,
        },
      });
  }
  const forced = rows.filter((r) => r.force).map((r) => r.item.id);
  if (forced.length) {
    await db()
      .update(tmdbItems)
      .set({ state: 'pending', attempts: 0 })
      .where(and(eq(tmdbItems.kind, 'season'), inArray(tmdbItems.id, forced)));
  }
}

/**
 * Эпизоды из ответа сезона. С детальным парсингом — новые и изменившиеся в очередь,
 * а данные сезона показываются до детального запроса. Без него — сразу ok.
 */
export async function upsertEpisodes(rows: (NewTmdbItem & { data: Record<string, unknown> })[], details: boolean) {
  for (const part of chunks(rows, 500)) {
    await db()
      .insert(tmdbItems)
      .values(
        part.map((r) => ({
          ...r,
          state: details ? ('pending' as const) : ('ok' as const),
          fetchedAt: details ? null : new Date(),
        })),
      )
      .onConflictDoUpdate({
        target: [tmdbItems.kind, tmdbItems.id],
        set: details
          ? {
              ...childSet,
              title: sql`coalesce(${tmdbItems.title}, excluded.title)`,
              data: sql`coalesce(${tmdbItems.data}, excluded.data)`,
              state: sql`CASE WHEN ${tmdbItems.sourceHash} IS DISTINCT FROM excluded.source_hash THEN 'pending'::tmdb_state ELSE ${tmdbItems.state} END`,
            }
          : {
              ...childSet,
              title: sql`excluded.title`,
              overview: sql`excluded.overview`,
              date: sql`excluded.date`,
              year: sql`excluded.year`,
              voteAverage: sql`excluded.vote_average`,
              voteCount: sql`excluded.vote_count`,
              imagePath: sql`excluded.image_path`,
              data: sql`excluded.data`,
              state: sql`'ok'::tmdb_state`,
              fetchedAt: sql`now()`,
            },
      });
  }
}

/** Строки выгрузки ID: новые — в очередь, известные — отметка «видели в выгрузке» и популярность. */
export async function upsertExportRows(rows: NewTmdbItem[], seenAt: string): Promise<void> {
  if (!rows.length) return;
  await db()
    .insert(tmdbItems)
    .values(rows.map((r) => ({ ...r, exportSeenAt: seenAt, fetchedAt: r.state === 'ok' ? new Date() : null })))
    .onConflictDoUpdate({
      target: [tmdbItems.kind, tmdbItems.id],
      set: {
        exportSeenAt: sql`excluded.export_seen_at`,
        popularity: sql`coalesce(excluded.popularity, ${tmdbItems.popularity})`,
        adult: sql`coalesce(excluded.adult, ${tmdbItems.adult})`,
        originalTitle: sql`coalesce(${tmdbItems.originalTitle}, excluded.original_title)`,
        // Ключевые слова целиком живут в выгрузке.
        title: sql`CASE WHEN ${tmdbItems.kind} = 'keyword' THEN excluded.title ELSE ${tmdbItems.title} END`,
      },
    });
}

/** Отметить записи на перепарсинг (changes); отсутствующие — добавить. */
export async function markChanged(kind: TmdbKind, ids: number[], priority: number): Promise<void> {
  for (const part of chunks(ids)) {
    await db()
      .insert(tmdbItems)
      .values(part.map((id) => ({ kind, id, priority, state: 'pending' as const })))
      .onConflictDoUpdate({
        target: [tmdbItems.kind, tmdbItems.id],
        set: { state: sql`'pending'::tmdb_state`, attempts: sql`0`, error: sql`null` },
      });
  }
}
