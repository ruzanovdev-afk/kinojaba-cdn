import { useCallback, useEffect, useState } from 'react';
import { api, type TmdbKind, type TmdbState } from './api.ts';
import { CatalogItem } from './catalog/CatalogItem.tsx';
import { CatalogList } from './catalog/CatalogList.tsx';
import { CatalogStatus } from './catalog/CatalogStatus.tsx';
import { CATALOG_KINDS, KIND_LABEL, setImageBase } from './catalog/common.tsx';
import { Login } from './Login.tsx';

type Route =
  | { page: 'catalog-status' }
  | { page: 'catalog-list'; kind: TmdbKind; state?: TmdbState }
  | { page: 'catalog-item'; kind: TmdbKind; id: number };

/** Hash-маршруты: #/ (= #/catalog), #/catalog, #/catalog/<kind>[?state=], #/catalog/<kind>/<id>. */
function parseRoute(hash: string): Route {
  const [path = '', query = ''] = hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  const kind = parts[1] as TmdbKind | undefined;
  if (parts[0] !== 'catalog' || !kind || !CATALOG_KINDS.includes(kind)) return { page: 'catalog-status' };
  if (parts[2] && /^\d+$/.test(parts[2])) return { page: 'catalog-item', kind, id: Number(parts[2]) };
  const state = new URLSearchParams(query).get('state') as TmdbState | null;
  return { page: 'catalog-list', kind, state: state ?? undefined };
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

  const activeKind = route.page === 'catalog-list' || route.page === 'catalog-item' ? route.kind : null;

  return (
    <div className="layout">
      <header className="topbar">
        <a href="#/catalog" className="brand">
          kinojaba-cdn
        </a>
        <nav className="nav">
          <a href="#/catalog" className="active">
            Каталог TMDB
          </a>
        </nav>
        <span className="spacer" />
        <span className="muted">{user}</span>
        <button className="link" onClick={logout}>
          Выйти
        </button>
      </header>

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

      <main>
        {route.page === 'catalog-status' && <CatalogStatus />}
        {route.page === 'catalog-list' && <CatalogList key={route.kind} kind={route.kind} initialState={route.state} />}
        {route.page === 'catalog-item' && <CatalogItem key={`${route.kind}/${route.id}`} kind={route.kind} id={route.id} />}
      </main>
    </div>
  );
}
