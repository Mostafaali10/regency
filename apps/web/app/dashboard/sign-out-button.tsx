'use client';

import { useState } from 'react';
import { signOutCurrentSession } from '../sign-out';

/**
 * Sign out, then leave the page with a full navigation.
 *
 * `window.location.replace` instead of the router: a client-side push leaves the signed-in page
 * in the history stack, so the browser's Back button walked straight back into it. Replacing the
 * entry means Back has nowhere authenticated to return to.
 */
export function SignOutButton() {
  const [state, setState] = useState<'ready' | 'pending' | 'failed'>('ready');

  async function signOut() {
    setState('pending');
    if (!(await signOutCurrentSession())) {
      setState('failed');
      return;
    }
    window.location.replace('/signin');
  }

  return (
    <div className="sign-out">
      <button className="button secondary" onClick={signOut} disabled={state === 'pending'} type="button">
        {state === 'pending' ? 'Signing out...' : state === 'failed' ? 'Retry sign out' : 'Sign out'}
      </button>
      {state === 'failed' && <p role="alert">Sign-out unconfirmed. You may still be signed in.</p>}
    </div>
  );
}
