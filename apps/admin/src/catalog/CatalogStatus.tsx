import { useState } from 'react';
import { api, type TmdbKind, type TmdbState } from '../api.ts';
import { formatDate } from '../format.ts';
import { usePolling } from '../usePolling.ts';
import { CATALOG_KINDS, KIND_LABEL, STATE_LABEL, fmtNum } from './common.tsx';
import { SettingsPanel } from './SettingsPanel.tsx';
import { TrailersPanel } from './TrailersPanel.tsx';

const STATES: TmdbState[] = ['ok', 'pending', 'not_found', 'error'];
const SYNC_LABEL = { exports: 'Выгрузки ID', changes: 'Изменения', reference: 'Справочники' } as const;

function eta(pending: number, perMinute: number): string {
  if (!pending) return 'всё спарсено';
  if (!perMinute) return '—';
  const minutes = pending / perMinute;
  if (minutes < 60) return `~${Math.ceil(minutes)} мин`;
  if (minutes < 48 * 60) return `~${(minutes / 60).toFixed(1)} ч`;
  return `~${(minutes / 1440).toFixed(1)} дн`;
}

export function CatalogStatus() {
  const { data, error, reload } = usePolling(() => api.tmdb.status(), () => true, 'status', 5000);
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

  if (!data) return error ? <p className="error">{error}</p> : <p className="muted">Загрузка…</p>;

  const count = (kind: TmdbKind, state?: TmdbState) =>
    data.counts.filter((c) => c.kind === kind && (!state || c.state === state)).reduce((a, c) => a + c.n, 0);
  const total = data.counts.reduce((a, c) => a + c.n, 0);
  const pending = data.counts.filter((c) => c.state === 'pending').reduce((a, c) => a + c.n, 0);
  const rate = data.rate.perMinuteAvg10 || data.rate.perMinute;

  return (
    <div className="detail">
      {!data.tokenConfigured && (
        <p className="error">
          TMDB_TOKEN не задан: добавьте его в .env (и в окружение API/воркера) — без него синхронизация и краулер стоят.
        </p>
      )}

      <div className="stats">
        <div className="stat">
          <span className="muted">Всего в каталоге</span>
          <strong>{fmtNum(total)}</strong>
        </div>
        <div className="stat">
          <span className="muted">В очереди</span>
          <strong>{fmtNum(pending)}</strong>
        </div>
        <div className="stat">
          <span className="muted">Скорость</span>
          <strong>{fmtNum(Math.round(rate))}/мин</strong>
          <span className="muted small">лимит {data.rps}/с</span>
        </div>
        <div className="stat">
          <span className="muted">Осталось</span>
          <strong>{eta(pending, rate)}</strong>
        </div>
        <div className="stat">
          <span className="muted">Размер БД</span>
          <strong>{data.size?.total ?? '—'}</strong>
        </div>
        <div className="stat">
          <span className="muted">Краулер</span>
          <strong>{data.paused ? 'На паузе' : 'Работает'}</strong>
        </div>
      </div>

      <div className="actions">
        {(Object.keys(SYNC_LABEL) as (keyof typeof SYNC_LABEL)[]).map((t) => (
          <button key={t} disabled={busy} onClick={() => void act(() => api.tmdb.sync(t))}>
            Синхронизировать: {SYNC_LABEL[t]}
          </button>
        ))}
        {data.paused ? (
          <button className="primary" disabled={busy} onClick={() => void act(() => api.tmdb.resume())}>
            Продолжить парсинг
          </button>
        ) : (
          <button disabled={busy} onClick={() => void act(() => api.tmdb.pause())}>
            Пауза
          </button>
        )}
      </div>
      {actionError && <p className="error">{actionError}</p>}

      <table className="videos">
        <thead>
          <tr>
            <th>Вид</th>
            {STATES.map((s) => (
              <th key={s}>{STATE_LABEL[s]}</th>
            ))}
            <th>Всего</th>
            <th style={{ width: '30%' }}>Готово</th>
          </tr>
        </thead>
        <tbody>
          {CATALOG_KINDS.map((kind) => {
            const all = count(kind);
            const done = all - count(kind, 'pending');
            return (
              <tr key={kind} onClick={() => (location.hash = `#/catalog/${kind}`)}>
                <td>{KIND_LABEL[kind]}</td>
                {STATES.map((s) => (
                  <td key={s}>
                    <a
                      href={`#/catalog/${kind}?state=${s}`}
                      onClick={(e) => e.stopPropagation()}
                      className={count(kind, s) ? '' : 'muted'}
                    >
                      {fmtNum(count(kind, s))}
                    </a>
                  </td>
                ))}
                <td>{fmtNum(all)}</td>
                <td>
                  <progress max={all || 1} value={done} /> <span className="muted small">{all ? Math.floor((done / all) * 100) : 0}%</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="muted small">Счётчики обновляются раз в 30 с ({formatDate(data.countsAt)}).</p>

      <SettingsPanel />

      <TrailersPanel />

      <h3>Задачи синхронизации</h3>
      <div className="muted small">
        Активные: {data.queue.active.map((j) => j.name).join(', ') || 'нет'} · ожидают: {data.queue.counts.waiting ?? 0} · упали:{' '}
        {data.queue.counts.failed ?? 0}
      </div>
      <div className="muted small">
        Расписание (UTC):{' '}
        {data.queue.schedulers.map((s) => `${s.name} — ${s.pattern}${s.next ? `, след. ${formatDate(new Date(s.next).toISOString())}` : ''}`).join(' · ') ||
          'нет (нужен TMDB_TOKEN в воркере)'}
      </div>

      <table className="videos">
        <thead>
          <tr>
            <th>Тип</th>
            <th>Начало</th>
            <th>Конец</th>
            <th>Итог</th>
          </tr>
        </thead>
        <tbody>
          {data.runs.map((r) => (
            <tr key={r.id}>
              <td>{r.type}</td>
              <td>{formatDate(r.startedAt)}</td>
              <td>{r.finishedAt ? formatDate(r.finishedAt) : <span className="badge badge-transcoding">идёт</span>}</td>
              <td className="small">
                {r.error && <span className="error">{r.error} · </span>}
                {r.stats &&
                  Object.entries(r.stats)
                    .map(([k, v]) => `${k}: ${typeof v === 'number' ? fmtNum(v) : v}`)
                    .join(', ')}
              </td>
            </tr>
          ))}
          {!data.runs.length && (
            <tr>
              <td colSpan={4} className="center muted">
                Синхронизаций ещё не было. Начните со «Справочников» и «Выгрузок ID».
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
