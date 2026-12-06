/**
 * Публичный каталог: перевод полного ответа TMDB (tmdb_items.data) в формат сайта.
 * Здесь только чистые функции — запросы к БД и ссылки на видео собирает API.
 */
import type { TmdbKind } from './tmdb.ts';

/** Виды, у которых на сайте есть своя страница. */
export const CATALOG_KINDS = ['movie', 'tv'] as const satisfies readonly TmdbKind[];
export type CatalogKind = (typeof CATALOG_KINDS)[number];

/** Регион для возрастного рейтинга и «где посмотреть». */
export const CATALOG_REGION = 'RU';

/** Сколько голосов TMDB нужно, чтобы карточка без нашего видео попала в поиск. */
export const INDEXABLE_MIN_VOTES = 20;

export interface CatalogVideo {
  id: string;
  hlsUrl: string;
  posterUrl: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
}

export interface CatalogPerson {
  id: number;
  name: string;
  profilePath: string | null;
  /** Роль актёра; у режиссёра/создателя — null. */
  character: string | null;
}

export type ProviderType = 'subscription' | 'rent' | 'buy' | 'free';

export interface CatalogProvider {
  id: number;
  name: string;
  logoPath: string;
  type: ProviderType;
}

/** Короткая карточка для списков: строится из колонок, без тяжёлого data. */
export interface CatalogCard {
  kind: CatalogKind;
  id: number;
  slug: string;
  title: string;
  originalTitle: string;
  year: number | null;
  posterPath: string | null;
  backdropPath: string | null;
  voteAverage: number;
  voteCount: number;
  popularity: number;
  genres: string[];
  hasVideo: boolean;
  /** Стоит ли пускать страницу в поиск: есть постер, описание и голоса (или наше видео). */
  indexable: boolean;
}

export interface CatalogSeasonSummary {
  number: number;
  name: string;
  episodeCount: number;
  airDate: string | null;
  posterPath: string | null;
}

export interface CatalogTitle extends CatalogCard {
  overview: string;
  overviewLang: 'ru' | 'en';
  /** Фильм — длительность, сериал — типичная длина серии, минуты. */
  runtime: number | null;
  ageRating: string | null;
  directors: CatalogPerson[];
  cast: CatalogPerson[];
  trailerYoutubeKey: string | null;
  imdbId: string | null;
  providers: CatalogProvider[];
  /** Наше видео к самой записи (фильм целиком или сериал целиком). */
  video: CatalogVideo | null;
  /** Только у сериалов. */
  seasons: CatalogSeasonSummary[] | null;
  status: string | null;
  updatedAt: string;
}

export interface CatalogEpisode {
  id: number;
  number: number;
  name: string;
  overview: string;
  stillPath: string | null;
  airDate: string | null;
  runtime: number | null;
  voteAverage: number;
  video: CatalogVideo | null;
}

export interface CatalogSeason {
  tvId: number;
  id: number | null;
  number: number;
  name: string;
  overview: string;
  posterPath: string | null;
  airDate: string | null;
  /** Видео ко всему сезону. */
  video: CatalogVideo | null;
  episodes: CatalogEpisode[];
  /** false — сезон ещё не скачан краулером, эпизодов пока нет. */
  complete: boolean;
}

/* ---------- разбор jsonb ---------- */

type Json = Record<string, unknown>;

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x): x is Json => !!x && typeof x === 'object') : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/* ---------- слаг ---------- */

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  // латиница, которую не разбирает NFKD
  ı: 'i', ß: 'ss', ø: 'o', æ: 'ae', œ: 'oe', ł: 'l', đ: 'd', ð: 'd', þ: 'th',
};

/** Тот же алгоритм, что был на сайте: старые адреса страниц совпадают с новыми до «-<id>». */
export function slugify(title: string, year: number | null = null, fallback = 'film'): string {
  const base = title
    .toLowerCase()
    .split('')
    .map((c) => TRANSLIT[c] ?? c)
    .join('')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return [base || fallback, year].filter(Boolean).join('-');
}

/* ---------- колонки для подборок (их пишет воркер) ---------- */

export interface PeopleColumns {
  genreIds: number[] | null;
  directorIds: number[] | null;
  castIds: number[] | null;
}

const CAST_IN_COLUMN = 10;

/** Жанры, режиссёры (у сериала — создатели) и главные актёры — для фильтров /v1/catalog/list. */
export function peopleColumns(kind: TmdbKind, d: Json): PeopleColumns {
  if (kind !== 'movie' && kind !== 'tv') return { genreIds: null, directorIds: null, castIds: null };
  const ids = (list: Json[]) => {
    const out = [...new Set(list.map((x) => num(x.id)).filter((x): x is number => x != null))];
    return out.length ? out : null;
  };
  const credits = obj(d.credits);
  const directors =
    kind === 'movie' ? arr(credits.crew).filter((c) => c.job === 'Director') : arr(d.created_by);
  const castSource = kind === 'tv' && arr(obj(d.aggregate_credits).cast).length ? obj(d.aggregate_credits).cast : credits.cast;
  const cast = arr(castSource).filter((c) => (num(c.order) ?? 0) < CAST_IN_COLUMN);
  return { genreIds: ids(arr(d.genres)), directorIds: ids(directors), castIds: ids(cast) };
}

/* ---------- карточка из колонок ---------- */

export interface CardRow {
  kind: TmdbKind;
  id: number;
  title: string | null;
  originalTitle: string | null;
  year: number | null;
  imagePath: string | null;
  backdropPath: string | null;
  overview: string | null;
  voteAverage: number | null;
  voteCount: number | null;
  popularity: number | null;
  adult: boolean | null;
  genreIds: number[] | null;
}

export function isIndexable(r: Pick<CardRow, 'imagePath' | 'overview' | 'voteCount' | 'adult'>, hasVideo: boolean): boolean {
  return Boolean(r.imagePath && r.overview && !r.adult && (hasVideo || (r.voteCount ?? 0) >= INDEXABLE_MIN_VOTES));
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function cardFromRow(r: CardRow, genreNames: Map<number, string>, hasVideo: boolean): CatalogCard {
  const kind = r.kind as CatalogKind;
  const title = r.title || r.originalTitle || '';
  return {
    kind,
    id: r.id,
    slug: slugify(title, r.year, kind === 'tv' ? 'serial' : 'film'),
    title,
    originalTitle: r.originalTitle || title,
    year: r.year,
    posterPath: r.imagePath,
    backdropPath: r.backdropPath,
    voteAverage: Math.round((r.voteAverage ?? 0) * 10) / 10,
    voteCount: r.voteCount ?? 0,
    popularity: r.popularity ?? 0,
    genres: (r.genreIds ?? []).map((g) => genreNames.get(g)).filter((g): g is string => !!g).map(capitalize),
    hasVideo,
    indexable: isIndexable(r, hasVideo),
  };
}

/* ---------- полная карточка из data ---------- */

function trailerKey(d: Json): string | null {
  const list = arr(obj(d.videos).results).filter((v) => v.site === 'YouTube' && v.type === 'Trailer');
  // Русский официальный → любой русский → английский официальный → любой.
  const score = (v: Json) => (v.iso_639_1 === 'ru' ? 2 : 0) + (v.official ? 1 : 0);
  return str(list.sort((a, b) => score(b) - score(a))[0]?.key);
}

function ageRating(kind: CatalogKind, d: Json, region: string): string | null {
  if (kind === 'tv') {
    return str(arr(obj(d.content_ratings).results).find((r) => r.iso_3166_1 === region)?.rating);
  }
  const ru = arr(obj(d.release_dates).results).find((r) => r.iso_3166_1 === region);
  return arr(ru?.release_dates).map((r) => str(r.certification)).find((c) => c) ?? null;
}

function providers(d: Json, region: string): CatalogProvider[] {
  const ru = obj(obj(obj(d['watch/providers']).results)[region]);
  const map: [string, ProviderType][] = [
    ['free', 'free'],
    ['ads', 'free'],
    ['flatrate', 'subscription'],
    ['rent', 'rent'],
    ['buy', 'buy'],
  ];
  const out: CatalogProvider[] = [];
  for (const [key, type] of map) {
    for (const p of arr(ru[key])) {
      const id = num(p.provider_id);
      const name = str(p.provider_name);
      if (id == null || !name || out.some((o) => o.id === id && o.type === type)) continue;
      out.push({ id, name, logoPath: str(p.logo_path) ?? '', type });
    }
  }
  return out;
}

/** Описание: русское из ответа, иначе английское из translations. */
function overview(d: Json): { text: string; lang: 'ru' | 'en' } {
  const ru = str(d.overview);
  if (ru) return { text: ru, lang: 'ru' };
  const en = arr(obj(d.translations).translations).find((t) => t.iso_639_1 === 'en');
  return { text: str(obj(en?.data).overview) ?? '', lang: 'en' };
}

function person(p: Json, character: string | null): CatalogPerson | null {
  const id = num(p.id);
  const name = str(p.name);
  return id != null && name ? { id, name, profilePath: str(p.profile_path), character } : null;
}

const CAST_ON_PAGE = 12;

function people(kind: CatalogKind, d: Json): { directors: CatalogPerson[]; cast: CatalogPerson[] } {
  const credits = obj(d.credits);
  const directorsRaw = kind === 'movie' ? arr(credits.crew).filter((c) => c.job === 'Director') : arr(d.created_by);
  const directors = directorsRaw.map((p) => person(p, null)).filter((p): p is CatalogPerson => !!p);
  const agg = arr(obj(d.aggregate_credits).cast);
  const castRaw = kind === 'tv' && agg.length ? agg : arr(credits.cast);
  const cast = castRaw
    .slice()
    .sort((a, b) => (num(a.order) ?? 999) - (num(b.order) ?? 999))
    .slice(0, CAST_ON_PAGE)
    .map((p) => person(p, str(p.character) ?? str(arr(p.roles)[0]?.character)))
    .filter((p): p is CatalogPerson => !!p);
  return { directors: dedupe(directors), cast: dedupe(cast) };
}

function dedupe(list: CatalogPerson[]): CatalogPerson[] {
  const seen = new Set<number>();
  return list.filter((p) => !seen.has(p.id) && seen.add(p.id));
}

export interface TitleRow extends CardRow {
  data: Json | null;
  imdbId: string | null;
  status: string | null;
  fetchedAt: Date | null;
}

export function titleFromRow(
  r: TitleRow,
  genreNames: Map<number, string>,
  hasVideo: boolean,
  video: CatalogVideo | null,
  region = CATALOG_REGION,
): CatalogTitle {
  const card = cardFromRow(r, genreNames, hasVideo);
  const d = r.data ?? {};
  const text = overview(d);
  const runtime =
    card.kind === 'movie'
      ? num(d.runtime) || null
      : (Array.isArray(d.episode_run_time) ? num(d.episode_run_time[0]) : null) || null;
  const seasons =
    card.kind === 'tv'
      ? arr(d.seasons)
          .map((s) => ({
            number: num(s.season_number) ?? -1,
            name: str(s.name) ?? `Сезон ${num(s.season_number) ?? ''}`.trim(),
            episodeCount: num(s.episode_count) ?? 0,
            airDate: str(s.air_date),
            posterPath: str(s.poster_path),
          }))
          // «Спецматериалы» (сезон 0) — в конец.
          .filter((s) => s.number >= 0)
          .sort((a, b) => (a.number || 1e6) - (b.number || 1e6))
      : null;
  return {
    ...card,
    overview: text.text,
    overviewLang: text.lang,
    runtime,
    ageRating: ageRating(card.kind, d, region),
    ...people(card.kind, d),
    trailerYoutubeKey: trailerKey(d),
    imdbId: r.imdbId,
    providers: providers(d, region),
    video,
    seasons,
    status: r.status,
    updatedAt: (r.fetchedAt ?? new Date(0)).toISOString(),
  };
}

/* ---------- сезон ---------- */

export function seasonFromData(
  tvId: number,
  number: number,
  seasonId: number | null,
  d: Json | null,
  fallback: CatalogSeasonSummary | null,
  videoOf: (kind: 'season' | 'episode', id: number) => CatalogVideo | null,
): CatalogSeason {
  const data = d ?? {};
  const episodes = arr(data.episodes)
    .map((e): CatalogEpisode | null => {
      const id = num(e.id);
      const n = num(e.episode_number);
      if (id == null || n == null) return null;
      return {
        id,
        number: n,
        name: str(e.name) ?? `Серия ${n}`,
        overview: str(e.overview) ?? '',
        stillPath: str(e.still_path),
        airDate: str(e.air_date),
        runtime: num(e.runtime),
        voteAverage: Math.round((num(e.vote_average) ?? 0) * 10) / 10,
        video: videoOf('episode', id),
      };
    })
    .filter((e): e is CatalogEpisode => !!e)
    .sort((a, b) => a.number - b.number);
  return {
    tvId,
    id: seasonId,
    number,
    name: str(data.name) ?? fallback?.name ?? `Сезон ${number}`,
    overview: str(data.overview) ?? '',
    posterPath: str(data.poster_path) ?? fallback?.posterPath ?? null,
    airDate: str(data.air_date) ?? fallback?.airDate ?? null,
    video: seasonId != null ? videoOf('season', seasonId) : null,
    episodes,
    complete: d != null,
  };
}
