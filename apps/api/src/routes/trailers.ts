import { count, countDistinct, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  db,
  env,
  sharedRedis,
  TRAILER_STATUSES,
  TRAILERS_COOLDOWN_KEY,
  TRAILERS_PAUSED_KEY,
  trailers,
  trailersQueue,
  trailersToday,
  type TrailerStatus,
} from '@kcdn/core';

/** Админ-API трейлеров: состояние, пауза, внеочередной подбор. Сами ролики собирают воркеры оркестратора. */
export async function trailerRoutes(app: FastifyInstance): Promise<void> {
  app.get('/status', async () => {
    const e = env();
    const [byStatus, [covered], [paused, cooldown], today] = await Promise.all([
      db().select({ status: trailers.status, n: count() }).from(trailers).groupBy(trailers.status),
      db().select({ n: countDistinct(trailers.tmdbId) }).from(trailers).where(eq(trailers.status, 'ready')),
      sharedRedis().mget(TRAILERS_PAUSED_KEY, TRAILERS_COOLDOWN_KEY),
      trailersToday(),
    ]);

    const counts = Object.fromEntries(TRAILER_STATUSES.map((s) => [s, 0])) as Record<TrailerStatus, number>;
    for (const r of byStatus) counts[r.status] = r.n;

    const cooldownUntil = cooldown && Number(cooldown) > Date.now() ? new Date(Number(cooldown)).toISOString() : null;
    return {
      enabled: e.TRAILERS_ENABLED,
      orchestrator: Boolean(e.ORCHESTRATOR_URL && e.ORCHESTRATOR_TOKEN),
      publicBaseUrl: Boolean(e.PUBLIC_BASE_URL),
      paused: Boolean(paused),
      cooldownUntil,
      counts,
      inflight: counts.queued,
      today,
      coveredItems: covered?.n ?? 0,
      limits: {
        languages: e.TRAILERS_LANGUAGES,
        maxInflight: e.TRAILERS_MAX_INFLIGHT,
        dailyLimit: e.TRAILERS_DAILY_LIMIT,
        minPopularity: e.TRAILERS_MIN_POPULARITY,
        maxHeight: e.TRAILERS_MAX_HEIGHT,
        hlsHeights: e.TRAILERS_HLS_HEIGHTS,
      },
    };
  });

  app.post('/pause', async () => {
    await sharedRedis().set(TRAILERS_PAUSED_KEY, '1');
    return { ok: true };
  });

  // Снимает и ручную паузу, и паузу после блокировки YouTube.
  app.post('/resume', async () => {
    await sharedRedis().del(TRAILERS_PAUSED_KEY, TRAILERS_COOLDOWN_KEY);
    await enqueuePlan();
    return { ok: true };
  });

  app.post('/plan', async () => {
    await enqueuePlan();
    return { ok: true };
  });
}

async function enqueuePlan(): Promise<void> {
  await trailersQueue().add('plan', { type: 'plan' }, { jobId: `trailers-plan-${Date.now()}`, attempts: 1, removeOnComplete: 20 });
}
