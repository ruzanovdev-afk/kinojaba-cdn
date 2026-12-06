import { and, count, desc, eq, type SQL } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  abortOriginalUpload,
  buckets,
  canRetry,
  completeOriginalUpload,
  createOriginalUpload,
  db,
  deletePrefix,
  enqueueIngest,
  enqueueTranscode,
  enqueueTmdb,
  headOriginal,
  hlsPrefix,
  isActive,
  isYoutubeUrl,
  MAX_PARTS,
  newVideoId,
  originalKey,
  originalPrefix,
  PART_SIZE,
  presignParts,
  VIDEO_KINDS,
  VIDEO_STATUSES,
  tmdbItems,
  type Video,
  VIDEO_LINK_KINDS,
  videos,
} from '@kcdn/core';
import type { ApiConfig } from '../config.ts';
import { adminVideo } from '../serialize.ts';

const MB = 1024 * 1024;

/** Размер части: 64 МБ, но больше, если иначе не влезаем в лимит S3 в 10 000 частей. */
export function partPlan(size: number): { partSize: number; partCount: number } {
  const partSize = Math.max(PART_SIZE, Math.ceil(size / MAX_PARTS / MB) * MB);
  return { partSize, partCount: Math.max(1, Math.ceil(size / partSize)) };
}

function extOf(filename: string): string {
  const m = /\.([a-z0-9]{1,5})$/i.exec(filename);
  return m ? m[1]!.toLowerCase() : '';
}

const createSchema = z.discriminatedUnion('source', [
  z.object({
    source: z.literal('upload'),
    title: z.string().trim().max(500).optional(),
    filename: z.string().min(1).max(500),
    size: z.number().int().positive(),
    contentType: z.string().max(200).optional(),
  }),
  z.object({
    source: z.literal('url'),
    title: z.string().trim().max(500).optional(),
    url: z.url({ protocol: /^https?$/ }),
  }),
]);

const listSchema = z.object({
  status: z.enum(VIDEO_STATUSES).optional(),
  kind: z.enum(VIDEO_KINDS).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const partsSchema = z.object({
  partNumbers: z.array(z.number().int().min(1).max(MAX_PARTS)).min(1).max(100),
});

const completeSchema = z.object({
  parts: z
    .array(z.object({ partNumber: z.number().int().min(1).max(MAX_PARTS), etag: z.string().min(1) }))
    .min(1)
    .max(MAX_PARTS),
});

const patchSchema = z
  .object({
    title: z.string().trim().max(500).optional(),
    // Привязка к каталогу TMDB; null — отвязать.
    tmdb: z.object({ kind: z.enum(VIDEO_LINK_KINDS), id: z.number().int().positive() }).nullable().optional(),
  })
  .refine((v) => v.title !== undefined || v.tmdb !== undefined, 'Нечего менять');

function badRequest(reply: FastifyReply, error: z.ZodError) {
  return reply.code(400).send({ error: 'Некорректный запрос', issues: error.issues });
}

async function load(id: string): Promise<Video | undefined> {
  const [row] = await db().select().from(videos).where(eq(videos.id, id));
  return row;
}

async function update(id: string, patch: Partial<Video>): Promise<Video> {
  const [row] = await db().update(videos).set(patch).where(eq(videos.id, id)).returning();
  return row!;
}

export async function adminRoutes(app: FastifyInstance, opts: { config: ApiConfig }): Promise<void> {
  const { config } = opts;

  app.post('/videos', async (req, reply) => {
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) return badRequest(reply, parsed.error);
    const body = parsed.data;
    const id = newVideoId();

    if (body.source === 'url') {
      const [video] = await db()
        .insert(videos)
        .values({
          id,
          title: body.title ?? '',
          sourceType: isYoutubeUrl(body.url) ? 'youtube' : 'url',
          sourceUrl: body.url,
          status: 'downloading',
        })
        .returning();
      await enqueueIngest(id);
      return reply.code(201).send({ video: adminVideo(video!) });
    }

    if (body.size > config.MAX_UPLOAD_BYTES) {
      return reply.code(413).send({ error: `Файл больше лимита ${config.MAX_UPLOAD_BYTES} байт` });
    }
    const key = originalKey(id, extOf(body.filename));
    const uploadId = await createOriginalUpload(key, body.contentType ?? 'application/octet-stream');
    const [video] = await db()
      .insert(videos)
      .values({
        id,
        title: body.title || body.filename.replace(/\.[^.]+$/, ''),
        sourceType: 'upload',
        status: 'awaiting_upload',
        originalKey: key,
        uploadId,
        sizeBytes: body.size,
      })
      .returning();
    return reply.code(201).send({ video: adminVideo(video!), upload: partPlan(body.size) });
  });

  app.post<{ Params: { id: string } }>('/videos/:id/upload/parts', async (req, reply) => {
    const parsed = partsSchema.safeParse(req.body);
    if (!parsed.success) return badRequest(reply, parsed.error);
    const video = await load(req.params.id);
    if (!video?.uploadId || !video.originalKey || video.status !== 'awaiting_upload') {
      return reply.code(409).send({ error: 'Загрузка для этого видео не ожидается' });
    }
    return { urls: await presignParts(video.originalKey, video.uploadId, parsed.data.partNumbers) };
  });

  app.post<{ Params: { id: string } }>('/videos/:id/upload/complete', async (req, reply) => {
    const parsed = completeSchema.safeParse(req.body);
    if (!parsed.success) return badRequest(reply, parsed.error);
    const video = await load(req.params.id);
    if (!video?.uploadId || !video.originalKey || video.status !== 'awaiting_upload') {
      return reply.code(409).send({ error: 'Загрузка для этого видео не ожидается' });
    }
    await completeOriginalUpload(video.originalKey, video.uploadId, parsed.data.parts);
    const head = await headOriginal(video.originalKey);
    const updated = await update(video.id, {
      status: 'queued',
      uploadId: null,
      progress: 0,
      sizeBytes: head.ContentLength ?? video.sizeBytes,
    });
    await enqueueTranscode(video.id);
    return { video: adminVideo(updated) };
  });

  app.post<{ Params: { id: string } }>('/videos/:id/upload/abort', async (req, reply) => {
    const video = await load(req.params.id);
    if (!video || video.status !== 'awaiting_upload') return reply.code(409).send({ error: 'Нечего отменять' });
    if (video.uploadId && video.originalKey) {
      await abortOriginalUpload(video.originalKey, video.uploadId).catch(() => {});
    }
    await db().delete(videos).where(eq(videos.id, video.id));
    return { ok: true };
  });

  app.get('/videos', async (req, reply) => {
    const parsed = listSchema.safeParse(req.query);
    if (!parsed.success) return badRequest(reply, parsed.error);
    const { status, kind, limit, offset } = parsed.data;
    const where: SQL | undefined = and(
      status ? eq(videos.status, status) : undefined,
      kind ? eq(videos.kind, kind) : undefined,
    );
    const [items, [total]] = await Promise.all([
      db().select().from(videos).where(where).orderBy(desc(videos.createdAt)).limit(limit).offset(offset),
      db().select({ n: count() }).from(videos).where(where),
    ]);
    return { items: items.map(adminVideo), total: total?.n ?? 0, limit, offset };
  });

  app.get<{ Params: { id: string } }>('/videos/:id', async (req, reply) => {
    const video = await load(req.params.id);
    if (!video) return reply.code(404).send({ error: 'Видео не найдено' });
    return { video: adminVideo(video) };
  });

  app.patch<{ Params: { id: string } }>('/videos/:id', async (req, reply) => {
    const parsed = patchSchema.safeParse(req.body);
    if (!parsed.success) return badRequest(reply, parsed.error);
    if (!(await load(req.params.id))) return reply.code(404).send({ error: 'Видео не найдено' });
    const { title, tmdb } = parsed.data;
    if (tmdb) {
      const [item] = await db()
        .select({ id: tmdbItems.id, state: tmdbItems.state })
        .from(tmdbItems)
        .where(and(eq(tmdbItems.kind, tmdb.kind), eq(tmdbItems.id, tmdb.id)));
      if (!item) return reply.code(404).send({ error: `В каталоге нет ${tmdb.kind}/${tmdb.id}` });
      // Без скачанной карточки фильм не появится на сайте — качаем её вне очереди.
      if (item.state === 'pending') await enqueueTmdb({ type: 'refresh-item', kind: tmdb.kind, id: tmdb.id });
    }
    const patch: Partial<Video> = {};
    if (title !== undefined) patch.title = title;
    if (tmdb !== undefined) {
      patch.tmdbKind = tmdb?.kind ?? null;
      patch.tmdbId = tmdb?.id ?? null;
    }
    return { video: adminVideo(await update(req.params.id, patch)) };
  });

  app.post<{ Params: { id: string } }>('/videos/:id/retry', async (req, reply) => {
    const video = await load(req.params.id);
    if (!video) return reply.code(404).send({ error: 'Видео не найдено' });
    if (!canRetry(video.status)) return reply.code(409).send({ error: `Нельзя перезапустить в статусе ${video.status}` });

    // Оригинал уже в S3 — достаточно транскодинга; иначе скачиваем источник заново.
    const hasOriginal =
      video.originalKey !== null &&
      (await headOriginal(video.originalKey).then(
        () => true,
        () => false,
      ));
    if (hasOriginal) {
      const updated = await update(video.id, { status: 'queued', progress: 0, error: null });
      await enqueueTranscode(video.id, video.kind);
      return { video: adminVideo(updated) };
    }
    if (!video.sourceUrl) return reply.code(409).send({ error: 'Нет ни оригинала, ни ссылки на источник' });
    const updated = await update(video.id, { status: 'downloading', progress: 0, error: null });
    await enqueueIngest(video.id, video.kind);
    return { video: adminVideo(updated) };
  });

  app.delete<{ Params: { id: string }; Querystring: { force?: string } }>('/videos/:id', async (req, reply) => {
    const video = await load(req.params.id);
    if (!video) return reply.code(404).send({ error: 'Видео не найдено' });
    if (isActive(video.status) && req.query.force !== 'true') {
      return reply.code(409).send({ error: 'Видео сейчас обрабатывается; добавьте ?force=true, чтобы удалить всё равно' });
    }
    if (video.uploadId && video.originalKey) {
      await abortOriginalUpload(video.originalKey, video.uploadId).catch(() => {});
    }
    // Сначала запись: публичный API сразу перестаёт отдавать ссылку, воркер увидит удаление.
    await db().delete(videos).where(eq(videos.id, video.id));
    const [hls, originals] = await Promise.all([
      deletePrefix(buckets().media, hlsPrefix(video.id)),
      deletePrefix(buckets().originals, originalPrefix(video.id)),
    ]);
    return { ok: true, deletedObjects: hls + originals };
  });
}
