import { Queue, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from './env.ts';

export const QUEUES = { ingest: 'ingest', transcode: 'transcode', tmdb: 'tmdb' } as const;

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

export async function enqueueIngest(videoId: string): Promise<void> {
  await queue<IngestJob>(QUEUES.ingest).add('ingest', { videoId }, { jobId: jobId('ingest', videoId) });
}

export async function enqueueTranscode(videoId: string): Promise<void> {
  await queue<TranscodeJob>(QUEUES.transcode).add('transcode', { videoId }, { jobId: jobId('transcode', videoId) });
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

export async function closeQueues(): Promise<void> {
  await Promise.all([...queues.values()].map((q) => q.close()));
  queues.clear();
  await connection?.quit();
  connection = undefined;
}
