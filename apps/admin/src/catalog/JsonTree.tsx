import { useState } from 'react';
import type { Json } from '../api.ts';

const PAGE = 100;

/** Сворачиваемое дерево полного ответа TMDB: ветки раскрываются по клику, большие массивы — страницами. */
export function JsonTree({ value, name, open = false }: { value: Json; name?: string; open?: boolean }) {
  if (value === null || typeof value !== 'object') {
    return (
      <div className="jt-leaf">
        {name !== undefined && <span className="jt-key">{name}: </span>}
        <span className={`jt-${value === null ? 'null' : typeof value}`}>{JSON.stringify(value)}</span>
      </div>
    );
  }
  return <Branch value={value} name={name} open={open} />;
}

function Branch({ value, name, open }: { value: Json; name?: string; open: boolean }) {
  const [shown, setShown] = useState(PAGE);
  const [isOpen, setOpen] = useState(open);
  const isArray = Array.isArray(value);
  const entries: [string, Json][] = isArray ? (value as Json[]).map((v, i) => [String(i), v]) : Object.entries(value);
  const summary = isArray ? `[${entries.length}]` : `{${entries.length}}`;

  return (
    <details className="jt-branch" open={isOpen} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        {name !== undefined && <span className="jt-key">{name} </span>}
        <span className="muted">{summary}</span>
      </summary>
      {isOpen && (
        <div className="jt-children">
          {entries.slice(0, shown).map(([k, v]) => (
            <JsonTree key={k} name={k} value={v} />
          ))}
          {entries.length > shown && (
            <button className="link" onClick={() => setShown(shown + PAGE)}>
              Ещё {Math.min(PAGE, entries.length - shown)} из {entries.length - shown}
            </button>
          )}
        </div>
      )}
    </details>
  );
}
