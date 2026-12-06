import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { ApiConfig } from './config.ts';
import { safeEqual, verifyPassword } from './password.ts';

export const SESSION_COOKIE = 'kcdn_sid';
const SESSION_TTL = 7 * 24 * 3600;
const LOGIN_WINDOW = 15 * 60;
const LOGIN_MAX_ATTEMPTS = 10;

const sessionKey = (sid: string) => `kcdn:session:${sid}`;

declare module 'fastify' {
  interface FastifyRequest {
    admin?: { username: string; via: 'session' | 'api-key' };
  }
}

const PUBLIC_ADMIN_PATHS = new Set(['/api/admin/login', '/api/admin/logout']);

export function registerAuth(app: FastifyInstance, redis: Redis, config: ApiConfig): void {
  const cookieOpts = {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.COOKIE_SECURE,
    maxAge: SESSION_TTL,
  };

  app.post('/api/admin/login', async (req, reply) => {
    const body = z.object({ username: z.string(), password: z.string() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Нужны username и password' });

    const limitKey = `kcdn:login:${req.ip}`;
    const attempts = await redis.incr(limitKey);
    if (attempts === 1) await redis.expire(limitKey, LOGIN_WINDOW);
    if (attempts > LOGIN_MAX_ATTEMPTS) {
      return reply.code(429).send({ error: 'Слишком много попыток, подождите 15 минут' });
    }

    // Хеш считаем всегда, чтобы время ответа не выдавало верный логин.
    const passwordOk = await verifyPassword(body.data.password, config.ADMIN_PASSWORD_HASH);
    if (!safeEqual(body.data.username, config.ADMIN_USERNAME) || !passwordOk) {
      return reply.code(401).send({ error: 'Неверный логин или пароль' });
    }

    await redis.del(limitKey);
    const sid = randomBytes(32).toString('base64url');
    await redis.set(sessionKey(sid), config.ADMIN_USERNAME, 'EX', SESSION_TTL);
    reply.setCookie(SESSION_COOKIE, sid, cookieOpts);
    return { username: config.ADMIN_USERNAME };
  });

  app.post('/api/admin/logout', async (req, reply) => {
    const sid = req.cookies[SESSION_COOKIE];
    if (sid) await redis.del(sessionKey(sid));
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  const authenticate = async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization;
    if (header?.startsWith('Bearer ')) {
      const key = header.slice(7).trim();
      if (config.ADMIN_API_KEYS.some((k) => safeEqual(k, key))) {
        req.admin = { username: 'api-key', via: 'api-key' };
        return;
      }
      return reply.code(401).send({ error: 'Неверный API-ключ' });
    }
    const sid = req.cookies[SESSION_COOKIE];
    const username = sid ? await redis.get(sessionKey(sid)) : null;
    if (!username) return reply.code(401).send({ error: 'Нужна авторизация' });
    req.admin = { username, via: 'session' };
  };

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    if (!path.startsWith('/api/admin/') || PUBLIC_ADMIN_PATHS.has(path)) return;
    await authenticate(req, reply);
  });

  app.get('/api/admin/me', async (req) => ({ username: req.admin?.username }));
}
