'use client';

import { useEffect } from 'react';

export type ConfirmationProps = {
  client: string;
  device: string;
  permissions: string[] | null;
  onContinue: () => void;
};

export function Confirmation({ client, device, permissions, onContinue }: ConfirmationProps) {
  useEffect(() => {
    const timer = window.setTimeout(onContinue, 6000);
    return () => window.clearTimeout(timer);
  }, [onContinue]);

  return (
    <main className="doc">
      <h1>Client connected</h1>
      <p role="status"><strong>{client}</strong> is connected to <strong>{device}</strong>.</p>
      <h2>Permissions granted</h2>
      {permissions
        ? <ul>{permissions.map(label => <li key={label}>{label}</li>)}</ul>
        : <p>Could not verify permissions. Check the dashboard for this connection.</p>}
      <p>Returning to {client} in a few seconds to finish connecting.</p>
      <div className="doc-actions">
        <button className="button" type="button" onClick={onContinue}>Continue now</button>
        <a className="button secondary" href="/dashboard">Back to dashboard</a>
      </div>
    </main>
  );
}
