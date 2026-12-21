'use client';

import { useCallback, useState } from 'react';

/**
 * Sign out, then leave the page with a full navigation.
 *
 * `window.location.replace` instead of the router: a client-side push leaves the signed-in page
 * in the history stack, so the browser's Back button walked straight back into it. Replacing the
 * entry means Back has nowhere authenticated to return to.
 */
export function SignOutButton() {
  const [busy, setBusy] = useState(false);

  const signOut = useCallback(async () => {
    setBusy(true);
    try {
      await fetch('/api/auth/signout', { method: 'POST' });
    } finally {
      window.location.replace('/signin');
    }
  }, []);

  return (
    <button className="button" onClick={signOut} disabled={busy} type="button">
      {busy ? 'Signing out...' : 'Sign out'}
    </button>
  );
}
