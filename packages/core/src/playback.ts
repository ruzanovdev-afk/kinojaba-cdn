import { masterKey, posterKey } from './keys.ts';

function join(base: string, key: string): string {
  return `${base.replace(/\/+$/, '')}/${key}`;
}

/**
 * Единственное место, где строятся публичные ссылки.
 * Переезд на CDN = смена PUBLIC_BASE_URL; подписанные ссылки добавляются здесь же.
 */
export function playbackUrl(baseUrl: string, id: string): string {
  return join(baseUrl, masterKey(id));
}

export function posterUrl(baseUrl: string, id: string): string {
  return join(baseUrl, posterKey(id));
}
