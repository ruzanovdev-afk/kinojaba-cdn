import { describe, expect, it } from 'vitest';
import { episodesOf, exportRow, extractColumns, itemRequest, parseDate, seasonsOf } from './extract.ts';

const opts = { language: 'ru-RU', imageLanguages: 'ru,en,null' };

describe('itemRequest', () => {
  it('фильм: все append_to_response и языки картинок/видео', () => {
    const r = itemRequest({ kind: 'movie', id: 27205 }, opts);
    expect(r.path).toBe('/movie/27205');
    expect(r.params.append_to_response?.split(',')).toContain('watch/providers');
    expect(r.params.include_image_language).toBe('ru,en,null');
    expect(r.params.include_video_language).toBe('ru,en,null');
  });

  it('сезон и эпизод строят путь от сериала', () => {
    expect(itemRequest({ kind: 'season', id: 1, parentId: 1399, seasonNumber: 2 }, opts).path).toBe('/tv/1399/season/2');
    expect(
      itemRequest({ kind: 'episode', id: 1, parentId: 1399, seasonNumber: 2, episodeNumber: 5 }, opts).path,
    ).toBe('/tv/1399/season/2/episode/5');
    expect(() => itemRequest({ kind: 'season', id: 1 }, opts)).toThrow();
  });

  it('компания без языков картинок для видео', () => {
    const r = itemRequest({ kind: 'company', id: 1 }, opts);
    expect(r.params.include_image_language).toBe('ru,en,null');
    expect(r.params.include_video_language).toBeUndefined();
  });
});

describe('extractColumns', () => {
  it('фильм', () => {
    const c = extractColumns('movie', {
      title: 'Начало',
      original_title: 'Inception',
      release_date: '2010-07-15',
      popularity: 80.5,
      vote_average: 8.4,
      vote_count: 37000,
      poster_path: '/p.jpg',
      backdrop_path: '/b.jpg',
      adult: false,
      imdb_id: 'tt1375666',
      status: 'Released',
      overview: '',
    });
    expect(c).toMatchObject({
      title: 'Начало',
      originalTitle: 'Inception',
      date: '2010-07-15',
      year: 2010,
      imdbId: 'tt1375666',
      overview: null,
    });
  });

  it('сериал берёт imdb из external_ids', () => {
    const c = extractColumns('tv', { name: 'Игра престолов', original_name: 'Game of Thrones', first_air_date: '2011-04-17', external_ids: { imdb_id: 'tt0944947' } });
    expect(c).toMatchObject({ title: 'Игра престолов', year: 2011, imdbId: 'tt0944947' });
  });

  it('персона: биография, фото, альтернативное имя', () => {
    const c = extractColumns('person', {
      name: 'Леонардо ДиКаприо',
      also_known_as: ['Леонардо ДиКаприо', 'Leonardo DiCaprio'],
      biography: 'Актёр',
      profile_path: '/x.jpg',
      birthday: '1974-11-11',
      known_for_department: 'Acting',
    });
    expect(c).toMatchObject({ originalTitle: 'Leonardo DiCaprio', overview: 'Актёр', imagePath: '/x.jpg', year: 1974, status: 'Acting' });
  });

  it('эпизод: кадр вместо постера', () => {
    expect(extractColumns('episode', { name: 'Пилот', still_path: '/s.jpg', air_date: '2011-04-17' }).imagePath).toBe('/s.jpg');
  });
});

describe('parseDate', () => {
  it.each([
    ['2010-07-15', { date: '2010-07-15', year: 2010 }],
    ['', { date: null, year: null }],
    [null, { date: null, year: null }],
    ['0001-01-01', { date: null, year: null }],
    ['2010', { date: null, year: null }],
  ])('%s', (v, expected) => expect(parseDate(v)).toEqual(expected));
});

describe('сезоны и эпизоды', () => {
  const tv = {
    popularity: 100,
    in_production: true,
    seasons: [
      { id: 10, season_number: 0, name: 'Спецматериалы', episode_count: 3 },
      { id: 11, season_number: 1, name: 'Сезон 1', episode_count: 10, air_date: '2011-04-17' },
      { id: 12, season_number: 2, name: 'Сезон 2', episode_count: 10 },
    ],
  };

  it('сезоны получают сериал, популярность и хеш; идущий последний — принудительно', () => {
    const rows = seasonsOf(1399, tv);
    expect(rows).toHaveLength(3);
    expect(rows[1]!.item).toMatchObject({ kind: 'season', id: 11, parentId: 1399, seasonNumber: 1, popularity: 100, year: 2011 });
    expect(rows.map((r) => r.force)).toEqual([false, false, true]);
    expect(seasonsOf(1399, tv)[1]!.item.sourceHash).toBe(rows[1]!.item.sourceHash);
    const changed = seasonsOf(1399, { ...tv, seasons: [{ ...tv.seasons[1]!, episode_count: 11 }] });
    expect(changed[0]!.item.sourceHash).not.toBe(rows[1]!.item.sourceHash);
  });

  it('завершённый сериал не форсирует последний сезон', () => {
    expect(seasonsOf(1399, { ...tv, in_production: false }).some((r) => r.force)).toBe(false);
  });

  it('эпизоды из сезона несут данные и номера', () => {
    const eps = episodesOf(1399, { season_number: 1, episodes: [{ id: 63056, episode_number: 1, name: 'Зима близко' }] }, 50);
    expect(eps[0]).toMatchObject({ kind: 'episode', id: 63056, parentId: 1399, seasonNumber: 1, episodeNumber: 1, title: 'Зима близко', popularity: 50 });
    expect(eps[0]!.data).toMatchObject({ name: 'Зима близко' });
  });
});

describe('exportRow', () => {
  it('фильм: в очередь, оригинальное название и популярность', () => {
    expect(exportRow('movie', '{"adult":false,"id":550,"original_title":"Fight Club","popularity":61.4,"video":false}')).toMatchObject({
      kind: 'movie',
      id: 550,
      title: null,
      originalTitle: 'Fight Club',
      popularity: 61.4,
      state: 'pending',
    });
  });

  it('ключевое слово сразу готово', () => {
    expect(exportRow('keyword', '{"id":1,"name":"jealousy"}')).toMatchObject({ title: 'jealousy', state: 'ok' });
  });

  it('мусор пропускается', () => {
    expect(exportRow('movie', '')).toBeNull();
    expect(exportRow('movie', '{oops')).toBeNull();
    expect(exportRow('movie', '{"name":"без id"}')).toBeNull();
  });
});
