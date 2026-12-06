import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { env } from '../env.ts';
import * as schema from './schema.ts';

let client: ReturnType<typeof create> | undefined;

function create() {
  const sql = postgres(env().DATABASE_URL, { max: 10 });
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
