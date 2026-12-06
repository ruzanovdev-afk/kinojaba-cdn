import { env, playbackUrl, posterUrl, type Video } from '@kcdn/core';

/** Публичное представление: ссылки только у готовых видео. */
export function publicVideo(v: Video) {
  const ready = v.status === 'ready';
  const base = env().PUBLIC_BASE_URL;
  return {
    id: v.id,
    kind: v.kind,
    language: v.language,
    title: v.title,
    status: v.status,
    durationSec: v.durationSec,
    width: v.width,
    height: v.height,
    hlsUrl: ready ? playbackUrl(base, v.id) : null,
    posterUrl: ready && v.posterKey ? posterUrl(base, v.id) : null,
    renditions: ready
      ? (v.renditions ?? []).map(({ name, width, height, videoBitrate }) => ({ name, width, height, videoBitrate }))
      : [],
    tmdb: v.tmdbKind && v.tmdbId ? { kind: v.tmdbKind, id: v.tmdbId } : null,
  };
}

/** Админское представление: всё, кроме служебного uploadId. */
export function adminVideo(v: Video) {
  const { uploadId: _uploadId, ...rest } = v;
  return { ...rest, ...publicVideo(v) };
}
