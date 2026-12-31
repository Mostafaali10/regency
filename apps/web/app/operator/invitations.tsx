'use client';

import { useState, useEffect } from 'react';

type Invite = { id: string; expiresAt: string };
const path = '/api/operator/invitations';

export function Invitations() {
  const [rows, setRows] = useState<Invite[]>([]);
  const [issued, setIssued] = useState<{ id: string; code: string } | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(path, { cache: 'no-store', signal: controller.signal }).then(async result => {
      if (!result.ok) throw new Error();
      const entries = await result.json();
      if (!controller.signal.aborted) setRows(entries);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, []);

  async function change(id?: string) {
    setBusy(true);
    try {
      const result = await fetch(id ? path + '/' + encodeURIComponent(id) + '/revoke' : path, { method: 'POST' });
      if (result.status !== (id ? 204 : 201)) throw new Error();
      if (id) {
        setRows(previous => previous.filter(item => item.id !== id));
        if (issued?.id === id) setIssued(null);
      } else {
        const entry = await result.json();
        setIssued({ id: entry.id, code: entry.code });
        setRows(previous => [...previous, { id: entry.id, expiresAt: entry.expiresAt }]);
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return <section>
    <h2>One-time invitations</h2>
    <p>Each code expires after 24 hours. Share it privately. It is shown only once.</p>
    {failed && <p role="alert">Could not confirm the current invitations. Reload before trying again.</p>}
    {issued && <p role="status">Code for {issued.id.slice(0, 8)} <code>{issued.code}</code>{' '}
      <button type="button" onClick={() => setIssued(null)}>Hide code</button></p>}
    <button className="button" disabled={busy || failed || !!issued} onClick={() => change()}>Issue invitation</button>
    <ul>{rows.map(row => <li key={row.id}>
      {row.id.slice(0, 8)} · expires {new Date(row.expiresAt).toLocaleString()}{' '}
      <button type="button" disabled={busy || failed} onClick={() => change(row.id)}>Revoke</button>
    </li>)}</ul>
  </section>;
}
