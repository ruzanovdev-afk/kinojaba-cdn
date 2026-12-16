import { describe, expect, it } from 'vitest';
import { OrchestratorError, type CreateTaskResult, type OrchestratorClient, type OrchestratorTask } from '@kcdn/core';
import { decide, dispatch, MAX_FAILURES, taskFor } from './reconcile.ts';

let seq = 0;
const row = (o: Partial<Parameters<typeof decide>[0][number]> = {}) => ({
  id: ++seq,
  tmdbKind: 'movie' as const,
  tmdbId: 603,
  language: 'ru',
  taskId: null as string | null,
  attempts: 0,
  ...o,
});

const task = (o: Partial<OrchestratorTask> = {}): OrchestratorTask => ({
  id: 't1',
  src: 'https://www.youtube.com/watch?v=abc',
  prefix: 'trailers/movie/603/ru',
  status: 'pending',
  attempts: 1,
  created: '2026-12-17T10:00:00Z',
  ...o,
});

describe('decide', () => {
  it('завершённая задача делает трейлер готовым', () => {
    const r = row({ taskId: 't1' });
    expect(decide([r], [task({ status: 'done' })]).decisions).toEqual([{ id: r.id, action: 'ready', taskId: 't1' }]);
  });

  it('идущая задача только запоминается, если её id ещё не записан', () => {
    const a = row({ taskId: null });
    const b = row({ tmdbId: 1, taskId: 't2' });
    const tasks = [
      task({ id: 't1', status: 'running' }),
      task({ id: 't2', prefix: 'trailers/movie/1/ru', status: 'pending' }),
    ];
    expect(decide([a, b], tasks).decisions).toEqual([{ id: a.id, action: 'track', taskId: 't1' }]);
  });

  it('строка без задачи и без task_id ждёт доставки и решений не порождает', () => {
    expect(decide([row()], []).decisions).toEqual([]);
  });

  it('пропавшая задача (оркестратор перезапускали) возвращается в очередь постановки', () => {
    const r = row({ taskId: 'gone', attempts: 0 });
    expect(decide([r], []).decisions).toEqual([
      { id: r.id, action: 'retry', attempts: 1, error: expect.stringContaining('пропала') },
    ]);
  });

  it('провал засчитывается, а после MAX_FAILURES трейлер становится failed', () => {
    const first = row({ taskId: 't1', attempts: 0 });
    const last = row({ tmdbId: 2, taskId: 't2', attempts: MAX_FAILURES - 1 });
    const tasks = [
      task({ id: 't1', status: 'failed', error: 'ERROR: Video unavailable' }),
      task({ id: 't2', prefix: 'trailers/movie/2/ru', status: 'failed', error: 'ERROR: Video unavailable' }),
    ];
    const { decisions } = decide([first, last], tasks);
    expect(decisions[0]).toEqual({ id: first.id, action: 'retry', attempts: 1, error: 'ERROR: Video unavailable' });
    expect(decisions[1]).toEqual({ id: last.id, action: 'failed', attempts: MAX_FAILURES, error: 'ERROR: Video unavailable' });
  });

  it('отменённая задача без причины получает понятный текст', () => {
    const r = row({ taskId: 't1' });
    const { decisions } = decide([r], [task({ status: 'cancelled' })]);
    expect(decisions[0]).toMatchObject({ action: 'retry', error: 'задача cancelled' });
  });

  it('блокировка YouTube включает паузу и не засчитывается как неудача', () => {
    const r = row({ taskId: 't1', attempts: MAX_FAILURES - 1 });
    const out = decide([r], [task({ status: 'failed', error: 'ERROR: [youtube] abc: Sign in to confirm you’re not a bot' })]);
    expect(out.blocked).toBe(true);
    expect(out.decisions).toEqual([{ id: r.id, action: 'retry', attempts: MAX_FAILURES - 1, error: expect.stringContaining('not a bot') }]);
  });

  it('обычный провал паузу не включает', () => {
    const out = decide([row({ taskId: 't1' })], [task({ status: 'failed', error: 'ERROR: Private video' })]);
    expect(out.blocked).toBe(false);
  });

  it('ищет по запомненному id, иначе по префиксу берёт самую новую задачу', () => {
    const r = row({ taskId: null });
    const tasks = [
      task({ id: 'old', status: 'failed', error: 'ERROR: Video unavailable', created: '2026-12-17T09:00:00Z' }),
      task({ id: 'new', status: 'done', created: '2026-12-17T11:00:00Z' }),
    ];
    expect(decide([r], tasks).decisions).toEqual([{ id: r.id, action: 'ready', taskId: 'new' }]);
  });

  it('запомненный id важнее более новой задачи с тем же префиксом', () => {
    const r = row({ taskId: 'mine' });
    const tasks = [
      task({ id: 'mine', status: 'running', created: '2026-12-17T09:00:00Z' }),
      task({ id: 'newer', status: 'failed', error: 'x', created: '2026-12-17T11:00:00Z' }),
    ];
    expect(decide([r], tasks).decisions).toEqual([]);
  });

  it('чужие префиксы в списке не мешают', () => {
    const r = row({ taskId: null });
    expect(decide([r], [task({ prefix: 'trailers/tv/603/ru', status: 'done' }), task({ id: 'x', prefix: 'movies/dune', status: 'done' })]).decisions).toEqual([]);
  });
});

describe('taskFor', () => {
  it('собирает задачу из строки и настроек', () => {
    const e = { TRAILERS_MAX_HEIGHT: 720, TRAILERS_HLS_HEIGHTS: [720, 480] } as Parameters<typeof taskFor>[1];
    expect(taskFor({ tmdbKind: 'tv', tmdbId: 1399, language: 'en', youtubeKey: 'abcDEF12345' }, e)).toEqual({
      src: 'https://www.youtube.com/watch?v=abcDEF12345',
      prefix: 'trailers/tv/1399/en',
      limits: { maxHeight: 720 },
      hls: { heights: [720, 480], segmentSeconds: 6 },
    });
  });
});

describe('dispatch', () => {
  const rows = [1, 2, 3].map((n) => ({ id: n, tmdbKind: 'movie' as const, tmdbId: n, language: 'ru', youtubeKey: `key${n}abcdef` }));
  const e = { TRAILERS_MAX_HEIGHT: 1080, TRAILERS_HLS_HEIGHTS: [1080] } as Parameters<typeof dispatch>[2];

  function client(handler: (input: { prefix: string }, n: number) => CreateTaskResult | Error): OrchestratorClient & { prefixes: string[] } {
    const prefixes: string[] = [];
    return {
      prefixes,
      async createTask(input) {
        prefixes.push(input.prefix);
        const r = handler(input, prefixes.length);
        if (r instanceof Error) throw r;
        return r;
      },
      async listTasks() {
        return [];
      },
    };
  }

  it('отправляет все строки и возвращает id задач', async () => {
    const c = client((i, n) => ({ created: true, task: task({ id: `task${n}`, prefix: i.prefix }) }));
    const out = await dispatch(c, rows, e);
    expect(out.stopped).toBeUndefined();
    expect(out.outcomes).toEqual([
      { row: 1, result: 'created', taskId: 'task1' },
      { row: 2, result: 'created', taskId: 'task2' },
      { row: 3, result: 'created', taskId: 'task3' },
    ]);
  });

  it('409 это «уже в работе», остальные продолжаются', async () => {
    const c = client((_i, n) => (n === 2 ? { created: false, reason: 'in-progress' } : { created: true, task: task({ id: `t${n}` }) }));
    const out = await dispatch(c, rows, e);
    expect(out.outcomes.map((o) => o.result)).toEqual(['created', 'in-progress', 'created']);
  });

  it('отклонённая задача получает причину, остальные продолжаются', async () => {
    const c = client((_i, n) => (n === 1 ? new OrchestratorError('invalid', 'отклонён: hls.heights') : { created: true, task: task({ id: `t${n}` }) }));
    const out = await dispatch(c, rows, e);
    expect(out.outcomes[0]).toEqual({ row: 1, result: 'rejected', error: 'отклонён: hls.heights' });
    expect(out.outcomes).toHaveLength(3);
    expect(out.stopped).toBeUndefined();
  });

  it('недоступность и отказ в доступе останавливают доставку, уже отправленное сохраняется', async () => {
    for (const kind of ['unavailable', 'unauthorized'] as const) {
      const c = client((_i, n) => (n === 2 ? new OrchestratorError(kind, 'плохо') : { created: true, task: task({ id: `t${n}` }) }));
      const out = await dispatch(c, rows, e);
      expect(out.outcomes).toEqual([{ row: 1, result: 'created', taskId: 't1' }]);
      expect(out.stopped?.kind).toBe(kind);
      expect(c.prefixes).toHaveLength(2); // на третью строку не ходили
    }
  });

  it('посторонняя ошибка не глотается', async () => {
    const c = client(() => new TypeError('bug'));
    await expect(dispatch(c, rows, e)).rejects.toThrow('bug');
  });
});
