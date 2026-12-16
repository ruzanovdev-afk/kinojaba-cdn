import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.ts';

const base = { DATABASE_URL: 'postgres://u:p@localhost/db' };

describe('parseEnv: трейлеры', () => {
  it('по умолчанию трейлеры выключены и ничего не требуют', () => {
    const e = parseEnv(base);
    expect(e.TRAILERS_ENABLED).toBe(false);
    expect(e.ORCHESTRATOR_URL).toBeUndefined();
    expect(e.TRAILERS_LANGUAGES).toEqual(['ru', 'en']);
    expect(e.TRAILERS_MAX_HEIGHT).toBe(1080);
    expect(e.TRAILERS_HLS_HEIGHTS).toEqual([1080, 720, 480]);
    expect(e.TRAILERS_MAX_INFLIGHT).toBe(20);
    expect(e.TRAILERS_DAILY_LIMIT).toBe(300);
  });

  it('пустые строки из .env означают «не задано»', () => {
    const e = parseEnv({ ...base, ORCHESTRATOR_URL: '', ORCHESTRATOR_TOKEN: '', PUBLIC_BASE_URL: '' });
    expect(e.ORCHESTRATOR_URL).toBeUndefined();
    expect(e.ORCHESTRATOR_TOKEN).toBeUndefined();
    expect(e.PUBLIC_BASE_URL).toBeUndefined();
  });

  it('при включении нужны адрес и токен оркестратора, ошибки собираются сразу', () => {
    expect(() => parseEnv({ ...base, TRAILERS_ENABLED: 'true' })).toThrow(/ORCHESTRATOR_URL[\s\S]*ORCHESTRATOR_TOKEN/);
    expect(() => parseEnv({ ...base, TRAILERS_ENABLED: 'true', ORCHESTRATOR_URL: 'https://c.example.com' })).toThrow(/ORCHESTRATOR_TOKEN/);
  });

  it('полная настройка принимается', () => {
    const e = parseEnv({
      ...base,
      TRAILERS_ENABLED: 'true',
      ORCHESTRATOR_URL: 'https://control.example.com',
      ORCHESTRATOR_TOKEN: 'secret',
      PUBLIC_BASE_URL: 'https://cdn.example.com',
      TRAILERS_LANGUAGES: ' RU , en ',
      TRAILERS_HLS_HEIGHTS: '720, 360',
      TRAILERS_MAX_HEIGHT: '720',
    });
    expect(e.TRAILERS_ENABLED).toBe(true);
    expect(e.TRAILERS_LANGUAGES).toEqual(['ru', 'en']);
    expect(e.TRAILERS_HLS_HEIGHTS).toEqual([720, 360]);
    expect(e.TRAILERS_MAX_HEIGHT).toBe(720);
  });

  it('отклоняет плохие значения', () => {
    for (const bad of [
      { TRAILERS_HLS_HEIGHTS: '' },
      { TRAILERS_HLS_HEIGHTS: '1080,abc' },
      { TRAILERS_HLS_HEIGHTS: '100' },
      { TRAILERS_HLS_HEIGHTS: '5000' },
      { TRAILERS_HLS_HEIGHTS: '1080,720,480,360,240,144,2160' },
      { TRAILERS_MAX_HEIGHT: '50' },
      { TRAILERS_MAX_INFLIGHT: '0' },
      { TRAILERS_ENABLED: 'yes' },
      { ORCHESTRATOR_URL: 'not a url' },
      { PUBLIC_BASE_URL: 'cdn.example.com' },
    ]) {
      expect(() => parseEnv({ ...base, ...bad }), JSON.stringify(bad)).toThrow(/Некорректные переменные/);
    }
  });
});
