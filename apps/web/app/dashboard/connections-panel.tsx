"use client";

import { useCallback, useEffect, useState } from "react";
import { sendWithStepUp, stepUpMessage } from "./passkey-client";

/**
 * The three things a connection can be allowed to do, in the names its token carries.
 *
 * The consent row is what every call is filtered through, so these checkboxes are the ceiling for
 * that connection, on top of the machine's own grant.
 */
const CLIENT_SCOPES: { scope: string; label: string }[] = [
  { scope: "read", label: "read" },
  { scope: "write", label: "change files" },
  { scope: "execute", label: "run programs" },
];

type Connection = {
  client_id: string;
  name: string;
  scopes: string[];
  device_id: string | null;
  consented_at: string | null;
};

/**
 * The list the consent screen promised: every connection that can act as you, and a switch for each.
 *
 * Revoking one is a step-up action, so it costs a passkey tap rather than a click somebody who walked
 * up to an open laptop could make.
 */
export function ConnectionsPanel() {
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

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
    void load();
  }, [load]);

  const setScopes = async (connection: Connection, scopes: string[]) => {
    setBusy(connection.client_id);
    setError(null);
    try {
      const response = await sendWithStepUp(
        { action: "client.scopes", resourceId: connection.client_id, scopes },
        headers =>
          fetch("/api/clients/" + encodeURIComponent(connection.client_id) + "/scopes", {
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
        { action: "client.revoke", resourceId: connection.client_id },
        headers =>
          fetch("/api/clients/" + encodeURIComponent(connection.client_id) + "/revoke", {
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
        Choose what each AI client can do. Revoking access signs the client out and clears its permissions.
      </p>
      {error ? <p className="error" role="alert">{error}</p> : null}
      {connections === null ? (
        error ? null : <p className="skeleton" role="status">Loading connections…</p>
      ) : connections.length === 0 ? (
        <p><a href="/dashboard/connect">Connect your first AI client →</a></p>
      ) : (
        <ul>
          {connections.map(connection => (
            <li key={connection.client_id}>
              <div>
                <p>{connection.name}</p>
                <p>
                  {CLIENT_SCOPES.map(({ scope, label }) => {
                    const on = connection.scopes.includes(scope);
                    // Write and execute imply read, so the server turns a cleared read back on.
                    const implied =
                      scope === "read" &&
                      (connection.scopes.includes("write") || connection.scopes.includes("execute"));
                    return (
                      <label key={scope} title={label}>
                        <input
                          type="checkbox"
                          checked={on || implied}
                          disabled={busy === connection.client_id || implied}
                          onChange={() => {
                            const next = on
                              ? connection.scopes.filter(entry => entry !== scope)
                              : [...connection.scopes, scope];
                            void setScopes(connection, next.length === 0 ? ["read"] : next);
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
                disabled={busy === connection.client_id}
                onClick={() => void revoke(connection)}
              >
                {busy === connection.client_id ? "Revoking…" : "Revoke"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
