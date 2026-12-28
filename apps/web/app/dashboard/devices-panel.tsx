"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

type Device = {
  id: string;
  name: string;
  status: string;
  last_seen: string | null;
  agent_version: string | null;
  scopes: string[];
};

/**
 * The three grants the server accepts, said the way a person would say them.
 *
 * The device grant is the ceiling for every token issued to this machine, so this list is the only
 * place a person can narrow what a client may do without revoking the machine outright.
 */
const SCOPE_LABELS: { scope: string; label: string; hint: string }[] = [
  {
    scope: "fs.read",
    label: "read files",
    hint: "Read text files in the folders this machine allows.",
  },
  {
    scope: "fs.write",
    label: "change files",
    hint: "Create, overwrite and delete files. Includes reading.",
  },
  {
    scope: "fs.execute",
    label: "run programs",
    hint: "Run a command on this machine. Includes reading.",
  },
];

import { lastSeenLabel, statusLabel } from "./device-status";
import { sendWithStepUp } from "./passkey-client";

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
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const response = await fetch("/api/devices", { cache: "no-store" });
    if (response.status === 401) {
      router.replace("/signin");
      return null;
    }
    if (!response.ok) {
      throw new Error(String(response.status));
    }
    return (await response.json()) as Device[];
  }, [router]);

  useEffect(() => {
    let cancelled = false;
    load()
      .then((list) => {
        if (!cancelled && list) setDevices(list);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load your devices. Reload the page to try again.");
      });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const act = useCallback(
    async (id: string, action: "approve" | "revoke") => {
      setError(null);
      setBusy(id);
      try {
        const stepUp = action === "approve" ? "device.add" : "device.revoke";
        const response = await sendWithStepUp({ action: stepUp, resourceId: id }, headers =>
          fetch(`/api/devices/${id}/${action}`, { method: "POST", headers }),
        );
        // The browser is already on its way to sign in again.
        if (response.status === 428) return;
        if (action === "revoke" && response.status === 504 && (await response.json()).code === "E_STOP_UNCONFIRMED") {
          setError("Revoked. The agent did not confirm it stopped. Check the machine directly.");
        } else if (!response.ok) {
          throw new Error(String(response.status));
        }
        if (action === "revoke" && response.ok && (await response.json()).stop === "offline") {
          setError("Revoked. The machine was offline, so it couldn’t confirm a stop.");
        }
        const list = await load();
        if (list) setDevices(list);
      } catch (failure) {
        if (failure instanceof Error && failure.message === "Add a passkey first.") {
          setError("Add a passkey under Passkeys, then try again.");
        } else if (failure instanceof Error && failure.name === "NotAllowedError") {
          setError("Passkey confirmation was cancelled or timed out. Try again.");
        } else {
          setError("Could not confirm the device status. Refresh this page before retrying.");
        }
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  const setScopes = useCallback(
    async (id: string, scopes: string[]) => {
      setError(null);
      setBusy(id);
      try {
        const response = await sendWithStepUp({ action: "device.scopes", resourceId: id, scopes }, headers =>
          fetch(`/api/devices/${id}/scopes`, {
            method: "PUT",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({ scopes }),
          }),
        );
        if (response.status === 428) return;
        if (!response.ok) {
          throw new Error(String(response.status));
        }
        const list = await load();
        if (list) setDevices(list);
      } catch {
        setError("Could not change what this machine allows. Reload the page and try again.");
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  if (error && !devices) {
    return <p role="alert">{error}</p>;
  }
  if (devices === null) {
    return <p className="skeleton" role="status">Loading devices…</p>;
  }
  if (devices.length === 0) {
    return (
      <div className="panel empty">
        <p>
          <strong>No devices yet.</strong>
        </p>
        <p className="muted">
          <a href="/download">Install the Windows agent</a> on the machine you want to control, choose Link this PC, sign in, and confirm
          the pairing on that machine. Then approve it here with your passkey.
        </p>
      </div>
    );
  }

  return (
    <div>
      {error && <p role="alert">{error}</p>}
      <ul className="devices">
        {devices.map((device) => (
          <li key={device.id} className="panel">
            <div className="device-heading">
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 4h18v13H3z M8 21h8 M12 17v4" />
              </svg>
              <div>
                <strong>{device.name}</strong>
                <div className="muted">
                  {lastSeenLabel(device.last_seen)}
                  {device.agent_version ? ` · v${device.agent_version}` : ""}
                </div>
              </div>
              <span className="status">{statusLabel(device.status, device.last_seen)}</span>
            </div>
            <p>
              {SCOPE_LABELS.map(({ scope, label, hint }) => {
                const on = device.scopes.includes(scope);
                // Write and execute imply read, so the server would turn a cleared read straight back
                // on. A checkbox it silently undoes is a lie about what the machine allows, so read
                // stays shown as on, and fixed, whenever either of the others is on.
                const implied =
                  scope === "fs.read" &&
                  (device.scopes.includes("fs.write") || device.scopes.includes("fs.execute"));

                return (
                  <label key={scope} title={hint}>
                    <input
                      type="checkbox"
                      checked={on || implied}
                      disabled={device.status !== "active" || busy !== null || implied}
                      onChange={() => {
                        const next = on
                          ? device.scopes.filter((entry) => entry !== scope)
                          : [...device.scopes, scope];
                        // A machine with no grant at all cannot even be read, which is a state nobody
                        // means to choose; clearing everything means "back to read only".
                        void setScopes(device.id, next.length === 0 ? ["fs.read"] : next);
                      }}
                    />{" "}
                    {label}
                  </label>
                );
              })}
            </p>
            <p className="row">
              {device.status === "pending" ? (
                <button
                  className="button"
                  type="button"
                  disabled={busy !== null}
                  onClick={() => act(device.id, "approve")}
                >
                  Approve this device
                </button>
              ) : null}
              <button
                className="button secondary"
                type="button"
                disabled={busy !== null}
                onClick={() => act(device.id, "revoke")}
              >
                Revoke access
              </button>
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
