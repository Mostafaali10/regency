'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

type Device = { id: string; name: string; status: string };

/**
 * The device list, fetched from the browser rather than rendered on the server.
 *
 * Two reasons: it is per-session data that should not be cached into HTML, and a request from the
 * browser is what carries the refreshed session cookie back, which is how the thirty-day window
 * keeps moving (D14).
 */
export function DevicesPanel() {
  const router = useRouter();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  if (error) {
    return <p className="muted">{error}</p>;
  }
  if (devices === null) {
    return <p className="muted">Loading...</p>;
  }
  if (devices.length === 0) {
    return (
      <div className="panel">
        <p>
          <strong>No devices yet.</strong>
        </p>
        <p className="muted">
          Install the Windows agent on the machine you want to control, then pair it from this
          account.
        </p>
      </div>
    );
  }
  return (
    <ul>
      {devices.map((device) => (
        <li key={device.id}>
          <a href={`/dashboard/devices/${device.id}`}>{device.name}</a>{' '}
          <span className="muted">({device.status})</span>
        </li>
      ))}
    </ul>
  );
}
