export const VIDEO_STATUSES = [
  'awaiting_upload',
  'downloading',
  'queued',
  'transcoding',
  'ready',
  'failed',
] as const;

export type VideoStatus = (typeof VIDEO_STATUSES)[number];

export const SOURCE_TYPES = ['upload', 'youtube', 'url'] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

/** Статусы, в которых над видео работает воркер: удалять и перезапускать нельзя. */
export const ACTIVE_STATUSES: readonly VideoStatus[] = ['downloading', 'transcoding'];

export function isActive(status: VideoStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

export function canRetry(status: VideoStatus): boolean {
  return status === 'failed' || status === 'ready';
}

/** main — обычное видео (загрузка или ссылка), trailer — трейлер из каталога TMDB, скачанный автоматически. */
export const VIDEO_KINDS = ['main', 'trailer'] as const;
export type VideoKind = (typeof VIDEO_KINDS)[number];
