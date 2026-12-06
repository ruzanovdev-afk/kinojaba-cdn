import { describe, expect, it } from 'vitest';
import { pickTrailers } from './select.ts';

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

  it('не падает без videos', () => {
    expect(pickTrailers({}, ['ru'])).toEqual([]);
    expect(pickTrailers(null, ['ru'])).toEqual([]);
  });
});
