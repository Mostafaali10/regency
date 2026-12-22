'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';

/**
 * The consent screen an AI client's sign-in lands on.
 *
 * The OAuth server redirects here with its whole signed query in the URL, and expects it back in
 * the body as `oauth_query` when the person answers. Allowing answers with the URL the client's
 * own redirect should go to, code and all; the browser is sent there, which is how the client
 * gets its authorization code.
 */
function Consent() {
  const params = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const clientId = params.get('client_id') ?? 'An application';
  const scopes = (params.get('scope') ?? '').split(' ').filter(Boolean);

  async function answer(accept: boolean): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const reply = await fetch('/api/auth/oauth2/consent', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accept, oauth_query: params.toString() }),
      });
      const body = (await reply.json()) as { url?: string; message?: string };
      if (!reply.ok || !body.url) {
        throw new Error(body.message ?? 'The authorization server did not answer.');
      }
      window.location.href = body.url;
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  }

  return (
    <main>
      <h1>Allow this app to use your devices?</h1>
      <p className="muted">
        <strong>{clientId}</strong> is asking to connect to Regency on your behalf.
      </p>

      {scopes.length > 0 ? (
        <>
          <p className="muted">It asked for:</p>
          <ul className="muted">
            {scopes.map((scope) => (
              <li key={scope}>{scope}</li>
            ))}
          </ul>
        </>
      ) : null}

      <p className="muted">
        It can only reach the devices on this account, and you can revoke it later from the
        dashboard.
      </p>

      <button className="button" type="button" onClick={() => answer(true)} disabled={busy}>
        {busy ? 'Working...' : 'Allow'}
      </button>{' '}
      <button type="button" onClick={() => answer(false)} disabled={busy}>
        Deny
      </button>

      {error ? <p className="muted">{error}</p> : null}
    </main>
  );
}

export default function ConsentPage() {
  // useSearchParams needs a Suspense boundary in the app router, or the page cannot prerender.
  return (
    <Suspense fallback={<main><p className="muted">Loading...</p></main>}>
      <Consent />
    </Suspense>
  );
}
