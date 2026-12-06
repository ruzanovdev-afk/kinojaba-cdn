import { eq } from 'drizzle-orm';
import { db, type NewVideo, type Video, videos } from '@kcdn/core';

export async function getVideo(id: string): Promise<Video | undefined> {
  const [row] = await db().select().from(videos).where(eq(videos.id, id));
  return row;
}

export async function updateVideo(id: string, patch: Partial<NewVideo>): Promise<void> {
  await db().update(videos).set(patch).where(eq(videos.id, id));
}

/** Не чаще раза в N мс пишет прогресс в БД — ffmpeg шлёт его несколько раз в секунду. */
export function throttledProgress(id: string, onProgress?: (p: number) => unknown, everyMs = 2000) {
  let last = -1;
  let lastAt = 0;
  return (p: number) => {
    const now = Date.now();
    if (p === last || (now - lastAt < everyMs && p < 100)) return;
    last = p;
    lastAt = now;
    void updateVideo(id, { progress: p }).catch(() => {});
    void onProgress?.(p);
  };
}
