'use client';

import { useState, type FormEvent } from 'react';

/**
 * The waitlist, on the landing page and before any sign-in.
 *
 * One field, one button, and one promise: the address is used to send an invitation and nothing
 * else. The server stores the sealed address and the hash it is keyed by, which is the same shape
 * the allowlist already uses, and the position it answers with is where the person stands in the
 * line as it is today.
 */
export function WaitlistModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [position, setPosition] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return null;
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/waitlist', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const body = (await response.json()) as { position?: number; message?: string };
      if (!response.ok || typeof body.position !== 'number') {
        throw new Error(body.message ?? 'Could not add you to the list.');
      }
      setPosition(body.position);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="waitlist-title"
        onClick={event => event.stopPropagation()}
      >
        {position === null ? (
          <form onSubmit={submit}>
            <h2 id="waitlist-title">Join the waitlist</h2>
            <p className="muted">
              Regency is an invite-only beta. Leave your address and we will write to you when a
              place opens.
            </p>
            <label className="field">
              Email
              <input
                type="email"
                value={email}
                onChange={event => setEmail(event.target.value)}
                autoComplete="email"
                required
              />
            </label>
            <button className="button" type="submit" disabled={busy || email.trim().length === 0}>
              {busy ? 'Joining...' : 'Join the waitlist'}
            </button>
            <p className="muted">We use your email only to send an invitation.</p>
            {error ? <p className="muted">{error}</p> : null}
            <p className="modal-links">
              <a href="/join">I have an invitation</a>
              <a href="/signin">Already a member? Sign in</a>
            </p>
          </form>
        ) : (
          <div>
            <h2 id="waitlist-title">You are on the list</h2>
            <p>
              You are number <strong>{position}</strong> in line. We use your email only to send an
              invitation.
            </p>
            <p className="modal-links">
              <a href="/join">I have an invitation</a>
              <button className="button secondary" type="button" onClick={onClose}>
                Close
              </button>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The hero's own button, with the modal it opens.
 *
 * A separate component so the landing page stays a server component: only the button and the
 * dialog need state.
 */
export function WaitlistCta({ label = 'Join the waitlist', className = 'lp-btn lp-btn-ghost' }: { label?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={className} type="button" onClick={() => setOpen(true)}>
        {label}
      </button>
      <WaitlistModal open={open} onClose={() => setOpen(false)} />
    </>
  );
}
