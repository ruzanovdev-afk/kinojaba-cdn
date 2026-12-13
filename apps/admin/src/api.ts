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

export interface Settings {
  catalogMinRating: number;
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

  settings: {
    get: () => request<{ settings: Settings }>('GET', '/settings'),
    save: (patch: Partial<Settings>) => request<SettingsSaved>('PATCH', '/settings', patch),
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
