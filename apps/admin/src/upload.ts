import { api, type Video } from './api.ts';

const CONCURRENCY = 4;
const PRESIGN_BATCH = 20;
const RETRIES = 3;

export interface UploadHandle {
  promise: Promise<Video>;
  cancel: () => void;
}

/** PUT одной части напрямую в S3; ETag нужен для CompleteMultipartUpload. */
function putPart(url: string, blob: Blob, onBytes: (loaded: number) => void, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.upload.onprogress = (e) => onBytes(e.loaded);
    xhr.onload = () => {
      const etag = xhr.getResponseHeader('ETag');
      if (xhr.status >= 200 && xhr.status < 300 && etag) resolve(etag);
      else if (xhr.status < 300) reject(new Error('S3 не отдал ETag — проверьте CORS (ExposeHeaders: ETag)'));
      else reject(new Error(`S3 ответил ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error('Сетевая ошибка при загрузке части'));
    xhr.onabort = () => reject(new DOMException('Загрузка отменена', 'AbortError'));
    signal.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(blob);
  });
}

/**
 * Multipart-загрузка файла: браузер → S3 по presigned-ссылкам, параллельно по частям.
 * onProgress получает долю 0…1.
 */
export function uploadFile(file: File, title: string | undefined, onProgress: (fraction: number) => void): UploadHandle {
  const controller = new AbortController();
  let videoId: string | undefined;

  const promise = (async () => {
    const { video, upload } = await api.createUpload(file, title);
    videoId = video.id;
    const { partSize, partCount } = upload;

    const loaded = new Map<number, number>();
    const report = () => {
      let sum = 0;
      for (const v of loaded.values()) sum += v;
      onProgress(Math.min(1, sum / file.size));
    };

    const urls = new Map<number, string>();
    const urlFor = async (partNumber: number) => {
      if (!urls.has(partNumber)) {
        const batch: number[] = [];
        for (let n = partNumber; n <= Math.min(partCount, partNumber + PRESIGN_BATCH - 1); n++) batch.push(n);
        const res = await api.presignParts(video.id, batch);
        for (const u of res.urls) urls.set(u.partNumber, u.url);
      }
      return urls.get(partNumber)!;
    };

    const etags: { partNumber: number; etag: string }[] = [];
    let next = 1;
    const worker = async () => {
      while (next <= partCount) {
        const partNumber = next++;
        const blob = file.slice((partNumber - 1) * partSize, Math.min(file.size, partNumber * partSize));
        for (let attempt = 1; ; attempt++) {
          try {
            const etag = await putPart(
              await urlFor(partNumber),
              blob,
              (bytes) => {
                loaded.set(partNumber, bytes);
                report();
              },
              controller.signal,
            );
            loaded.set(partNumber, blob.size);
            report();
            etags.push({ partNumber, etag });
            break;
          } catch (err) {
            if (controller.signal.aborted || attempt >= RETRIES) throw err;
            loaded.set(partNumber, 0);
            await new Promise((r) => setTimeout(r, 1000 * attempt));
          }
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, partCount) }, worker));
      return (await api.completeUpload(video.id, etags)).video;
    } catch (err) {
      controller.abort();
      await api.abortUpload(video.id).catch(() => {});
      throw err;
    }
  })();

  return {
    promise,
    cancel: () => {
      controller.abort();
      if (videoId) void api.abortUpload(videoId).catch(() => {});
    },
  };
}
