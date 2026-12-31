'use client';

import { useEffect, useState } from 'react';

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
  useEffect(() => {
    const abort = new AbortController();
    fetch('/api/operator/waitlist?limit=' + size + '&offset=' + offset, {
      signal: abort.signal, cache: 'no-store',
    }).then(async result => {
      if (!result.ok) throw new Error();
      const next = await result.json();
      if (!abort.signal.aborted) setPage(next);
    }).catch(() => { if (!abort.signal.aborted) setError(true); });
    return () => abort.abort();
  }, [offset]);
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
