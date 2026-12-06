import { useState } from 'react';
import { api } from '../api.ts';
import { formatDate } from '../format.ts';
import { usePolling } from '../usePolling.ts';
import { fmtNum } from './common.tsx';

/** Конвейер трейлеров: что в работе, лимиты, пауза и внеочередной запуск планировщика. */
export function TrailersPanel() {
  const { data, error, reload } = usePolling(() => api.trailers.status(), () => true, 'trailers', 5000);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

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

  if (!data) return error ? <p className="error">{error}</p> : null;
  const { limits, counts, queues } = data;
  const state = !data.enabled
    ? 'Выключены'
    : data.paused
      ? 'На паузе'
      : data.cooldownUntil
        ? `YouTube блокирует до ${formatDate(data.cooldownUntil)}`
        : 'Работают';

  return (
    <>
      <h3>Трейлеры с YouTube</h3>
      {!data.enabled && (
        <p className="muted small">
          Включаются переменной TRAILERS_ENABLED=true у воркера с ролью trailers. Ручные перезапуски работают и без неё.
        </p>
      )}
      <div className="stats">
        <div className="stat">
          <span className="muted">Состояние</span>
          <strong>{state}</strong>
        </div>
        <div className="stat">
          <span className="muted">В работе</span>
          <strong>
            {fmtNum(data.inflight)} / {fmtNum(limits.maxInflight)}
          </strong>
          <span className="muted small">
            качается {queues.ingest.active}, кодируется {queues.transcode.active}
          </span>
        </div>
        <div className="stat">
          <span className="muted">За сутки</span>
          <strong>
            {fmtNum(data.today)} / {limits.dailyLimit ? fmtNum(limits.dailyLimit) : '∞'}
          </strong>
        </div>
        <div className="stat">
          <span className="muted">Готово</span>
          <strong>{fmtNum(counts.ready ?? 0)}</strong>
          <span className="muted small">записей каталога: {fmtNum(data.coveredItems)}</span>
        </div>
        <div className="stat">
          <span className="muted">Ошибки</span>
          <strong>
            <a href="#/?kind=trailer&status=failed">{fmtNum(counts.failed ?? 0)}</a>
          </strong>
        </div>
        <div className="stat">
          <span className="muted">Языки</span>
          <strong>{limits.languages.map((l) => l.toUpperCase()).join(', ')}</strong>
        </div>
      </div>
      <div className="actions">
        {data.paused || data.cooldownUntil ? (
          <button className="primary" disabled={busy} onClick={() => void act(() => api.trailers.resume())}>
            Продолжить
          </button>
        ) : (
          <button disabled={busy} onClick={() => void act(() => api.trailers.pause())}>
            Пауза
          </button>
        )}
        <button disabled={busy || !data.enabled} onClick={() => void act(() => api.trailers.plan())}>
          Добавить в очередь сейчас
        </button>
        <a className="button-link" href="#/?kind=trailer">
          Список трейлеров
        </a>
      </div>
      {actionError && <p className="error">{actionError}</p>}
    </>
  );
}
