"use client";

import { useState } from "react";

type Answer = {
  text: string;
  bytes: number;
  sha256: string;
  elapsed_ms: number;
};

/**
 * Read a text file on the machine this page is about.
 *
 * This is the dashboard's own path to the device, without an AI client: the person is signed in,
 * the machine is theirs, and the read goes down the same channel an MCP call uses. Whatever the
 * machine refuses comes back as its own code, not as a blank panel.
 */
export default function ReadFilePanel({ deviceId }: { deviceId: string }) {
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function read(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setAnswer(null);

    try {
      const response = await fetch(`/api/devices/${deviceId}/read`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path }),
      });

      const body = (await response.json()) as Record<string, unknown>;

      if (!response.ok) {
        setError(`${body.code ?? "E_INTERNAL"}: ${body.message ?? "the read failed"}`);
        return;
      }

      setAnswer(body as unknown as Answer);
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2>Read a file</h2>
      <p className="muted">
        Only inside the folders this machine allows: Desktop, Documents and Downloads.
      </p>

      <form onSubmit={read} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input
          value={path}
          onChange={(event) => setPath(event.target.value)}
          placeholder="C:\Users\you\Desktop\notes.txt"
          size={56}
          aria-label="File path"
        />
        <button type="submit" disabled={busy || path.trim().length === 0}>
          {busy ? "Reading..." : "Read"}
        </button>
      </form>

      {error ? (
        <p>
          <strong>{error}</strong>
        </p>
      ) : null}

      {answer ? (
        <>
          <p className="muted">
            {answer.bytes} bytes in {answer.elapsed_ms} ms
          </p>
          <pre style={{ whiteSpace: "pre-wrap", maxHeight: 360, overflow: "auto" }}>{answer.text}</pre>
        </>
      ) : null}
    </section>
  );
}
