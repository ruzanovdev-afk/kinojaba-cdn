import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import { Redis } from 'ioredis';
import { closeDb, closeQueues, env } from '@kcdn/core';
import { registerAuth } from './auth.ts';
import { loadApiConfig } from './config.ts';
import { adminRoutes } from './routes/admin.ts';
import { catalogRoutes } from './routes/catalog.ts';
import { publicRoutes } from './routes/public.ts';
import { tmdbRoutes } from './routes/tmdb.ts';
import { trailerRoutes } from './routes/trailers.ts';
import { settingsRoutes } from './routes/settings.ts';

const config = loadApiConfig();
env(); // падаем сразу, если общий конфиг неполный

const app = Fastify({
  logger: { level: process.env.LOG_LEVEL ?? 'info' },
  trustProxy: true,
  bodyLimit: 2 * 1024 * 1024, // видео сюда не идут — только JSON
});
const redis = new Redis(env().REDIS_URL);

await app.register(cookie);
registerAuth(app, redis, config);

app.get('/healthz', async () => ({ ok: true }));
await app.register(publicRoutes, { prefix: '/v1' });
await app.register(catalogRoutes, { prefix: '/v1/catalog' });
await app.register(adminRoutes, { prefix: '/api/admin', config });
await app.register(tmdbRoutes, { prefix: '/api/admin/tmdb' });
await app.register(trailerRoutes, { prefix: '/api/admin/trailers' });
await app.register(settingsRoutes, { prefix: '/api/admin/settings' });

// Собранная админка (SPA) на /admin/.
const adminDist = config.ADMIN_DIST ?? fileURLToPath(new URL('../../admin/dist', import.meta.url));
if (existsSync(adminDist)) {
  await app.register(fastifyStatic, { root: adminDist, prefix: '/admin/', wildcard: false });
  app.get('/admin/*', (req, reply) =>
    // Отсутствующий ассет (старая вкладка после пересборки) — честный 404, а не index.html.
    req.url.startsWith('/admin/assets/')
      ? reply.code(404).send({ error: 'Нет такого файла' })
      : reply.sendFile('index.html'),
  );
  app.get('/', (_req, reply) => reply.redirect('/admin/'));
} else {
  app.log.warn(`Админка не собрана (${adminDist}) — запустите npm run build или dev-сервер Vite`);
}

app.setErrorHandler((err, req, reply) => {
  req.log.error(err);
  const e = err as { statusCode?: number; message?: string };
  const status = e.statusCode ?? 500;
  reply.code(status).send({ error: status >= 500 ? 'Внутренняя ошибка' : (e.message ?? 'Ошибка') });
});

const shutdown = async () => {
  await app.close();
  await closeQueues();
  await closeDb();
  redis.disconnect();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

await app.listen({ port: config.PORT, host: config.HOST });
