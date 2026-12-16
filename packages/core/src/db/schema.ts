import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  serial,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { TMDB_KINDS, TMDB_STATES } from '../tmdb.ts';
import { TRAILER_STATUSES } from '../trailers.ts';

export const tmdbKind = pgEnum('tmdb_kind', TMDB_KINDS);
export const tmdbState = pgEnum('tmdb_state', TMDB_STATES);

/**
 * Каталог TMDB: одна строка на сущность. В data — полный ответ со всеми append_to_response,
 * в колонках — то, что нужно для списков, поиска и сортировки.
 * Строка со state='pending' — это и есть задача для краулера.
 */
export const tmdbItems = pgTable(
  'tmdb_items',
  {
    kind: tmdbKind('kind').notNull(),
    id: integer('id').notNull(),

    // Сезоны и эпизоды: id сериала и номера.
    parentId: integer('parent_id'),
    seasonNumber: integer('season_number'),
    episodeNumber: integer('episode_number'),

    title: text('title'),
    originalTitle: text('original_title'),
    overview: text('overview'),
    date: date('date'),
    year: smallint('year'),
    popularity: real('popularity'),
    voteAverage: real('vote_average'),
    voteCount: integer('vote_count'),
    imagePath: text('image_path'),
    backdropPath: text('backdrop_path'),
    adult: boolean('adult'),
    imdbId: text('imdb_id'),
    status: text('status'),

    // Для подборок публичного каталога: жанры, режиссёры (у сериала — создатели), главные актёры.
    genreIds: smallint('genre_ids').array(),
    directorIds: integer('director_ids').array(),
    castIds: integer('cast_ids').array(),

    data: jsonb('data').$type<Record<string, unknown>>(),

    state: tmdbState('state').notNull().default('pending'),
    priority: smallint('priority').notNull(),
    attempts: smallint('attempts').notNull().default(0),
    error: text('error'),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    sourceHash: text('source_hash'),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }),
    exportSeenAt: date('export_seen_at'),
    // Сериал ниже порога рейтинга: сезоны и эпизоды не ставились в очередь краулера.
    childrenSkipped: boolean('children_skipped').notNull().default(false),
    // Когда планировщик трейлеров последний раз смотрел запись; null или раньше fetched_at — смотреть заново.
    trailersCheckedAt: timestamp('trailers_checked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.kind, t.id] }),
    // Кандидаты планировщика трейлеров: фильмы и сериалы по популярности.
    index('tmdb_items_trailers_idx')
      .on(t.popularity.desc().nullsLast())
      .where(sql`${t.kind} IN ('movie', 'tv') AND ${t.state} = 'ok'`),
    // Очередь: сначала популярное любого вида (сезоны хита раньше безвестных фильмов).
    index('tmdb_items_queue_idx')
      .on(t.popularity.desc().nullsLast(), t.priority)
      .where(sql`${t.state} = 'pending'`),
    index('tmdb_items_list_idx').on(t.kind, t.popularity.desc().nullsLast()),
    index('tmdb_items_parent_idx').on(t.parentId, t.seasonNumber, t.episodeNumber),
    index('tmdb_items_state_idx').on(t.kind, t.state),
    index('tmdb_items_imdb_idx').on(t.imdbId).where(sql`${t.imdbId} IS NOT NULL`),
    index('tmdb_items_title_trgm_idx').using('gin', sql`${t.title} gin_trgm_ops`),
    index('tmdb_items_original_title_trgm_idx').using('gin', sql`${t.originalTitle} gin_trgm_ops`),
    index('tmdb_items_genre_ids_idx').using('gin', t.genreIds),
    index('tmdb_items_director_ids_idx').using('gin', t.directorIds),
    index('tmdb_items_cast_ids_idx').using('gin', t.castIds),
    index('tmdb_items_year_idx').on(t.kind, t.year, t.popularity.desc().nullsLast()),
    // Публичный каталог отдаёт в sitemap только «содержательные» карточки — их считает этот индекс.
    index('tmdb_items_indexable_idx')
      .on(t.kind, t.id)
      .where(
        sql`${t.state} = 'ok' AND ${t.imagePath} IS NOT NULL AND ${t.overview} IS NOT NULL AND ${t.voteCount} >= 20 AND ${t.adult} IS NOT TRUE`,
      ),
  ],
);

export type TmdbItem = typeof tmdbItems.$inferSelect;
export type NewTmdbItem = typeof tmdbItems.$inferInsert;

export const trailerStatus = pgEnum('trailer_status', TRAILER_STATUSES);

/**
 * Трейлер записи каталога на одном языке: ролик YouTube, который скачивают воркеры (оркестратор).
 * Результат лежит в хранилище по детерминированному префиксу (см. trailers.ts), в строке только состояние.
 */
export const trailers = pgTable(
  'trailers',
  {
    id: serial('id').primaryKey(),
    tmdbKind: tmdbKind('tmdb_kind').notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    language: text('language').notNull(),
    // Ключ ролика на YouTube из ответа TMDB.
    youtubeKey: text('youtube_key').notNull(),
    status: trailerStatus('status').notNull().default('queued'),
    // Задача оркестратора; null, пока не поставлена или после потери (оркестратор перезапускали).
    taskId: text('task_id'),
    // Сколько раз задачу ставили (перепостановка после потери, повтор после ошибки).
    attempts: smallint('attempts').notNull().default(0),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    readyAt: timestamp('ready_at', { withTimezone: true }),
  },
  (t) => [
    // Один трейлер на запись и язык: защита от дублей при параллельных планировщиках.
    uniqueIndex('trailers_item_lang_uniq').on(t.tmdbKind, t.tmdbId, t.language),
    index('trailers_status_idx').on(t.status),
  ],
);

export type Trailer = typeof trailers.$inferSelect;
export type NewTrailer = typeof trailers.$inferInsert;

/** Справочники TMDB: жанры, страны, языки, рейтинги, провайдеры, конфигурация. */
export const tmdbReference = pgTable('tmdb_reference', {
  key: text('key').primaryKey(),
  data: jsonb('data').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Настройки, которые меняются из админки без перезапуска (ключ → JSON-значение). */
export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Журнал синхронизаций для дашборда. */
export const tmdbSyncRuns = pgTable(
  'tmdb_sync_runs',
  {
    id: serial('id').primaryKey(),
    type: text('type').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    stats: jsonb('stats').$type<Record<string, number | string>>(),
    error: text('error'),
  },
  (t) => [index('tmdb_sync_runs_started_idx').on(t.startedAt)],
);
