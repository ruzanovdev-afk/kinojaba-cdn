import { useCallback, useEffect, useState } from 'react';
import { api, type TmdbKind, type TmdbState, type VideoKind, type VideoStatus } from './api.ts';
import { CatalogItem } from './catalog/CatalogItem.tsx';
import { CatalogList } from './catalog/CatalogList.tsx';
import { CatalogStatus } from './catalog/CatalogStatus.tsx';
import { CATALOG_KINDS, KIND_LABEL, setImageBase } from './catalog/common.tsx';
import { Login } from './Login.tsx';
import { VideoDetail } from './VideoDetail.tsx';
import { VideoList } from './VideoList.tsx';

type Route =
  | { page: 'videos'; kind?: VideoKind; status?: VideoStatus }
  | { page: 'video'; id: string }
  | { page: 'catalog-status' }
  | { page: 'catalog-list'; kind: TmdbKind; state?: TmdbState }
  | { page: 'catalog-item'; kind: TmdbKind; id: number };

/** Hash-маршруты: #/[?kind=&status=], #/v/<id>, #/catalog, #/catalog/<kind>[?state=], #/catalog/<kind>/<id>. */
function parseRoute(hash: string): Route {
  const [path = '', query = ''] = hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'v' && parts[1]) return { page: 'video', id: parts[1] };
  if (parts[0] === 'catalog') {
    const kind = parts[1] as TmdbKind | undefined;
    if (!kind || !CATALOG_KINDS.includes(kind)) return { page: 'catalog-status' };
    if (parts[2] && /^\d+$/.test(parts[2])) return { page: 'catalog-item', kind, id: Number(parts[2]) };
    const state = new URLSearchParams(query).get('state') as TmdbState | null;
    return { page: 'catalog-list', kind, state: state ?? undefined };
  }
  const q = new URLSearchParams(query);
  return {
    page: 'videos',
    kind: (q.get('kind') as VideoKind | null) ?? undefined,
    status: (q.get('status') as VideoStatus | null) ?? undefined,
  };
}

function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash));
  useEffect(() => {
    const on = () => {
      setRoute(parseRoute(location.hash));
      scrollTo(0, 0);
    };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function App() {
  const [user, setUser] = useState<string | null | undefined>(undefined);
  const route = useRoute();

  useEffect(() => {
    // Любая ошибка (401, API недоступен) — показываем вход; ошибка логина объяснит причину.
    api.me().then(
      (r) => setUser(r.username),
      () => setUser(null),
    );
  }, []);

  useEffect(() => {
    if (user) api.tmdb.config().then((c) => setImageBase(c.imageBase), () => {});
  }, [user]);

  const logout = useCallback(async () => {
    await api.logout().catch(() => {});
    setUser(null);
  }, []);

  if (user === undefined) return <div className="center muted">Загрузка…</div>;
  if (user === null) return <Login onLogin={setUser} />;

  const inCatalog = route.page.startsWith('catalog');
  const activeKind = route.page === 'catalog-list' || route.page === 'catalog-item' ? route.kind : null;

  return (
    <div className="layout">
      <header className="topbar">
        <a href="#/" className="brand">
          kinojaba-cdn
        </a>
        <nav className="nav">
          <a href="#/" className={inCatalog ? '' : 'active'}>
            Видео
          </a>
          <a href="#/catalog" className={inCatalog ? 'active' : ''}>
            Каталог TMDB
          </a>
        </nav>
        <span className="spacer" />
        <span className="muted">{user}</span>
        <button className="link" onClick={logout}>
          Выйти
        </button>
      </header>

      {inCatalog && (
        <nav className="subnav">
          <a href="#/catalog" className={route.page === 'catalog-status' ? 'active' : ''}>
            Статус
          </a>
          {CATALOG_KINDS.map((k) => (
            <a key={k} href={`#/catalog/${k}`} className={activeKind === k ? 'active' : ''}>
              {KIND_LABEL[k]}
            </a>
          ))}
        </nav>
      )}

      <main>
        {route.page === 'videos' && (
          <VideoList key={`${route.kind}:${route.status}`} initialKind={route.kind} initialStatus={route.status} />
        )}
        {route.page === 'video' && <VideoDetail id={route.id} />}
        {route.page === 'catalog-status' && <CatalogStatus />}
        {route.page === 'catalog-list' && <CatalogList key={route.kind} kind={route.kind} initialState={route.state} />}
        {route.page === 'catalog-item' && <CatalogItem key={`${route.kind}/${route.id}`} kind={route.kind} id={route.id} />}
      </main>
    </div>
  );
}
