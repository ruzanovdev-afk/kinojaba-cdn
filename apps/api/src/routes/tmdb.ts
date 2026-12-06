import { and, asc, desc, eq, ilike, type SQL, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  db,
  enqueueTmdb,
  env,
  sharedRedis,
  TMDB_KINDS,
  TMDB_PAUSED_KEY,
  TMDB_PRIORITY,
  TMDB_RATE_KEY,
  TMDB_STATES,
  type TmdbKind,
  tmdbItems,
  tmdbQueue,
  tmdbReference,
  tmdbSyncRuns,
  videos,
} from '@kcdn/core';
import { adminVideo } from '../serialize.ts';

/** Лёгкие колонки для списков — без тяжёлого data. */
const listColumns = {
  kind: tmdbItems.kind,
  id: tmdbItems.id,
  parentId: tmdbItems.parentId,
  seasonNumber: tmdbItems.seasonNumber,
  episodeNumber: tmdbItems.episodeNumber,
  title: tmdbItems.title,
  originalTitle: tmdbItems.originalTitle,
  date: tmdbItems.date,
  year: tmdbItems.year,
  popularity: tmdbItems.popularity,
  voteAverage: tmdbItems.voteAverage,
  voteCount: tmdbItems.voteCount,
  imagePath: tmdbItems.imagePath,
  adult: tmdbItems.adult,
  status: tmdbItems.status,
  state: tmdbItems.state,
  error: tmdbItems.error,
  fetchedAt: tmdbItems.fetchedAt,
};

const SORTS = {
  popularity: [sql`${tmdbItems.popularity} DESC NULLS LAST`],
  rating: [sql`${tmdbItems.voteAverage} DESC NULLS LAST`, sql`${tmdbItems.voteCount} DESC NULLS LAST`],
  votes: [sql`${tmdbItems.voteCount} DESC NULLS LAST`],
  date: [sql`${tmdbItems.date} DESC NULLS LAST`],
  updated: [sql`${tmdbItems.fetchedAt} DESC NULLS LAST`],
  title: [asc(tmdbItems.title)],
  number: [asc(tmdbItems.seasonNumber), asc(tmdbItems.episodeNumber)],
} as const;

const listSchema = z.object({
  kind: z.enum(TMDB_KINDS).default('movie'),
  q: z.string().trim().max(200).optional(),
  state: z.enum(TMDB_STATES).optional(),
  year: z.coerce.number().int().min(1800).max(2200).optional(),
  parentId: z.coerce.number().int().optional(),
  seasonNumber: z.coerce.number().int().optional(),
  sort: z.enum(Object.keys(SORTS) as [keyof typeof SORTS, ...(keyof typeof SORTS)[]]).default('popularity'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

const params = z.object({ kind: z.enum(TMDB_KINDS), id: z.coerce.number().int().positive() });

/** Точный счётчик до 100 000, дальше «100 000+»: count(*) по миллионам строк дорог. */
const COUNT_CAP = 100_000;

function badRequest(reply: FastifyReply, error: z.ZodError) {
  return reply.code(400).send({ error: 'Некорректный запрос', issues: error.issues });
}

/** Вид, для которого запись можно завести вручную по TMDB ID (у сезона/эпизода нужен сериал). */
const STANDALONE: TmdbKind[] = ['movie', 'tv', 'person', 'collection', 'company', 'network'];

let statusCache: { at: number; counts: unknown } | undefined;

export async function tmdbRoutes(app: FastifyInstance): Promise<void> {
  app.get('/config', async () => ({
    imageBase: env().TMDB_IMAGE_BASE,
    tokenConfigured: Boolean(env().TMDB_TOKEN),
    kinds: TMDB_KINDS,
  }));

  app.get('/items', async (req, reply) => {
    const parsed = listSchema.safeParse(req.query);
    if (!parsed.success) return badRequest(reply, parsed.error);
    const { kind, q, state, year, parentId, seasonNumber, sort, limit, offset } = parsed.data;

    const conds: (SQL | undefined)[] = [eq(tmdbItems.kind, kind)];
    if (state) conds.push(eq(tmdbItems.state, state));
    if (year) conds.push(eq(tmdbItems.year, year));
    if (parentId !== undefined) conds.push(eq(tmdbItems.parentId, parentId));
    if (seasonNumber !== undefined) conds.push(eq(tmdbItems.seasonNumber, seasonNumber));
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const byId = /^\d{1,9}$/.test(q) ? eq(tmdbItems.id, Number(q)) : undefined;
      const byImdb = /^tt\d+$/i.test(q) ? eq(tmdbItems.imdbId, q.toLowerCase()) : undefined;
      conds.push(or(ilike(tmdbItems.title, like), ilike(tmdbItems.originalTitle, like), byId, byImdb));
    }
    const where = and(...conds);

    const [items, counted] = await Promise.all([
      db()
        .select(listColumns)
        .from(tmdbItems)
        .where(where)
        .orderBy(...SORTS[sort], asc(tmdbItems.id))
        .limit(limit)
        .offset(offset),
      db().execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM (SELECT 1 FROM ${tmdbItems} WHERE ${where} LIMIT ${COUNT_CAP + 1}) s`,
      ),
    ]);
    const n = counted[0]?.n ?? 0;
    return { items, total: Math.min(n, COUNT_CAP), totalCapped: n > COUNT_CAP, limit, offset };
  });

  app.get('/items/:kind/:id', async (req, reply) => {
    const p = params.safeParse(req.params);
    if (!p.success) return badRequest(reply, p.error);
    const { kind, id } = p.data;
    const [item] = await db()
      .select()
      .from(tmdbItems)
      .where(and(eq(tmdbItems.kind, kind), eq(tmdbItems.id, id)));
    if (!item) return reply.code(404).send({ error: 'Записи нет в каталоге', canCreate: STANDALONE.includes(kind) });

    const light = (conds: SQL | undefined, order: SQL[]) =>
      db().select(listColumns).from(tmdbItems).where(conds).orderBy(...order);

    const [children, parent, season, linked] = await Promise.all([
      kind === 'tv'
        ? light(and(eq(tmdbItems.kind, 'season'), eq(tmdbItems.parentId, id)), [...SORTS.number])
        : kind === 'season'
          ? light(
              and(
                eq(tmdbItems.kind, 'episode'),
                eq(tmdbItems.parentId, item.parentId ?? -1),
                eq(tmdbItems.seasonNumber, item.seasonNumber ?? -1),
              ),
              [...SORTS.number],
            )
          : Promise.resolve([]),
      item.parentId != null
        ? light(and(eq(tmdbItems.kind, 'tv'), eq(tmdbItems.id, item.parentId)), []).then((r) => r[0] ?? null)
        : Promise.resolve(null),
      kind === 'episode'
        ? light(
            and(
              eq(tmdbItems.kind, 'season'),
              eq(tmdbItems.parentId, item.parentId ?? -1),
              eq(tmdbItems.seasonNumber, item.seasonNumber ?? -1),
            ),
            [],
          ).then((r) => r[0] ?? null)
        : Promise.resolve(null),
      db()
        .select()
        .from(videos)
        .where(and(eq(videos.tmdbKind, kind), eq(videos.tmdbId, id)))
        .orderBy(desc(videos.createdAt)),
    ]);

    return { item, children, parent, season, videos: linked.map(adminVideo), imageBase: env().TMDB_IMAGE_BASE };
  });

  /** Перепарсить сейчас; для фильма/сериала/персоны и т. п. можно завести запись по TMDB ID. */
  app.post('/items/:kind/:id/refresh', async (req, reply) => {
    const p = params.safeParse(req.params);
    if (!p.success) return badRequest(reply, p.error);
    const { kind, id } = p.data;
    const [exists] = await db()
      .select({ id: tmdbItems.id })
      .from(tmdbItems)
      .where(and(eq(tmdbItems.kind, kind), eq(tmdbItems.id, id)));
    if (!exists) {
      if (!STANDALONE.includes(kind)) return reply.code(404).send({ error: 'Сезон/эпизод появится после парсинга сериала' });
      await db().insert(tmdbItems).values({ kind, id, priority: TMDB_PRIORITY[kind] }).onConflictDoNothing();
    }
    await db()
      .update(tmdbItems)
      .set({ state: 'pending', attempts: 0, error: null })
      .where(and(eq(tmdbItems.kind, kind), eq(tmdbItems.id, id)));
    await enqueueTmdb({ type: 'refresh-item', kind, id });
    return { ok: true };
  });

  app.get('/status', async () => {
    // Группировка по миллионам строк занимает секунды — кэшируем на 30 с.
    if (!statusCache || Date.now() - statusCache.at > 30_000) {
      const counts = await db()
        .select({ kind: tmdbItems.kind, state: tmdbItems.state, n: sql<number>`count(*)::int` })
        .from(tmdbItems)
        .groupBy(tmdbItems.kind, tmdbItems.state);
      statusCache = { at: Date.now(), counts };
    }

    const redis = sharedRedis();
    const minute = Math.floor(Date.now() / 60_000);
    const keys = Array.from({ length: 10 }, (_, i) => `${TMDB_RATE_KEY}:${minute - 1 - i}`);
    const done = (await redis.mget(...keys)).map((v) => Number(v ?? 0));
    const perMinute = done[0] ?? 0;
    const perMinuteAvg10 = done.reduce((a, b) => a + b, 0) / 10;

    const [size] = await db().execute<{ total: string; table: string }>(
      sql`SELECT pg_size_pretty(pg_total_relation_size('tmdb_items')) AS total, pg_size_pretty(pg_relation_size('tmdb_items')) AS table`,
    );
    const runs = await db().select().from(tmdbSyncRuns).orderBy(desc(tmdbSyncRuns.startedAt)).limit(20);
    const q = tmdbQueue();
    const [jobCounts, active, schedulers] = await Promise.all([
      q.getJobCounts('active', 'waiting', 'delayed', 'failed'),
      q.getActive(),
      q.getJobSchedulers(),
    ]);

    return {
      counts: statusCache.counts,
      countsAt: new Date(statusCache.at).toISOString(),
      rate: { perMinute, perMinuteAvg10 },
      size,
      paused: Boolean(await redis.get(TMDB_PAUSED_KEY)),
      tokenConfigured: Boolean(env().TMDB_TOKEN),
      rps: env().TMDB_RPS,
      runs,
      queue: {
        counts: jobCounts,
        active: active.map((j) => ({ id: j.id, name: j.name, progress: j.progress, startedAt: j.processedOn })),
        schedulers: schedulers.map((s) => ({ key: s.key, name: s.name, pattern: s.pattern, next: s.next })),
      },
    };
  });

  app.post<{ Params: { type: string } }>('/sync/:type', async (req, reply) => {
    const type = z.enum(['exports', 'changes', 'reference']).safeParse(req.params.type);
    if (!type.success) return badRequest(reply, type.error);
    await enqueueTmdb({ type: type.data });
    return { ok: true };
  });

  app.post('/crawler/pause', async () => {
    await sharedRedis().set(TMDB_PAUSED_KEY, '1');
    return { paused: true };
  });
  app.post('/crawler/resume', async () => {
    await sharedRedis().del(TMDB_PAUSED_KEY);
    return { paused: false };
  });

  app.get<{ Querystring: { key?: string } }>('/reference', async (req, reply) => {
    if (!req.query.key) {
      return { keys: await db().select({ key: tmdbReference.key, updatedAt: tmdbReference.updatedAt }).from(tmdbReference) };
    }
    const [row] = await db().select().from(tmdbReference).where(eq(tmdbReference.key, req.query.key));
    if (!row) return reply.code(404).send({ error: 'Справочник не загружен' });
    return row;
  });
}
