'use client';

import { SignOutButton } from './sign-out-button';
import { useEffect, useState, type KeyboardEvent } from 'react';
import { initials, inviteLink, inviteMenuLabel } from '../invite-code';

export type InviteProps = { code: string; used: number; limit: number };

/**
 * The account menu in the dashboard header.
 *
 * The picture is the one the sign-in provider returned and better-auth kept; initials are the
 * fallback when no picture is available.
 *
 * The link is built from the browser's own origin: the join page lives on the site, while the API
 * is a different host in production, so a link built on the server would point at the wrong place.
 */
export function AccountMenu({ name, image, invite }: { name: string; image: string | null; invite: InviteProps | null }) {
  function navigate(event: KeyboardEvent<HTMLDetailsElement>) {
    const panel = event.currentTarget;
    if (!panel.open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      panel.open = false;
      panel.querySelector('summary')?.focus();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = Array.from(panel.querySelectorAll<HTMLElement>('a, button:enabled'));
    const index = items.indexOf(event.target as HTMLElement);
    const next = event.key === 'ArrowDown' ? index + 1 : (index <= 0 ? items.length : index) - 1;
    event.preventDefault();
    items[next % items.length]?.focus();
  }

  const [showInvite, setShowInvite] = useState(false);
  const [copied, setCopied] = useState<'link' | 'code' | null>(null);
  const [origin, setOrigin] = useState('');

  // Read after mount: there is no address bar while the server renders this.
  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const link = invite ? inviteLink(origin, invite.code) : '';

  async function copy(value: string, what: 'link' | 'code'): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(what);
    } catch {
      setCopied(null);
    }
  }

  return (
    <details className="account" onKeyDown={navigate} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }}>
      <summary className="account-button" aria-label="Account menu">
        {image ? (
          <img width={32} height={32} className="avatar" src={image} alt="" referrerPolicy="no-referrer" />
        ) : (
          <span className="avatar avatar-initials">{initials(name)}</span>
        )}
      </summary>
      <nav className="account-menu" aria-label="Account">
        <a href="/dashboard#devices">Devices</a>
        <a href="/dashboard#passkeys">Passkeys</a>
        <a href="/dashboard/connect">Connect an AI client</a>
        {invite && (<>
          <button
            className="account-item"
            type="button"
            aria-expanded={showInvite}
            onClick={() => setShowInvite(value => !value)}
          >
            {inviteMenuLabel(invite.used, invite.limit)}
          </button>

          {showInvite ? (
            <div className="account-invite">
              <p className="muted">
                Each person this link admits uses one of your {invite.limit}. {invite.used} used.
              </p>
              <p className="account-code">{invite.code}</p>
              <p className="account-link">{link}</p>
              <p>
                <button className="button secondary" type="button" onClick={() => copy(link, 'link')}>
                  {copied === 'link' ? 'Copied' : 'Copy link'}
                </button>{' '}
                <button className="button secondary" type="button" onClick={() => copy(invite.code, 'code')}>
                  {copied === 'code' ? 'Copied' : 'Copy code'}
                </button>
              </p>
            </div>
          ) : null}
        </>)}
        <SignOutButton />
      </nav>
    </details>
  );
}

