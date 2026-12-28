'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { isInviteCode } from '../invite-code';

/**
 * The code box that sits inside the landing page's invite card.
 *
 * The page owns the frame, the heading and the line above it; this owns only the field, the
 * button and the one error a person can actually cause by typing. It ends where /join ends: the
 * code goes into the cookie and the browser goes to the sign-in page.
 */
export function InviteCodeForm() {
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
    <form onSubmit={submit} className="invite-code-form">
      <label className="field">
        Invitation code
        <input
          value={code}
          onChange={event => setCode(event.target.value)}
          autoComplete="one-time-code"
          spellCheck={false}
          placeholder="abc12def34"
        />
      </label>
      <button className="button" type="submit" disabled={code.trim().length === 0}>
        Continue
      </button>
      {error ? <p className="muted">{error}</p> : null}
    </form>
  );
}
