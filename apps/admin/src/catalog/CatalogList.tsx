import { useEffect, useState } from 'react';
import { api, type TmdbKind, type TmdbState } from '../api.ts';
import { usePolling } from '../usePolling.ts';
import { KIND_LABEL, STATE_LABEL, StateBadge, displayTitle, fmtNum, fmtRating, href, img } from './common.tsx';

const PAGE = 50;
const SORT_LABEL = {
  popularity: 'Популярность',
  rating: 'Рейтинг',
  votes: 'Голоса',
  date: 'Дата',
  updated: 'Обновлено',
  title: 'Название',
} as const;
type Sort = keyof typeof SORT_LABEL;

export function CatalogList({ kind, initialState }: { kind: TmdbKind; initialState?: TmdbState }) {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [state, setState] = useState<TmdbState | ''>(initialState ?? '');
  const [year, setYear] = useState('');
  const [sort, setSort] = useState<Sort>('popularity');
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    setState(initialState ?? '');
    setOffset(0);
  }, [kind, initialState]);

  // Поиск — с небольшой задержкой, чтобы не дёргать БД на каждую букву.
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const { data, error } = usePolling(
    () =>
      api.tmdb.list({
        kind,
        q: query || undefined,
        state: state || undefined,
        year: /^\d{4}$/.test(year) ? Number(year) : undefined,
        sort,
        limit: PAGE,
        offset,
      }),
    () => false,
    `${kind}|${query}|${state}|${year}|${sort}|${offset}`,
  );

  return (
    <div className="detail">
      <div className="toolbar wrap">
        <input
          className="grow"
          placeholder="Название, оригинальное название, TMDB ID или IMDb ID (tt…)"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select value={state} onChange={(e) => (setState(e.target.value as TmdbState | ''), setOffset(0))}>
          <option value="">Любой статус</option>
          {Object.entries(STATE_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <input className="year" placeholder="Год" value={year} onChange={(e) => (setYear(e.target.value), setOffset(0))} />
        <select value={sort} onChange={(e) => (setSort(e.target.value as Sort), setOffset(0))}>
          {Object.entries(SORT_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <span className="muted">{data ? `${fmtNum(data.total)}${data.totalCapped ? '+' : ''}` : ''}</span>
      </div>

      {error && <p className="error">{error}</p>}

      <table className="videos">
        <thead>
          <tr>
            <th />
            <th>{KIND_LABEL[kind]}</th>
            <th>Год</th>
            <th>Рейтинг</th>
            <th>Популярность</th>
            <th>Статус</th>
            <th>ID</th>
          </tr>
        </thead>
        <tbody>
          {data?.items.map((i) => (
            <tr key={i.id} onClick={() => (location.hash = href(i.kind, i.id))}>
              <td className="thumb">
                {i.imagePath ? <img className="poster-thumb" src={img(i.imagePath, 'w92')} alt="" loading="lazy" /> : <div className="poster-thumb" />}
              </td>
              <td>
                <div className="title">{displayTitle(i)}</div>
                {i.originalTitle && i.originalTitle !== i.title && <div className="muted small">{i.originalTitle}</div>}
                {i.adult && <span className="badge badge-failed">18+</span>}
              </td>
              <td>{i.year ?? '—'}</td>
              <td>{fmtRating(i.voteAverage, i.voteCount)}</td>
              <td>{i.popularity?.toFixed(1) ?? '—'}</td>
              <td>
                <StateBadge state={i.state} />
              </td>
              <td>
                <code>{i.id}</code>
              </td>
            </tr>
          ))}
          {data && !data.items.length && (
            <tr>
              <td colSpan={7} className="center muted">
                Ничего не найдено. Если каталог пуст — запустите синхронизацию на вкладке «Статус».
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {data && (offset > 0 || data.items.length === PAGE) && (
        <div className="pager">
          <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
            ← Назад
          </button>
          <span className="muted">
            {fmtNum(offset + 1)}–{fmtNum(offset + data.items.length)}
          </span>
          <button disabled={data.items.length < PAGE} onClick={() => setOffset(offset + PAGE)}>
            Вперёд →
          </button>
        </div>
      )}
    </div>
  );
}
