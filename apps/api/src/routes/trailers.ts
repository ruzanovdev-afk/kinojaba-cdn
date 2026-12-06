import { and, count, countDistinct, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  db,
  enqueueTrailerPlan,
  env,
  QUEUES,
  queueByName,
  sharedRedis,
  TRAILERS_COOLDOWN_KEY,
  TRAILERS_PAUSED_KEY,
  trailersDayKey,
  videos,
  type VideoStatus,
} from '@kcdn/core';

/** Админ-API трейлеров: состояние конвейера, пауза, внеочередной запуск планировщика. */
export async function trailerRoutes(app: FastifyInstance): Promise<void> {
  app.get('/status', async () => {
    const e = env();
    const redis = sharedRedis();
    const [byStatus, [covered], [paused, cooldown, today], ingest, transcode] = await Promise.all([
      db()
        .select({ status: videos.status, n: count() })
        .from(videos)
        .where(eq(videos.kind, 'trailer'))
        .groupBy(videos.status),
      db()
        .select({ n: countDistinct(videos.tmdbId) })
        .from(videos)
        .where(and(eq(videos.kind, 'trailer'), eq(videos.status, 'ready'))),
      redis.mget(TRAILERS_PAUSED_KEY, TRAILERS_COOLDOWN_KEY, trailersDayKey()),
      queueByName(QUEUES.trailerIngest).getJobCounts('active', 'waiting', 'delayed', 'failed'),
      queueByName(QUEUES.trailerTranscode).getJobCounts('active', 'waiting', 'delayed', 'failed'),
    ]);

    const counts = Object.fromEntries(byStatus.map((r) => [r.status, r.n])) as Partial<Record<VideoStatus, number>>;
    const cooldownUntil = cooldown && Number(cooldown) > Date.now() ? new Date(Number(cooldown)).toISOString() : null;
    return {
      enabled: e.TRAILERS_ENABLED,
      paused: Boolean(paused),
      cooldownUntil,
      counts,
      inflight: (counts.downloading ?? 0) + (counts.queued ?? 0) + (counts.transcoding ?? 0),
      today: Number(today ?? 0),
      coveredItems: covered?.n ?? 0,
      limits: {
        languages: e.TRAILERS_LANGUAGES,
        maxInflight: e.TRAILERS_MAX_INFLIGHT,
        dailyLimit: e.TRAILERS_DAILY_LIMIT,
        minPopularity: e.TRAILERS_MIN_POPULARITY,
      },
      queues: { ingest, transcode },
    };
  });

  app.post('/pause', async () => {
    await sharedRedis().set(TRAILERS_PAUSED_KEY, '1');
    return { ok: true };
  });

  // Снимает и ручную паузу, и паузу после блокировки YouTube.
  app.post('/resume', async () => {
    await sharedRedis().del(TRAILERS_PAUSED_KEY, TRAILERS_COOLDOWN_KEY);
    // Отложенные на время паузы скачивания — сразу обратно в работу.
    await queueByName(QUEUES.trailerIngest).promoteJobs();
    await enqueueTrailerPlan();
    return { ok: true };
  });

  app.post('/plan', async () => {
    await enqueueTrailerPlan();
    return { ok: true };
  });
}
