import { lazy, Suspense, useState } from 'react';
import { api, type Video } from './api.ts';
import { CopyButton } from './CopyButton.tsx';
import { formatBytes, formatDate, formatDuration } from './format.ts';
import { StatusBadge } from './StatusBadge.tsx';
import { TmdbPicker } from './catalog/TmdbPicker.tsx';
import { usePolling } from './usePolling.ts';

// hls.js весит ~500 КБ — грузим только на карточке готового видео.
const Player = lazy(() => import('./Player.tsx').then((m) => ({ default: m.Player })));

const SOURCE_LABEL: Record<Video['sourceType'], string> = {
  upload: 'Файл',
  youtube: 'YouTube',
  url: 'Ссылка',
};

export function VideoDetail({ id }: { id: string }) {
  const { data, error, reload } = usePolling(
    () => api.get(id).then((r) => r.video),
    (v) => v.status !== 'ready' && v.status !== 'failed',
    id,
  );
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [title, setTitle] = useState<string | null>(null);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (error && !data) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Загрузка…</p>;
  const v = data;
  const apiUrl = `${location.origin}/v1/videos/${v.id}`;
  const active = v.status === 'downloading' || v.status === 'transcoding';

  const remove = () => {
    const force = active;
    const question = force
      ? 'Видео сейчас обрабатывается. Удалить всё равно? HLS и оригинал будут удалены из хранилища.'
      : 'Удалить видео? HLS и оригинал будут удалены из хранилища без возможности восстановления.';
    if (!confirm(question)) return;
    void act(async () => {
      await api.remove(v.id, force);
      location.hash = '#/';
    });
  };

  return (
    <div className="detail">
      <a href="#/" className="link">
        ← Все видео
      </a>

      <div className="detail-head">
        <input
          className="title-input"
          value={title ?? v.title}
          placeholder="Без названия"
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => {
            if (title !== null && title !== v.title) void act(() => api.rename(v.id, title));
            setTitle(null);
          }}
        />
        <StatusBadge video={v} />
      </div>

      {v.status === 'ready' && v.hlsUrl ? (
        <Suspense fallback={<div className="placeholder muted">Загрузка плеера…</div>}>
          <Player src={v.hlsUrl} poster={v.posterUrl} />
        </Suspense>
      ) : (
        <div className="placeholder">
          {active && <progress max={100} value={v.progress} />}
          {v.status === 'queued' && <span className="muted">Ждёт свободного воркера</span>}
          {v.status === 'awaiting_upload' && <span className="muted">Файл ещё загружается из браузера</span>}
          {v.status === 'failed' && <pre className="error">{v.error}</pre>}
        </div>
      )}

      {actionError && <p className="error">{actionError}</p>}

      <div className="actions">
        {(v.status === 'failed' || v.status === 'ready') && (
          <button disabled={busy} onClick={() => void act(() => api.retry(v.id))}>
            {v.status === 'ready' ? 'Перекодировать заново' : 'Перезапустить'}
          </button>
        )}
        <button className="danger" disabled={busy} onClick={remove}>
          Удалить
        </button>
      </div>

      <section className="link-block">
        <h3>Фильм / сериал из каталога</h3>
        <TmdbPicker video={v} onChange={() => void reload()} />
      </section>

      <dl className="meta">
        <dt>ID</dt>
        <dd>
          <code>{v.id}</code> <CopyButton text={v.id} />
        </dd>
        <dt>API</dt>
        <dd>
          <code>{apiUrl}</code> <CopyButton text={apiUrl} />
        </dd>
        {v.hlsUrl && (
          <>
            <dt>HLS</dt>
            <dd>
              <code>{v.hlsUrl}</code> <CopyButton text={v.hlsUrl} />
            </dd>
          </>
        )}
        <dt>Источник</dt>
        <dd>
          {SOURCE_LABEL[v.sourceType]}
          {v.sourceUrl && (
            <>
              {' · '}
              <a href={v.sourceUrl} target="_blank" rel="noreferrer noopener">
                {v.sourceUrl}
              </a>
            </>
          )}
        </dd>
        <dt>Исходник</dt>
        <dd>
          {v.width && v.height ? `${v.width}×${v.height}` : '—'}
          {v.fps ? ` · ${v.fps} fps` : ''} · {formatDuration(v.durationSec)} · {formatBytes(v.sizeBytes)}
        </dd>
        {v.renditions.length > 0 && (
          <>
            <dt>Качества</dt>
            <dd>
              {v.renditions.map((r) => `${r.name} (${Math.round(r.videoBitrate / 1000)} кбит/с)`).join(', ')}
            </dd>
          </>
        )}
        <dt>Добавлено</dt>
        <dd>{formatDate(v.createdAt)}</dd>
        {v.readyAt && (
          <>
            <dt>Готово</dt>
            <dd>{formatDate(v.readyAt)}</dd>
          </>
        )}
      </dl>
    </div>
  );
}
