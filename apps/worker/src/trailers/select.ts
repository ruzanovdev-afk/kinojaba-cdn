/** Ролик из `videos.results` ответа TMDB. */
interface TmdbVideo {
  site?: string;
  type?: string;
  key?: string;
  name?: string;
  iso_639_1?: string | null;
  official?: boolean;
  size?: number;
  published_at?: string;
}

export interface TrailerPick {
  language: string;
  key: string;
  name: string;
}

const TYPE_RANK: Record<string, number> = { Trailer: 0, Teaser: 1 };
const YOUTUBE_KEY_RE = /^[\w-]{6,20}$/;

/**
 * Лучший трейлер YouTube на каждый язык: трейлер важнее тизера, затем официальный,
 * больший размер (2160 > 1080 > 720), более свежий.
 */
export function pickTrailers(data: Record<string, unknown> | null | undefined, languages: readonly string[]): TrailerPick[] {
  const results = (data?.videos as { results?: unknown } | undefined)?.results;
  if (!Array.isArray(results)) return [];

  const candidates = (results as TmdbVideo[]).filter(
    (v) =>
      v.site === 'YouTube' &&
      typeof v.key === 'string' &&
      YOUTUBE_KEY_RE.test(v.key) &&
      v.type !== undefined &&
      v.type in TYPE_RANK,
  );

  const better = (a: TmdbVideo, b: TmdbVideo) =>
    TYPE_RANK[a.type!]! - TYPE_RANK[b.type!]! ||
    Number(b.official ?? false) - Number(a.official ?? false) ||
    (b.size ?? 0) - (a.size ?? 0) ||
    (b.published_at ?? '').localeCompare(a.published_at ?? '');

  const picks: TrailerPick[] = [];
  const usedKeys = new Set<string>();
  for (const language of languages) {
    const best = candidates
      .filter((v) => (v.iso_639_1 ?? '').toLowerCase() === language && !usedKeys.has(v.key!))
      .sort(better)[0];
    if (!best) continue;
    usedKeys.add(best.key!);
    picks.push({ language, key: best.key!, name: best.name ?? '' });
  }
  return picks;
}

export const youtubeUrl = (key: string) => `https://www.youtube.com/watch?v=${key}`;
