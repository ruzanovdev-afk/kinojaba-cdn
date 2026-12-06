import type { ReactNode } from 'react';
import type { TmdbKind, TmdbListItem, TmdbState } from '../api.ts';

let imageBase = 'https://image.tmdb.org/t/p';
export function setImageBase(base: string) {
  imageBase = base.replace(/\/+$/, '');
}

/** Единственное место, где строятся ссылки на картинки TMDB (позже — свой прокси/S3). */
export function img(path: string | null | undefined, size = 'w185'): string | undefined {
  return path ? `${imageBase}/${size}${path}` : undefined;
}

export const KIND_LABEL: Record<TmdbKind, string> = {
  movie: 'Фильмы',
  tv: 'Сериалы',
  season: 'Сезоны',
  episode: 'Эпизоды',
  person: 'Персоны',
  collection: 'Коллекции',
  company: 'Компании',
  network: 'Сети',
  keyword: 'Ключевые слова',
};

export const KIND_ONE: Record<TmdbKind, string> = {
  movie: 'Фильм',
  tv: 'Сериал',
  season: 'Сезон',
  episode: 'Эпизод',
  person: 'Персона',
  collection: 'Коллекция',
  company: 'Компания',
  network: 'Сеть',
  keyword: 'Ключевое слово',
};

export const CATALOG_KINDS: TmdbKind[] = ['movie', 'tv', 'person', 'collection', 'company', 'network', 'keyword', 'season', 'episode'];

export const STATE_LABEL: Record<TmdbState, string> = {
  pending: 'В очереди',
  ok: 'Спарсено',
  not_found: 'Нет в TMDB',
  error: 'Ошибка',
};

export const href = (kind: TmdbKind | string, id: number | string) => `#/catalog/${kind}/${id}`;

/** Ссылка на запись каталога; если записи ещё нет, карточка предложит спарсить её. */
export function ItemLink({ kind, id, children }: { kind: TmdbKind | string; id: number; children: ReactNode }) {
  return <a href={href(kind, id)}>{children}</a>;
}

export function StateBadge({ state }: { state: TmdbState }) {
  const cls = { pending: 'queued', ok: 'ready', not_found: 'failed', error: 'failed' }[state];
  return <span className={`badge badge-${cls}`}>{STATE_LABEL[state]}</span>;
}

export function displayTitle(i: Pick<TmdbListItem, 'title' | 'originalTitle' | 'kind' | 'id' | 'seasonNumber' | 'episodeNumber'>) {
  const base = i.title || i.originalTitle || `${KIND_ONE[i.kind]} #${i.id}`;
  if (i.kind === 'episode' && i.seasonNumber != null && i.episodeNumber != null) {
    return `S${String(i.seasonNumber).padStart(2, '0')}E${String(i.episodeNumber).padStart(2, '0')} · ${base}`;
  }
  return base;
}

export function tmdbSiteUrl(i: Pick<TmdbListItem, 'kind' | 'id' | 'parentId' | 'seasonNumber' | 'episodeNumber'>): string {
  const site = 'https://www.themoviedb.org';
  switch (i.kind) {
    case 'season':
      return `${site}/tv/${i.parentId}/season/${i.seasonNumber}`;
    case 'episode':
      return `${site}/tv/${i.parentId}/season/${i.seasonNumber}/episode/${i.episodeNumber}`;
    default:
      return `${site}/${i.kind}/${i.id}`;
  }
}

export const fmtNum = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString('ru-RU'));
export const fmtMoney = (n: number | null | undefined) => (n ? `$${n.toLocaleString('ru-RU')}` : '—');
export const fmtRating = (avg: number | null | undefined, count?: number | null) =>
  avg ? `${avg.toFixed(1)}${count ? ` (${count.toLocaleString('ru-RU')})` : ''}` : '—';
export const fmtMinutes = (m: number | null | undefined) => (m ? `${Math.floor(m / 60) ? `${Math.floor(m / 60)} ч ` : ''}${m % 60} мин` : '—');
