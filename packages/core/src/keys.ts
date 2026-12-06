/** Детерминированные ключи объектов в S3 — всё выводится из ID видео. */
export const hlsPrefix = (id: string) => `hls/${id}/`;
export const masterKey = (id: string) => `hls/${id}/master.m3u8`;
export const posterKey = (id: string) => `hls/${id}/poster.jpg`;
export const originalPrefix = (id: string) => `originals/${id}/`;
export const originalKey = (id: string, ext: string) =>
  `originals/${id}/source${ext ? `.${ext.replace(/^\./, '')}` : ''}`;
