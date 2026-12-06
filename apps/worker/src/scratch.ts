import { mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { env } from '@kcdn/core';

/** Временная папка задачи; удаляется в finally в любом исходе. */
export async function withScratch<T>(name: string, fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = resolve(env().SCRATCH_DIR, `${name}-${process.pid}-${Date.now()}`);
  await mkdir(dir, { recursive: true });
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export const scratchPath = (dir: string, ...parts: string[]) => join(dir, ...parts);
