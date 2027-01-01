"use client";

import { useCallback, useEffect, useState } from "react";
import { sendWithStepUp, stepUpMessage } from "./passkey-client";

/**
 * The two things a connection can be allowed to do, in the names its token carries (D30).
 *
 * The consent row is what every call is filtered through, so these checkboxes are the ceiling for
 * that connection, on top of the machine's own grant. There is no write-only grant: control
 * covers changing files and running programs together, as YourHand's does.
 */
const CLIENT_SCOPES: { scope: string; label: string }[] = [
  { scope: "devices.read", label: "read files, desktop, clipboard, process output and checkpoints" },
  { scope: "devices.control", label: "control the desktop, change files and run programs" },
];

type Connection = {
  client_id: string;
  name: string;
  scopes: string[];
  device_id: string | null;
  consented_at: string | null;
};

function clientUrl(connection: Connection, action: "scopes" | "revoke") {
  const device = connection.device_id ? "?device_id=" + encodeURIComponent(connection.device_id) : "";
  return "/api/clients/" + encodeURIComponent(connection.client_id) + "/" + action + device;
}

/**
 * The list the consent screen promised: every connection that can act as you, and a switch for each.
 *
 * Revoking one is a step-up action, so it costs a passkey tap rather than a click somebody who walked
 * up to an open laptop could make.
 */
export function ConnectionsPanel({ device }: { device?: { id: string; name: string } } = {}) {
  const [rows, setConnections] = useState<Connection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const deviceId = device?.id;
  const connections = deviceId && rows ? rows.filter(row => row.device_id === deviceId) : rows;
  const load = useCallback(async () => {
    const response = await fetch("/api/clients", { cache: "no-store" });
    if (!response.ok) {
      setError("Could not load your connections.");
      return;
    }
    setConnections((await response.json()) as Connection[]);
    setError(null);
  }, []);

  useEffect(() => {
    void load().catch(() => setError("Could not load your connections."));
  }, [load]);

  const setScopes = async (connection: Connection, scopes: string[]) => {
    scopes = [...new Set([...scopes, "read"])].sort();
    setBusy(connection.client_id);
    setError(null);
    try {
      const response = await sendWithStepUp(
        { action: "client.scopes", resourceId: connection.client_id, deviceId: connection.device_id ?? undefined, scopes },
        headers =>
          fetch(clientUrl(connection, "scopes"), {
            method: "PUT",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({ scopes }),
            cache: "no-store",
          }),
      );
      if (!response.ok) {
        setError("Those permissions could not be changed.");
        return;
      }
      await load();
    } catch (caught) {
      setError(stepUpMessage(caught, "Could not confirm permissions. Reload the page before retrying."));
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (connection: Connection) => {
    setBusy(connection.client_id);
    setError(null);
    try {
      const response = await sendWithStepUp(
        { action: "client.revoke", resourceId: connection.client_id, deviceId: connection.device_id ?? undefined },
        headers =>
          fetch(clientUrl(connection, "revoke"), {
            method: "POST",
            headers,
            cache: "no-store",
          }),
      );
      if (!response.ok) {
        setError("That connection could not be revoked.");
        return;
      }
      await load();
    } catch (caught) {
      setError(stepUpMessage(caught, "Could not confirm revocation. Reload the page before retrying."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="connections">
      <h2>Connections</h2>
      <p className="muted">
        Remove permissions or revoke a connection. New permissions require fresh consent.
      </p>
      {error ? <p className="error" role="alert">{error}</p> : null}
      {connections === null ? (
        error ? null : <p className="skeleton" role="status">Loading connections…</p>
      ) : connections.length === 0 ? (
        <p><a href="/dashboard/connect">Connect an AI client →</a></p>
      ) : (
        <ul>
          {connections.map(connection => (
            <li key={JSON.stringify([connection.client_id, connection.device_id])}>
              <div>
                <p><strong>{connection.name}</strong> on {device?.name ?? connection.device_id ?? "Unassigned device"}</p>
                <p>Scopes: {connection.scopes.join(", ") || "None"}</p>
                <p>
                  {CLIENT_SCOPES.map(({ scope, label }) => {
                    const on = connection.scopes.includes(scope);
                    // Control implies read, so the server turns a cleared read straight back on.
                    const implied =
                      scope === "devices.read" && connection.scopes.includes("devices.control");
                    return (
                      <label key={scope} title={label}>
                        <input
                          type="checkbox"
                          checked={on || implied}
                          disabled={busy !== null || implied || !on || scope === "devices.read" || !connection.device_id}
                          onChange={() => {
                            const next = connection.scopes.filter(entry =>
                              entry !== scope && CLIENT_SCOPES.some(item => item.scope === entry));
                            void setScopes(connection, next);
                          }}
                        />{" "}
                        {label}
                      </label>
                    );
                  })}
                </p>
                <p className="muted">
                  {connection.consented_at ? "allowed " + connection.consented_at.slice(0, 10) : ""}
                </p>
              </div>
              <button
                type="button"
                className="button secondary"
                disabled={busy !== null || !connection.device_id}
                onClick={() => void revoke(connection)}
              >
                {busy === connection.client_id ? "Updating…" : "Revoke"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
