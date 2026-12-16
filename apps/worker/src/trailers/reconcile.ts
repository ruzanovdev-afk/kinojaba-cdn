import { and, eq, isNull } from 'drizzle-orm';
import {
  createOrchestratorClient,
  db,
  env,
  isYoutubeBlock,
  OrchestratorError,
  sharedRedis,
  startCooldown,
  trailerPrefix,
  TRAILERS_ROOT,
  trailers,
  trailersBlocked,
  youtubeUrl,
  type CreateTaskInput,
  type OrchestratorClient,
  type OrchestratorTask,
  type Trailer,
} from '@kcdn/core';

/** Сколько раз трейлер может не получиться (ошибка воркера, потеря задачи), прежде чем станет failed. */
export const MAX_FAILURES = 3;

const SYNC_LOCK_KEY = 'kcdn:trailers:sync-lock';

export type Decision =
  /** Задача завершилась: результат лежит по префиксу. */
  | { id: number; action: 'ready'; taskId: string }
  /** Задача провалилась или пропала: вернуть в очередь постановки (task_id пуст) с новым числом неудач. */
  | { id: number; action: 'retry'; attempts: number; error: string }
  /** Неудач слишком много: больше не пробуем. */
  | { id: number; action: 'failed'; attempts: number; error: string }
  /** Задача идёт (pending, running): запомнить её id. */
  | { id: number; action: 'track'; taskId: string };

type Row = Pick<Trailer, 'id' | 'tmdbKind' | 'tmdbId' | 'language' | 'taskId' | 'attempts'>;

/**
 * Сопоставляет трейлеры в работе с задачами оркестратора. Чистая функция: решает, что записать, ничего не пишет.
 * `blocked` истинно, если провал вызван блокировкой YouTube: тогда включается общая пауза, а неудача не засчитывается
 * (ролик не виноват).
 *
 * Задача ищется по id, который мы запомнили, а если его нет (запомнить не успели), по префиксу: самая новая.
 * Строка без задачи и без task_id ещё не отправлялась, ею занимается доставка. Строка с task_id, задачи которой
 * больше нет в списке, потеряна (оркестратор перезапускали; состояние у него в памяти).
 */
export function decide(rows: readonly Row[], tasks: readonly OrchestratorTask[]): { decisions: Decision[]; blocked: boolean } {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const newestByPrefix = new Map<string, OrchestratorTask>();
  for (const t of tasks) {
    const cur = newestByPrefix.get(t.prefix);
    if (!cur || t.created > cur.created) newestByPrefix.set(t.prefix, t);
  }

  const decisions: Decision[] = [];
  let blocked = false;

  for (const row of rows) {
    const prefix = trailerPrefix(row.tmdbKind, row.tmdbId, row.language);
    const task = (row.taskId ? byId.get(row.taskId) : undefined) ?? newestByPrefix.get(prefix);

    if (!task) {
      if (row.taskId) {
        decisions.push(fail(row, 'задача пропала из оркестратора (его перезапускали?)'));
      }
      continue; // task_id пуст: ещё не отправлялась
    }

    switch (task.status) {
      case 'done':
        decisions.push({ id: row.id, action: 'ready', taskId: task.id });
        break;
      case 'failed':
      case 'cancelled': {
        const error = task.error || `задача ${task.status}`;
        if (isYoutubeBlock(error)) {
          blocked = true;
          decisions.push({ id: row.id, action: 'retry', attempts: row.attempts, error });
        } else {
          decisions.push(fail(row, error));
        }
        break;
      }
      default: // pending, running, cancelling
        if (row.taskId !== task.id) decisions.push({ id: row.id, action: 'track', taskId: task.id });
    }
  }

  return { decisions, blocked };
}

function fail(row: Row, error: string): Decision {
  const attempts = row.attempts + 1;
  return attempts >= MAX_FAILURES ? { id: row.id, action: 'failed', attempts, error } : { id: row.id, action: 'retry', attempts, error };
}

/** Что отправить оркестратору для строки трейлера. */
export function taskFor(row: Pick<Trailer, 'tmdbKind' | 'tmdbId' | 'language' | 'youtubeKey'>, e = env()): CreateTaskInput {
  return {
    src: youtubeUrl(row.youtubeKey),
    prefix: trailerPrefix(row.tmdbKind, row.tmdbId, row.language),
    limits: { maxHeight: e.TRAILERS_MAX_HEIGHT },
    hls: { heights: e.TRAILERS_HLS_HEIGHTS, segmentSeconds: 6 },
  };
}

export type DispatchOutcome =
  | { row: number; result: 'created'; taskId: string }
  | { row: number; result: 'in-progress' }
  | { row: number; result: 'rejected'; error: string };

/**
 * Отправляет оркестратору задачи для строк, которых там ещё нет. Останавливается на первой ошибке доступа или сети:
 * оркестратор недоступен, остальным строкам лучше подождать до следующего тика. Отклонённая задача (422) это наша
 * ошибка в данных: строка получает причину, остальные продолжают.
 */
export async function dispatch(
  client: OrchestratorClient,
  rows: readonly Pick<Trailer, 'id' | 'tmdbKind' | 'tmdbId' | 'language' | 'youtubeKey'>[],
  e = env(),
): Promise<{ outcomes: DispatchOutcome[]; stopped?: OrchestratorError }> {
  const outcomes: DispatchOutcome[] = [];

  for (const row of rows) {
    try {
      const r = await client.createTask(taskFor(row, e));
      outcomes.push(r.created ? { row: row.id, result: 'created', taskId: r.task.id } : { row: row.id, result: 'in-progress' });
    } catch (err) {
      if (!(err instanceof OrchestratorError)) throw err;
      if (err.kind === 'invalid') {
        outcomes.push({ row: row.id, result: 'rejected', error: err.message });
        continue;
      }
      return { outcomes, stopped: err };
    }
  }

  return { outcomes };
}

export function orchestratorClient(): OrchestratorClient {
  const e = env();
  if (!e.ORCHESTRATOR_URL || !e.ORCHESTRATOR_TOKEN) throw new Error('ORCHESTRATOR_URL и ORCHESTRATOR_TOKEN не заданы');
  return createOrchestratorClient({ baseUrl: e.ORCHESTRATOR_URL, token: e.ORCHESTRATOR_TOKEN });
}

/**
 * Один тик: сверить трейлеры в работе со списком задач оркестратора, затем отправить недоставленные.
 * Идемпотентен и безопасен при перезапусках: вся «память» в таблице trailers и в оркестраторе.
 */
export async function syncTrailers(log: (msg: string) => void, client: OrchestratorClient = orchestratorClient()): Promise<void> {
  const redis = sharedRedis();
  const token = `${process.pid}-${Date.now()}`;
  // Один тик на кластер: два параллельных увидели бы одну и ту же строку недоставленной и поставили задачу дважды.
  if ((await redis.set(SYNC_LOCK_KEY, token, 'PX', 60_000, 'NX')) !== 'OK') return;

  try {
    const active = await db().select().from(trailers).where(eq(trailers.status, 'queued'));
    if (active.length === 0) return;

    let tasks: OrchestratorTask[];
    try {
      tasks = await client.listTasks({ prefix: TRAILERS_ROOT });
    } catch (err) {
      log(`трейлеры: список задач недоступен: ${(err as Error).message}`);
      return;
    }

    const { decisions, blocked } = decide(active, tasks);

    for (const d of decisions) await apply(d);

    if (blocked) {
      const until = await startCooldown();
      log(`трейлеры: YouTube блокирует загрузку, пауза до ${new Date(until).toISOString()}`);
    }

    const counts = { ready: 0, retry: 0, failed: 0 };
    for (const d of decisions) if (d.action !== 'track') counts[d.action]++;
    if (counts.ready || counts.retry || counts.failed) {
      log(`трейлеры: готово ${counts.ready}, на повтор ${counts.retry}, провалено ${counts.failed}`);
    }

    // Доставка: строки без задачи, пока нет паузы.
    const reason = await trailersBlocked();
    if (reason) return;

    const pending = await db()
      .select()
      .from(trailers)
      .where(and(eq(trailers.status, 'queued'), isNull(trailers.taskId)));
    if (pending.length === 0) return;

    const { outcomes, stopped } = await dispatch(client, pending);
    for (const o of outcomes) {
      if (o.result === 'created') {
        await db().update(trailers).set({ taskId: o.taskId, error: null }).where(eq(trailers.id, o.row));
      } else if (o.result === 'rejected') {
        await db().update(trailers).set({ status: 'failed', error: o.error }).where(eq(trailers.id, o.row));
      }
    }

    const created = outcomes.filter((o) => o.result === 'created').length;
    if (created) log(`трейлеры: отправлено оркестратору ${created}`);
    if (stopped) {
      log(`трейлеры: доставка остановлена: ${stopped.message}`);
      // Ошибка настройки (токен, allowlist) должна быть заметна, а не тонуть среди сетевых сбоев.
      if (stopped.kind === 'unauthorized') console.error('[trailers] оркестратор отказал в доступе; постановка трейлеров не работает');
    }
  } finally {
    if ((await redis.get(SYNC_LOCK_KEY)) === token) await redis.del(SYNC_LOCK_KEY);
  }
}

async function apply(d: Decision): Promise<void> {
  const where = eq(trailers.id, d.id);
  switch (d.action) {
    case 'ready':
      await db().update(trailers).set({ status: 'ready', taskId: d.taskId, error: null, readyAt: new Date() }).where(where);
      break;
    case 'failed':
      await db().update(trailers).set({ status: 'failed', attempts: d.attempts, error: d.error }).where(where);
      break;
    case 'retry':
      await db().update(trailers).set({ taskId: null, attempts: d.attempts, error: d.error }).where(where);
      break;
    case 'track':
      await db().update(trailers).set({ taskId: d.taskId }).where(where);
      break;
  }
}
