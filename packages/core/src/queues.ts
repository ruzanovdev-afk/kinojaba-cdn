import { Queue, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from './env.ts';

export const QUEUES = {
  tmdb: 'tmdb',
  trailers: 'trailers',
} as const;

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

/** Задачи синхронизации каталога: без ретраев по умолчанию — повтор будет по расписанию. */
export async function enqueueTmdb(job: TmdbJob): Promise<void> {
  const id = job.type === 'refresh-item' ? `${job.kind}-${job.id}` : job.type;
  await queue<TmdbJob>(QUEUES.tmdb).add(job.type, job, {
    jobId: `tmdb-${id}-${Date.now()}`,
    attempts: 2,
    backoff: { type: 'fixed', delay: 60_000 },
  });
}

/** Задачи трейлеров: plan (подобрать записи и поставить) и sync (сверить с оркестратором и доставить неотправленное). */
export type TrailersJob = { type: 'plan' } | { type: 'sync' };

export function trailersQueue(): Queue<TrailersJob> {
  return queue<TrailersJob>(QUEUES.trailers);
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
