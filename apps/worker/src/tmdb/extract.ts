import { createHash } from 'node:crypto';
import { peopleColumns, TMDB_APPEND, TMDB_PRIORITY, type NewTmdbItem, type TmdbKind } from '@kcdn/core';

type Json = Record<string, unknown>;

/** Ключ строки каталога, достаточный для запроса к TMDB. */
export interface ItemRef {
  kind: TmdbKind;
  id: number;
  parentId?: number | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
}

export interface RequestOptions {
  language: string;
  imageLanguages: string;
}

/** Путь и параметры запроса со всеми append_to_response для вида. */
export function itemRequest(ref: ItemRef, opts: RequestOptions): { path: string; params: Record<string, string> } {
  const append = TMDB_APPEND[ref.kind] ?? [];
  if (append.length > 20) throw new Error(`append_to_response для ${ref.kind} больше 20 пунктов`);

  let path: string;
  switch (ref.kind) {
    case 'season':
    case 'episode': {
      if (ref.parentId == null || ref.seasonNumber == null) throw new Error(`У ${ref.kind} ${ref.id} нет сериала или номера сезона`);
      path = `/tv/${ref.parentId}/season/${ref.seasonNumber}`;
      if (ref.kind === 'episode') {
        if (ref.episodeNumber == null) throw new Error(`У эпизода ${ref.id} нет номера`);
        path += `/episode/${ref.episodeNumber}`;
      }
      break;
    }
    case 'keyword':
      path = `/keyword/${ref.id}`;
      break;
    default:
      path = `/${ref.kind}/${ref.id}`;
  }

  const params: Record<string, string> = { language: opts.language };
  if (append.length) params.append_to_response = append.join(',');
  if (append.includes('images')) params.include_image_language = opts.imageLanguages;
  if (append.includes('videos')) params.include_video_language = opts.imageLanguages;
  return { path, params };
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);

export function parseDate(v: unknown): { date: string | null; year: number | null } {
  const s = str(v);
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return { date: null, year: null };
  const year = Number(s.slice(0, 4));
  return year >= 1800 && year <= 2200 ? { date: s, year } : { date: null, year: null };
}

/** Колонки для списков/поиска из полного ответа TMDB. Пустые значения — null. */
export type Extracted = Pick<
  NewTmdbItem,
  | 'title'
  | 'originalTitle'
  | 'overview'
  | 'date'
  | 'year'
  | 'popularity'
  | 'voteAverage'
  | 'voteCount'
  | 'imagePath'
  | 'backdropPath'
  | 'adult'
  | 'imdbId'
  | 'status'
  | 'genreIds'
  | 'directorIds'
  | 'castIds'
>;

export function extractColumns(kind: TmdbKind, d: Json): Extracted {
  const ext = (d.external_ids ?? {}) as Json;
  const base: Extracted = {
    title: null,
    originalTitle: null,
    overview: str(d.overview),
    date: null,
    year: null,
    popularity: num(d.popularity),
    voteAverage: num(d.vote_average),
    voteCount: num(d.vote_count),
    imagePath: str(d.poster_path),
    backdropPath: str(d.backdrop_path),
    adult: bool(d.adult),
    imdbId: str(d.imdb_id) ?? str(ext.imdb_id),
    status: str(d.status),
  };

  switch (kind) {
    case 'movie':
      return {
        ...base,
        ...peopleColumns(kind, d),
        title: str(d.title),
        originalTitle: str(d.original_title),
        ...parseDate(d.release_date),
      };
    case 'tv':
      return {
        ...base,
        ...peopleColumns(kind, d),
        title: str(d.name),
        originalTitle: str(d.original_name),
        ...parseDate(d.first_air_date),
      };
    case 'season':
      return {
        ...base,
        title: str(d.name) ?? (num(d.season_number) != null ? `Сезон ${d.season_number}` : null),
        ...parseDate(d.air_date),
      };
    case 'episode':
      return { ...base, title: str(d.name), imagePath: str(d.still_path), ...parseDate(d.air_date) };
    case 'person': {
      const aka = Array.isArray(d.also_known_as) ? d.also_known_as.filter((x): x is string => typeof x === 'string') : [];
      return {
        ...base,
        title: str(d.name),
        // Ищем и по латинскому, и по местным написаниям — берём первое отличающееся.
        originalTitle: aka.find((a) => a !== d.name) ?? null,
        overview: str(d.biography),
        imagePath: str(d.profile_path),
        status: str(d.known_for_department),
        ...parseDate(d.birthday),
      };
    }
    case 'collection':
      return { ...base, title: str(d.name), originalTitle: str(d.original_name) };
    case 'company':
    case 'network':
      return {
        ...base,
        title: str(d.name),
        overview: str(d.description),
        imagePath: str(d.logo_path),
        status: str(d.origin_country),
      };
    case 'keyword':
      return { ...base, title: str(d.name) };
  }
}

export function stableHash(value: unknown): string {
  return createHash('sha1').update(JSON.stringify(value)).digest('base64url').slice(0, 16);
}

export interface ChildRow {
  item: NewTmdbItem;
  /** Обязательно перепарсить, даже если заглушка не изменилась (например, идущий сезон). */
  force: boolean;
}

/** Сезоны из ответа сериала — заглушки для отдельного парсинга. */
export function seasonsOf(tvId: number, tv: Json): ChildRow[] {
  const seasons = Array.isArray(tv.seasons) ? (tv.seasons as Json[]) : [];
  const maxNumber = Math.max(-1, ...seasons.map((s) => num(s.season_number) ?? -1));
  const popularity = num(tv.popularity);
  return seasons.flatMap((s) => {
    const id = num(s.id);
    const n = num(s.season_number);
    if (id == null || n == null) return [];
    const stub = {
      name: s.name,
      air_date: s.air_date,
      episode_count: s.episode_count,
      poster_path: s.poster_path,
      overview: s.overview,
    };
    return [
      {
        force: n === maxNumber && tv.in_production === true,
        item: {
          kind: 'season',
          id,
          parentId: tvId,
          seasonNumber: n,
          ...extractColumns('season', s),
          popularity,
          priority: TMDB_PRIORITY.season,
          sourceHash: stableHash(stub),
        },
      },
    ];
  });
}

/** Эпизоды из ответа сезона: данные сезона сразу полезны и без детального запроса. */
export function episodesOf(tvId: number, season: Json, popularity: number | null): (NewTmdbItem & { data: Json })[] {
  const episodes = Array.isArray(season.episodes) ? (season.episodes as Json[]) : [];
  return episodes.flatMap((e) => {
    const id = num(e.id);
    const s = num(e.season_number) ?? num(season.season_number);
    const n = num(e.episode_number);
    if (id == null || s == null || n == null) return [];
    return [
      {
        kind: 'episode' as const,
        id,
        parentId: tvId,
        seasonNumber: s,
        episodeNumber: n,
        ...extractColumns('episode', e),
        popularity,
        priority: TMDB_PRIORITY.episode,
        sourceHash: stableHash(e),
        data: e,
      },
    ];
  });
}

/** Строка ежедневной выгрузки ID → строка каталога. */
export function exportRow(kind: TmdbKind, line: string): NewTmdbItem | null {
  if (!line.trim()) return null;
  let j: Json;
  try {
    j = JSON.parse(line) as Json;
  } catch {
    return null;
  }
  const id = num(j.id);
  if (id == null) return null;
  const name = str(j.name) ?? str(j.original_title) ?? str(j.original_name);
  return {
    kind,
    id,
    title: kind === 'keyword' ? name : null,
    originalTitle: str(j.original_title) ?? str(j.original_name) ?? (kind === 'keyword' ? null : name),
    popularity: num(j.popularity),
    adult: bool(j.adult),
    priority: TMDB_PRIORITY[kind],
    state: kind === 'keyword' ? 'ok' : 'pending',
  };
}
