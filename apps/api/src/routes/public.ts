import cors from '@fastify/cors';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { db, VIDEO_ID_RE, VIDEO_LINK_KINDS, videos } from '@kcdn/core';
import { publicVideo } from '../serialize.ts';

async function findVideo(id: string) {
  if (!VIDEO_ID_RE.test(id)) return undefined;
  const [row] = await db().select().from(videos).where(eq(videos.id, id));
  return row;
}

/** Публичный API: без авторизации, CORS для любых сайтов-плееров. */
export async function publicRoutes(app: FastifyInstance): Promise<void> {
  await app.register(cors, { origin: '*', methods: ['GET', 'HEAD'] });

  app.get<{ Params: { id: string } }>('/videos/:id', async (req, reply) => {
    const video = await findVideo(req.params.id);
    if (!video) return reply.code(404).send({ error: 'Видео не найдено' });
    // Готовое видео почти не меняется — кэшируем на CDN; остальное — коротко, статус движется.
    reply.header(
      'Cache-Control',
      video.status === 'ready' ? 'public, max-age=60, s-maxage=300' : 'public, max-age=5',
    );
    return publicVideo(video);
  });

  // Готовые трейлеры фильма/сериала: GET /v1/trailers?tmdbKind=movie&tmdbId=550
  const trailersQuery = z.object({
    tmdbKind: z.enum(VIDEO_LINK_KINDS),
    tmdbId: z.coerce.number().int().positive(),
  });
  app.get('/trailers', async (req, reply) => {
    const parsed = trailersQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Нужны tmdbKind и tmdbId' });
    const { tmdbKind, tmdbId } = parsed.data;
    const rows = await db()
      .select()
      .from(videos)
      .where(
        and(
          eq(videos.kind, 'trailer'),
          eq(videos.status, 'ready'),
          eq(videos.tmdbKind, tmdbKind),
          eq(videos.tmdbId, tmdbId),
        ),
      )
      .orderBy(asc(videos.createdAt));
    reply.header('Cache-Control', 'public, max-age=60, s-maxage=300');
    return { items: rows.map(publicVideo) };
  });

  // Ссылка «одной строкой» для вставки в любой плеер.
  app.get<{ Params: { id: string } }>('/videos/:id/master.m3u8', async (req, reply) => {
    const video = await findVideo(req.params.id);
    if (!video) return reply.code(404).send({ error: 'Видео не найдено' });
    const { hlsUrl } = publicVideo(video);
    if (!hlsUrl) return reply.code(409).send({ error: `Видео ещё не готово: ${video.status}` });
    reply.header('Cache-Control', 'public, max-age=300');
    return reply.redirect(hlsUrl, 302);
  });
}
