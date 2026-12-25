"use client";

import { useCallback, useEffect, useState } from "react";
import { sendWithStepUp } from "./passkey-client";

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
      setError(caught instanceof Error ? caught.message : "Confirmation failed.");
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
      setError(caught instanceof Error ? caught.message : "Confirmation failed.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="rounded-lg border p-4">
      <h2 className="text-base font-medium">Connections</h2>
      <p className="mt-1 text-sm opacity-70">
        Apps that can act as you. Revoking one signs it out and forgets what you allowed; it will ask again next time.
      </p>
      {error ? <p className="mt-2 text-sm text-red-600">{error}</p> : null}
      {connections === null ? (
        <p className="mt-3 text-sm opacity-70">Loading…</p>
      ) : connections.length === 0 ? (
        <p className="mt-3 text-sm opacity-70">Nothing is connected.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {connections.map(connection => (
            <li key={connection.client_id} className="flex items-center justify-between gap-3 border-t pt-2">
              <div>
                <p className="text-sm font-medium">{connection.name}</p>
                <p className="mt-1 text-xs">
                  {CLIENT_SCOPES.map(({ scope, label }) => {
                    const on = connection.scopes.includes(scope);
                    // Write and execute imply read, so the server turns a cleared read back on.
                    const implied =
                      scope === "read" &&
                      (connection.scopes.includes("write") || connection.scopes.includes("execute"));
                    return (
                      <label key={scope} className="mr-3" title={label}>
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
                <p className="text-xs opacity-70">
                  {connection.consented_at ? "allowed " + connection.consented_at.slice(0, 10) : ""}
                </p>
              </div>
              <button
                type="button"
                className="rounded border px-3 py-1 text-sm"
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
