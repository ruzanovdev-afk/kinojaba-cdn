import { type ReactNode, useState } from 'react';
import type { Json, TmdbListItem } from '../api.ts';
import { ItemLink, StateBadge, displayTitle, fmtRating, href, img } from './common.tsx';

const arr = (v: Json): Json[] => (Array.isArray(v) ? v : []);

export function Section({ title, count, children, open = true }: { title: string; count?: number; children: ReactNode; open?: boolean }) {
  return (
    <details className="section" open={open}>
      <summary>
        <h3>
          {title}
          {count != null && <span className="muted"> · {count}</span>}
        </h3>
      </summary>
      <div className="section-body">{children}</div>
    </details>
  );
}

/** Показывает первые N, остальное — по кнопке. */
function useMore<T>(items: T[], n: number) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, n);
  const more =
    items.length > n ? (
      <button className="link" onClick={() => setAll(!all)}>
        {all ? 'Свернуть' : `Показать все ${items.length}`}
      </button>
    ) : null;
  return { shown, more };
}

export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  const visible = rows.filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== false && !(Array.isArray(v) && !v.length));
  if (!visible.length) return null;
  return (
    <dl className="meta">
      {visible.map(([k, v]) => (
        <FactRow key={k} label={k} value={v} />
      ))}
    </dl>
  );
}
function FactRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}

/** Список ссылок через запятую: компании, сети, создатели и т. п. */
export function Links({ kind, items, name = 'name' }: { kind: string; items: Json[]; name?: string }) {
  return (
    <>
      {arr(items).map((x, i) => (
        <span key={x.id ?? i}>
          {i > 0 && ', '}
          {x.id ? <ItemLink kind={kind} id={x.id}>{x[name] ?? x.id}</ItemLink> : x[name]}
        </span>
      ))}
    </>
  );
}

export function Chips({ items, kind }: { items: Json[]; kind?: string }) {
  return (
    <div className="chips">
      {arr(items).map((x, i) =>
        kind && x.id ? (
          <a key={x.id} className="chip" href={href(kind, x.id)}>
            {x.name}
          </a>
        ) : (
          <span key={x.id ?? i} className="chip">
            {x.name ?? x.english_name ?? x.iso_639_1 ?? x.iso_3166_1 ?? String(x)}
          </span>
        ),
      )}
    </div>
  );
}

/** Актёры: фото, имя (ссылка на персону), роль. Для aggregate_credits — роли и число эпизодов. */
export function Cast({ cast, title = 'Актёры' }: { cast: Json[]; title?: string }) {
  const { shown, more } = useMore(arr(cast), 24);
  if (!shown.length) return null;
  return (
    <Section title={title} count={arr(cast).length}>
      <div className="people">
        {shown.map((p: Json, i: number) => {
          const role = p.character ?? arr(p.roles).map((r: Json) => r.character).filter(Boolean).join(' / ');
          const eps = p.total_episode_count ?? p.roles?.reduce?.((a: number, r: Json) => a + (r.episode_count ?? 0), 0);
          return (
            <a key={`${p.id}-${i}`} className="person" href={href('person', p.id)}>
              {p.profile_path ? <img src={img(p.profile_path, 'w185')} alt="" loading="lazy" /> : <div className="noimg" />}
              <strong>{p.name}</strong>
              <span className="muted small">{role}</span>
              {eps ? <span className="muted small">{eps} эп.</span> : null}
            </a>
          );
        })}
      </div>
      {more}
    </Section>
  );
}

/** Съёмочная группа по департаментам. */
export function Crew({ crew }: { crew: Json[] }) {
  const list = arr(crew);
  if (!list.length) return null;
  const byDept = new Map<string, Json[]>();
  for (const c of list) {
    const d = c.department ?? '—';
    byDept.set(d, [...(byDept.get(d) ?? []), c]);
  }
  return (
    <Section title="Съёмочная группа" count={list.length} open={false}>
      <dl className="meta">
        {[...byDept.entries()].map(([dept, people]) => (
          <FactRow
            key={dept}
            label={dept}
            value={people.map((p, i) => {
              const job = p.job ?? arr(p.jobs).map((j: Json) => j.job).join(', ');
              return (
                <span key={`${p.id}-${i}`}>
                  {i > 0 && ', '}
                  <ItemLink kind="person" id={p.id}>
                    {p.name}
                  </ItemLink>{' '}
                  <span className="muted">({job})</span>
                </span>
              );
            })}
          />
        ))}
      </dl>
    </Section>
  );
}

const IMAGE_SIZE: Record<string, [string, string]> = {
  posters: ['w185', 'Постеры'],
  backdrops: ['w300', 'Бэкдропы'],
  logos: ['w185', 'Логотипы'],
  profiles: ['w185', 'Фото'],
  stills: ['w300', 'Кадры'],
};

export function Images({ images }: { images: Json }) {
  if (!images || typeof images !== 'object') return null;
  const groups = Object.entries(IMAGE_SIZE).filter(([k]) => arr(images[k]).length);
  if (!groups.length) return null;
  return (
    <Section title="Изображения" count={groups.reduce((a, [k]) => a + arr(images[k]).length, 0)} open={false}>
      {groups.map(([k, [size, label]]) => (
        <Gallery key={k} label={label} size={size} items={arr(images[k])} />
      ))}
    </Section>
  );
}

function Gallery({ label, size, items }: { label: string; size: string; items: Json[] }) {
  const { shown, more } = useMore(items, 12);
  return (
    <div className="gallery-block">
      <h4>
        {label} <span className="muted">· {items.length}</span>
      </h4>
      <div className="gallery">
        {shown.map((im: Json) => (
          <a key={im.file_path} href={img(im.file_path, 'original')} target="_blank" rel="noreferrer" title={`${im.width}×${im.height} · ${im.iso_639_1 ?? 'без языка'} · ${im.vote_average ?? 0}`}>
            <img src={img(im.file_path, size)} alt="" loading="lazy" />
          </a>
        ))}
      </div>
      {more}
    </div>
  );
}

export function Videos({ videos }: { videos: Json[] }) {
  const list = arr(videos);
  if (!list.length) return null;
  return (
    <Section title="Видео (трейлеры, тизеры)" count={list.length} open={false}>
      <div className="gallery">
        {list.map((v: Json) => {
          const url = v.site === 'YouTube' ? `https://www.youtube.com/watch?v=${v.key}` : v.site === 'Vimeo' ? `https://vimeo.com/${v.key}` : undefined;
          return (
            <a key={v.id ?? v.key} className="video-card" href={url} target="_blank" rel="noreferrer">
              {v.site === 'YouTube' && <img src={`https://i.ytimg.com/vi/${v.key}/mqdefault.jpg`} alt="" loading="lazy" />}
              <strong className="small">{v.name}</strong>
              <span className="muted small">
                {v.type} · {v.iso_639_1} · {v.size}p{v.official ? ' · официальное' : ''}
              </span>
            </a>
          );
        })}
      </div>
    </Section>
  );
}

/** Таблица произвольных строк. */
export function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  if (!rows.length) return null;
  return (
    <table className="videos compact">
      <thead>
        <tr>
          {head.map((h) => (
            <th key={h}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            {r.map((c, j) => (
              <td key={j}>{c}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const RELEASE_TYPES: Record<number, string> = {
  1: 'Премьера',
  2: 'Ограниченный',
  3: 'Кинотеатры',
  4: 'Цифровой',
  5: 'Физический',
  6: 'ТВ',
};

/** Релизы и возрастные рейтинги фильма по странам; у сериала — content_ratings. */
export function Releases({ data }: { data: Json }) {
  const movie = arr(data.release_dates?.results);
  const tv = arr(data.content_ratings?.results);
  if (!movie.length && !tv.length) return null;
  const sortRu = (a: Json, b: Json) => (a.iso_3166_1 === 'RU' ? -1 : b.iso_3166_1 === 'RU' ? 1 : a.iso_3166_1.localeCompare(b.iso_3166_1));
  return (
    <Section title="Релизы и возрастные рейтинги" count={movie.length || tv.length} open={false}>
      {movie.length > 0 && (
        <Table
          head={['Страна', 'Тип', 'Дата', 'Рейтинг', 'Примечание']}
          rows={[...movie].sort(sortRu).flatMap((c: Json) =>
            arr(c.release_dates).map((r: Json) => [
              c.iso_3166_1,
              RELEASE_TYPES[r.type] ?? r.type,
              r.release_date?.slice(0, 10),
              r.certification || '—',
              r.note,
            ]),
          )}
        />
      )}
      {tv.length > 0 && <Table head={['Страна', 'Рейтинг']} rows={[...tv].sort(sortRu).map((c: Json) => [c.iso_3166_1, c.rating])} />}
    </Section>
  );
}

export function Translations({ data }: { data: Json }) {
  const list = arr(data.translations?.translations);
  if (!list.length) return null;
  return (
    <Section title="Переводы" count={list.length} open={false}>
      <Table
        head={['Язык', 'Название', 'Слоган / описание']}
        rows={list.map((t: Json) => [
          `${t.english_name} (${t.iso_639_1}-${t.iso_3166_1})`,
          t.data?.title || t.data?.name || '—',
          <span className="small">{[t.data?.tagline, t.data?.overview || t.data?.biography].filter(Boolean).join(' — ').slice(0, 300)}</span>,
        ])}
      />
    </Section>
  );
}

export function AltTitles({ data }: { data: Json }) {
  const list = arr(data.alternative_titles?.titles ?? data.alternative_titles?.results ?? data.alternative_names?.results);
  if (!list.length) return null;
  return (
    <Section title="Альтернативные названия" count={list.length} open={false}>
      <Table head={['Страна', 'Название', 'Тип']} rows={list.map((t: Json) => [t.iso_3166_1 ?? '—', t.title ?? t.name, t.type || '—'])} />
    </Section>
  );
}

const EXTERNAL: Record<string, (v: string) => string> = {
  imdb_id: (v) => `https://www.imdb.com/${v.startsWith('nm') ? 'name' : 'title'}/${v}`,
  wikidata_id: (v) => `https://www.wikidata.org/wiki/${v}`,
  facebook_id: (v) => `https://www.facebook.com/${v}`,
  instagram_id: (v) => `https://www.instagram.com/${v}`,
  twitter_id: (v) => `https://x.com/${v}`,
  tiktok_id: (v) => `https://www.tiktok.com/@${v}`,
  youtube_id: (v) => `https://www.youtube.com/${v}`,
  tvdb_id: (v) => `https://thetvdb.com/?id=${v}`,
};

export function ExternalIds({ ids, homepage }: { ids: Json; homepage?: string }) {
  const entries = Object.entries(ids ?? {}).filter(([k, v]) => v && k !== 'id');
  if (!entries.length && !homepage) return null;
  return (
    <div className="chips">
      {homepage && (
        <a className="chip" href={homepage} target="_blank" rel="noreferrer">
          Сайт
        </a>
      )}
      {entries.map(([k, v]) => {
        const url = EXTERNAL[k]?.(String(v));
        const label = `${k.replace(/_id$/, '')}: ${v}`;
        return url ? (
          <a key={k} className="chip" href={url} target="_blank" rel="noreferrer">
            {label}
          </a>
        ) : (
          <span key={k} className="chip">
            {label}
          </span>
        );
      })}
    </div>
  );
}

const PROVIDER_TYPES: Record<string, string> = { flatrate: 'Подписка', rent: 'Аренда', buy: 'Покупка', free: 'Бесплатно', ads: 'С рекламой' };

export function WatchProviders({ providers }: { providers: Json }) {
  const results: Record<string, Json> = providers?.results ?? {};
  const countries = Object.keys(results).sort((a, b) => (a === 'RU' ? -1 : b === 'RU' ? 1 : a.localeCompare(b)));
  if (!countries.length) return null;
  return (
    <Section title="Где смотреть (JustWatch)" count={countries.length} open={false}>
      <Table
        head={['Страна', 'Где']}
        rows={countries.map((c) => [
          c,
          <div className="chips">
            {Object.entries(PROVIDER_TYPES).flatMap(([t, label]) =>
              arr(results[c][t]).map((p: Json) => (
                <span key={`${t}-${p.provider_id}`} className="chip" title={label}>
                  {p.logo_path && <img src={img(p.logo_path, 'w45')} alt="" />} {p.provider_name} <span className="muted">· {label}</span>
                </span>
              )),
            )}
          </div>,
        ])}
      />
    </Section>
  );
}

/** Горизонтальный ряд постеров со ссылками: рекомендации, похожие, части коллекции, фильмография. */
export function PosterRow({ title, items, kind }: { title: string; items: Json[]; kind?: string }) {
  const list = arr(items);
  const { shown, more } = useMore(list, 20);
  if (!list.length) return null;
  return (
    <Section title={title} count={list.length} open={false}>
      <div className="poster-row">
        {shown.map((m: Json, i: number) => {
          const k = kind ?? m.media_type ?? 'movie';
          const date = m.release_date ?? m.first_air_date ?? '';
          return (
            <a key={`${k}-${m.id}-${i}`} className="poster-card" href={href(k, m.id)}>
              {m.poster_path ? <img src={img(m.poster_path, 'w154')} alt="" loading="lazy" /> : <div className="noimg tall" />}
              <span className="small">{m.title ?? m.name}</span>
              <span className="muted small">
                {date.slice(0, 4)} {m.vote_average ? `· ${m.vote_average.toFixed(1)}` : ''}
              </span>
            </a>
          );
        })}
      </div>
      {more}
    </Section>
  );
}

export function Reviews({ reviews }: { reviews: Json[] }) {
  const list = arr(reviews);
  if (!list.length) return null;
  return (
    <Section title="Отзывы" count={list.length} open={false}>
      {list.map((r: Json) => (
        <details key={r.id} className="review">
          <summary>
            <strong>{r.author}</strong> <span className="muted">· {r.created_at?.slice(0, 10)}{r.author_details?.rating ? ` · ${r.author_details.rating}/10` : ''}</span>
          </summary>
          <p className="pre">{r.content}</p>
        </details>
      ))}
    </Section>
  );
}

/** Фильмография персоны: combined_credits, отсортированная по дате. */
export function Filmography({ credits }: { credits: Json }) {
  const cast = arr(credits?.cast);
  const crew = arr(credits?.crew);
  if (!cast.length && !crew.length) return null;
  const byDate = (a: Json, b: Json) => (b.release_date ?? b.first_air_date ?? '').localeCompare(a.release_date ?? a.first_air_date ?? '');
  const row = (c: Json, role: string) => [
    (c.release_date ?? c.first_air_date ?? '').slice(0, 4) || '—',
    <ItemLink kind={c.media_type} id={c.id}>
      {c.title ?? c.name}
    </ItemLink>,
    c.media_type === 'tv' ? 'Сериал' : 'Фильм',
    role,
    c.vote_average ? c.vote_average.toFixed(1) : '—',
  ];
  return (
    <Section title="Фильмография" count={cast.length + crew.length}>
      <Table
        head={['Год', 'Название', 'Тип', 'Роль', 'Рейтинг']}
        rows={[
          ...[...cast].sort(byDate).map((c) => row(c, c.character ? `Актёр: ${c.character}` : 'Актёр')),
          ...[...crew].sort(byDate).map((c) => row(c, `${c.department}: ${c.job}`)),
        ]}
      />
    </Section>
  );
}

/** Сезоны сериала или эпизоды сезона — дочерние записи из каталога. */
export function Children({ title, items }: { title: string; items: TmdbListItem[] }) {
  if (!items.length) return null;
  return (
    <Section title={title} count={items.length}>
      <div className="children">
        {items.map((c) => (
          <a key={c.id} className="child" href={href(c.kind, c.id)}>
            {c.imagePath ? (
              <img src={img(c.imagePath, c.kind === 'episode' ? 'w300' : 'w154')} alt="" loading="lazy" />
            ) : (
              <div className={`noimg ${c.kind === 'season' ? 'tall' : ''}`} />
            )}
            <span>{displayTitle(c)}</span>
            <span className="muted small">
              {c.date ?? ''} {c.voteAverage ? `· ${fmtRating(c.voteAverage, c.voteCount)}` : ''}
            </span>
            <StateBadge state={c.state} />
          </a>
        ))}
      </div>
    </Section>
  );
}
