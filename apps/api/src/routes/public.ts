import cors from '@fastify/cors';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { db, VIDEO_ID_RE, videos } from '@kcdn/core';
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
