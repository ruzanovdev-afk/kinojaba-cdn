import { useEffect, useState } from 'react';
import { api, type TmdbKind, type TmdbListItem, type Video } from '../api.ts';
import { KIND_ONE, displayTitle, href, img } from './common.tsx';

const LINK_KINDS: TmdbKind[] = ['movie', 'tv', 'season', 'episode'];

/** Привязка видео к фильму/сериалу/сезону/эпизоду каталога. */
export function TmdbPicker({ video, onChange }: { video: Video; onChange: () => void }) {
  const [kind, setKind] = useState<TmdbKind>(video.tmdb?.kind ?? 'movie');
  const [q, setQ] = useState('');
  const [results, setResults] = useState<TmdbListItem[]>([]);
  const [current, setCurrent] = useState<TmdbListItem | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!video.tmdb) return setCurrent(null);
    api.tmdb.item(video.tmdb.kind, video.tmdb.id).then(
      (r) => setCurrent(r.item),
      () => setCurrent(null),
    );
  }, [video.tmdb?.kind, video.tmdb?.id]);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return setResults([]);
    const t = setTimeout(() => {
      api.tmdb.list({ kind, q: term, limit: 10 }).then(
        (r) => setResults(r.items),
        (err) => setError(String(err)),
      );
    }, 300);
    return () => clearTimeout(t);
  }, [q, kind]);

  const link = async (target: { kind: TmdbKind; id: number } | null) => {
    setError(null);
    try {
      await api.linkTmdb(video.id, target);
      setQ('');
      setResults([]);
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="picker">
      {video.tmdb ? (
        <div className="picker-current">
          {current?.imagePath && <img src={img(current.imagePath, 'w92')} alt="" />}
          <a href={href(video.tmdb.kind, video.tmdb.id)}>
            {KIND_ONE[video.tmdb.kind]}: {current ? displayTitle(current) : `#${video.tmdb.id}`} {current?.year ? `(${current.year})` : ''}
          </a>
          <button className="link" onClick={() => void link(null)}>
            Отвязать
          </button>
        </div>
      ) : (
        <span className="muted">Не привязано</span>
      )}
      <div className="toolbar">
        <select value={kind} onChange={(e) => setKind(e.target.value as TmdbKind)}>
          {LINK_KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_ONE[k]}
            </option>
          ))}
        </select>
        <input className="grow" placeholder="Найти в каталоге: название или TMDB ID" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {results.map((r) => (
        <button key={r.id} className="picker-row" onClick={() => void link({ kind: r.kind, id: r.id })}>
          {r.imagePath ? <img src={img(r.imagePath, 'w92')} alt="" /> : <div className="noimg" />}
          <span>
            {displayTitle(r)} {r.year ? <span className="muted">({r.year})</span> : null}
            {r.originalTitle && r.originalTitle !== r.title && <span className="muted small"> · {r.originalTitle}</span>}
          </span>
        </button>
      ))}
      {error && <p className="error small">{error}</p>}
    </div>
  );
}
