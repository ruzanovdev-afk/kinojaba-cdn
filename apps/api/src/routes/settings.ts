import type { FastifyInstance } from 'fastify';
import { getSettings, saveSettings, settingsPatchSchema } from '@kcdn/core';

/** Настройки из админки: GET — текущие, PATCH — изменить часть (применяются без перезапуска). */
export async function settingsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/', async () => ({ settings: await getSettings({ fresh: true }) }));

  app.patch('/', async (req, reply) => {
    const parsed = settingsPatchSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Некорректные настройки', issues: parsed.error.issues });
    return saveSettings(parsed.data);
  });
}
