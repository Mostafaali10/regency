"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { enrolPasskey, sendWithStepUp, stepUpMessage } from "./passkey-client";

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
  const [notices, setNotices] = useState<{ id: string; at: string; action: string }[]>([]);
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
    const changes = await fetch("/api/passkeys/notifications", { cache: "no-store" });
    if (changes.ok) setNotices(await changes.json());
    return (await response.json()) as Passkey[];
  }, [router]);

  useEffect(() => {
    let cancelled = false;
    const refresh = () => void load()
      .then((list) => {
        if (!cancelled && list) setKeys(list);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load your passkeys. Reload the page to try again.");
      });
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", refresh);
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
    } catch (error) {
      setError(error instanceof Error && error.message === "E_FRESH_SIGN_IN"
        ? "Sign out and sign in again with your verified account to add your first passkey."
        : stepUpMessage(error, "Could not confirm registration. Reload the page before retrying."));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      const response = await sendWithStepUp({ action: "passkey.remove", resourceId: id }, headers =>
        fetch(`/api/passkeys/${id}`, { method: "DELETE", headers }),
      );
      if (!response.ok) throw new Error(String(response.status));
      const list = await load();
      if (list) setKeys(list);
    } catch (failure) {
      setError(stepUpMessage(failure, "Could not confirm removal. Reload the page before retrying."));
    } finally {
      setBusy(false);
    }
  };

  if (keys === null && !error) {
    return <p className="skeleton" role="status">Loading passkeys…</p>;
  }

  return (
    <div className="panel">
      <p>
        Use a passkey to approve devices, change permissions, revoke access and export activity.
        Add a replacement before removing your last passkey.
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
                disabled={busy || keys.length === 1}
                onClick={() => void remove(key.id)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          Passkeys are optional. Add your first passkey within five minutes of a verified sign-in.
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

      {notices.length > 0 && (
        <section aria-live="polite">
          <h3>Passkey notifications</h3>
          <p>If you don’t recognize a change, stop tool calls and contact the administrator.</p>
          <ul className="activity">
            {notices.map(notice => (
              <li key={notice.id}>
                {notice.action === "passkey.added" ? "Passkey added" : "Passkey removed"}
                {" · "}{new Date(notice.at).toLocaleString()}
              </li>
            ))}
          </ul>
        </section>
      )}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
