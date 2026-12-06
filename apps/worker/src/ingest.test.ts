import { describe, expect, it } from 'vitest';
import { isYoutubeUrl } from '@kcdn/core';
import { parseYtdlpProgress } from './ingest.ts';

describe('isYoutubeUrl', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', true],
    ['https://youtu.be/dQw4w9WgXcQ', true],
    ['https://m.youtube.com/shorts/abc', true],
    ['https://example.com/video.mp4', false],
    ['https://youtube.com.evil.example/watch', false],
    ['не ссылка', false],
  ])('%s → %s', (url, expected) => expect(isYoutubeUrl(url)).toBe(expected));
});

describe('parseYtdlpProgress', () => {
  it('понимает оба формата', () => {
    expect(parseYtdlpProgress('PROGRESS  42.7%')).toBe(42);
    expect(parseYtdlpProgress('[download]  99.9% of 1.2GiB at 5MiB/s')).toBe(99);
    expect(parseYtdlpProgress('[info] Downloading format 313+251')).toBeUndefined();
  });
});
