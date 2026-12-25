"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { enrolPasskey, sendWithStepUp } from "./passkey-client";

type Passkey = {
  id: string;
  name: string | null;
  device_type: string | null;
  backed_up: boolean;
  created_at: string;
  last_used_at: string | null;
};

function when(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/**
 * The keys that answer for the four account actions.
 *
 * A passkey is not a second password: it is the reason a stolen session cannot add a machine,
 * widen one, revoke one, or take the audit trail. The panel says that plainly, because a control
 * nobody understands is a control nobody enrols.
 */
export function PasskeyPanel() {
  const router = useRouter();
  const [keys, setKeys] = useState<Passkey[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const response = await fetch("/api/passkeys", { cache: "no-store" });
    if (response.status === 401) {
      router.replace("/signin");
      return null;
    }
    if (!response.ok) throw new Error(String(response.status));
    return (await response.json()) as Passkey[];
  }, [router]);

  useEffect(() => {
    let cancelled = false;
    load()
      .then((list) => {
        if (!cancelled && list) setKeys(list);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load your passkeys. Reload the page to try again.");
      });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      await enrolPasskey(name.trim() || "This device");
      setName("");
      const list = await load();
      if (list) setKeys(list);
    } catch {
      setError("That passkey was not added. Try again, or use a different device.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      const response = await sendWithStepUp("device.revoke", () =>
        fetch(`/api/passkeys/${id}`, { method: "DELETE" }),
      );
      if (!response.ok) throw new Error(String(response.status));
      const list = await load();
      if (list) setKeys(list);
    } catch {
      setError("That passkey was not removed. Try again.");
    } finally {
      setBusy(false);
    }
  };

  if (keys === null && !error) {
    return <p className="muted">Loading…</p>;
  }

  return (
    <div className="panel">
      <p>
        A passkey is what a stolen session cannot fake. Once you add one, these four actions ask
        for it: adding a machine, changing what a machine allows, revoking one, and exporting the
        audit trail.
      </p>

      {keys && keys.length > 0 ? (
        <ul className="activity">
          {keys.map((key) => (
            <li key={key.id}>
              <span className="muted">added {when(key.created_at)}</span>
              <span>
                {key.name ?? "Passkey"}
                {key.backed_up ? " (synced)" : ""}
                {key.last_used_at ? ` · last used ${when(key.last_used_at)}` : " · never used"}
              </span>
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => void remove(key.id)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          No passkey yet. Until you add one, the four actions need only a sign-in.
        </p>
      )}

      <label className="field" htmlFor="passkey-name">
        What is this device? (optional)
        <input
          id="passkey-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Windows Hello on the laptop"
          maxLength={80}
        />
      </label>
      <p className="actions">
        <button type="button" className="button" disabled={busy} onClick={() => void add()}>
          {busy ? "Waiting for your device…" : "Add a passkey"}
        </button>
      </p>

      {error ? <p className="muted">{error}</p> : null}
    </div>
  );
}