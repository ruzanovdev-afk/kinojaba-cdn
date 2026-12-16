import { describe, expect, it } from 'vitest';
import { createOrchestratorClient, OrchestratorError } from './orchestrator.ts';

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { f, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const task = { id: 't1', src: 'https://youtu.be/x', prefix: 'trailers/movie/1/ru', status: 'pending', attempts: 0, created: '2026-12-17T00:00:00Z' };

function client(f: typeof fetch) {
  return createOrchestratorClient({ baseUrl: 'https://control.example.com/', token: 'secret-token', fetch: f });
}

describe('createTask', () => {
  it('отправляет задачу с токеном и возвращает её', async () => {
    const { f, calls } = fakeFetch(() => json(201, { task }));
    const r = await client(f).createTask({ src: 'https://youtu.be/x', prefix: 'trailers/movie/1/ru', limits: { maxHeight: 1080 }, hls: { heights: [1080, 720] } });

    expect(r).toEqual({ created: true, task });
    expect(calls[0]!.url).toBe('https://control.example.com/tasks');
    expect(calls[0]!.init.method).toBe('POST');
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer secret-token');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      src: 'https://youtu.be/x',
      prefix: 'trailers/movie/1/ru',
      limits: { maxHeight: 1080 },
      hls: { heights: [1080, 720] },
    });
  });

  it('409 это «уже в работе», а не ошибка', async () => {
    const { f } = fakeFetch(() => json(409, { title: 'Conflict' }));
    expect(await client(f).createTask({ src: 'x', prefix: 'a' })).toEqual({ created: false, reason: 'in-progress' });
  });

  it('401 и 403 это ошибка настройки', async () => {
    for (const status of [401, 403]) {
      const { f } = fakeFetch(() => json(status, {}));
      await expect(client(f).createTask({ src: 'x', prefix: 'a' })).rejects.toMatchObject({ kind: 'unauthorized', status });
    }
  });

  it('422 это отклонённый запрос с причиной', async () => {
    const { f } = fakeFetch(() => json(422, { detail: 'validation failed', errors: [{ location: 'body.hls.heights', message: 'expected length >= 1' }] }));
    const err = await client(f).createTask({ src: 'x', prefix: 'a' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrchestratorError);
    expect(err).toMatchObject({ kind: 'invalid', status: 422 });
    expect((err as Error).message).toContain('body.hls.heights');
  });

  it('5xx и сеть можно повторить позже', async () => {
    const { f } = fakeFetch(() => json(503, {}));
    await expect(client(f).createTask({ src: 'x', prefix: 'a' })).rejects.toMatchObject({ kind: 'unavailable', status: 503 });

    const broken = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(client(broken).createTask({ src: 'x', prefix: 'a' })).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('ответ без задачи считается сбоем', async () => {
    const { f } = fakeFetch(() => json(201, {}));
    await expect(client(f).createTask({ src: 'x', prefix: 'a' })).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('токен не попадает в сообщения об ошибках', async () => {
    const messages: string[] = [];
    for (const status of [401, 403, 422, 500, 503]) {
      const { f } = fakeFetch(() => json(status, { detail: 'something went wrong' }));
      messages.push(((await client(f).createTask({ src: 'x', prefix: 'a' }).catch((e: Error) => e)) as Error).message);
    }
    const down = (async () => {
      throw new Error('connect ECONNREFUSED 10.0.0.1:443');
    }) as unknown as typeof fetch;
    messages.push(((await client(down).listTasks().catch((e: Error) => e)) as Error).message);

    expect(messages).toHaveLength(6);
    for (const m of messages) expect(m).not.toContain('secret-token');
  });
});

describe('listTasks', () => {
  it('просит только задачи с префиксом', async () => {
    const { f, calls } = fakeFetch(() => json(200, { tasks: [task] }));
    expect(await client(f).listTasks({ prefix: 'trailers' })).toEqual([task]);
    expect(calls[0]!.url).toBe('https://control.example.com/tasks?prefix=trailers');
    expect(calls[0]!.init.method).toBe('GET');
    expect(calls[0]!.init.body).toBeUndefined();
  });

  it('без префикса просит всё', async () => {
    const { f, calls } = fakeFetch(() => json(200, { tasks: [] }));
    expect(await client(f).listTasks()).toEqual([]);
    expect(calls[0]!.url).toBe('https://control.example.com/tasks');
  });

  it('экранирует префикс в адресе', async () => {
    const { f, calls } = fakeFetch(() => json(200, { tasks: [] }));
    await client(f).listTasks({ prefix: 'a b&c=d' });
    expect(calls[0]!.url).toBe('https://control.example.com/tasks?prefix=a%20b%26c%3Dd');
  });

  it('ответ без списка считается сбоем, а 401 ошибкой настройки', async () => {
    await expect(client(fakeFetch(() => json(200, {})).f).listTasks()).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(client(fakeFetch(() => json(401, {})).f).listTasks()).rejects.toMatchObject({ kind: 'unauthorized' });
  });
});
