export type VideoStatus = 'awaiting_upload' | 'downloading' | 'queued' | 'transcoding' | 'ready' | 'failed';

export interface Rendition {
  name: string;
  width: number;
  height: number;
  videoBitrate: number;
}

export type VideoKind = 'main' | 'trailer';

export interface Video {
  id: string;
  kind: VideoKind;
  language: string | null;
  title: string;
  sourceType: 'upload' | 'youtube' | 'url';
  sourceUrl: string | null;
  status: VideoStatus;
  progress: number;
  error: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  sizeBytes: number | null;
  hlsUrl: string | null;
  posterUrl: string | null;
  renditions: Rendition[];
  createdAt: string;
  readyAt: string | null;
  tmdb: { kind: TmdbKind; id: number } | null;
}

export type TmdbKind = 'movie' | 'tv' | 'season' | 'episode' | 'person' | 'collection' | 'company' | 'network' | 'keyword';
export type TmdbState = 'pending' | 'ok' | 'not_found' | 'error';

export interface TmdbListItem {
  kind: TmdbKind;
  id: number;
  parentId: number | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  title: string | null;
  originalTitle: string | null;
  date: string | null;
  year: number | null;
  popularity: number | null;
  voteAverage: number | null;
  voteCount: number | null;
  imagePath: string | null;
  adult: boolean | null;
  status: string | null;
  state: TmdbState;
  error: string | null;
  fetchedAt: string | null;
}

// Ответ TMDB как есть: структура зависит от вида, разбираем по месту.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

export interface TmdbItemFull extends TmdbListItem {
  overview: string | null;
  backdropPath: string | null;
  imdbId: string | null;
  data: Json;
  attempts: number;
  exportSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TmdbItemResponse {
  item: TmdbItemFull;
  children: TmdbListItem[];
  parent: TmdbListItem | null;
  season: TmdbListItem | null;
  videos: Video[];
  imageBase: string;
}

export interface TmdbStatus {
  counts: { kind: TmdbKind; state: TmdbState; n: number }[];
  countsAt: string;
  rate: { perMinute: number; perMinuteAvg10: number };
  size: { total: string; table: string } | undefined;
  paused: boolean;
  tokenConfigured: boolean;
  rps: number;
  runs: { id: number; type: string; startedAt: string; finishedAt: string | null; stats: Record<string, number | string> | null; error: string | null }[];
  queue: {
    counts: Record<string, number>;
    active: { id: string; name: string; progress: unknown; startedAt?: number }[];
    schedulers: { key: string; name: string; pattern?: string | null; next?: number }[];
  };
}

export interface TmdbListParams {
  kind: TmdbKind;
  q?: string;
  state?: TmdbState;
  year?: number;
  parentId?: number;
  seasonNumber?: number;
  sort?: string;
  limit?: number;
  offset?: number;
}

export interface JobCounts {
  active: number;
  waiting: number;
  delayed: number;
  failed: number;
}

export interface TrailersStatus {
  enabled: boolean;
  paused: boolean;
  cooldownUntil: string | null;
  counts: Partial<Record<VideoStatus, number>>;
  inflight: number;
  today: number;
  coveredItems: number;
  limits: { languages: string[]; maxInflight: number; dailyLimit: number; minPopularity: number };
  queues: { ingest: JobCounts; transcode: JobCounts };
}

export interface Settings {
  catalogMinRating: number;
  trailersMinRating: number;
}

export interface SettingsSaved {
  settings: Settings;
  applied?: { droppedChildren: number; requeuedShows: number };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/admin${path}`, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? `HTTP ${res.status}`);
  return data as T;
}

export const api = {
  me: () => request<{ username: string }>('GET', '/me'),
  login: (username: string, password: string) => request<{ username: string }>('POST', '/login', { username, password }),
  logout: () => request<{ ok: true }>('POST', '/logout'),

  list: (params: { status?: VideoStatus; kind?: VideoKind; limit?: number; offset?: number } = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
    return request<{ items: Video[]; total: number }>('GET', `/videos?${q}`);
  },
  get: (id: string) => request<{ video: Video }>('GET', `/videos/${id}`),
  addUrl: (url: string, title?: string) => request<{ video: Video }>('POST', '/videos', { source: 'url', url, title }),
  createUpload: (file: File, title?: string) =>
    request<{ video: Video; upload: { partSize: number; partCount: number } }>('POST', '/videos', {
      source: 'upload',
      filename: file.name,
      size: file.size,
      contentType: file.type || undefined,
      title,
    }),
  presignParts: (id: string, partNumbers: number[]) =>
    request<{ urls: { partNumber: number; url: string }[] }>('POST', `/videos/${id}/upload/parts`, { partNumbers }),
  completeUpload: (id: string, parts: { partNumber: number; etag: string }[]) =>
    request<{ video: Video }>('POST', `/videos/${id}/upload/complete`, { parts }),
  abortUpload: (id: string) => request<{ ok: true }>('POST', `/videos/${id}/upload/abort`),
  rename: (id: string, title: string) => request<{ video: Video }>('PATCH', `/videos/${id}`, { title }),
  linkTmdb: (id: string, tmdb: { kind: TmdbKind; id: number } | null) =>
    request<{ video: Video }>('PATCH', `/videos/${id}`, { tmdb }),
  retry: (id: string) => request<{ video: Video }>('POST', `/videos/${id}/retry`),
  remove: (id: string, force = false) =>
    request<{ ok: true }>('DELETE', `/videos/${id}${force ? '?force=true' : ''}`),

  settings: {
    get: () => request<{ settings: Settings }>('GET', '/settings'),
    save: (patch: Partial<Settings>) => request<SettingsSaved>('PATCH', '/settings', patch),
  },

  trailers: {
    status: () => request<TrailersStatus>('GET', '/trailers/status'),
    pause: () => request<{ ok: true }>('POST', '/trailers/pause'),
    resume: () => request<{ ok: true }>('POST', '/trailers/resume'),
    plan: () => request<{ ok: true }>('POST', '/trailers/plan'),
  },

  tmdb: {
    config: () => request<{ imageBase: string; tokenConfigured: boolean }>('GET', '/tmdb/config'),
    list: (p: TmdbListParams) => {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== '') q.set(k, String(v));
      return request<{ items: TmdbListItem[]; total: number; totalCapped: boolean }>('GET', `/tmdb/items?${q}`);
    },
    item: (kind: TmdbKind, id: number) => request<TmdbItemResponse>('GET', `/tmdb/items/${kind}/${id}`),
    refresh: (kind: TmdbKind, id: number) => request<{ ok: true }>('POST', `/tmdb/items/${kind}/${id}/refresh`),
    status: () => request<TmdbStatus>('GET', '/tmdb/status'),
    sync: (type: 'exports' | 'changes' | 'reference') => request<{ ok: true }>('POST', `/tmdb/sync/${type}`),
    pause: () => request<{ paused: boolean }>('POST', '/tmdb/crawler/pause'),
    resume: () => request<{ paused: boolean }>('POST', '/tmdb/crawler/resume'),
  },
};
