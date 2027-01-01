'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRefresh } from './refresh';

type Page = {
  waiting: number;
  entries: { id: string; position: number | null; email: string | null }[];
  nextOffset: number | null;
};
const size = 25;

export function Waitlist() {
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState(false);

  /**
   * The line moves without this page doing anything, so it is read again on a timer and not only
   * when it is first opened. Only the first read may put an error on screen: a refresh that fails
   * leaves the last count where it is, because a number a few seconds old beats an empty page.
   */
  const load = useCallback((signal?: AbortSignal) => {
    fetch('/api/operator/waitlist?limit=' + size + '&offset=' + offset, {
      signal, cache: 'no-store',
    }).then(async result => {
      if (!result.ok) throw new Error();
      const next = await result.json();
      if (!signal?.aborted) {
        setPage(next);
        setError(false);
      }
    }).catch(() => {
      if (signal && !signal.aborted) setError(true);
    });
  }, [offset]);

  useEffect(() => {
    const abort = new AbortController();
    load(abort.signal);
    return () => abort.abort();
  }, [load]);

  useRefresh(useCallback(() => { load(); }, [load]));

  function go(start: number) {
    setError(false);
    setPage(null);
    setOffset(start);
  }
  return <section>
    <h2>Waitlist</h2>
    {error ? <p role="alert">Could not load this page. Reload to retry.</p> : !page ? <p>Loading…</p> : <>
      <p>{page.waiting} waiting</p>
      {!page.entries.length && <p>No entries on this page.</p>}
      <ul>{page.entries.map(entry => <li key={entry.id}>
        {entry.position ?? 'Admitted'} · {entry.email ?? 'Address unavailable'}
      </li>)}</ul>
      {offset > 0 && <button type="button" onClick={() => go(offset - size)}>Previous</button>}
      {page.nextOffset !== null && <button type="button" onClick={() => go(page.nextOffset!)}>Next</button>}
    </>}
  </section>;
}
