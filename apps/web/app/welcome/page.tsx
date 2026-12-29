'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { SealMark } from '../mark';

/**
 * Where a Google sign-in lands.
 *
 * The decision belongs on the server: whether this person is admitted depends on the allowlist, an
 * invite code that travelled in a cookie, and the inviter's remaining places. This page asks once,
 * then sends the person to the dashboard or to the line. It is the only place a landing happens,
 * so an invite is spent exactly once however the person arrived at sign-in.
 */
export default function WelcomePage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/signup/landing', { method: 'POST', cache: 'no-store' })
      .then(async response => {
        if (cancelled) return;
        if (response.status === 401) {
          router.replace('/signin');
          return;
        }
        if (!response.ok) {
          setError('We could not finish signing you in. Reload the page to try again.');
          return;
        }
        const body = (await response.json()) as { state: string; email?: string };
        if (body.state === 'admitted') {
          router.replace('/dashboard');
          return;
        }
        // Not a member yet: back to the sign-in screen with the invitation-only panel open and the
        // address Google gave us already in the field.
        if (body.email) {
          window.sessionStorage.setItem('regency.waitlist.email', body.email);
        }
        router.replace('/signin?waitlisted=1');
      })
      .catch(() => {
        if (!cancelled) setError('We could not finish signing you in. Reload the page to try again.');
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  return (
    <main className="doc">
      <div className="doc-mark">
        <SealMark id="welcome" size={30} />
      </div>
      <h1>One moment</h1>
      <p className="muted">{error ?? 'Checking your invitation...'}</p>
    </main>
  );
}
