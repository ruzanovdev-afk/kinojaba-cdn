import { describe, expect, it } from 'vitest';
import { cardFromRow, isIndexable, peopleColumns, seasonFromData, slugify, titleFromRow, type TitleRow } from './catalog.ts';

const genres = new Map([
  [28, 'боевик'],
  [878, 'фантастика'],
]);

const movieData = {
  id: 27205,
  title: 'Начало',
  overview: '',
  runtime: 148,
  genres: [{ id: 28, name: 'боевик' }],
  credits: {
    cast: [
      { id: 2, name: 'Джозеф Гордон-Левитт', order: 1, character: 'Arthur', profile_path: null },
      { id: 1, name: 'Леонардо ДиКаприо', order: 0, character: 'Cobb', profile_path: '/leo.jpg' },
      { id: 99, name: 'Массовка', order: 40 },
    ],
    crew: [
      { id: 525, name: 'Кристофер Нолан', job: 'Director' },
      { id: 525, name: 'Кристофер Нолан', job: 'Writer' },
      { id: 7, name: 'Оператор', job: 'Director of Photography' },
    ],
  },
  videos: {
    results: [
      { site: 'YouTube', type: 'Trailer', key: 'en-unofficial', iso_639_1: 'en', official: false },
      { site: 'YouTube', type: 'Trailer', key: 'ru-official', iso_639_1: 'ru', official: true },
      { site: 'YouTube', type: 'Teaser', key: 'teaser', iso_639_1: 'ru', official: true },
    ],
  },
  release_dates: { results: [{ iso_3166_1: 'RU', release_dates: [{ certification: '' }, { certification: '12+' }] }] },
  'watch/providers': {
    results: { RU: { flatrate: [{ provider_id: 1, provider_name: 'Кинопоиск', logo_path: '/kp.png' }], ads: [] } },
  },
  translations: { translations: [{ iso_639_1: 'en', data: { overview: 'A thief who steals secrets.' } }] },
};

const row = (over: Partial<TitleRow> = {}): TitleRow => ({
  kind: 'movie',
  id: 27205,
  title: 'Начало',
  originalTitle: 'Inception',
  year: 2010,
  imagePath: '/poster.jpg',
  backdropPath: null,
  overview: 'Описание',
  voteAverage: 8.369,
  voteCount: 40000,
  popularity: 50,
  adult: false,
  genreIds: [28, 878, 1],
  data: movieData,
  imdbId: 'tt1375666',
  status: 'Released',
  fetchedAt: new Date('2026-12-01T00:00:00Z'),
  ...over,
});

describe('slugify', () => {
  it('транслитерирует и добавляет год', () => {
    expect(slugify('Начало', 2010)).toBe('nachalo-2010');
    expect(slugify('Amélie', null)).toBe('amelie');
    expect(slugify('!!!', null, 'serial')).toBe('serial');
  });
});

describe('peopleColumns', () => {
  it('режиссёры и первые десять актёров фильма', () => {
    expect(peopleColumns('movie', movieData)).toEqual({ genreIds: [28], directorIds: [525], castIds: [2, 1] });
  });
  it('у сериала — создатели и aggregate_credits', () => {
    const tv = { genres: [], created_by: [{ id: 5 }], aggregate_credits: { cast: [{ id: 8, order: 0 }] }, credits: { cast: [{ id: 9, order: 0 }] } };
    expect(peopleColumns('tv', tv)).toEqual({ genreIds: null, directorIds: [5], castIds: [8] });
  });
  it('у прочих видов колонок нет', () => {
    expect(peopleColumns('person', movieData)).toEqual({ genreIds: null, directorIds: null, castIds: null });
  });
});

describe('cardFromRow', () => {
  it('жанры по справочнику, рейтинг округлён', () => {
    const c = cardFromRow(row(), genres, false);
    expect(c).toMatchObject({ slug: 'nachalo-2010', genres: ['Боевик', 'Фантастика'], voteAverage: 8.4, indexable: true });
  });
  it('тонкая карточка не индексируется, пока нет нашего видео', () => {
    expect(isIndexable({ imagePath: '/p.jpg', overview: 'x', voteCount: 3, adult: false }, false)).toBe(false);
    expect(isIndexable({ imagePath: '/p.jpg', overview: 'x', voteCount: 3, adult: false }, true)).toBe(true);
    expect(isIndexable({ imagePath: null, overview: 'x', voteCount: 999, adult: false }, true)).toBe(false);
  });
});

describe('titleFromRow', () => {
  it('собирает страницу фильма', () => {
    const t = titleFromRow(row(), genres, true, null);
    expect(t).toMatchObject({
      overview: 'A thief who steals secrets.',
      overviewLang: 'en',
      runtime: 148,
      ageRating: '12+',
      trailerYoutubeKey: 'ru-official',
      providers: [{ id: 1, name: 'Кинопоиск', logoPath: '/kp.png', type: 'subscription' }],
      directors: [{ id: 525, name: 'Кристофер Нолан', profilePath: null, character: null }],
      seasons: null,
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    expect(t.cast.map((p) => p.name)).toEqual(['Леонардо ДиКаприо', 'Джозеф Гордон-Левитт', 'Массовка']);
  });

  it('у сериала — сезоны по порядку, спецматериалы в конце', () => {
    const t = titleFromRow(
      row({
        kind: 'tv',
        data: {
          episode_run_time: [45],
          content_ratings: { results: [{ iso_3166_1: 'RU', rating: '16+' }] },
          seasons: [
            { season_number: 0, name: 'Спецматериалы', episode_count: 2 },
            { season_number: 2, name: 'Сезон 2', episode_count: 8 },
            { season_number: 1, name: 'Сезон 1', episode_count: 10 },
          ],
        },
      }),
      genres,
      false,
      null,
    );
    expect(t.slug).toBe('nachalo-2010');
    expect(t.runtime).toBe(45);
    expect(t.ageRating).toBe('16+');
    expect(t.seasons?.map((s) => s.number)).toEqual([1, 2, 0]);
  });
});

describe('seasonFromData', () => {
  it('эпизоды с видео; не скачанный сезон — пустой и неполный', () => {
    const video = { id: 'v1', hlsUrl: 'https://cdn/x.m3u8', posterUrl: null, durationSec: 1, width: 1, height: 1 };
    const s = seasonFromData(
      1,
      1,
      100,
      { name: 'Сезон 1', episodes: [{ id: 12, episode_number: 2 }, { id: 11, episode_number: 1, name: 'Пилот' }] },
      null,
      (kind, id) => (kind === 'episode' && id === 11 ? video : null),
    );
    expect(s.episodes.map((e) => [e.number, e.name, e.video?.id ?? null])).toEqual([
      [1, 'Пилот', 'v1'],
      [2, 'Серия 2', null],
    ]);
    const empty = seasonFromData(1, 3, null, null, { number: 3, name: 'Третий', episodeCount: 5, airDate: null, posterPath: null }, () => null);
    expect(empty).toMatchObject({ name: 'Третий', complete: false, episodes: [] });
  });
});
