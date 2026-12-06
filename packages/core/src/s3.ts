import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { dirname, extname, join, relative, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  type HeadObjectCommandOutput,
  ListObjectsV2Command,
  S3Client,
  type StorageClass,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from './env.ts';

let internal: S3Client | undefined;
let presigner: S3Client | undefined;

function make(endpoint: string | undefined): S3Client {
  const e = env();
  return new S3Client({
    region: e.S3_REGION,
    endpoint: endpoint || undefined,
    forcePathStyle: e.S3_FORCE_PATH_STYLE,
    // Иначе SDK вшивает CRC32 пустого тела в presigned-ссылки на части (BadDigest при PUT
    // из браузера), а многие не-AWS провайдеры не понимают новые checksum-заголовки.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: e.S3_ACCESS_KEY_ID, secretAccessKey: e.S3_SECRET_ACCESS_KEY },
  });
}

/** Клиент для сервисов внутри сети (API, воркер). */
export function s3(): S3Client {
  internal ??= make(env().S3_ENDPOINT);
  return internal;
}

/** Клиент для presigned-ссылок: подпись привязана к хосту, который видит браузер. */
function presignClient(): S3Client {
  presigner ??= make(env().S3_PUBLIC_ENDPOINT || env().S3_ENDPOINT);
  return presigner;
}

export const buckets = () => ({ media: env().S3_MEDIA_BUCKET, originals: env().S3_ORIGINALS_BUCKET });

function originalsStorageClass(): StorageClass | undefined {
  return (env().ORIGINALS_STORAGE_CLASS || undefined) as StorageClass | undefined;
}

// ── Multipart-загрузка оригинала напрямую из браузера ─────────────────────────

export const PART_SIZE = 64 * 1024 * 1024;
export const MAX_PARTS = 10_000;

export async function createOriginalUpload(key: string, contentType: string): Promise<string> {
  const res = await s3().send(
    new CreateMultipartUploadCommand({
      Bucket: buckets().originals,
      Key: key,
      ContentType: contentType || 'application/octet-stream',
      StorageClass: originalsStorageClass(),
    }),
  );
  if (!res.UploadId) throw new Error('S3 не вернул UploadId');
  return res.UploadId;
}

export async function presignParts(key: string, uploadId: string, partNumbers: number[]) {
  return Promise.all(
    partNumbers.map(async (partNumber) => ({
      partNumber,
      url: await getSignedUrl(
        presignClient(),
        new UploadPartCommand({ Bucket: buckets().originals, Key: key, UploadId: uploadId, PartNumber: partNumber }),
        { expiresIn: 6 * 3600 },
      ),
    })),
  );
}

export async function completeOriginalUpload(
  key: string,
  uploadId: string,
  parts: { partNumber: number; etag: string }[],
): Promise<void> {
  await s3().send(
    new CompleteMultipartUploadCommand({
      Bucket: buckets().originals,
      Key: key,
      UploadId: uploadId,
      MultipartUpload: {
        Parts: [...parts]
          .sort((a, b) => a.partNumber - b.partNumber)
          .map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
      },
    }),
  );
}

export async function abortOriginalUpload(key: string, uploadId: string): Promise<void> {
  await s3().send(new AbortMultipartUploadCommand({ Bucket: buckets().originals, Key: key, UploadId: uploadId }));
}

// ── Оригиналы ─────────────────────────────────────────────────────────────────

export async function uploadOriginalFile(key: string, path: string, contentType = 'application/octet-stream') {
  const upload = new Upload({
    client: s3(),
    params: {
      Bucket: buckets().originals,
      Key: key,
      Body: createReadStream(path),
      ContentType: contentType,
      StorageClass: originalsStorageClass(),
    },
    partSize: PART_SIZE,
    queueSize: 4,
  });
  await upload.done();
}

export async function headOriginal(key: string): Promise<HeadObjectCommandOutput> {
  return s3().send(new HeadObjectCommand({ Bucket: buckets().originals, Key: key }));
}

const ARCHIVE_CLASSES = new Set(['GLACIER', 'DEEP_ARCHIVE', 'GLACIER_IR_ARCHIVE']);

/** Оригинал в архивном классе без восстановления читать нельзя — сообщаем понятно. */
export function assertReadable(head: HeadObjectCommandOutput, key: string): void {
  if (head.StorageClass && ARCHIVE_CLASSES.has(head.StorageClass)) {
    const restored = head.Restore?.includes('ongoing-request="false"');
    if (!restored) {
      throw new Error(`Оригинал ${key} лежит в архивном классе ${head.StorageClass}: сначала восстановите его (RestoreObject)`);
    }
  }
}

export async function downloadOriginal(key: string, toPath: string): Promise<void> {
  const res = await s3().send(new GetObjectCommand({ Bucket: buckets().originals, Key: key }));
  if (!res.Body) throw new Error(`Пустой ответ S3 для ${key}`);
  await mkdir(dirname(toPath), { recursive: true });
  await pipeline(res.Body as Readable, createWriteStream(toPath));
}

// ── Публичные медиа (HLS, постеры) ───────────────────────────────────────────

const CONTENT_TYPES: Record<string, string> = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.m4s': 'video/iso.segment',
  '.mp4': 'video/mp4',
  '.ts': 'video/mp2t',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.vtt': 'text/vtt',
};

export function contentTypeFor(path: string): string {
  return CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

/** Ключи неизменяемы (ID + VOD), поэтому кэшируем «навсегда» — CDN это любит. */
export const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

async function* walk(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

/** Заливает папку в публичный бакет под префиксом; плейлисты — последними. */
export async function uploadMediaDir(dir: string, prefix: string, concurrency = 8): Promise<number> {
  const files: string[] = [];
  for await (const f of walk(dir)) files.push(f);
  // Сначала сегменты, потом плейлисты, master — самым последним:
  // пока master нет, видео для клиента не существует.
  const rank = (f: string) => (f.endsWith('master.m3u8') ? 2 : f.endsWith('.m3u8') ? 1 : 0);
  files.sort((a, b) => rank(a) - rank(b));

  const groups = [0, 1, 2].map((r) => files.filter((f) => rank(f) === r));
  for (const group of groups) {
    let i = 0;
    const next = async (): Promise<void> => {
      while (i < group.length) {
        const file = group[i++]!;
        const key = prefix + relative(dir, file).split(sep).join('/');
        const { size } = await stat(file);
        await new Upload({
          client: s3(),
          params: {
            Bucket: buckets().media,
            Key: key,
            Body: createReadStream(file),
            ContentType: contentTypeFor(file),
            ContentLength: size,
            CacheControl: IMMUTABLE_CACHE,
          },
        }).done();
      }
    };
    await Promise.all(Array.from({ length: concurrency }, next));
  }
  return files.length;
}

// ── Удаление ──────────────────────────────────────────────────────────────────

export async function deletePrefix(bucket: string, prefix: string): Promise<number> {
  let deleted = 0;
  let token: string | undefined;
  do {
    const list = await s3().send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    const objects = (list.Contents ?? []).flatMap((o) => (o.Key ? [{ Key: o.Key }] : []));
    if (objects.length > 0) {
      await s3().send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objects, Quiet: true } }));
      deleted += objects.length;
    }
    token = list.IsTruncated ? list.NextContinuationToken : undefined;
  } while (token);
  return deleted;
}
