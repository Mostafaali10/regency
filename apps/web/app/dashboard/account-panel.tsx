'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

type Device = { id: string; name: string; status: string };

/**
 * The part of the dashboard that needs the browser.
 *
 * Two reasons it lives here rather than on the server: the device list is per-session data that
 * should not be cached into the HTML, and a request from the browser is what carries the
 * refreshed session cookie back, which is how the thirty-day window keeps moving (D14).
 */
export function AccountPanel({ name, status }: { name: string; status: string }) {
  const router = useRouter();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/devices', { cache: 'no-store' })
      .then(async (response) => {
        if (response.status === 401) {
          router.replace('/signin');
          return null;
        }
        if (!response.ok) {
          throw new Error(String(response.status));
        }
        return (await response.json()) as Device[];
      })
      .then((list) => {
        if (!cancelled && list) {
          setDevices(list);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError('Could not load your devices. Reload the page to try again.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  const signOut = useCallback(async () => {
    setSigningOut(true);
    try {
      await fetch('/api/auth/signout', { method: 'POST' });
    } finally {
      router.replace('/signin');
      router.refresh();
    }
  }, [router]);

  return (
    <>
      <div className="panel">
        <p>
          Signed in as <strong>{name}</strong> <span className="muted">({status})</span>
        </p>
        <button className="button" onClick={signOut} disabled={signingOut} type="button">
          {signingOut ? 'Signing out...' : 'Sign out'}
        </button>
      </div>

      <h2>Paired devices</h2>
      {error ? <p className="muted">{error}</p> : null}
      {!error && devices === null ? <p className="muted">Loading...</p> : null}
      {devices && devices.length === 0 ? (
        <div className="panel">
          <p>
            <strong>No devices yet.</strong>
          </p>
          <p className="muted">
            Install the Windows agent on the machine you want to control, then pair it from this
            account.
          </p>
        </div>
      ) : null}
      {devices && devices.length > 0 ? (
        <ul>
          {devices.map((device) => (
            <li key={device.id}>
              <a href={`/dashboard/devices/${device.id}`}>{device.name}</a>{' '}
              <span className="muted">({device.status})</span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
