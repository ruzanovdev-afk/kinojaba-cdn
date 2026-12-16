import { describe, expect, it } from 'vitest';
import { isYoutubeBlock, parseTrailerPrefix, pickTrailers, trailerHlsUrl, trailerPrefix, trailersDayKey } from './trailers.ts';
import { publicTrailers } from './trailers-db.ts';

const v = (o: Record<string, unknown>) => ({ site: 'YouTube', type: 'Trailer', official: true, size: 1080, ...o });

describe('pickTrailers', () => {
  it('берёт по одному лучшему трейлеру на язык в порядке предпочтения', () => {
    const data = {
      videos: {
        results: [
          v({ key: 'enTeaser01', iso_639_1: 'en', type: 'Teaser', size: 2160 }),
          v({ key: 'enTrail720', iso_639_1: 'en', size: 720 }),
          v({ key: 'enTrail2160', iso_639_1: 'en', size: 2160 }),
          v({ key: 'ruUnofficial', iso_639_1: 'ru', official: false, size: 2160 }),
          v({ key: 'ruOfficial1', iso_639_1: 'ru', size: 720 }),
          v({ key: 'deTrailer01', iso_639_1: 'de' }),
        ],
      },
    };
    expect(pickTrailers(data, ['ru', 'en'])).toEqual([
      { language: 'ru', key: 'ruOfficial1', name: '' },
      { language: 'en', key: 'enTrail2160', name: '' },
    ]);
  });

  it('берёт тизер, если трейлера нет, и пропускает не-YouTube и клипы', () => {
    const data = {
      videos: {
        results: [
          v({ key: 'vimeo12345', iso_639_1: 'ru', site: 'Vimeo' }),
          v({ key: 'ruClip1234', iso_639_1: 'ru', type: 'Clip' }),
          v({ key: 'ruTeaser01', iso_639_1: 'ru', type: 'Teaser' }),
        ],
      },
    };
    expect(pickTrailers(data, ['ru', 'en'])).toEqual([{ language: 'ru', key: 'ruTeaser01', name: '' }]);
  });

  it('не берёт один ролик для двух языков', () => {
    const data = { videos: { results: [v({ key: 'sameKey123', iso_639_1: 'ru' })] } };
    expect(pickTrailers(data, ['ru', 'ru'])).toHaveLength(1);
  });

  it('отбрасывает небезопасные ключи: они попадут в ссылку для yt-dlp', () => {
    const data = {
      videos: {
        results: [
          v({ key: 'x; rm -rf /', iso_639_1: 'ru' }),
          v({ key: '--exec=touch', iso_639_1: 'ru' }),
          v({ key: 'short', iso_639_1: 'ru' }),
          v({ key: 'a'.repeat(21), iso_639_1: 'ru' }),
        ],
      },
    };
    expect(pickTrailers(data, ['ru'])).toEqual([]);
  });

  it('пропускает язык, который не может стать частью префикса', () => {
    const data = { videos: { results: [v({ key: 'ruTrailer01', iso_639_1: 'ru' })] } };
    expect(pickTrailers(data, ['ru/../x', 'RU', '', 'ru'])).toEqual([{ language: 'ru', key: 'ruTrailer01', name: '' }]);
  });

  it('не падает без videos', () => {
    expect(pickTrailers({}, ['ru'])).toEqual([]);
    expect(pickTrailers(null, ['ru'])).toEqual([]);
    expect(pickTrailers({ videos: { results: 'oops' } }, ['ru'])).toEqual([]);
  });
});

describe('trailerPrefix', () => {
  it('строит и разбирает детерминированный префикс', () => {
    expect(trailerPrefix('movie', 603, 'ru')).toBe('trailers/movie/603/ru');
    expect(parseTrailerPrefix('trailers/tv/1399/en')).toEqual({ kind: 'tv', id: 1399, language: 'en' });
  });

  it('отказывает на всём, что не похоже на запись каталога', () => {
    expect(() => trailerPrefix('person', 1, 'ru')).toThrow();
    expect(() => trailerPrefix('movie', 0, 'ru')).toThrow();
    expect(() => trailerPrefix('movie', 1.5, 'ru')).toThrow();
    expect(() => trailerPrefix('movie', 1, '../x')).toThrow();
    expect(() => trailerPrefix('movie', 1, 'RU')).toThrow();
  });

  it('не разбирает чужие префиксы', () => {
    for (const p of ['movies/dune', 'trailers/person/1/ru', 'trailers/movie/0/ru', 'trailers/movie/1/ru/x', 'trailers/movie/01/ru', '']) {
      expect(parseTrailerPrefix(p)).toBeNull();
    }
  });
});

describe('trailerHlsUrl', () => {
  it('склеивает базовый адрес и префикс без двойных слэшей', () => {
    expect(trailerHlsUrl('https://cdn.example.com/', 'movie', 603, 'ru')).toBe('https://cdn.example.com/trailers/movie/603/ru/hls/master.m3u8');
    expect(trailerHlsUrl('https://cdn.example.com/media', 'tv', 1, 'en')).toBe('https://cdn.example.com/media/trailers/tv/1/en/hls/master.m3u8');
  });
});

describe('publicTrailers', () => {
  it('сначала языки из настройки по порядку, затем остальные по алфавиту', () => {
    const rows = [{ language: 'de' }, { language: 'en' }, { language: 'fr' }, { language: 'ru' }];
    const out = publicTrailers(rows, 'https://b.example', 'movie', 7, ['ru', 'en']);
    expect(out.map((t) => t.language)).toEqual(['ru', 'en', 'de', 'fr']);
    expect(out[0]).toEqual({ language: 'ru', hls: 'https://b.example/trailers/movie/7/ru/hls/master.m3u8' });
  });

  it('пустой список остаётся пустым', () => {
    expect(publicTrailers([], 'https://b.example', 'movie', 7, ['ru'])).toEqual([]);
  });
});

describe('isYoutubeBlock', () => {
  it('узнаёт блокировку и ограничение частоты', () => {
    expect(isYoutubeBlock("task t1: ytdlp: exit status 1: ERROR: [youtube] abc: Sign in to confirm you’re not a bot")).toBe(true);
    expect(isYoutubeBlock('ERROR: unable to download: HTTP Error 429: Too Many Requests')).toBe(true);
  });

  it('не принимает за блокировку обычные ошибки ролика', () => {
    expect(isYoutubeBlock('ERROR: [youtube] abc: Video unavailable')).toBe(false);
    expect(isYoutubeBlock('ERROR: Private video')).toBe(false);
    expect(isYoutubeBlock('')).toBe(false);
    expect(isYoutubeBlock(null)).toBe(false);
    expect(isYoutubeBlock(undefined)).toBe(false);
  });
});

describe('trailersDayKey', () => {
  it('ключ по дате UTC', () => {
    expect(trailersDayKey(new Date('2026-12-17T23:59:59Z'))).toBe('kcdn:trailers:day:2026-12-17');
    expect(trailersDayKey(new Date('2026-12-18T00:00:00Z'))).toBe('kcdn:trailers:day:2026-12-18');
  });
});
