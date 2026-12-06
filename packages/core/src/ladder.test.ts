import { describe, expect, it } from 'vitest';
import { computeLadder } from './ladder.ts';

describe('computeLadder', () => {
  it('не апскейлит 1080p', () => {
    const r = computeLadder(1920, 1080);
    expect(r.map((x) => x.name)).toEqual(['240p', '360p', '480p', '720p', '1080p']);
    expect(r.at(-1)).toMatchObject({ width: 1920, height: 1080 });
    expect(r[0]).toMatchObject({ width: 426, height: 240 });
  });

  it('4K даёт полную лесенку', () => {
    expect(computeLadder(3840, 2160)).toHaveLength(7);
  });

  it('вертикальное видео считается по короткой стороне', () => {
    const r = computeLadder(1080, 1920);
    expect(r.at(-1)).toMatchObject({ name: '1080p', width: 1080, height: 1920 });
    expect(r[0]).toMatchObject({ width: 240, height: 426 });
  });

  it('все размеры чётные', () => {
    for (const r of computeLadder(1918, 1078)) {
      expect(r.width % 2).toBe(0);
      expect(r.height % 2).toBe(0);
    }
  });

  it('почти-1080p не теряет верхнюю ступень и не растягивается', () => {
    const r = computeLadder(1916, 1076);
    expect(r.at(-1)).toMatchObject({ name: '1080p', height: 1076 });
  });

  it('крошечный исходник — один вариант в родном размере', () => {
    expect(computeLadder(320, 180)).toEqual([{ name: '180p', width: 320, height: 180, videoBitrate: 400_000 }]);
  });

  it('60 fps поднимает битрейт', () => {
    expect(computeLadder(1280, 720, 60).at(-1)!.videoBitrate).toBe(4_200_000);
  });

  it('ругается на нулевой размер', () => {
    expect(() => computeLadder(0, 0)).toThrow();
  });
});
