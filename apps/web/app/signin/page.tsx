'use client';

import { useState } from 'react';

/**
 * Sign-in, the way D18 does it: better-auth starts the Google flow and answers with the URL the
 * browser must visit. The dashboard is where the person lands afterwards.
 *
 * A client component rather than a link because the endpoint is a POST: it needs a body, and it
 * answers with a URL instead of a redirect, so the browser has to be sent there on purpose.
 */
export default function SignInPage() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function continueWithGoogle(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const answer = await fetch('/api/auth/sign-in/social', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'google', callbackURL: '/dashboard' }),
      });
      const body = (await answer.json()) as { url?: string; message?: string };
      if (!answer.ok || !body.url) {
        throw new Error(body.message ?? 'Sign-in could not start.');
      }
      window.location.href = body.url;
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  }

  return (
    <main>
      <h1>Sign in</h1>
      <p className="muted">Regency uses your Google account to identify you. No password to keep.</p>

      <button className="button" type="button" onClick={continueWithGoogle} disabled={busy}>
        {busy ? 'Opening Google...' : 'Continue with Google'}
      </button>

      {error ? <p className="muted">{error}</p> : null}

      <p>
        <a href="/">Back</a>
      </p>
    </main>
  );
}
