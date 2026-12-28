'use client';

import { useEffect, useState } from 'react';
import { initials, inviteLink, inviteMenuLabel } from '../invite-code';

export type InviteProps = { code: string; used: number; limit: number };

/**
 * The account menu in the dashboard header.
 *
 * The picture is the one the sign-in provider returned and better-auth kept; initials are the
 * fallback for the one case where there is genuinely none. The only item in this menu is the
 * invite one the owner asked for, reading "Invite friends (0 of 5)" and opening the link and code.
 *
 * The link is built from the browser's own origin: the join page lives on the site, while the API
 * is a different host in production, so a link built on the server would point at the wrong place.
 */
export function AccountMenu({ name, image, invite }: { name: string; image: string | null; invite: InviteProps }) {
  const [open, setOpen] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const [copied, setCopied] = useState<'link' | 'code' | null>(null);
  const [origin, setOrigin] = useState('');

  // Read after mount: there is no address bar while the server renders this.
  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const link = inviteLink(origin, invite.code);

  async function copy(value: string, what: 'link' | 'code'): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(what);
    } catch {
      setCopied(null);
    }
  }

  return (
    <div className="account">
      <button
        className="account-button"
        type="button"
        aria-label="Account menu"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
      >
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="avatar" src={image} alt="" width={32} height={32} referrerPolicy="no-referrer" />
        ) : (
          <span className="avatar avatar-initials">{initials(name)}</span>
        )}
      </button>

      {open ? (
        <div className="account-menu">
          <p className="account-name">{name}</p>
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
        </div>
      ) : null}
    </div>
  );
}
