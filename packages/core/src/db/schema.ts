import { sql } from 'drizzle-orm';
import {
  bigint,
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
import { SOURCE_TYPES, VIDEO_KINDS, VIDEO_STATUSES } from '../status.ts';
import { TMDB_KINDS, TMDB_STATES } from '../tmdb.ts';

export const videoStatus = pgEnum('video_status', VIDEO_STATUSES);
export const tmdbKind = pgEnum('tmdb_kind', TMDB_KINDS);
export const tmdbState = pgEnum('tmdb_state', TMDB_STATES);
export const sourceType = pgEnum('source_type', SOURCE_TYPES);
export const videoKind = pgEnum('video_kind', VIDEO_KINDS);

export interface RenditionInfo {
  name: string;
  width: number;
  height: number;
  videoBitrate: number;
  playlist: string;
}

export const videos = pgTable(
  'videos',
  {
    id: text('id').primaryKey(),
    kind: videoKind('kind').notNull().default('main'),
    title: text('title').notNull().default(''),
    sourceType: sourceType('source_type').notNull(),
    sourceUrl: text('source_url'),
    status: videoStatus('status').notNull(),
    progress: integer('progress').notNull().default(0),
    error: text('error'),

    durationSec: real('duration_sec'),
    width: integer('width'),
    height: integer('height'),
    fps: real('fps'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),

    originalKey: text('original_key'),
    uploadId: text('upload_id'),
    hlsPrefix: text('hls_prefix'),
    posterKey: text('poster_key'),
    renditions: jsonb('renditions').$type<RenditionInfo[]>(),

    // Привязка к каталогу TMDB: фильм, сериал, сезон или эпизод.
    tmdbKind: tmdbKind('tmdb_kind'),
    tmdbId: integer('tmdb_id'),
    // Трейлеры: язык (ISO 639-1) и ключ ролика на YouTube из TMDB.
    language: text('language'),
    externalKey: text('external_key'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    readyAt: timestamp('ready_at', { withTimezone: true }),
  },
  (t) => [
    index('videos_status_idx').on(t.status),
    index('videos_created_at_idx').on(t.createdAt),
    index('videos_tmdb_idx').on(t.tmdbKind, t.tmdbId),
    index('videos_kind_status_idx').on(t.kind, t.status),
    // Один трейлер на запись и язык: защита от дублей при параллельных планировщиках.
    uniqueIndex('videos_trailer_uniq')
      .on(t.tmdbKind, t.tmdbId, t.language)
      .where(sql`${t.kind} = 'trailer'`),
  ],
);

export type Video = typeof videos.$inferSelect;
export type NewVideo = typeof videos.$inferInsert;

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
    // Планировщик трейлеров уже смотрел эту запись; повторно — только если data обновилась позже.
    trailersCheckedAt: timestamp('trailers_checked_at', { withTimezone: true }),
    // Сериал ниже порога рейтинга: сезоны и эпизоды не ставились в очередь краулера.
    childrenSkipped: boolean('children_skipped').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.kind, t.id] }),
    // Очередь: сначала популярное любого вида (сезоны хита раньше безвестных фильмов).
    index('tmdb_items_queue_idx')
      .on(t.popularity.desc().nullsLast(), t.priority)
      .where(sql`${t.state} = 'pending'`),
    index('tmdb_items_list_idx').on(t.kind, t.popularity.desc().nullsLast()),
    index('tmdb_items_parent_idx').on(t.parentId, t.seasonNumber, t.episodeNumber),
    index('tmdb_items_state_idx').on(t.kind, t.state),
    // Кандидаты для трейлеров: фильмы и сериалы по популярности.
    index('tmdb_items_trailers_idx')
      .on(t.popularity.desc().nullsLast())
      .where(sql`${t.kind} IN ('movie', 'tv') AND ${t.state} = 'ok'`),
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
