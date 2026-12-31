'use client';

import { useEffect, useState } from 'react';

type Session = { id: string; current: boolean; createdAt: string };

export function SessionsPanel() {
  const [rows, setRows] = useState<Session[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/sessions', { cache: 'no-store', signal: controller.signal })
      .then(response => response.ok ? response.json() : Promise.reject())
      .then(setRows)
      .catch(() => { if (!controller.signal.aborted) setError('Could not load sessions. Reload to retry.'); });
    return () => controller.abort();
  }, []);

  async function end(id: string) {
    setBusy(true);
    setError('');
    try {
      const result = await fetch('/api/sessions/' + encodeURIComponent(id) + '/end', { method: 'POST' });
      if (result.status !== 204) throw new Error();
      setRows(previous => previous?.filter(row => row.id !== id) ?? null);
    } catch {
      setError('Could not confirm session removal. Reload to check.');
    } finally {
      setBusy(false);
    }
  }

  return <section id="sessions">
    <h2>Signed-in sessions</h2>
    {error && <p role="alert">{error}</p>}
    {!rows && !error && <p>Loading sessions…</p>}
    {rows?.map(row => <p key={row.id}>
      <time dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString()}</time>{' '}
      {row.current ? <strong>This session</strong> :
        <button className="button secondary" disabled={busy} onClick={() => end(row.id)}>End session</button>}
    </p>)}
  </section>;
}
