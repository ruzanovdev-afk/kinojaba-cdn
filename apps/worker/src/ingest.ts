import { createWriteStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isYoutubeUrl, originalKey, uploadOriginalFile } from '@kcdn/core';
import { run } from './proc.ts';
import { withScratch } from './scratch.ts';

export const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';

/** Доп. аргументы yt-dlp из env, например `--cookies /secrets/cookies.txt`. */
function extraArgs(): string[] {
  return (process.env.YTDLP_EXTRA_ARGS ?? '').split(/\s+/).filter(Boolean);
}

/** «[download]  42.3% of …» или наш progress-template «PROGRESS 42.3%». */
export function parseYtdlpProgress(line: string): number | undefined {
  const m = /(?:PROGRESS|\[download\])\s+(\d+(?:\.\d+)?)%/.exec(line);
  return m ? Math.min(100, Math.floor(Number(m[1]))) : undefined;
}

/**
 * blocked — YouTube режет нас как бота или по частоте: повтор поможет только после паузы.
 * unavailable — ролик удалён, приватный, заблокирован: повтор не поможет никогда.
 */
export function classifyYtdlpError(message: string): 'blocked' | 'unavailable' | null {
  if (/confirm you.?re not a bot|HTTP Error 429|Too Many Requests|rate-limited/i.test(message)) return 'blocked';
  if (
    /Video unavailable|Private video|This video has been removed|account associated with this video has been terminated|copyright claim|is not available in your country|members-only|Sign in to confirm your age|age-restricted/i.test(
      message,
    )
  ) {
    return 'unavailable';
  }
  return null;
}

export interface IngestHooks {
  onProgress?: (percent: number) => void;
  onTitle?: (title: string) => Promise<void> | void;
  log?: (msg: string) => void;
}

export interface IngestResult {
  originalKey: string;
  sizeBytes: number;
}

async function downloadYoutube(url: string, dir: string, hooks: IngestHooks): Promise<string> {
  const { stdout } = await run(YTDLP, ['--no-playlist', '--skip-download', '--print', '%(title)s', ...extraArgs(), url]);
  const title = stdout.trim().split('\n')[0];
  if (title) await hooks.onTitle?.(title);

  // Лучшее видео + лучшее аудио без ограничений по высоте/кодеку; склейка в mkv —
  // он принимает любые пары кодеков (VP9/AV1 + Opus), транскодинг всё равно пересоберёт.
  await run(
    YTDLP,
    [
      '--no-playlist',
      '-f', 'bv*+ba/b',
      // proto раньше br: при равном разрешении берём обычный https (DASH), а не HLS-фрагменты —
      // их MPEG-TS без меток времени ffmpeg не склеивает («Postprocessing: Conversion failed!»).
      '-S', 'res,fps,proto,br',
      '--merge-output-format', 'mkv',
      '--newline',
      '--progress-template', 'download:PROGRESS %(progress._percent_str)s',
      '--no-part',
      '-o', join(dir, 'source.%(ext)s'),
      ...extraArgs(),
      url,
    ],
    {
      onStdoutLine: (line) => {
        const p = parseYtdlpProgress(line);
        if (p !== undefined) hooks.onProgress?.(p);
      },
    },
  );

  const file = (await readdir(dir)).find((f) => f.startsWith('source.'));
  if (!file) throw new Error('yt-dlp завершился, но файл не найден');
  return join(dir, file);
}

async function downloadHttp(url: string, dir: string, hooks: IngestHooks): Promise<string> {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`Не удалось скачать ${url}: HTTP ${res.status}`);

  const total = Number(res.headers.get('content-length') ?? 0);
  const ext = extname(new URL(res.url || url).pathname).replace('.', '').toLowerCase();
  const file = join(dir, `source${/^[a-z0-9]{2,5}$/.test(ext) ? `.${ext}` : ''}`);

  let received = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      received += chunk.length;
      if (total > 0) hooks.onProgress?.(Math.floor((received / total) * 100));
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), counter, createWriteStream(file));
  return file;
}

/** Скачивает источник во временную папку и кладёт оригинал в S3. */
export async function ingestUrl(videoId: string, url: string, hooks: IngestHooks = {}): Promise<IngestResult> {
  return withScratch(`ingest-${videoId}`, async (dir) => {
    const youtube = isYoutubeUrl(url);
    hooks.log?.(`скачиваю ${youtube ? 'через yt-dlp' : 'по HTTP'}: ${url}`);
    const file = youtube ? await downloadYoutube(url, dir, hooks) : await downloadHttp(url, dir, hooks);

    const { size } = await stat(file);
    if (size === 0) throw new Error('Скачан пустой файл');
    const key = originalKey(videoId, extname(file));
    hooks.log?.(`заливаю оригинал ${key} (${size} байт)`);
    await uploadOriginalFile(key, file);
    return { originalKey: key, sizeBytes: size };
  });
}
