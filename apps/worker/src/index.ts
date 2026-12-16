import { type Job, Worker } from 'bullmq';
import {
  closeDb,
  closeQueues,
  env,
  QUEUES,
  redisConnection,
  type TmdbJob,
  type TmdbKind,
  TMDB_KINDS,
  tmdbQueue,
  type TrailersJob,
  trailersQueue,
} from '@kcdn/core';
import { processItem, startCrawler } from './tmdb/crawler.ts';
import { resetItem, syncChanges, syncExports, syncReference } from './tmdb/sync.ts';
import { planTrailers } from './trailers/planner.ts';
import { syncTrailers } from './trailers/reconcile.ts';

env(); // падаем сразу, если конфиг неполный

async function processTmdb(job: Job<TmdbJob>): Promise<void> {
  const say = (m: string) => {
    console.log(`[tmdb:${job.data.type}] ${m}`);
    void job.log(m);
  };
  const data = job.data;
  switch (data.type) {
    case 'exports':
      return syncExports(say);
    case 'changes':
      return syncChanges(say);
    case 'reference':
      return syncReference(say);
    case 'refresh-item': {
      if (!TMDB_KINDS.includes(data.kind as TmdbKind)) throw new Error(`Неизвестный вид ${data.kind}`);
      const ref = await resetItem(data.kind as TmdbKind, data.id);
      if (!ref) throw new Error(`Нет записи ${data.kind}/${data.id}`);
      say(`${data.kind}/${data.id}: ${await processItem(ref)}`);
      return;
    }
  }
}

const worker = new Worker<TmdbJob>(QUEUES.tmdb, processTmdb, {
  connection: redisConnection(),
  // Выгрузки и changes последовательно; перепарсинг отдельных записей не ждёт их долго.
  concurrency: 2,
  lockDuration: 300_000,
});

// Расписание синхронизации каталога (UTC). Idempotent: повторный upsert не плодит дублей.
if (env().TMDB_TOKEN) {
  const q = tmdbQueue();
  await q.upsertJobScheduler('tmdb-exports', { pattern: '15 9 * * *', tz: 'UTC' }, { name: 'exports', data: { type: 'exports' } });
  await q.upsertJobScheduler('tmdb-changes', { pattern: '45 */6 * * *', tz: 'UTC' }, { name: 'changes', data: { type: 'changes' } });
  await q.upsertJobScheduler('tmdb-reference', { pattern: '0 8 * * 1', tz: 'UTC' }, { name: 'reference', data: { type: 'reference' } });
} else {
  console.warn('TMDB_TOKEN не задан — синхронизация каталога и краулер ждут токена');
}

// Трейлеры: подбор записей и сверка с оркестратором воркеров. Включается TRAILERS_ENABLED; выключенные расписания
// снимаются, чтобы в Redis не оставались задачи без обработчика.
async function processTrailers(job: Job<TrailersJob>): Promise<void> {
  const say = (m: string) => {
    console.log(`[trailers:${job.data.type}] ${m}`);
    void job.log(m);
  };
  if (job.data.type === 'plan') {
    await planTrailers(say);
    await syncTrailers(say); // сразу отправить заведённое, не ждать следующего тика
    return;
  }
  await syncTrailers(say);
}

const trailerJobOptions = { attempts: 1, removeOnComplete: 20, removeOnFail: 100 };
let trailersWorker: Worker<TrailersJob> | undefined;
if (env().TRAILERS_ENABLED) {
  const tq = trailersQueue();
  await tq.upsertJobScheduler('trailers-plan', { every: 5 * 60_000 }, { name: 'plan', data: { type: 'plan' }, opts: trailerJobOptions });
  await tq.upsertJobScheduler('trailers-sync', { every: 10_000 }, { name: 'sync', data: { type: 'sync' }, opts: trailerJobOptions });
  trailersWorker = new Worker<TrailersJob>(QUEUES.trailers, processTrailers, { connection: redisConnection(), concurrency: 1 });
  trailersWorker.on('error', (err) => console.error('воркер трейлеров:', err));
} else {
  const tq = trailersQueue();
  await tq.removeJobScheduler('trailers-plan');
  await tq.removeJobScheduler('trailers-sync');
}

const crawler = startCrawler((m) => console.log(m));

worker.on('ready', () => console.log(`воркер ${worker.name} готов`));
worker.on('error', (err) => console.error(`воркер ${worker.name}:`, err));

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: дожидаюсь текущих задач…`);
  // Незавершённые задачи после рестарта подхватит BullMQ как stalled.
  await Promise.all([crawler.stop(), worker.close(), trailersWorker?.close()]);
  await closeQueues();
  await closeDb();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
