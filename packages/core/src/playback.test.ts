import { describe, expect, it } from 'vitest';
import { originalKey } from './keys.ts';
import { playbackUrl, posterUrl } from './playback.ts';
import { newVideoId, VIDEO_ID_RE } from './ids.ts';

describe('ссылки', () => {
  it('строит URL master-плейлиста, не дублируя слэши', () => {
    expect(playbackUrl('https://cdn.example.com/', 'abc')).toBe('https://cdn.example.com/hls/abc/master.m3u8');
    expect(playbackUrl('http://localhost:9000/media', 'abc')).toBe('http://localhost:9000/media/hls/abc/master.m3u8');
    expect(posterUrl('https://cdn.example.com', 'abc')).toBe('https://cdn.example.com/hls/abc/poster.jpg');
  });

  it('ключ оригинала с расширением и без', () => {
    expect(originalKey('abc', 'mkv')).toBe('originals/abc/source.mkv');
    expect(originalKey('abc', '.MP4')).toBe('originals/abc/source.MP4');
    expect(originalKey('abc', '')).toBe('originals/abc/source');
  });

  it('ID проходит собственную валидацию', () => {
    for (let i = 0; i < 100; i++) expect(newVideoId()).toMatch(VIDEO_ID_RE);
  });
});
