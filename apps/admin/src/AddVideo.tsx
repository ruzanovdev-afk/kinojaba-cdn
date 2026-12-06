import { type DragEvent, type FormEvent, useRef, useState } from 'react';
import { api } from './api.ts';
import { formatBytes } from './format.ts';
import { type UploadHandle, uploadFile } from './upload.ts';

interface Uploading {
  key: number;
  name: string;
  size: number;
  progress: number;
  error?: string;
  handle: UploadHandle;
}

export function AddVideo({ onAdded }: { onAdded: () => void }) {
  const [url, setUrl] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [uploads, setUploads] = useState<Uploading[]>([]);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  const patch = (key: number, p: Partial<Uploading>) =>
    setUploads((list) => list.map((u) => (u.key === key ? { ...u, ...p } : u)));

  const start = (files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      const key = ++seq.current;
      const handle = uploadFile(file, undefined, (f) => patch(key, { progress: f }));
      setUploads((list) => [...list, { key, name: file.name, size: file.size, progress: 0, handle }]);
      // Список обновляем сразу: видео появится со статусом «Загрузка файла».
      setTimeout(onAdded, 500);
      handle.promise.then(
        () => {
          setUploads((list) => list.filter((u) => u.key !== key));
          onAdded();
        },
        (err: unknown) => {
          patch(key, { error: err instanceof Error ? err.message : String(err) });
          onAdded();
        },
      );
    }
  };

  const submitUrl = async (e: FormEvent) => {
    e.preventDefault();
    setUrlError(null);
    try {
      await api.addUrl(url.trim());
      setUrl('');
      onAdded();
    } catch (err) {
      setUrlError(err instanceof Error ? err.message : String(err));
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length) start(e.dataTransfer.files);
  };

  return (
    <section className="add">
      <div
        className={`dropzone${dragging ? ' dragging' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        onClick={() => input.current?.click()}
      >
        <strong>Перетащите видео сюда</strong>
        <span className="muted">или нажмите, чтобы выбрать файлы</span>
        <input
          ref={input}
          type="file"
          accept="video/*,.mkv,.mov,.avi,.webm,.ts,.m2ts"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) start(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      <form className="url-form" onSubmit={submitUrl}>
        <input
          type="url"
          placeholder="Ссылка на YouTube или прямая ссылка на файл"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          required
        />
        <button className="primary" disabled={!url.trim()}>
          Добавить
        </button>
      </form>
      {urlError && <p className="error">{urlError}</p>}

      {uploads.map((u) => (
        <div key={u.key} className="upload-row">
          <div className="upload-name">
            {u.name} <span className="muted">· {formatBytes(u.size)}</span>
          </div>
          <progress max={1} value={u.progress} />
          <span className="muted">{Math.floor(u.progress * 100)}%</span>
          {u.error ? (
            <>
              <span className="error">{u.error}</span>
              <button className="link" onClick={() => setUploads((l) => l.filter((x) => x.key !== u.key))}>
                Скрыть
              </button>
            </>
          ) : (
            <button className="link" onClick={() => u.handle.cancel()}>
              Отменить
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
