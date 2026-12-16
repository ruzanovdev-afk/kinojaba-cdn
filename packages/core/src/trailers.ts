/**
 * Трейлеры каталога: ролики YouTube, которые скачивают воркеры (оркестратор), перекодируют в HLS и кладут в хранилище.
 * Здесь всё, что нужно знать и планировщику, и API: статусы, детерминированные префиксы и ссылки, выбор ролика.
 */

export const TRAILER_STATUSES = ['queued', 'ready', 'failed'] as const;
export type TrailerStatus = (typeof TRAILER_STATUSES)[number];

export const TRAILER_KINDS = ['movie', 'tv'] as const;
export type TrailerKind = (typeof TRAILER_KINDS)[number];

/** Общий корень префиксов: по нему сверка просит у оркестратора только свои задачи (`GET /tasks?prefix=trailers`). */
export const TRAILERS_ROOT = 'trailers';

const LANGUAGE_RE = /^[a-z]{2,3}$/;

/**
 * Префикс результата в хранилище: `trailers/movie/603/ru`. Детерминирован: по нему задача находится в списке
 * оркестратора без хранения чужих идентификаторов, а повторная постановка безопасна (готовый результат пропускается).
 */
export function trailerPrefix(kind: string, id: number, language: string): string {
  if (!(TRAILER_KINDS as readonly string[]).includes(kind)) throw new Error(`Неизвестный вид: ${kind}`);
  if (!Number.isInteger(id) || id <= 0) throw new Error(`Некорректный id: ${id}`);
  if (!LANGUAGE_RE.test(language)) throw new Error(`Некорректный язык: ${language}`);
  return `${TRAILERS_ROOT}/${kind}/${id}/${language}`;
}

/** Обратное преобразование для сверки: задача оркестратора → запись трейлера. Чужие префиксы дают null. */
export function parseTrailerPrefix(prefix: string): { kind: TrailerKind; id: number; language: string } | null {
  const m = /^trailers\/(movie|tv)\/([1-9]\d{0,9})\/([a-z]{2,3})$/.exec(prefix);
  if (!m) return null;
  return { kind: m[1] as TrailerKind, id: Number(m[2]), language: m[3]! };
}

/**
 * Единственное место, где строится публичная ссылка на HLS трейлера.
 * Переезд на CDN-домен = смена PUBLIC_BASE_URL; подписанные ссылки добавляются здесь же.
 */
export function trailerHlsUrl(baseUrl: string, kind: string, id: number, language: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${trailerPrefix(kind, id, language)}/hls/master.m3u8`;
}

export const youtubeUrl = (key: string) => `https://www.youtube.com/watch?v=${key}`;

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
 * больший размер (2160 > 1080 > 720), более свежий. Ролик, выбранный для одного языка, второй раз не берётся.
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
    if (!LANGUAGE_RE.test(language)) continue;
    const best = candidates
      .filter((v) => (v.iso_639_1 ?? '').toLowerCase() === language && !usedKeys.has(v.key!))
      .sort(better)[0];
    if (!best) continue;
    usedKeys.add(best.key!);
    picks.push({ language, key: best.key!, name: best.name ?? '' });
  }
  return picks;
}

/**
 * YouTube заподозрил бота или ограничил частоту: текст ошибки воркера (последняя строка stderr yt-dlp).
 * Такая ошибка не вина ролика, а повод остановить всех на время (cooldown).
 */
export function isYoutubeBlock(error: string | null | undefined): boolean {
  if (!error) return false;
  return /not a bot|sign in to confirm|HTTP Error 429|Too Many Requests|rate.?limit/i.test(error);
}

/** Redis-ключи состояния планировщика трейлеров (общие для всех воркеров cdn). */
export const TRAILERS_PAUSED_KEY = 'kcdn:trailers:paused';
export const TRAILERS_COOLDOWN_KEY = 'kcdn:trailers:cooldown-until';
export const TRAILERS_PLANNER_LOCK_KEY = 'kcdn:trailers:planner-lock';
/** Счётчик поставленных за сутки (UTC): `kcdn:trailers:day:2026-12-17`. */
export const trailersDayKey = (now = new Date()) => `kcdn:trailers:day:${now.toISOString().slice(0, 10)}`;
