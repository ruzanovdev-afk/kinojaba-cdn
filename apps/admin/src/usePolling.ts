import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Загружает данные и опрашивает раз в intervalMs, пока shouldPoll(data) истинно.
 * При смене key перезагружает сразу. Возвращает reload для ручного обновления.
 */
export function usePolling<T>(
  load: () => Promise<T>,
  shouldPoll: (data: T) => boolean,
  key = '',
  intervalMs = 2000,
) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const pollRef = useRef(shouldPoll);
  pollRef.current = shouldPoll;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const reload = useCallback(async () => {
    clearTimeout(timer.current);
    try {
      const next = await loadRef.current();
      setData(next);
      setError(null);
      if (pollRef.current(next)) timer.current = setTimeout(reload, intervalMs);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      timer.current = setTimeout(reload, intervalMs * 3);
    }
  }, [intervalMs]);

  useEffect(() => {
    void reload();
    return () => clearTimeout(timer.current);
  }, [reload, key]);

  return { data, error, reload };
}
