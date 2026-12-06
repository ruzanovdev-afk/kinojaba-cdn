import { useEffect, useState } from 'react';
import { api, type Settings } from '../api.ts';
import { fmtNum } from './common.tsx';

const FIELDS: { key: keyof Settings; label: string; hint: string }[] = [
  {
    key: 'catalogMinRating',
    label: 'Парсить сезоны и эпизоды сериалов с рейтингом от',
    hint: 'Карточка сериала скачивается всегда — иначе рейтинг не узнать. Ниже порога — без сезонов и эпизодов.',
  },
  {
    key: 'trailersMinRating',
    label: 'Скачивать трейлеры фильмов и сериалов с рейтингом от',
    hint: 'Записи ниже порога планировщик пропускает; при снижении порога они попадут в очередь.',
  },
];

/** Пороги рейтинга TMDB (0–10). Сохраняются в БД, воркеры подхватывают их за полминуты. */
export function SettingsPanel() {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Record<keyof Settings, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = (s: Settings) => {
    setSaved(s);
    setDraft({ catalogMinRating: String(s.catalogMinRating), trailersMinRating: String(s.trailersMinRating) });
  };

  useEffect(() => {
    api.settings.get().then(
      (r) => load(r.settings),
      (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
    );
  }, []);

  if (!saved || !draft) return error ? <p className="error">{error}</p> : null;

  const num = (k: keyof Settings) => Number(draft[k].replace(',', '.'));
  const values: Settings = { catalogMinRating: num('catalogMinRating'), trailersMinRating: num('trailersMinRating') };
  const invalid = FIELDS.some((f) => draft[f.key].trim() === '' || !(values[f.key] >= 0 && values[f.key] <= 10));
  const changed = FIELDS.filter((f) => values[f.key] !== saved[f.key]);

  const save = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const patch = Object.fromEntries(changed.map((f) => [f.key, values[f.key]])) as Partial<Settings>;
      const r = await api.settings.save(patch);
      load(r.settings);
      setMessage(
        r.applied
          ? `Сохранено. Убрано из очереди сезонов и эпизодов: ${fmtNum(r.applied.droppedChildren)}, сериалов снова в очереди: ${fmtNum(r.applied.requeuedShows)}.`
          : 'Сохранено.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h3>Настройки</h3>
      <div className="settings">
        {FIELDS.map((f) => (
          <label key={f.key}>
            <span>{f.label}</span>
            <input
              type="number"
              min={0}
              max={10}
              step={0.1}
              value={draft[f.key]}
              onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
            />
            <span className="muted small">{f.hint}</span>
          </label>
        ))}
      </div>
      <div className="actions">
        <button className="primary" disabled={busy || invalid || !changed.length} onClick={() => void save()}>
          Сохранить
        </button>
        {invalid && <span className="error small">Рейтинг — число от 0 до 10</span>}
      </div>
      <p className="muted small">Рейтинг — оценка TMDB от 0 до 10; 0 — без ограничения. Применяется без перезапуска.</p>
      {message && <p className="small">{message}</p>}
      {error && <p className="error">{error}</p>}
    </>
  );
}
