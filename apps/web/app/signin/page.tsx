'use client';

import { useEffect, useState } from 'react';

import { AccessBrand } from '../access-brand';
import { WaitlistCta, WaitlistModal } from '../waitlist-modal';
import { ClientIcon } from '../icons';
import { signOutCurrentSession } from '../sign-out';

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
  // Read after mount: the address bar is not there while the server renders this page.
  const [fresh, setFresh] = useState(false);
  // Set when sign-in came back without an invitation: the panel explains that and offers the line.
  const [waitlisted, setWaitlisted] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setFresh(params.get('fresh') === '1');
    setWaitlisted(params.get('waitlisted') === '1');
    try {
      // Older pages cached the previous sign-in address in this tab.
      window.sessionStorage.removeItem('regency.waitlist.email');
    } catch {
      // Sign-in also works when the browser blocks storage.
    }
  }, []);

  async function continueWithGoogle(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      // A confirmation is a sign-in from the last few minutes, so signing in again has to make a
      // new session. Better Auth keeps the old one alive otherwise, and its age is what counts.
      if (fresh && !(await signOutCurrentSession())) {
        setError('We could not confirm sign-out. Try again to continue with Google.');
        setBusy(false);
        return;
      }
      const answer = await fetch('/api/auth/sign-in/social', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // Absolute, on the browser's own origin. A relative path is resolved against the
        // auth server's baseURL, which is the API (:3001 in development), so the person landed
        // on a route that only the dashboard has and got a 404 after a successful sign-in.
        // /welcome, not /dashboard: the landing decision lives there, and a sign-in that
        // goes straight to the dashboard walks past the only place that decides who gets in.
        body: JSON.stringify({ provider: 'google', callbackURL: `${window.location.origin}/welcome` }),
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
    <main className="access-page">
      <div className="access-card">
        <AccessBrand id="signin" />
        <h1>Sign in to Regency</h1>
        <p className="muted">Use your Google account to manage your Windows devices.</p>
        {fresh ? <p className="muted">Sign in again to confirm this change.</p> : null}

        <button className="button google-signin" type="button" onClick={continueWithGoogle} disabled={busy}>
          <ClientIcon name="Google" />{busy ? 'Opening Google...' : 'Continue with Google'}
        </button>

        {error ? <p role="alert">{error}</p> : null}

        <div className="access-links"><a href="/join">I have an invitation</a>
          <WaitlistCta className="access-link" /></div>
      </div>
      <WaitlistModal
        open={waitlisted}
        onClose={() => setWaitlisted(false)}
        invitationOnly
      />
    </main>
  );
}
