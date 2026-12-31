"use client";

import { Waitlist } from './waitlist';
import { Invitations } from './invitations';
import { useCallback, useEffect, useRef, useState } from "react";
import { useRefresh } from './refresh';

type OperatorAccount = {
  id: string;
  name: string;
  status: string;
  email: string | null;
  created_at: string | null;
  paused: boolean;
  devices: number;
  last_session: string | null;
};

type Overview = {
  operators: number; invites: number; accounts: OperatorAccount[];
  accountCount: number; connectedDevices: number; failedCalls24h: number; invitationsIssued24h: number;
};

/**
 * The page the person running the beta opens: who is on it, what they have paired, what is waiting.
 *
 * It asks the server and shows what it is given. The server decides whether this person is an
 * operator at all and answers 404 when they are not, so this page cannot widen its own access.
 *
 * The numbers are read again every ten seconds: people sign in and join the line while this page
 * sits open, and a count that only moves when the operator reloads is a count they cannot trust.
 */
export default function OperatorPage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loaded = useRef(false);

  const load = useCallback(() => {
    fetch("/api/operator/overview", { cache: "no-store" })
      .then(async response => {
        if (response.status === 404) {
          setError("Not found.");
          return;
        }
        if (response.status === 401) {
          setError("Sign in first.");
          return;
        }
        if (!response.ok) {
          if (!loaded.current) setError("Could not load the overview.");
          return;
        }
        setOverview((await response.json()) as Overview);
        setError(null);
        loaded.current = true;
      })
      .catch(() => {
        if (!loaded.current) setError("Could not load the overview.");
      });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useRefresh(load);

  if (error) {
    return (
      <main className="doc">
        <h1>Operator</h1>
        <p className="muted">{error}</p>
      </main>
    );
  }

  if (!overview) {
    return (
      <main className="doc">
        <h1>Operator</h1>
        <p className="muted">Loading...</p>
      </main>
    );
  }

  return (
    <main className="doc">
      <h1>Operator</h1>
      <p className="muted">
        {overview.accountCount} accounts, {overview.connectedDevices} devices online, {overview.invites} addresses on the allowlist.
      </p>
      <p>
        Last 24 hours · {overview.invitationsIssued24h} operator invitations issued · {overview.failedCalls24h} failed tool calls
      </p>
      <Invitations />
      <table>
        <thead>
          <tr>
            <th>Address</th>
            <th>Name</th>
            <th>Status</th>
            <th>Devices</th>
            <th>Last session</th>
            <th>Joined</th>
          </tr>
        </thead>
        <tbody>
          {overview.accounts.map(account => (
            <tr key={account.id}>
              <td>{account.email ?? "(sealed with a key that is no longer configured)"}</td>
              <td>{account.name}</td>
              <td>{account.paused ? "stopped" : account.status}</td>
              <td>{account.devices}</td>
              <td>{account.last_session ? account.last_session.slice(0, 16).replace("T", " ") : "never"}</td>
              <td>{account.created_at ? account.created_at.slice(0, 10) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Waitlist />
    </main>
  );
}
