import { describe, expect, it } from 'vitest';
import { computeLadder } from '@kcdn/core';
import { buildHlsArgs, parseProbe, parseProgressLine } from './media.ts';

const probeJson = (extra: object = {}) =>
  JSON.stringify({
    streams: [
      { codec_type: 'video', width: 1920, height: 1080, avg_frame_rate: '30000/1001', ...extra },
      { codec_type: 'audio' },
    ],
    format: { duration: '12.5', size: '1000' },
  });

describe('parseProbe', () => {
  it('читает размер, fps, длительность и звук', () => {
    expect(parseProbe(probeJson())).toEqual({
      durationSec: 12.5,
      width: 1920,
      height: 1080,
      fps: 29.97,
      hasAudio: true,
      sizeBytes: 1000,
    });
  });

  it('учитывает поворот с телефона', () => {
    const p = parseProbe(probeJson({ side_data_list: [{ rotation: -90 }] }));
    expect([p.width, p.height]).toEqual([1080, 1920]);
  });

  it('без видео — понятная ошибка', () => {
    expect(() => parseProbe(JSON.stringify({ streams: [{ codec_type: 'audio' }], format: { duration: '1' } }))).toThrow(
      'нет видеодорожки',
    );
  });
});

describe('buildHlsArgs', () => {
  const probe = parseProbe(probeJson());
  const rungs = computeLadder(probe.width, probe.height, probe.fps);
  const args = buildHlsArgs('in.mkv', 'out', rungs, probe);

  it('по варианту на ступень, со звуком', () => {
    const map = args[args.indexOf('-var_stream_map') + 1];
    expect(map).toBe('v:0,a:0,name:240p v:1,a:1,name:360p v:2,a:2,name:480p v:3,a:3,name:720p v:4,a:4,name:1080p');
    expect(args.filter((a) => a === '0:a:0')).toHaveLength(5);
  });

  it('ключевые кадры по сетке сегментов', () => {
    expect(args).toContain('expr:gte(t,n_forced*4)');
    expect(args[args.indexOf('-sc_threshold') + 1]).toBe('0');
  });

  it('без звука нет аудио-маппинга', () => {
    const silent = buildHlsArgs('in.mkv', 'out', rungs, { ...probe, hasAudio: false });
    expect(silent).not.toContain('0:a:0');
    expect(silent[silent.indexOf('-var_stream_map') + 1]).not.toContain('a:');
  });
});

describe('parseProgressLine', () => {
  it('считает процент и игнорирует прочие строки', () => {
    expect(parseProgressLine('out_time_us=5000000', 10)).toBe(50);
    expect(parseProgressLine('out_time_us=99000000', 10)).toBe(100);
    expect(parseProgressLine('frame=12', 10)).toBeUndefined();
  });
});
