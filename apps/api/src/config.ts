import { z } from 'zod';

const schema = z.object({
  PORT: z.coerce.number().int().default(3000),
  HOST: z.string().default('0.0.0.0'),
  ADMIN_USERNAME: z.string().min(1).default('admin'),
  /** Хеш из `npm run hash-password`. */
  ADMIN_PASSWORD_HASH: z.string().startsWith('scrypt:', 'сгенерируйте через `npm run hash-password`'),
  /** API-ключи для машинного доступа к админ-API через «Authorization: Bearer …», через запятую, от 24 символов. */
  ADMIN_API_KEYS: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length >= 24),
    ),
  /** Secure-флаг cookie: включайте за HTTPS. */
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(200 * 1024 ** 3),
  /** Папка собранной админки; по умолчанию apps/admin/dist. */
  ADMIN_DIST: z.string().optional(),
});

export type ApiConfig = z.infer<typeof schema>;

export function loadApiConfig(): ApiConfig {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Некорректные переменные окружения API:\n${issues}`);
  }
  return parsed.data;
}
