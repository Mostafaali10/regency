'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { AccessBrand } from '../access-brand';
import { WaitlistCta } from '../waitlist-modal';
import { isInviteCode } from '../invite-code';

/**
 * "I have an invitation", typed rather than clicked.
 *
 * The link is the usual way in; this is for the person who was given the code by voice, or whose
 * mail client mangled the URL. Both end in the same place: the code goes into the cookie and the
 * browser goes to the sign-in page.
 */
export default function JoinPage() {
  const router = useRouter();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent): void {
    event.preventDefault();
    const clean = code.trim();
    if (!isInviteCode(clean)) {
      setError('That does not look like an invitation code.');
      return;
    }
    router.push(`/join/${encodeURIComponent(clean)}`);
  }

  return (
    <main className="access-page">
      <div className="access-card">
        <AccessBrand id="join" />
        <h1>Use your invitation</h1>
        <p className="muted">Enter the code from your invitation, then sign in with Google.</p>

        <form onSubmit={submit}>
          <label className="field">
            Invitation code
            <input
              value={code}
              onChange={event => setCode(event.target.value)}
              autoComplete="one-time-code"
              spellCheck={false}
              placeholder="Enter your code"
            />
          </label>
          <button className="button" type="submit" disabled={code.trim().length === 0}>
            Continue
          </button>
        </form>

        {error ? <p role="alert">{error}</p> : null}

        <div className="access-links"><WaitlistCta className="access-link" />
          <a href="/signin">Sign in</a></div>
      </div>
    </main>
  );
}
