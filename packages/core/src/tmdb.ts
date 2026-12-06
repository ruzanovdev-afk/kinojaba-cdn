/** Общие определения каталога TMDB: виды сущностей, порядок обхода, состав запросов. */

export const TMDB_KINDS = [
  'movie',
  'tv',
  'season',
  'episode',
  'person',
  'collection',
  'company',
  'network',
  'keyword',
] as const;
export type TmdbKind = (typeof TMDB_KINDS)[number];

export const TMDB_STATES = ['pending', 'ok', 'not_found', 'error'] as const;
export type TmdbState = (typeof TMDB_STATES)[number];

/** Порядок обхода — по популярности; при равной популярности (или без неё) меньший priority раньше. */
export const TMDB_PRIORITY: Record<TmdbKind, number> = {
  movie: 0,
  tv: 1,
  collection: 2,
  season: 3,
  person: 4,
  company: 5,
  network: 5,
  episode: 6,
  keyword: 9,
};

/** Виды, к которым можно привязать наше видео. */
export const VIDEO_LINK_KINDS = ['movie', 'tv', 'season', 'episode'] as const satisfies readonly TmdbKind[];
export type VideoLinkKind = (typeof VIDEO_LINK_KINDS)[number];

/** Всё, что TMDB умеет добавить к ответу через append_to_response (лимит — 20 пунктов). */
export const TMDB_APPEND: Partial<Record<TmdbKind, readonly string[]>> = {
  movie: [
    'alternative_titles',
    'credits',
    'external_ids',
    'images',
    'keywords',
    'lists',
    'recommendations',
    'release_dates',
    'reviews',
    'similar',
    'translations',
    'videos',
    'watch/providers',
  ],
  tv: [
    'aggregate_credits',
    'alternative_titles',
    'content_ratings',
    'credits',
    'episode_groups',
    'external_ids',
    'images',
    'keywords',
    'recommendations',
    'reviews',
    'screened_theatrically',
    'similar',
    'translations',
    'videos',
    'watch/providers',
  ],
  season: ['aggregate_credits', 'credits', 'external_ids', 'images', 'translations', 'videos', 'watch/providers'],
  episode: ['credits', 'external_ids', 'images', 'translations', 'videos'],
  person: ['combined_credits', 'external_ids', 'images', 'translations'],
  collection: ['images', 'translations'],
  company: ['alternative_names', 'images'],
  network: ['alternative_names', 'images'],
};

/** Ежедневные выгрузки ID: тип файла TMDB → вид сущности. */
export const TMDB_EXPORTS: { file: string; kind: TmdbKind }[] = [
  { file: 'movie_ids', kind: 'movie' },
  { file: 'tv_series_ids', kind: 'tv' },
  { file: 'collection_ids', kind: 'collection' },
  { file: 'person_ids', kind: 'person' },
  { file: 'production_company_ids', kind: 'company' },
  { file: 'tv_network_ids', kind: 'network' },
  { file: 'keyword_ids', kind: 'keyword' },
];

export const TMDB_IMAGE_SIZES = {
  poster: 'w342',
  posterSmall: 'w92',
  backdrop: 'w1280',
  profile: 'w185',
  logo: 'w300',
  still: 'w300',
  original: 'original',
} as const;

export function tmdbImageUrl(base: string, path: string | null | undefined, size: string): string | null {
  return path ? `${base.replace(/\/+$/, '')}/${size}${path}` : null;
}
