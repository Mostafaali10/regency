'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Confirmation, type ConfirmationProps } from './confirmation';

/**
 * The consent screen an AI client's sign-in lands on.
 *
 * The OAuth server redirects here with its whole signed query in the URL, and expects it back in
 * the body as `oauth_query` when the person answers. Allowing answers with the URL the client's
 * own redirect should go to, code and all; the browser is sent there, which is how the client
 * gets its authorization code.
 */
type Device = { id: string; name: string; status: string; scopes: string[] };

const permissions: Record<string, string> = {
  read: 'Read files',
  write: 'Read and write files',
  execute: 'Read files and run commands',
  openid: 'Identify your account',
  profile: 'View your profile',
  email: 'View your email address',
  offline_access: 'Renew access without another sign-in',
};

function Consent() {
  const params = useSearchParams();
  const [confirmed, setConfirmed] = useState<ConfirmationProps | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const clientId = params.get('client_id') ?? 'An application';
  const [devices, setDevices] = useState<Device[]>([]);
  const [selected, setSelected] = useState('');
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/devices', { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error('Sign in to choose a device.');
        const rows: Device[] = await response.json();
        const active = rows.filter(row => row.status === 'active' && row.scopes.length > 0);
        setDevices(active);
        if (active.length === 1) setSelected(active[0]!.id);
        setLoaded(true);
      })
      .catch(failure => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, []);
  const device = devices.find(row => row.id === selected);
  const scopes = (params.get('scope') ?? '').split(' ').filter(scope => {
    if (!Object.hasOwn(permissions, scope)) return false;
    if (scope === 'read') return device?.scopes.some(name => ['fs.read', 'fs.write', 'fs.execute'].includes(name));
    if (scope === 'write' || scope === 'execute') return device?.scopes.includes('fs.' + scope);
    return true;
  });
  const hasTools = scopes.some(scope => ['read', 'write', 'execute'].includes(scope));

  async function answer(accept: boolean): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const reply = await fetch('/api/auth/oauth2/consent', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          accept, oauth_query: params.toString(), device_id: selected, scope: scopes.join(' '),
        }),
      });
      const body = (await reply.json()) as { url?: string; message?: string };
      if (!reply.ok || !body.url) {
        throw new Error(body.message ?? 'The authorization server did not answer.');
      }
      const url = body.url;
      if (!accept || !device || new URL(url, window.location.href).searchParams.has('error')) {
        window.location.href = url;
        return;
      }
      setConfirmed({
        client: clientId,
        device: device.name,
        permissions: scopes.map(scope => permissions[scope]!),
        onContinue: () => { window.location.href = url; },
      });
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  }

  if (confirmed) return <Confirmation {...confirmed} />;

  return (
    <main className="doc">
      <h1>Allow this app to use this device?</h1>
      <p className="muted">
        <strong>{clientId}</strong> is asking to connect to Regency on your behalf.
      </p>

      {loaded && !devices.length ? <p>No active device has a tool grant. Check your dashboard.</p> : null}
      {devices.length ? (
        <label>Device{' '}
          <select value={selected} onChange={event => setSelected(event.target.value)} disabled={busy}>
            <option value="">Choose a device</option>
            {devices.map(row => <option key={row.id} value={row.id}>{row.name} ({row.id.slice(-8)})</option>)}
          </select>
        </label>
      ) : null}
      {device ? (
        <>
          <p>Allow {clientId} to use these permissions on {device.name}</p>
          <ul>{scopes.map(scope => <li key={scope}>{permissions[scope]}</li>)}</ul>
          {!hasTools ? <p>No tool access. The client must request an allowed tool scope.</p> : null}
        </>
      ) : null}

      <div className="doc-actions">
        <button
          className="button"
          type="button"
          onClick={() => answer(true)}
          disabled={busy || !device || !hasTools}
        >
          {busy ? 'Working...' : 'Allow'}
        </button>
        <button className="button secondary" type="button" onClick={() => answer(false)} disabled={busy}>
          Deny
        </button>
      </div>

      {error ? <p className="muted">{error}</p> : null}
    </main>
  );
}

export default function ConsentPage() {
  // useSearchParams needs a Suspense boundary in the app router, or the page cannot prerender.
  return (
    <Suspense fallback={<main className="doc"><p className="muted">Loading...</p></main>}>
      <Consent />
    </Suspense>
  );
}
