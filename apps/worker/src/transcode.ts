import { mkdir } from 'node:fs/promises';
import { UnrecoverableError } from 'bullmq';
import { join } from 'node:path';
import {
  assertReadable,
  buckets,
  computeLadder,
  deletePrefix,
  downloadOriginal,
  headOriginal,
  hlsPrefix,
  posterKey,
  type RenditionInfo,
  uploadMediaDir,
} from '@kcdn/core';
import { buildHlsArgs, buildPosterArgs, FFMPEG, FFPROBE, parseProbe, parseProgressLine } from './media.ts';
import { run } from './proc.ts';
import { withScratch } from './scratch.ts';

export interface TranscodeHooks {
  onProbe?: (meta: ReturnType<typeof parseProbe>) => Promise<void> | void;
  onProgress?: (percent: number) => void;
  log?: (msg: string) => void;
}

export interface TranscodeResult {
  probe: ReturnType<typeof parseProbe>;
  renditions: RenditionInfo[];
  hlsPrefix: string;
  posterKey: string;
}

/** Транскодирует локальный файл в HLS-папку. Используется и воркером, и CLI. */
export async function transcodeLocal(input: string, outDir: string, hooks: TranscodeHooks = {}) {
  const log = hooks.log ?? (() => {});
  // Нечитаемый файл не станет читаемым от повтора — сразу failed, без ретраев.
  let probe: ReturnType<typeof parseProbe>;
  try {
    const { stdout } = await run(FFPROBE, [
      '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', input,
    ]);
    probe = parseProbe(stdout);
  } catch (err) {
    throw new UnrecoverableError(`Файл не распознан как видео: ${err instanceof Error ? err.message : err}`);
  }
  await hooks.onProbe?.(probe);
  log(`probe: ${probe.width}x${probe.height} ${probe.fps}fps ${probe.durationSec.toFixed(1)}s audio=${probe.hasAudio}`);

  const rungs = computeLadder(probe.width, probe.height, probe.fps);
  log(`лесенка: ${rungs.map((r) => r.name).join(', ')}`);
  for (const r of rungs) await mkdir(join(outDir, r.name), { recursive: true });

  await run(FFMPEG, buildHlsArgs(input, outDir, rungs, probe), {
    onStdoutLine: (line) => {
      const p = parseProgressLine(line, probe.durationSec);
      // 0–95%: кодирование, остаток — постер и заливка.
      if (p !== undefined) hooks.onProgress?.(Math.floor(p * 0.95));
    },
  });
  await run(FFMPEG, buildPosterArgs(input, join(outDir, 'poster.jpg'), probe.durationSec));

  const renditions: RenditionInfo[] = rungs.map((r) => ({ ...r, playlist: `${r.name}/index.m3u8` }));
  return { probe, renditions };
}

/** Полный цикл для видео из БД: S3 → ffmpeg → S3. */
export async function transcodeVideo(
  videoId: string,
  originalKeyValue: string,
  hooks: TranscodeHooks = {},
): Promise<TranscodeResult> {
  const head = await headOriginal(originalKeyValue);
  assertReadable(head, originalKeyValue);

  return withScratch(videoId, async (dir) => {
    const input = join(dir, 'source');
    const out = join(dir, 'hls');
    hooks.log?.(`скачиваю оригинал ${originalKeyValue} (${head.ContentLength ?? '?'} байт)`);
    await downloadOriginal(originalKeyValue, input);

    const { probe, renditions } = await transcodeLocal(input, out, hooks);

    // Повторный запуск: убираем остатки прошлой попытки, чтобы не смешать сегменты.
    const prefix = hlsPrefix(videoId);
    await deletePrefix(buckets().media, prefix);
    const count = await uploadMediaDir(out, prefix);
    hooks.log?.(`залито объектов: ${count}`);
    hooks.onProgress?.(100);

    return { probe: { ...probe, sizeBytes: head.ContentLength ?? probe.sizeBytes }, renditions, hlsPrefix: prefix, posterKey: posterKey(videoId) };
  });
}
