import { useState } from 'react';
import { AddVideo } from './AddVideo.tsx';
import { api, type VideoKind, type VideoStatus } from './api.ts';
import { CopyButton } from './CopyButton.tsx';
import { STATUS_LABEL, formatBytes, formatDate, formatDuration } from './format.ts';
import { StatusBadge, TrailerTag } from './StatusBadge.tsx';
import { usePolling } from './usePolling.ts';

const PAGE = 50;
const DONE = new Set<VideoStatus>(['ready', 'failed']);

export function VideoList({ initialKind, initialStatus }: { initialKind?: VideoKind; initialStatus?: VideoStatus }) {
  const [status, setStatus] = useState<VideoStatus | ''>(initialStatus ?? '');
  const [kind, setKind] = useState<VideoKind | ''>(initialKind ?? '');
  const [offset, setOffset] = useState(0);

  const { data, error, reload } = usePolling(
    () => api.list({ status: status || undefined, kind: kind || undefined, limit: PAGE, offset }),
    // Опрашиваем, пока на странице есть незавершённые видео.
    (d) => d.items.some((v) => !DONE.has(v.status)),
    `${status}:${kind}:${offset}`,
  );

  return (
    <>
      <AddVideo onAdded={() => void reload()} />

      <div className="toolbar">
        <select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as VideoStatus | '');
            setOffset(0);
          }}
        >
          <option value="">Все статусы</option>
          {Object.entries(STATUS_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as VideoKind | '');
            setOffset(0);
          }}
        >
          <option value="">Видео и трейлеры</option>
          <option value="main">Только видео</option>
          <option value="trailer">Только трейлеры</option>
        </select>
        <span className="muted">{data ? `Всего: ${data.total}` : ''}</span>
        <button className="link" onClick={() => void reload()}>
          Обновить
        </button>
      </div>

      {error && <p className="error">{error}</p>}

      <table className="videos">
        <thead>
          <tr>
            <th />
            <th>Название</th>
            <th>Статус</th>
            <th>Длительность</th>
            <th>Размер</th>
            <th>Добавлено</th>
            <th>ID</th>
          </tr>
        </thead>
        <tbody>
          {data?.items.map((v) => (
            <tr key={v.id} onClick={() => (location.hash = `#/v/${v.id}`)}>
              <td className="thumb">{v.posterUrl ? <img src={v.posterUrl} alt="" loading="lazy" /> : <div />}</td>
              <td>
                <div className="title">
                  {v.kind === 'trailer' && <TrailerTag language={v.language} />}
                  {v.title || <span className="muted">Без названия</span>}
                </div>
                {v.error && v.status === 'failed' && <div className="error small">{v.error.split('\n')[0]}</div>}
              </td>
              <td>
                <StatusBadge video={v} />
              </td>
              <td>{formatDuration(v.durationSec)}</td>
              <td>{formatBytes(v.sizeBytes)}</td>
              <td className="muted">{formatDate(v.createdAt)}</td>
              <td>
                <code>{v.id}</code> <CopyButton text={v.id} label="⧉" />
              </td>
            </tr>
          ))}
          {data && data.items.length === 0 && (
            <tr>
              <td colSpan={7} className="center muted">
                Видео пока нет
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {data && data.total > PAGE && (
        <div className="pager">
          <button
            disabled={offset === 0}
            onClick={() => {
              setOffset(Math.max(0, offset - PAGE));
            }}
          >
            ← Назад
          </button>
          <span className="muted">
            {offset + 1}–{Math.min(offset + PAGE, data.total)} из {data.total}
          </span>
          <button
            disabled={offset + PAGE >= data.total}
            onClick={() => {
              setOffset(offset + PAGE);
            }}
          >
            Вперёд →
          </button>
        </div>
      )}
    </>
  );
}
