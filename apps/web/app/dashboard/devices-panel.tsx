"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { watchPairing } from "./pairing-refresh";

type Device = {
  id: string;
  name: string;
  status: string;
  /** Live socket right now, from the server. Not the same fact as last_seen. */
  connected: boolean;
  last_seen: string | null;
  agent_version: string | null;
  scopes: string[];
};

/**
 * The grants the server accepts, said the way a person would say them (D30).
 *
 * The device grant is the ceiling for every token issued to this machine, so this list is the only
 * place a person can narrow what a client may do without revoking the machine outright. Two of
 * them are the tool scopes; the third, `fs.admin`, is not a scope at all: it is what the
 * privileged broker requires on this machine, on top of `devices.control`, and it is never
 * carried by a token.
 */
const SCOPE_LABELS: { scope: string; label: string; hint: string }[] = [
  {
    scope: "devices.read",
    label: "read files and view the desktop",
    hint: "Read allowed files, screenshots, window controls, clipboard text, process output and account checkpoints.",
  },
  {
    scope: "devices.control",
    label: "control the desktop, change files and run programs",
    hint: "Includes reading, mouse and keyboard control, clipboard changes, task checkpoints and reservations.",
  },
  {
    scope: "fs.admin",
    label: "privileged actions",
    hint: "Reserved for the optional privileged service. This agent does not yet support privileged actions.",
  },
];

import { deviceState, deviceStateLabel, lastSeenLabel } from "./device-status";
import { deviceDetailHref } from "./device-detail";
import { sendWithStepUp, stepUpMessage } from "./passkey-client";

type Pairing = { code: string; expiresIn: number; expiresAt: number; known: string[] };

/**
 * A code the person reads here and types on the machine they are installing.
 *
 * This is the whole install path now: press this, type eight characters in the app, done. The code
 * is short because it is read off a screen, it works once, and it expires in ten minutes. It never
 * becomes a session: all it can produce is one device, waiting for approval below.
 */
function AddDevicePanel({ pairing, onIssued }: {
  pairing: Pairing | null;
  onIssued: (code: string, expiresIn: number) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const issue = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      // Fastify refuses a POST that carries no content type with a 415 before the handler ever
      // runs, so the empty body has to say what it is.
      const response = await fetch("/api/pair/codes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (!response.ok) {
        throw new Error(String(response.status));
      }
      const body = (await response.json()) as { code: string; expires_in: number };
      onIssued(body.code, body.expires_in);
    } catch {
      setError("Could not create a code. Try again.");
    } finally {
      setBusy(false);
    }
  }, [onIssued]);

  return (
    <div className="panel">
      {pairing ? (
        <>
          <p>
            <strong>Type this in the app on the machine:</strong>
          </p>
          <p
            style={{
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              fontSize: "1.75rem",
              letterSpacing: "0.12em",
              margin: "0.35rem 0 0.5rem",
            }}
          >
            {pairing.code}
          </p>
          <p className="muted">
            It works once and expires in {Math.round(pairing.expiresIn / 60)} minutes.
            After you confirm on the PC, it will appear below for approval.
          </p>
          <p className="row">
            <button className="button secondary" type="button" disabled={busy} onClick={() => void issue()}>
              {busy ? "Making a new code" : "New code"}
            </button>
          </p>
        </>
      ) : (
        <>
          <p>
            <strong>Adding a machine?</strong>
          </p>
          <p className="muted">
            Install the Windows agent, open it, and it will ask for a code. Get one here.
          </p>
          <p className="row">
            <button className="button" type="button" disabled={busy} onClick={() => void issue()}>
              {busy ? "Making a code" : "Add a device"}
            </button>
          </p>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function DevicesPanel() {
  const router = useRouter();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Keep reads in the browser so the session cookie can be refreshed (D14).
  const load = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch("/api/devices", { cache: "no-store", signal });
    if (signal?.aborted) return null;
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

  useEffect(() => {
    // Cancel a pending read when a manual action starts so it cannot overwrite the result.
    if (!pairing || busy !== null) return;
    return watchPairing(pairing, load, setDevices, () => setPairing(null));
  }, [pairing, load, busy]);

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
        setError(stepUpMessage(failure, "Could not confirm the device status. Refresh this page before retrying."));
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
      } catch (failure) {
        setError(stepUpMessage(failure, "Could not confirm permissions. Reload the page before retrying."));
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
  const progress = devices.reduce((best, device) => {
    const step = device.status === "active" ? (device.connected ? 3 : 2) : device.status === "pending" ? 1 : 0;
    return Math.max(best, step);
  }, 0);
  const next = ["Link your PC", "Approve your PC", "Start the agent", "PC ready"][progress];
  const addDevice = (
    <>
      <p role="status">{`PC setup · ${progress} of 3 · ${next}`}</p>
      <AddDevicePanel pairing={pairing} onIssued={(code, expiresIn) => setPairing({
      code, expiresIn, expiresAt: Date.now() + expiresIn * 1000, known: devices.map(device => device.id),
      })} />
    </>
  );
  if (devices.length === 0) {
    return (
      <div>
        {addDevice}
        <div className="panel empty">
        <p>
          <strong>No devices yet.</strong>
        </p>
        <p className="muted">
          <a href="/download">Install the Windows agent</a> on the machine you want to control, press <strong>Add a device</strong> above, and type the code it gives you in the app. Then approve the machine here.
        </p>
        </div>
      </div>
    );
  }

  return (
    <div>
      {addDevice}
      {error && <p role="alert">{error}</p>}
      <ul className="devices">
        {devices.map((device) => (
          <li key={device.id} className="panel">
            <div className="device-heading">
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 4h18v13H3z M8 21h8 M12 17v4" />
              </svg>
              <div>
                <strong><a href={deviceDetailHref(device.id)}>{device.name}</a></strong>
                <div className="muted">
                  {lastSeenLabel(device.last_seen)}
                  {device.agent_version ? ` · v${device.agent_version}` : ""}
                </div>
              </div>
              <span className="status">{deviceStateLabel(deviceState(device.status, device.connected))}</span>
            </div>
            <p>
              {SCOPE_LABELS.map(({ scope, label, hint }) => {
                const on = device.scopes.includes(scope);
                // Control implies read, so the server would turn a cleared read straight back on. A
                // checkbox it silently undoes is a lie about what the machine allows, so read stays
                // shown as on, and fixed, while control is on.
                const implied = scope === "devices.read" && device.scopes.includes("devices.control");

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
                        // A machine with no tool scope cannot even be read, which is a state nobody
                        // means to choose: clearing both tool switches means "back to read only", and
                        // `fs.admin` on its own authorises nothing.
                        const toolScopes = next.filter((entry) => entry !== "fs.admin");
                        void setScopes(device.id, toolScopes.length === 0 ? [...next, "devices.read"] : next);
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
