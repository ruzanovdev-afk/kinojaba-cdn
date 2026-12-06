import { type Job, UnrecoverableError, Worker } from 'bullmq';
import {
  closeDb,
  closeQueues,
  enqueueTranscode,
  env,
  type IngestJob,
  QUEUES,
  redisConnection,
  type TmdbJob,
  type TmdbKind,
  TMDB_KINDS,
  tmdbQueue,
  type TranscodeJob,
} from '@kcdn/core';
import { processItem, startCrawler } from './tmdb/crawler.ts';
import { resetItem, syncChanges, syncExports, syncReference } from './tmdb/sync.ts';
import { ingestUrl } from './ingest.ts';
import { transcodeVideo } from './transcode.ts';
import { getVideo, throttledProgress, updateVideo } from './videos.ts';

env(); // падаем сразу, если конфиг неполный

const log = (job: Job, msg: string) => {
  console.log(`[${job.queueName}:${job.data && (job.data as { videoId: string }).videoId}] ${msg}`);
  void job.log(msg);
};

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 4000);
const isLastAttempt = (job: Job, err: unknown) =>
  err instanceof UnrecoverableError || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

/** Ошибка: на последней попытке — статус failed, иначе ждём ретрая BullMQ. */
async function onError(job: Job, videoId: string, retryStatus: 'downloading' | 'queued', err: unknown) {
  const message = errorText(err);
  log(job, `ошибка (попытка ${job.attemptsMade + 1}): ${message}`);
  await updateVideo(videoId, isLastAttempt(job, err) ? { status: 'failed', error: message } : { status: retryStatus, error: message });
}

async function processIngest(job: Job<IngestJob>): Promise<void> {
  const { videoId } = job.data;
  const video = await getVideo(videoId);
  if (!video) return log(job, 'видео удалено — пропускаю');
  if (!video.sourceUrl) throw new Error('У видео нет ссылки на источник');

  await updateVideo(videoId, { status: 'downloading', progress: 0, error: null });
  try {
    const progress = throttledProgress(videoId, (p) => job.updateProgress(p));
    const result = await ingestUrl(videoId, video.sourceUrl, {
      onProgress: progress,
      onTitle: async (title) => {
        if (!video.title) await updateVideo(videoId, { title });
      },
      log: (m) => log(job, m),
    });
    await updateVideo(videoId, {
      status: 'queued',
      progress: 0,
      originalKey: result.originalKey,
      sizeBytes: result.sizeBytes,
    });
    await enqueueTranscode(videoId);
  } catch (err) {
    await onError(job, videoId, 'downloading', err);
    throw err;
  }
}

async function processTranscode(job: Job<TranscodeJob>): Promise<void> {
  const { videoId } = job.data;
  const video = await getVideo(videoId);
  if (!video) return log(job, 'видео удалено — пропускаю');
  if (!video.originalKey) throw new Error('У видео нет оригинала');

  await updateVideo(videoId, { status: 'transcoding', progress: 0, error: null });
  try {
    const result = await transcodeVideo(videoId, video.originalKey, {
      onProbe: (p) =>
        updateVideo(videoId, { durationSec: p.durationSec, width: p.width, height: p.height, fps: p.fps }),
      onProgress: throttledProgress(videoId, (p) => job.updateProgress(p)),
      log: (m) => log(job, m),
    });
    if (!(await getVideo(videoId))) return log(job, 'видео удалили во время транскодинга');
    await updateVideo(videoId, {
      status: 'ready',
      progress: 100,
      error: null,
      sizeBytes: result.probe.sizeBytes,
      hlsPrefix: result.hlsPrefix,
      posterKey: result.posterKey,
      renditions: result.renditions,
      readyAt: new Date(),
    });
    log(job, 'готово');
  } catch (err) {
    await onError(job, videoId, 'queued', err);
    throw err;
  }
}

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

const concurrency = (name: string, fallback: number) => Number(process.env[name] ?? fallback) || fallback;

/**
 * Роли процесса: ingest, transcode, tmdb (очередь синхронизаций + краулер).
 * По умолчанию — все; на выделенных серверах, например, WORKER_ROLES=transcode.
 */
const ROLES = ['ingest', 'transcode', 'tmdb'] as const;
type Role = (typeof ROLES)[number];
const roles = new Set<Role>(
  (process.env.WORKER_ROLES || ROLES.join(','))
    .split(',')
    .map((r) => r.trim())
    .filter((r): r is Role => {
      if ((ROLES as readonly string[]).includes(r)) return true;
      if (r) console.warn(`Неизвестная роль воркера «${r}» — пропускаю`);
      return false;
    }),
);
console.log(`роли воркера: ${[...roles].join(', ') || 'нет'}`);

const workers: Worker[] = [];
if (roles.has('ingest')) {
  workers.push(
    new Worker<IngestJob>(QUEUES.ingest, processIngest, {
      connection: redisConnection(),
      concurrency: concurrency('INGEST_CONCURRENCY', 2),
      // Скачивание с YouTube может идти долго — продлеваем lock чаще, чем истекает.
      lockDuration: 120_000,
    }),
  );
}
if (roles.has('transcode')) {
  workers.push(
    new Worker<TranscodeJob>(QUEUES.transcode, processTranscode, {
      connection: redisConnection(),
      // ffmpeg и так занимает все ядра; параллельность — числом контейнеров.
      concurrency: concurrency('TRANSCODE_CONCURRENCY', 1),
      lockDuration: 120_000,
    }),
  );
}
if (roles.has('tmdb')) {
  workers.push(
    new Worker<TmdbJob>(QUEUES.tmdb, processTmdb, {
      connection: redisConnection(),
      // Выгрузки и changes последовательно; перепарсинг отдельных записей не ждёт их долго.
      concurrency: 2,
      lockDuration: 300_000,
    }),
  );
  // Расписание синхронизации каталога (UTC). Idempotent: повторный upsert не плодит дублей.
  if (env().TMDB_TOKEN) {
    const q = tmdbQueue();
    await q.upsertJobScheduler('tmdb-exports', { pattern: '15 9 * * *', tz: 'UTC' }, { name: 'exports', data: { type: 'exports' } });
    await q.upsertJobScheduler('tmdb-changes', { pattern: '45 */6 * * *', tz: 'UTC' }, { name: 'changes', data: { type: 'changes' } });
    await q.upsertJobScheduler('tmdb-reference', { pattern: '0 8 * * 1', tz: 'UTC' }, { name: 'reference', data: { type: 'reference' } });
  } else {
    console.warn('TMDB_TOKEN не задан — синхронизация каталога и краулер ждут токена');
  }
}
const crawler = roles.has('tmdb') ? startCrawler((m) => console.log(m)) : { stop: async () => {} };

for (const w of workers) {
  w.on('ready', () => console.log(`воркер ${w.name} готов`));
  w.on('error', (err) => console.error(`воркер ${w.name}:`, err));
}

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: дожидаюсь текущих задач…`);
  // Незавершённые задачи после рестарта подхватит BullMQ как stalled.
  await Promise.all([crawler.stop(), ...workers.map((w) => w.close())]);
  await closeQueues();
  await closeDb();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
