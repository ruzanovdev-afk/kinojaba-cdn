import { useState } from 'react';
import { ApiError, api, type Json, type TmdbItemResponse, type TmdbKind } from '../api.ts';
import { formatDate } from '../format.ts';
import { StatusBadge, TrailerTag } from '../StatusBadge.tsx';
import { usePolling } from '../usePolling.ts';
import { JsonTree } from './JsonTree.tsx';
import { KIND_ONE, StateBadge, displayTitle, fmtMinutes, fmtMoney, fmtNum, fmtRating, href, img, setImageBase, tmdbSiteUrl } from './common.tsx';
import {
  AltTitles,
  Cast,
  Children,
  Chips,
  Crew,
  ExternalIds,
  Facts,
  Filmography,
  Images,
  Links,
  PosterRow,
  Releases,
  Reviews,
  Section,
  Table,
  Translations,
  Videos,
  WatchProviders,
} from './sections.tsx';

const GENDER = ['не указан', 'женский', 'мужской', 'небинарный'];
const langs = (v: Json[] | undefined) => (v ?? []).map((l: Json) => l.name || l.english_name || l.iso_639_1).join(', ');
const countries = (v: Json[] | undefined) => (v ?? []).map((c: Json) => c.name ?? c.iso_3166_1 ?? c).join(', ');

export function CatalogItem({ kind, id }: { kind: TmdbKind; id: number }) {
  const [notFound, setNotFound] = useState<{ canCreate: boolean } | null>(null);
  const { data, error, reload } = usePolling<TmdbItemResponse | null>(
    () =>
      api.tmdb.item(kind, id).then(
        (r) => {
          setImageBase(r.imageBase);
          setNotFound(null);
          return r;
        },
        (err) => {
          if (err instanceof ApiError && err.status === 404) {
            setNotFound({ canCreate: ['movie', 'tv', 'person', 'collection', 'company', 'network'].includes(kind) });
            return null;
          }
          throw err;
        },
      ),
    // Пока запись в очереди — подтягиваем, чтобы увидеть результат перепарсинга.
    (r) => r?.item.state === 'pending',
    `${kind}/${id}`,
    3000,
  );
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    setBusy(true);
    try {
      await api.tmdb.refresh(kind, id);
      await reload();
    } finally {
      setBusy(false);
    }
  };

  if (notFound) {
    return (
      <div className="detail">
        <p>
          {KIND_ONE[kind]} #{id} ещё нет в каталоге.
        </p>
        {notFound.canCreate && (
          <button className="primary" disabled={busy} onClick={() => void refresh()}>
            Спарсить сейчас
          </button>
        )}
      </div>
    );
  }
  if (!data) return error ? <p className="error">{error}</p> : <p className="muted">Загрузка…</p>;

  const { item, children, parent, season, videos } = data;
  const d: Json = item.data ?? {};
  const credits = kind === 'tv' || kind === 'season' ? (d.aggregate_credits ?? d.credits) : d.credits;
  const keywords = d.keywords?.keywords ?? d.keywords?.results;

  return (
    <div className="detail">
      <div className="hero" style={item.backdropPath ? { backgroundImage: `url(${img(item.backdropPath, 'w1280')})` } : undefined}>
        <div className="hero-inner">
          {item.imagePath ? <img className="hero-poster" src={img(item.imagePath, kind === 'episode' ? 'w300' : 'w342')} alt="" /> : <div className="hero-poster noimg tall" />}
          <div className="hero-text">
            <div className="crumbs small">
              <a href={`#/catalog/${kind}`}>{KIND_ONE[kind]}</a>
              {parent && (
                <>
                  {' · '}
                  <a href={href('tv', parent.id)}>{displayTitle(parent)}</a>
                </>
              )}
              {season && (
                <>
                  {' · '}
                  <a href={href('season', season.id)}>{displayTitle(season)}</a>
                </>
              )}
            </div>
            <h1>{displayTitle(item)}</h1>
            {item.originalTitle && item.originalTitle !== item.title && <div className="muted">{item.originalTitle}</div>}
            {d.tagline && <div className="tagline">«{d.tagline}»</div>}
            <div className="chips">
              {item.year && <span className="chip">{item.year}</span>}
              {item.voteAverage ? <span className="chip">★ {fmtRating(item.voteAverage, item.voteCount)}</span> : null}
              {d.runtime ? <span className="chip">{fmtMinutes(d.runtime)}</span> : null}
              {item.adult && <span className="chip">18+</span>}
              {(d.genres ?? []).map((g: Json) => (
                <span key={g.id} className="chip">
                  {g.name}
                </span>
              ))}
            </div>
            <div className="actions">
              <StateBadge state={item.state} />
              <button disabled={busy} onClick={() => void refresh()}>
                Перепарсить
              </button>
              <a className="button-link" href={tmdbSiteUrl(item)} target="_blank" rel="noreferrer">
                TMDB
              </a>
              {item.imdbId && (
                <a className="button-link" href={`https://www.imdb.com/${kind === 'person' ? 'name' : 'title'}/${item.imdbId}`} target="_blank" rel="noreferrer">
                  IMDb
                </a>
              )}
            </div>
            {item.error && <p className="error small">{item.error}</p>}
            {item.fetchedAt && <div className="muted small">Спарсено {formatDate(item.fetchedAt)} · популярность {item.popularity?.toFixed(2) ?? '—'}</div>}
          </div>
        </div>
      </div>

      {item.overview && <p className="overview">{item.overview}</p>}

      <Facts rows={factsFor(kind, d, item.date)} />
      <ExternalIds ids={d.external_ids ?? (item.imdbId ? { imdb_id: item.imdbId } : {})} homepage={d.homepage} />

      {(kind === 'movie' || kind === 'tv' || kind === 'season' || kind === 'episode') && (
        <Section title="Наши видео" count={videos.length}>
          {videos.length ? (
            <div className="children">
              {videos.map((v) => (
                <a key={v.id} className="child" href={`#/v/${v.id}`}>
                  {v.posterUrl ? <img src={v.posterUrl} alt="" /> : <div className="noimg" />}
                  <span>{v.title || v.id}</span>
                  {v.kind === 'trailer' && <TrailerTag language={v.language} />}
                  <StatusBadge video={v} />
                </a>
              ))}
            </div>
          ) : (
            <p className="muted small">Пока нет. Привязать видео можно в его карточке.</p>
          )}
        </Section>
      )}

      {kind === 'tv' && <Children title="Сезоны" items={children} />}
      {kind === 'season' && <Children title="Эпизоды" items={children} />}
      {kind === 'collection' && <PosterRow title="Части коллекции" items={d.parts} kind="movie" />}
      {kind === 'tv' && d.last_episode_to_air && <EpisodeBrief title="Последний вышедший эпизод" ep={d.last_episode_to_air} />}
      {kind === 'tv' && d.next_episode_to_air && <EpisodeBrief title="Следующий эпизод" ep={d.next_episode_to_air} />}

      {credits && <Cast cast={credits.cast} />}
      {kind === 'episode' && <Cast title="Приглашённые звёзды" cast={d.credits?.guest_stars ?? d.guest_stars} />}
      {credits && <Crew crew={credits.crew} />}
      {kind === 'person' && <Filmography credits={d.combined_credits} />}

      {keywords?.length ? (
        <Section title="Ключевые слова" count={keywords.length} open={false}>
          <Chips items={keywords} kind="keyword" />
        </Section>
      ) : null}
      <Videos videos={d.videos?.results} />
      <Images images={d.images} />
      <Releases data={d} />
      <WatchProviders providers={d['watch/providers']} />
      <AltTitles data={d} />
      <Translations data={d} />
      <PosterRow title="Рекомендации" items={d.recommendations?.results} kind={kind === 'tv' ? 'tv' : 'movie'} />
      <PosterRow title="Похожие" items={d.similar?.results} kind={kind === 'tv' ? 'tv' : 'movie'} />
      <Reviews reviews={d.reviews?.results} />
      {d.lists?.results?.length ? (
        <Section title="Входит в пользовательские списки" count={d.lists.total_results} open={false}>
          <Table head={['Список', 'Фильмов', 'Язык']} rows={d.lists.results.map((l: Json) => [l.name, l.item_count, l.iso_639_1])} />
        </Section>
      ) : null}
      {d.episode_groups?.results?.length ? (
        <Section title="Группы эпизодов" count={d.episode_groups.results.length} open={false}>
          <Table
            head={['Название', 'Тип', 'Групп', 'Эпизодов']}
            rows={d.episode_groups.results.map((g: Json) => [g.name, g.type, g.group_count, g.episode_count])}
          />
        </Section>
      ) : null}

      <Section title="Все данные (полный ответ TMDB)" open={false}>
        <Facts
          rows={[
            ['В выгрузке', item.exportSeenAt],
            ['Попыток', item.attempts ? String(item.attempts) : null],
            ['Создано', formatDate(item.createdAt)],
            ['Обновлено', formatDate(item.updatedAt)],
          ]}
        />
        {item.data ? <JsonTree value={item.data} name="data" open /> : <p className="muted">Данные ещё не загружены.</p>}
      </Section>
    </div>
  );
}

function EpisodeBrief({ title, ep }: { title: string; ep: Json }) {
  return (
    <Section title={title}>
      <a href={href('episode', ep.id)}>
        S{ep.season_number}E{ep.episode_number} · {ep.name}
      </a>{' '}
      <span className="muted">· {ep.air_date}</span>
    </Section>
  );
}

function factsFor(kind: TmdbKind, d: Json, date: string | null): [string, React.ReactNode][] {
  switch (kind) {
    case 'movie':
      return [
        ['Премьера', d.release_date],
        ['Статус', d.status],
        ['Длительность', d.runtime ? fmtMinutes(d.runtime) : null],
        ['Бюджет', d.budget ? fmtMoney(d.budget) : null],
        ['Сборы', d.revenue ? fmtMoney(d.revenue) : null],
        ['Язык оригинала', d.original_language],
        ['Языки', langs(d.spoken_languages)],
        ['Страны', countries(d.production_countries)],
        ['Страна происхождения', (d.origin_country ?? []).join(', ')],
        ['Студии', <Links kind="company" items={d.production_companies} />],
        ['Коллекция', d.belongs_to_collection ? <a href={href('collection', d.belongs_to_collection.id)}>{d.belongs_to_collection.name}</a> : null],
        ['Видео-релиз', d.video ? 'да' : null],
      ];
    case 'tv':
      return [
        ['Первый эфир', d.first_air_date],
        ['Последний эфир', d.last_air_date],
        ['Статус', d.status],
        ['Тип', d.type],
        ['Выходит', d.in_production ? 'да' : 'нет'],
        ['Сезонов / эпизодов', `${fmtNum(d.number_of_seasons)} / ${fmtNum(d.number_of_episodes)}`],
        ['Длительность эпизода', (d.episode_run_time ?? []).map((m: number) => fmtMinutes(m)).join(', ')],
        ['Создатели', <Links kind="person" items={d.created_by} />],
        ['Сети', <Links kind="network" items={d.networks} />],
        ['Студии', <Links kind="company" items={d.production_companies} />],
        ['Язык оригинала', d.original_language],
        ['Языки', langs(d.spoken_languages)],
        ['Страны', countries(d.production_countries) || (d.origin_country ?? []).join(', ')],
      ];
    case 'season':
      return [
        ['Номер', d.season_number],
        ['Эфир', d.air_date],
        ['Эпизодов', d.episodes?.length],
        ['Рейтинг', d.vote_average ? d.vote_average.toFixed(1) : null],
      ];
    case 'episode':
      return [
        ['Сезон / эпизод', `${d.season_number} / ${d.episode_number}`],
        ['Эфир', d.air_date],
        ['Длительность', d.runtime ? fmtMinutes(d.runtime) : null],
        ['Тип', d.episode_type],
        ['Код производства', d.production_code],
      ];
    case 'person':
      return [
        ['Профессия', d.known_for_department],
        ['Дата рождения', d.birthday],
        ['Дата смерти', d.deathday],
        ['Место рождения', d.place_of_birth],
        ['Пол', GENDER[d.gender] ?? null],
        ['Также известен как', (d.also_known_as ?? []).join(', ')],
      ];
    case 'collection':
      return [['Частей', d.parts?.length]];
    case 'company':
    case 'network':
      return [
        ['Штаб-квартира', d.headquarters],
        ['Страна', d.origin_country],
        ['Материнская компания', d.parent_company ? <a href={href('company', d.parent_company.id)}>{d.parent_company.name}</a> : null],
        ['Логотипы', d.images?.logos?.length],
      ];
    default:
      return [['Дата', date]];
  }
}
