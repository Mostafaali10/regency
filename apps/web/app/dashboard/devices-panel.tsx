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

/**
 * `active` means the person approved this machine. It does not mean the machine is running: only
 * a live WebSocket does, and last_seen is the only evidence of that. Labelling active as
 * "connected" told people a PC was online when it had been shut down for a week.
 */
function statusLabel(status: string, lastSeen: string | null): string {
  if (status === "pending") return "waiting for your approval";
  if (status !== "active") return status;
  return lastSeen ? "approved" : "approved, never connected";
}

function lastSeenLabel(value: string | null): string {
  if (!value) return "never seen";
  const seen = new Date(value);
  const minutes = Math.round((Date.now() - seen.getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return seen.toLocaleDateString();
}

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
      setBusy(id);
      try {
        const response = await fetch(`/api/devices/${id}/${action}`, { method: "POST" });
        if (!response.ok) {
          throw new Error(String(response.status));
        }
        const list = await load();
        if (list) setDevices(list);
      } catch {
        setError(`Could not ${action} that device. Reload the page and try again.`);
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  const setScopes = useCallback(
    async (id: string, scopes: string[]) => {
      setBusy(id);
      try {
        const response = await fetch(`/api/devices/${id}/scopes`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scopes }),
        });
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
          Install the Windows agent on the machine you want to control, sign in there, and confirm
          the pairing on that machine. It appears here once it pairs.
        </p>
      </div>
    );
  }

  return (
    <ul className="devices">
      {devices.map((device) => (
        <li key={device.id} className="panel">
          <p>
            <strong>{device.name}</strong>{" "}
            <span className="muted">
              {statusLabel(device.status, device.last_seen)} · {lastSeenLabel(device.last_seen)}
              {device.agent_version ? ` · v${device.agent_version}` : ""}
            </span>
          </p>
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
                <label key={scope} style={{ marginRight: 16 }} title={hint}>
                  <input
                    type="checkbox"
                    checked={on || implied}
                    disabled={busy === device.id || implied}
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
          <p>
            {device.status === "pending" ? (
              <button
                className="button"
                type="button"
                disabled={busy === device.id}
                onClick={() => act(device.id, "approve")}
              >
                Approve this device
              </button>
            ) : null}{" "}
            <button
              className="button secondary"
              type="button"
              disabled={busy === device.id}
              onClick={() => act(device.id, "revoke")}
            >
              Revoke access
            </button>
          </p>
        </li>
      ))}
    </ul>
  );
}
