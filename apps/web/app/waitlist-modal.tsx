'use client';

import { AccessBrand } from './access-brand';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';

// Only show messages we control. A missing reply can follow a successful submission.
export async function requestWaitlist(email: string): Promise<string | null> {
  const retry = 'We could not confirm your request. Please try again.';
  try {
    const response = await fetch('/api/waitlist', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: email.trim() }),
    });
    if (response.status === 400) return 'Enter a valid email address.';
    if (response.status === 429) return 'Too many requests. Please try again later.';
    return response.ok && (await response.json())?.ok === true ? null : retry;
  } catch {
    return retry;
  }
}

export function WaitlistModal({ open, onClose, invitationOnly = false }: {
  open: boolean;
  onClose: () => void;
  /** The sign-in landing has already added this account to the waitlist. */
  invitationOnly?: boolean;
}) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    return () => node.close();
  }, [open]);

  if (!open) {
    return null;
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const failure = await requestWaitlist(email);
    setBusy(false);
    if (failure) setError(failure);
    else setSubmitted(true);
  }

  return (
    <dialog ref={dialog} className="modal access-card" aria-labelledby={title} onCancel={onClose}>
      <button type="button" aria-label="Close" className="close" onClick={onClose}>×</button>
      <AccessBrand id={title + '-brand'} />
      <div>
        {invitationOnly ? (
          <div>
            <h2 id={title}>Regency is invitation-only</h2>
            <p className="muted">Check your place on the waitlist or use an invitation to join the private beta.</p>
            <p className="modal-links">
              <a href="/waitlist">View my place</a>
              <a href="/join">I have an invitation</a>
            </p>
          </div>
        ) : !submitted ? (
          <form onSubmit={submit}>
            <h2 id={title}>Join the waitlist</h2>
            <p className="muted">We will email you when a spot opens in the private beta.</p>
            <label className="field">
              Email
              <input
                type="email" placeholder="you@example.com"
                value={email}
                onChange={event => setEmail(event.target.value)}
                autoComplete="email"
                disabled={busy}
                required
              />
            </label>
            <button className="button" type="submit" disabled={busy || email.trim().length === 0}>
              {busy ? 'Joining...' : 'Join the waitlist'}
            </button>
            <p className="muted">We use your email only to send an invitation.</p>
            {error ? <p role="alert">{error}</p> : null}
            <p className="access-links">
              <a href="/join">I have an invitation</a>
              <a href="/signin">Sign in</a>
            </p>
          </form>
        ) : (
          <div>
            <h2 role="status" id={title}>Request received</h2>
            <p>We’ll email you when a spot opens. If you’ve already joined, you keep your place.</p>
            <p className="modal-links">
              <a href="/join">I have an invitation</a>
              <button className="button secondary" type="button" onClick={onClose}>
                Close
              </button>
            </p>
          </div>
        )}
      </div>
    </dialog>
  );
}

/**
 * The hero's own button, with the modal it opens.
 *
 * A separate component so the landing page stays a server component: only the button and the
 * dialog need state.
 */
export function WaitlistCta({ label = 'Join the waitlist', className = 'button cta' }: { label?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={className} aria-haspopup="dialog" type="button" onClick={() => setOpen(true)}>
        {label}{className !== 'access-link' && <span aria-hidden="true">→</span>}
      </button>
      {open && <WaitlistModal open onClose={() => setOpen(false)} />}
    </>
  );
}
