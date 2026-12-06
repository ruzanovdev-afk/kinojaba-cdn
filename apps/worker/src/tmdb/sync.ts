import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { createGunzip } from 'node:zlib';
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import {
  db,
  env,
  TMDB_EXPORTS,
  TMDB_PRIORITY,
  type NewTmdbItem,
  type TmdbKind,
  tmdbItems,
  tmdbReference,
  tmdbSyncRuns,
} from '@kcdn/core';
import { tmdbFetch } from './client.ts';
import { exportRow } from './extract.ts';
import { markChanged, upsertExportRows } from './store.ts';

type Log = (msg: string) => void;

/** Обёртка: пишет запуск в журнал синхронизаций, итог — в stats или error. */
async function logged<T extends Record<string, number | string>>(type: string, fn: (stats: T) => Promise<void>, init: T) {
  // Синхронизации одного типа не идут параллельно: незакрытая запись — от упавшего воркера.
  await db()
    .update(tmdbSyncRuns)
    .set({ finishedAt: new Date(), error: 'Прервано (воркер перезапущен), задача повторена' })
    .where(and(eq(tmdbSyncRuns.type, type), isNull(tmdbSyncRuns.finishedAt)));
  const [run] = await db().insert(tmdbSyncRuns).values({ type }).returning({ id: tmdbSyncRuns.id });
  const stats = init;
  try {
    await fn(stats);
    await db().update(tmdbSyncRuns).set({ finishedAt: new Date(), stats }).where(eq(tmdbSyncRuns.id, run!.id));
  } catch (err) {
    await db()
      .update(tmdbSyncRuns)
      .set({ finishedAt: new Date(), stats, error: err instanceof Error ? err.message : String(err) })
      .where(eq(tmdbSyncRuns.id, run!.id));
    throw err;
  }
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const exportDate = (d: Date) =>
  `${String(d.getUTCMonth() + 1).padStart(2, '0')}_${String(d.getUTCDate()).padStart(2, '0')}_${d.getUTCFullYear()}`;

export function exportUrl(file: string, d: Date): string {
  return `https://files.tmdb.org/p/exports/${file}_${exportDate(d)}.json.gz`;
}

/** Свежая выгрузка: сегодняшняя появляется около 08:00 UTC, до этого — вчерашняя. */
async function openExport(file: string): Promise<{ body: WebReadableStream; date: string }> {
  for (const back of [0, 1, 2]) {
    const d = new Date(Date.now() - back * 86_400_000);
    const res = await fetch(exportUrl(file, d));
    if (res.ok && res.body) return { body: res.body as unknown as WebReadableStream, date: ymd(d) };
    await res.body?.cancel();
  }
  throw new Error(`Нет выгрузки ${file} за последние 3 дня`);
}

/** Ежедневные выгрузки ID: все сущности TMDB попадают в каталог, новые — в очередь. */
export async function syncExports(log: Log): Promise<void> {
  await logged<Record<string, number | string>>('exports', async (stats) => {
    for (const { file, kind } of TMDB_EXPORTS) {
      const { body, date } = await openExport(file);
      log(`выгрузка ${file} за ${date}`);
      const lines = createInterface({ input: Readable.fromWeb(body).pipe(createGunzip()), crlfDelay: Infinity });
      let batch: NewTmdbItem[] = [];
      let total = 0;
      for await (const line of lines) {
        const row = exportRow(kind, line);
        if (!row) continue;
        batch.push(row);
        if (batch.length >= 4000) {
          await upsertExportRows(batch, date);
          total += batch.length;
          batch = [];
        }
      }
      await upsertExportRows(batch, date);
      total += batch.length;
      stats[kind] = total;
      log(`выгрузка ${file}: ${total} записей`);
    }
  }, {});
}

interface ChangesPage {
  results: { id: number }[];
  page: number;
  total_pages: number;
}

/** Изменения за период с прошлой успешной синхронизации (TMDB хранит не больше 14 дней). */
export async function syncChanges(log: Log): Promise<void> {
  const [last] = await db()
    .select({ finishedAt: tmdbSyncRuns.finishedAt })
    .from(tmdbSyncRuns)
    .where(and(eq(tmdbSyncRuns.type, 'changes'), isNotNull(tmdbSyncRuns.finishedAt), sql`${tmdbSyncRuns.error} IS NULL`))
    .orderBy(desc(tmdbSyncRuns.startedAt))
    .limit(1);
  const from = new Date(Math.max((last?.finishedAt?.getTime() ?? 0) - 3_600_000, Date.now() - 14 * 86_400_000));

  await logged<Record<string, number | string>>('changes', async (stats) => {
    stats.from = ymd(from);
    const sources: { path: string; kind: TmdbKind }[] = [
      { path: '/movie/changes', kind: 'movie' },
      { path: '/tv/changes', kind: 'tv' },
      { path: '/person/changes', kind: 'person' },
    ];
    for (const { path, kind } of sources) {
      let page = 1;
      let total = 0;
      for (;;) {
        const res = await tmdbFetch<ChangesPage>(path, { start_date: ymd(from), page: String(page) });
        const ids = res.results.map((r) => r.id).filter((id) => Number.isInteger(id));
        await markChanged(kind, ids, TMDB_PRIORITY[kind]);
        total += ids.length;
        if (page >= res.total_pages || page >= 500) break;
        page++;
      }
      stats[kind] = total;
      log(`changes ${kind}: ${total}`);
    }
  }, {});
}

/** Справочники: жанры, конфигурация, рейтинги, провайдеры. */
export const REFERENCE_PATHS = [
  'genre/movie/list',
  'genre/tv/list',
  'configuration',
  'configuration/countries',
  'configuration/languages',
  'configuration/jobs',
  'configuration/primary_translations',
  'configuration/timezones',
  'certification/movie/list',
  'certification/tv/list',
  'watch/providers/regions',
  'watch/providers/movie',
  'watch/providers/tv',
] as const;

export async function syncReference(log: Log): Promise<void> {
  await logged<Record<string, number | string>>('reference', async (stats) => {
    for (const key of REFERENCE_PATHS) {
      const data = await tmdbFetch<unknown>(`/${key}`, { language: env().TMDB_LANGUAGE });
      await db()
        .insert(tmdbReference)
        .values({ key, data })
        .onConflictDoUpdate({ target: tmdbReference.key, set: { data, updatedAt: new Date() } });
      stats[key] = 1;
    }
    log(`справочники: ${REFERENCE_PATHS.length}`);
  }, {});
}

/** Немедленный перепарсинг одной записи (кнопка в админке). */
export async function resetItem(kind: TmdbKind, id: number) {
  const [row] = await db()
    .select({
      kind: tmdbItems.kind,
      id: tmdbItems.id,
      parentId: tmdbItems.parentId,
      seasonNumber: tmdbItems.seasonNumber,
      episodeNumber: tmdbItems.episodeNumber,
      popularity: tmdbItems.popularity,
    })
    .from(tmdbItems)
    .where(and(eq(tmdbItems.kind, kind), eq(tmdbItems.id, id)));
  return row;
}
