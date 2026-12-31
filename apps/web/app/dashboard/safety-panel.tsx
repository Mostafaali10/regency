"use client";

import { useCallback, useEffect, useState } from "react";
import { sendWithStepUp, stepUpMessage } from "./passkey-client";
import { useRouter } from "next/navigation";

type State = { paused: boolean; reason: string | null; since: string | null };

type Activity =
  | {
      kind: "call";
      at: string;
      tool: string;
      outcome: string | null;
      errorCode: string | null;
      durationMs: number | null;
      decision: string | null;
    }
  | {
      kind: "event";
      at: string;
      action: string;
      subjectType: string;
      reason: string | null;
    };

/** How a stored action name reads to a person. */
const ACTION_LABELS: Record<string, string> = {
  "passkey.added": "A passkey was added",
  "passkey.removed": "A passkey was removed",
  "account.paused": "You stopped tool calls",
  "account.resumed": "You started tool calls again",
  "device.scopes_changed": "A machine's permissions changed",
  "approval.requested": "A machine asked for approval",
  "approval.approved": "You approved it",
  "approval.denied": "You refused it",
};

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * The stop switch and the history behind it.
 *
 * The switch is the one control on this page that a person reaches for in a hurry, so it is a
 * single button with an optional reason, and the state it is in is stated in words rather than
 * shown as a toggle that has to be read twice. Pausing also cancels calls already in flight.
 */
export function SafetyPanel() {
  const router = useRouter();
  const [state, setState] = useState<State | null>(null);
  const [activity, setActivity] = useState<Activity[] | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [pauseResponse, auditResponse] = await Promise.all([
      fetch("/api/pause", { cache: "no-store" }),
      fetch("/api/audit?limit=25", { cache: "no-store" }),
    ]);

    if (pauseResponse.status === 401 || auditResponse.status === 401) {
      router.replace("/signin");
      return null;
    }
    if (!pauseResponse.ok || !auditResponse.ok) {
      throw new Error(String(pauseResponse.status));
    }

    return {
      state: (await pauseResponse.json()) as State,
      activity: ((await auditResponse.json()) as { events: Activity[] }).events,
    };
  }, [router]);

  useEffect(() => {
    let cancelled = false;
    load()
      .then((result) => {
        if (cancelled || !result) return;
        setState(result.state);
        setActivity(result.activity);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load the stop switch. Reload the page to try again.");
      });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const download = async () => {
    setBusy(true);
    setError(null);
    try {
      type Row = { id: string };
      type Page = {
        complete: boolean; nextCursor: unknown;
        counts: { calls: number; events: number }; calls: Row[]; events: Row[];
      };
      async function readPage(cursor?: unknown): Promise<Page> {
        const response = await sendWithStepUp({ action: "audit.export" }, headers =>
          fetch("/api/audit/export", {
            method: "POST", cache: "no-store",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({ cursor }),
          }),
        );
        if (!response.ok) throw new Error("Export failed.");
        return response.json();
      }
      const data = await readPage();
      const seen = new Set<string>();
      while (!data.complete) {
        const key = JSON.stringify(data.nextCursor);
        if (!data.nextCursor || seen.has(key)) throw new Error("Invalid export cursor.");
        seen.add(key);
        const page = await readPage(data.nextCursor);
        data.calls.push(...page.calls);
        data.events.push(...page.events);
        data.complete = page.complete;
        data.nextCursor = page.nextCursor;
      }
      for (const group of ["calls", "events"] as const) {
        const rows = data[group];
        if (rows.length !== data.counts[group] || new Set(rows.map(row => row.id)).size !== rows.length) {
          throw new Error("Incomplete export.");
        }
      }
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
      link.download = "regency-audit.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (failure) {
      setError(stepUpMessage(failure, "Could not export activity."));
    } finally {
      setBusy(false);
    }
  };

  const flip = async (paused: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const send = (headers: Record<string, string>) => fetch("/api/pause", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ paused, reason: paused ? reason : undefined }),
      });
      const response = paused ? await send({}) : await sendWithStepUp({ action: "account.resume" }, send);
      if (paused && response.status === 504 && (await response.json()).code === "E_STOP_UNCONFIRMED") {
        const current = await load();
        if (current) setState(current.state);
        setError("Paused. An agent did not confirm it stopped. Check the machine directly.");
        return;
      }
      if (response.status === 401) {
        router.replace("/signin");
        return;
      }
      if (!response.ok) {
        throw new Error(String(response.status));
      }
      const updated = await response.json();
      setState(updated);
      if (updated.stop === "offline") setError("Paused. No machine was online to confirm a stop.");
      setReason("");
      const refreshed = await load();
      if (refreshed) setActivity(refreshed.activity);
    } catch (failure) {
      setError(stepUpMessage(failure, "Could not confirm the stop switch status. Reload the page before retrying."));
    } finally {
      setBusy(false);
    }
  };

  if (error && !state) {
    return <p role="alert">{error}</p>;
  }

  if (!state) {
    return <p className="skeleton" role="status">Loading…</p>;
  }

  return (
    <div className="panel">
      {state.paused ? (
        <p>
          <strong>Paused.</strong> New tool calls are blocked on all your machines.
          {state.reason ? <> You said: {state.reason}.</> : null}
          {state.since ? <> Since {when(state.since)}.</> : null}
        </p>
      ) : (
        <p>
          <strong>Running.</strong> Connected clients can use the permissions each machine allows.
        </p>
      )}

      {state.paused ? (
        <p className="actions">
          <button type="button" className="button" onClick={() => flip(false)} disabled={busy}>
            {busy ? "Starting…" : "Start again"}
          </button>
        </p>
      ) : (
        <>
          <label className="field" htmlFor="pause-reason">
            Why (optional, only you see it)
            <input
              id="pause-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Going into a meeting"
              maxLength={200}
            />
          </label>
          <p className="actions">
            <button type="button" className="button stop" onClick={() => flip(true)} disabled={busy}>
              {busy ? "Stopping…" : "Stop everything"}
            </button>
          </p>
        </>
      )}

      {error ? <p role="alert">{error}</p> : null}

      <hr />
      <h2>Recent activity</h2>
      <button type="button" className="button secondary" onClick={() => void download()} disabled={busy}>
        Export activity
      </button>
      <p className="muted">Large exports require confirmation for each page. Cancelling stops the download.</p>
      {activity === null ? (
        <p className="muted">Loading…</p>
      ) : activity.length === 0 ? (
        <p className="muted">Nothing has happened on this account yet.</p>
      ) : (
        <ul className="activity">
          {activity.map((item, index) => (
            <li key={item.kind + item.at + index}>
              <span className="muted">{when(item.at)}</span>
              {item.kind === "event" ? (
                <span>
                  {ACTION_LABELS[item.action] ?? item.action}
                  {item.reason ? ` (${item.reason})` : ""}
                </span>
              ) : (
                <span>
                  <code>{item.tool}</code>{" "}
                  {item.outcome === "ok" ? "ran" : item.outcome === "failed" ? "failed" :
                    item.outcome === "running" ? "in progress" : "outcome unknown"}
                  {item.errorCode ? ` with ${item.errorCode}` : ""}
                  {typeof item.durationMs === "number" ? ` in ${item.durationMs} ms` : ""}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
