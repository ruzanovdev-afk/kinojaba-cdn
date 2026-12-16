/**
 * Клиент Control API оркестратора воркеров (kinojaba-worker): ставит задачи и читает список.
 * Только fetch, без зависимостей. Токен в сообщения об ошибках и в логи не попадает.
 */

export type OrchestratorTaskStatus = 'pending' | 'running' | 'cancelling' | 'cancelled' | 'done' | 'failed';

export interface OrchestratorTask {
  id: string;
  src: string;
  prefix: string;
  status: OrchestratorTaskStatus;
  workerName?: string;
  /** Причина, если задача failed (или отменена по аренде). */
  error?: string;
  attempts: number;
  created: string;
}

export interface CreateTaskInput {
  src: string;
  prefix: string;
  limits?: { maxHeight?: number; maxFileSize?: number };
  hls?: { heights: number[]; segmentSeconds?: number };
}

export type CreateTaskResult =
  | { created: true; task: OrchestratorTask }
  /** Задача с таким или вложенным префиксом уже в работе (409): так и должно быть при повторной постановке. */
  | { created: false; reason: 'in-progress' };

export type OrchestratorErrorKind =
  /** Неверный токен или адрес не в allowlist: ошибка настройки, повтор не поможет. */
  | 'unauthorized'
  /** Оркестратор отклонил значения (422): ошибка в нашем запросе. */
  | 'invalid'
  /** Сеть, таймаут, 5xx: можно повторить позже. */
  | 'unavailable';

export class OrchestratorError extends Error {
  constructor(
    readonly kind: OrchestratorErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'OrchestratorError';
  }
}

export interface OrchestratorClient {
  createTask(input: CreateTaskInput): Promise<CreateTaskResult>;
  /** Задачи с префиксом (сам префикс или вложенные); без префикса все. */
  listTasks(opts?: { prefix?: string }): Promise<OrchestratorTask[]>;
}

export interface OrchestratorOptions {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  /** Подмена fetch (тесты). */
  fetch?: typeof fetch;
}

export function createOrchestratorClient(opts: OrchestratorOptions): OrchestratorClient {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 15_000;

  async function request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response> {
    try {
      return await doFetch(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${opts.token}`,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      // Текст ошибки fetch бывает с адресом, но без токена: оставляем только причину.
      const reason = err instanceof Error ? err.message : String(err);
      throw new OrchestratorError('unavailable', `оркестратор недоступен: ${reason}`);
    }
  }

  /** Короткая причина из ответа Huma (`detail`/`errors`), без тела целиком. */
  async function detail(res: Response): Promise<string> {
    try {
      const j = (await res.json()) as { detail?: string; errors?: { message?: string; location?: string }[] };
      const first = j.errors?.[0];
      return [j.detail, first ? `${first.location ?? ''} ${first.message ?? ''}`.trim() : ''].filter(Boolean).join(': ');
    } catch {
      return '';
    }
  }

  async function fail(res: Response): Promise<never> {
    const d = await detail(res);
    if (res.status === 401 || res.status === 403) {
      throw new OrchestratorError(
        'unauthorized',
        `оркестратор отказал (${res.status}): проверьте ORCHESTRATOR_TOKEN и CONTROL_ALLOW_IPS на стороне оркестратора`,
        res.status,
      );
    }
    if (res.status === 422 || res.status === 400) {
      throw new OrchestratorError('invalid', `оркестратор отклонил запрос (${res.status})${d ? `: ${d}` : ''}`, res.status);
    }
    throw new OrchestratorError('unavailable', `оркестратор ответил ${res.status}${d ? `: ${d}` : ''}`, res.status);
  }

  return {
    async createTask(input) {
      const res = await request('POST', '/tasks', input);
      if (res.status === 409) return { created: false, reason: 'in-progress' };
      if (!res.ok) return fail(res);
      const body = (await res.json()) as { task?: OrchestratorTask };
      if (!body.task?.id) throw new OrchestratorError('unavailable', 'оркестратор вернул ответ без задачи', res.status);
      return { created: true, task: body.task };
    },

    async listTasks(o = {}) {
      const qs = o.prefix ? `?prefix=${encodeURIComponent(o.prefix)}` : '';
      const res = await request('GET', `/tasks${qs}`);
      if (!res.ok) return fail(res);
      const body = (await res.json()) as { tasks?: OrchestratorTask[] };
      if (!Array.isArray(body.tasks)) throw new OrchestratorError('unavailable', 'оркестратор вернул список без tasks', res.status);
      return body.tasks;
    },
  };
}
