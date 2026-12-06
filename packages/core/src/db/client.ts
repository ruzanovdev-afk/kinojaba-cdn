import { readFileSync } from 'node:fs';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { env } from '../env.ts';
import * as schema from './schema.ts';

let client: ReturnType<typeof create> | undefined;

function create() {
  const { DATABASE_URL, DATABASE_CA_CERT, DATABASE_POOL_MAX } = env();
  const sql = postgres(DATABASE_URL, {
    max: DATABASE_POOL_MAX,
    // Объект ssl важнее sslmode из URL: TLS с проверкой цепочки по CA провайдера и имени хоста.
    ...(DATABASE_CA_CERT && { ssl: { ca: readFileSync(DATABASE_CA_CERT, 'utf8') } }),
  });
  return { sql, db: drizzle(sql, { schema }) };
}

export function db() {
  client ??= create();
  return client.db;
}

export async function closeDb(): Promise<void> {
  await client?.sql.end({ timeout: 5 });
  client = undefined;
}
