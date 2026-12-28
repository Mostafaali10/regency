'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { SealMark } from '../mark';

type Standing = { admitted: boolean; position: number; total: number };

/**
 * The line, for a person who signed in without an invitation.
 *
 * They have a session and a place, and no account: this is the only page that answers them, and
 * everything else answers 401, which is the same thing as saying there is nothing there for them
 * yet. An operator admitting them by hand makes the next visit land on the dashboard.
 */
export default function WaitlistPage() {
  const router = useRouter();
  const [standing, setStanding] = useState<Standing | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/signup/waitlist', { cache: 'no-store' })
      .then(async response => {
        if (cancelled) return;
        if (response.status === 401) {
          router.replace('/signin');
          return;
        }
        if (!response.ok) {
          setError('Could not read your place. Reload the page to try again.');
          return;
        }
        const body = (await response.json()) as Standing;
        if (body.admitted) {
          router.replace('/dashboard');
          return;
        }
        setStanding(body);
      })
      .catch(() => {
        if (!cancelled) setError('Could not read your place. Reload the page to try again.');
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  return (
    <main className="doc">
      <div className="doc-mark">
        <SealMark id="waitlist" size={30} />
      </div>
      <h1>You are on the waitlist</h1>
      {error ? <p className="muted">{error}</p> : null}
      {standing ? (
        <p>
          You are number <strong>{standing.position}</strong> of {standing.total} waiting. We will
          write to the address you signed in with when a place opens.
        </p>
      ) : null}
      <p className="muted">
        Have an invitation after all? <a href="/join">Enter your code</a>.
      </p>
    </main>
  );
}
