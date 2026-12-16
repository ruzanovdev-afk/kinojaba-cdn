import cors from '@fastify/cors';
import { and, arrayContains, desc, eq, ilike, inArray, isNotNull, ne, or, type SQL, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  CATALOG_KINDS,
  type CatalogKind,
  type CatalogSeasonSummary,
  cardFromRow,
  db,
  INDEXABLE_MIN_VOTES,
  readyTrailers,
  seasonFromData,
  slugify,
  titleFromRow,
  tmdbItems,
  tmdbReference,
} from '@kcdn/core';

/**
 * Публичный каталог для сайта: фильмы и сериалы TMDB в формате сайта.
 * Без авторизации, всё кэшируется на CDN.
 */

const CACHE_TITLE = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600';
const CACHE_LIST = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600';
const CACHE_SITEMAP = 'public, max-age=600, s-maxage=3600, stale-while-revalidate=86400';
export const SITEMAP_PAGE_SIZE = 20_000;

/** Колонки карточки — без тяжёлого data. */
const cardColumns = {
  kind: tmdbItems.kind,
  id: tmdbItems.id,
  title: tmdbItems.title,
  originalTitle: tmdbItems.originalTitle,
  year: tmdbItems.year,
  imagePath: tmdbItems.imagePath,
  backdropPath: tmdbItems.backdropPath,
  overview: tmdbItems.overview,
  voteAverage: tmdbItems.voteAverage,
  voteCount: tmdbItems.voteCount,
  popularity: tmdbItems.popularity,
  adult: tmdbItems.adult,
  genreIds: tmdbItems.genreIds,
};

/** Всё, что вообще можно показывать на сайте. */
const visible = and(eq(tmdbItems.state, 'ok'), sql`${tmdbItems.adult} IS NOT TRUE`, isNotNull(tmdbItems.title));

const indexable = sql`${tmdbItems.state} = 'ok' AND ${tmdbItems.imagePath} IS NOT NULL AND ${tmdbItems.overview} IS NOT NULL AND ${tmdbItems.voteCount} >= ${sql.raw(String(INDEXABLE_MIN_VOTES))} AND ${tmdbItems.adult} IS NOT TRUE`;

const SORTS = {
  popularity: [sql`${tmdbItems.popularity} DESC NULLS LAST`],
  rating: [sql`${tmdbItems.voteAverage} DESC NULLS LAST`, sql`${tmdbItems.voteCount} DESC NULLS LAST`],
  date: [sql`${tmdbItems.date} DESC NULLS LAST`],
} as const;

const listSchema = z.object({
  kind: z.enum([...CATALOG_KINDS, 'all']).default('movie'),
  genre: z.coerce.number().int().positive().optional(),
  year: z.coerce.number().int().min(1800).max(2200).optional(),
  director: z.coerce.number().int().positive().optional(),
  actor: z.coerce.number().int().positive().optional(),
  exclude: z.coerce.number().int().positive().optional(),
  sort: z.enum(Object.keys(SORTS) as [keyof typeof SORTS, ...(keyof typeof SORTS)[]]).default('popularity'),
  page: z.coerce.number().int().min(1).max(500).default(1),
  limit: z.coerce.number().int().min(1).max(60).default(24),
});

const titleParams = z.object({ id: z.coerce.number().int().positive() });
const seasonParams = z.object({ id: z.coerce.number().int().positive(), n: z.coerce.number().int().min(0).max(500) });

function badRequest(reply: FastifyReply, error: z.ZodError) {
  return reply.code(400).send({ error: 'Некорректный запрос', issues: error.issues });
}

/* ---------- справочник жанров ---------- */

interface Genre {
  id: number;
  name: string;
  slug: string;
  kinds: CatalogKind[];
}

let genresCache: { at: number; list: Genre[]; names: Map<number, string> } | undefined;

async function genres() {
  if (genresCache && Date.now() - genresCache.at < 3600_000) return genresCache;
  const rows = await db()
    .select()
    .from(tmdbReference)
    .where(inArray(tmdbReference.key, ['genre/movie/list', 'genre/tv/list']));
  const byId = new Map<number, Genre>();
  for (const row of rows) {
    const kind: CatalogKind = row.key.includes('/tv/') ? 'tv' : 'movie';
    const list = (row.data as { genres?: { id: number; name: string }[] }).genres ?? [];
    for (const g of list) {
      const name = g.name.charAt(0).toUpperCase() + g.name.slice(1);
      const cur = byId.get(g.id) ?? { id: g.id, name, slug: slugify(name, null, `genre-${g.id}`), kinds: [] };
      if (!cur.kinds.includes(kind)) cur.kinds.push(kind);
      byId.set(g.id, cur);
    }
  }
  const list = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  genresCache = { at: Date.now(), list, names: new Map(list.map((g) => [g.id, g.name])) };
  return genresCache;
}

/* ---------- маршруты ---------- */

export async function catalogRoutes(app: FastifyInstance): Promise<void> {
  await app.register(cors, { origin: '*', methods: ['GET', 'HEAD'] });

  app.get('/genres', async (_req, reply) => {
    reply.header('Cache-Control', CACHE_SITEMAP);
    return { genres: (await genres()).list };
  });

  app.get('/list', async (req, reply) => {
    const parsed = listSchema.safeParse(req.query);
    if (!parsed.success) return badRequest(reply, parsed.error);
    const q = parsed.data;
    const { names } = await genres();

    const kinds: CatalogKind[] = q.kind === 'all' ? [...CATALOG_KINDS] : [q.kind];
    const conds: (SQL | undefined)[] = [visible, inArray(tmdbItems.kind, kinds), isNotNull(tmdbItems.imagePath)];
    if (q.genre) conds.push(arrayContains(tmdbItems.genreIds, [q.genre]));
    if (q.year) conds.push(eq(tmdbItems.year, q.year));
    if (q.director) conds.push(arrayContains(tmdbItems.directorIds, [q.director]));
    if (q.actor) conds.push(arrayContains(tmdbItems.castIds, [q.actor]));
    if (q.exclude) conds.push(ne(tmdbItems.id, q.exclude));

    const rows = await db()
      .select(cardColumns)
      .from(tmdbItems)
      .where(and(...conds))
      .orderBy(...SORTS[q.sort], tmdbItems.id)
      .limit(q.limit + 1)
      .offset((q.page - 1) * q.limit);

    reply.header('Cache-Control', CACHE_LIST);
    return {
      items: rows
        .slice(0, q.limit)
        
        .map((r) => cardFromRow(r, names)),
      page: q.page,
      hasMore: rows.length > q.limit,
    };
  });

  app.get('/search', async (req, reply) => {
    const parsed = z
      .object({
        q: z.string().trim().min(2).max(100),
        kind: z.enum([...CATALOG_KINDS, 'all']).default('all'),
        limit: z.coerce.number().int().min(1).max(40).default(20),
      })
      .safeParse(req.query);
    if (!parsed.success) return badRequest(reply, parsed.error);
    const { q, kind, limit } = parsed.data;
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const kinds: CatalogKind[] = kind === 'all' ? [...CATALOG_KINDS] : [kind];
    const { names } = await genres();
    const rows = await db()
      .select(cardColumns)
      .from(tmdbItems)
      .where(and(visible, inArray(tmdbItems.kind, kinds), or(ilike(tmdbItems.title, like), ilike(tmdbItems.originalTitle, like))))
      .orderBy(sql`${tmdbItems.popularity} DESC NULLS LAST`)
      .limit(limit);
    reply.header('Cache-Control', CACHE_LIST);
    return { items: rows
        .map((r) => cardFromRow(r, names)) };
  });

  for (const kind of CATALOG_KINDS) {
    app.get(`/${kind}/:id`, async (req, reply) => {
      const p = titleParams.safeParse(req.params);
      if (!p.success) return badRequest(reply, p.error);
      const [row] = await db()
        .select({ ...cardColumns, data: tmdbItems.data, imdbId: tmdbItems.imdbId, status: tmdbItems.status, fetchedAt: tmdbItems.fetchedAt })
        .from(tmdbItems)
        .where(and(visible, eq(tmdbItems.kind, kind), eq(tmdbItems.id, p.data.id)));
      if (!row) return reply.code(404).send({ error: 'Нет в каталоге' });
      const { names } = await genres();
      reply.header('Cache-Control', CACHE_TITLE);
      // Собранные воркерами трейлеры (HLS); trailerYoutubeKey остаётся запасным вариантом, пока их нет.
      return { ...titleFromRow(row, names), trailers: await readyTrailers(kind, row.id) };
    });
  }

  app.get('/tv/:id/season/:n', async (req, reply) => {
    const p = seasonParams.safeParse(req.params);
    if (!p.success) return badRequest(reply, p.error);
    const { id, n } = p.data;

    const [tv] = await db()
      .select({ seasons: sql<unknown>`${tmdbItems.data}->'seasons'` })
      .from(tmdbItems)
      .where(and(visible, eq(tmdbItems.kind, 'tv'), eq(tmdbItems.id, id)));
    if (!tv) return reply.code(404).send({ error: 'Нет в каталоге' });
    const summaries = (Array.isArray(tv.seasons) ? tv.seasons : []) as Record<string, unknown>[];
    const summaryRaw = summaries.find((s) => s.season_number === n);

    const [season] = await db()
      .select({ id: tmdbItems.id, data: tmdbItems.data, state: tmdbItems.state })
      .from(tmdbItems)
      .where(and(eq(tmdbItems.kind, 'season'), eq(tmdbItems.parentId, id), eq(tmdbItems.seasonNumber, n)));
    if (!season && !summaryRaw) return reply.code(404).send({ error: 'Нет такого сезона' });

    const data = season?.state === 'ok' ? (season.data ?? null) : null;
    const summary: CatalogSeasonSummary | null = summaryRaw
      ? {
          number: n,
          name: typeof summaryRaw.name === 'string' ? summaryRaw.name : `Сезон ${n}`,
          episodeCount: typeof summaryRaw.episode_count === 'number' ? summaryRaw.episode_count : 0,
          airDate: typeof summaryRaw.air_date === 'string' ? summaryRaw.air_date : null,
          posterPath: typeof summaryRaw.poster_path === 'string' ? summaryRaw.poster_path : null,
        }
      : null;

    reply.header('Cache-Control', CACHE_TITLE);
    return seasonFromData(id, n, season?.id ?? null, data, summary);
  });

  app.get('/person/:id', async (req, reply) => {
    const p = titleParams.safeParse(req.params);
    if (!p.success) return badRequest(reply, p.error);
    const { id } = p.data;

    const [own] = await db()
      .select({ title: tmdbItems.title, imagePath: tmdbItems.imagePath, overview: tmdbItems.overview, state: tmdbItems.state })
      .from(tmdbItems)
      .where(and(eq(tmdbItems.kind, 'person'), eq(tmdbItems.id, id)));
    // Персоны краулер качает позже фильмов — имя и фото берём из титров самой известной работы.
    const [work] = await db()
      .select({ data: tmdbItems.data, director: sql<boolean>`${tmdbItems.directorIds} @> ARRAY[${id}]::int[]` })
      .from(tmdbItems)
      .where(
        and(
          visible,
          inArray(tmdbItems.kind, [...CATALOG_KINDS]),
          or(arrayContains(tmdbItems.directorIds, [id]), arrayContains(tmdbItems.castIds, [id])),
        ),
      )
      .orderBy(sql`${tmdbItems.popularity} DESC NULLS LAST`)
      .limit(1);
    if (!work && own?.state !== 'ok') return reply.code(404).send({ error: 'Нет в каталоге' });

    let name = own?.state === 'ok' ? own.title : null;
    let profilePath = own?.state === 'ok' ? own.imagePath : null;
    if (work && (!name || !profilePath)) {
      const d = work.data ?? {};
      const pools = [d.credits, d.aggregate_credits].flatMap((c) => {
        const o = (c ?? {}) as { cast?: unknown; crew?: unknown };
        return [o.cast, o.crew];
      });
      const people = [d.created_by, ...pools].flatMap((x) => (Array.isArray(x) ? x : [])) as Record<string, unknown>[];
      const found = people.find((x) => x.id === id);
      if (found) {
        name ??= typeof found.name === 'string' ? found.name : null;
        profilePath ??= typeof found.profile_path === 'string' ? found.profile_path : null;
      }
    }
    if (!name) return reply.code(404).send({ error: 'Нет в каталоге' });

    reply.header('Cache-Control', CACHE_TITLE);
    return {
      id,
      name,
      slug: slugify(name, null, 'person'),
      profilePath,
      biography: own?.state === 'ok' ? (own.overview ?? '') : '',
      role: work?.director ? 'director' : 'actor',
    };
  });

  /** Без page — сколько страниц; с page — id и слаги «содержательных» карточек. */
  app.get('/sitemap', async (req, reply) => {
    const parsed = z
      .object({ kind: z.enum(CATALOG_KINDS).optional(), page: z.coerce.number().int().min(1).optional() })
      .safeParse(req.query);
    if (!parsed.success) return badRequest(reply, parsed.error);
    const { kind, page } = parsed.data;
    reply.header('Cache-Control', CACHE_SITEMAP);

    if (!kind || !page) {
      const counts = await db().execute<{ kind: CatalogKind; n: number }>(
        sql`SELECT kind::text AS kind, count(*)::int AS n FROM ${tmdbItems} WHERE kind IN ('movie', 'tv') AND ${indexable} GROUP BY kind`,
      );
      const pages: Record<CatalogKind, number> = { movie: 0, tv: 0 };
      for (const k of CATALOG_KINDS) {
        const n = counts.find((c) => c.kind === k)?.n ?? 0;
        pages[k] = Math.ceil(n / SITEMAP_PAGE_SIZE);
      }
      return { pageSize: SITEMAP_PAGE_SIZE, pages };
    }

    const rows = await db()
      .select({ id: tmdbItems.id, title: tmdbItems.title, year: tmdbItems.year, fetchedAt: tmdbItems.fetchedAt })
      .from(tmdbItems)
      .where(and(eq(tmdbItems.kind, kind), indexable))
      .orderBy(tmdbItems.id)
      .limit(SITEMAP_PAGE_SIZE)
      .offset((page - 1) * SITEMAP_PAGE_SIZE);
    const seen = new Set<number>();
    const items = rows
      .filter((r) => !seen.has(r.id) && seen.add(r.id))
      .map((r) => ({
        id: r.id,
        slug: slugify(r.title ?? '', r.year, kind === 'tv' ? 'serial' : 'film'),
        updatedAt: r.fetchedAt?.toISOString() ?? null,
      }));
    return { kind, page, items };
  });
}
