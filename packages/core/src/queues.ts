import { Queue, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from './env.ts';
import type { VideoKind } from './status.ts';

export const QUEUES = {
  ingest: 'ingest',
  transcode: 'transcode',
  tmdb: 'tmdb',
  // Трейлеры идут своими очередями: их обрабатывают воркеры с ролью trailers,
  // поэтому тысячи трейлеров не задерживают ручные загрузки.
  trailerIngest: 'trailer-ingest',
  trailerTranscode: 'trailer-transcode',
  trailers: 'trailers',
} as const;

export const ingestQueueName = (kind: VideoKind = 'main') => (kind === 'trailer' ? QUEUES.trailerIngest : QUEUES.ingest);
export const transcodeQueueName = (kind: VideoKind = 'main') =>
  kind === 'trailer' ? QUEUES.trailerTranscode : QUEUES.transcode;

export interface IngestJob {
  videoId: string;
}
export interface TranscodeJob {
  videoId: string;
}

/** Для воркеров BullMQ требует maxRetriesPerRequest: null. */
export function redisConnection(): Redis {
  return new Redis(env().REDIS_URL, { maxRetriesPerRequest: null });
}

export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { age: 7 * 24 * 3600, count: 1000 },
  removeOnFail: { age: 30 * 24 * 3600 },
};

export type TmdbJob =
  | { type: 'exports' }
  | { type: 'changes' }
  | { type: 'reference' }
  | { type: 'refresh-item'; kind: string; id: number };

let connection: Redis | undefined;
const queues = new Map<string, Queue>();

function queue<T>(name: string): Queue<T> {
  connection ??= redisConnection();
  let q = queues.get(name);
  if (!q) {
    q = new Queue(name, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });
    queues.set(name, q);
  }
  return q as Queue<T>;
}

// ID задачи уникален на каждый запуск: повторный запуск после failed/completed
// не должен схлопнуться с сохранённой старой задачей.
const jobId = (kind: string, videoId: string) => `${kind}-${videoId}-${Date.now()}`;

export async function enqueueIngest(videoId: string, kind: VideoKind = 'main'): Promise<void> {
  await queue<IngestJob>(ingestQueueName(kind)).add('ingest', { videoId }, { jobId: jobId('ingest', videoId) });
}

export async function enqueueTranscode(videoId: string, kind: VideoKind = 'main'): Promise<void> {
  await queue<TranscodeJob>(transcodeQueueName(kind)).add('transcode', { videoId }, { jobId: jobId('transcode', videoId) });
}

export interface TrailersJob {
  type: 'plan';
}

/** Служебная очередь трейлеров: расписание планировщика и запуск «сейчас» из админки. */
/** Очередь по имени — для счётчиков задач в админке. */
export function queueByName(name: (typeof QUEUES)[keyof typeof QUEUES]): Queue {
  return queue(name);
}

export function trailersQueue(): Queue<TrailersJob> {
  return queue<TrailersJob>(QUEUES.trailers);
}

export async function enqueueTrailerPlan(): Promise<void> {
  await trailersQueue().add('plan', { type: 'plan' }, { jobId: `trailers-plan-${Date.now()}`, attempts: 1 });
}

/** Задачи синхронизации каталога: без ретраев по умолчанию — повтор будет по расписанию. */
export async function enqueueTmdb(job: TmdbJob): Promise<void> {
  const id = job.type === 'refresh-item' ? `${job.kind}-${job.id}` : job.type;
  await queue<TmdbJob>(QUEUES.tmdb).add(job.type, job, {
    jobId: `tmdb-${id}-${Date.now()}`,
    attempts: 2,
    backoff: { type: 'fixed', delay: 60_000 },
  });
}

export function tmdbQueue(): Queue<TmdbJob> {
  return queue<TmdbJob>(QUEUES.tmdb);
}

/** Общий Redis-клиент для служебных ключей (пауза краулера, счётчики). */
export function sharedRedis(): Redis {
  connection ??= redisConnection();
  return connection;
}

export const TMDB_PAUSED_KEY = 'kcdn:tmdb:paused';
export const TMDB_RATE_KEY = 'kcdn:tmdb:done';

/** Ручная пауза трейлеров (флаг), блокировка YouTube (значение — до какого времени, мс), счётчик за сутки. */
export const TRAILERS_PAUSED_KEY = 'kcdn:trailers:paused';
export const TRAILERS_COOLDOWN_KEY = 'kcdn:trailers:cooldown';
export const trailersDayKey = (d = new Date()) => `kcdn:trailers:day:${d.toISOString().slice(0, 10)}`;

export async function closeQueues(): Promise<void> {
  await Promise.all([...queues.values()].map((q) => q.close()));
  queues.clear();
  await connection?.quit();
  connection = undefined;
}
