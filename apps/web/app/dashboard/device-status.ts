/**
 * What a device's state says, in the person's words.
 *
 * `active` means the person approved this machine. It does not mean the machine is running: only a
 * live WebSocket does, and last_seen is the only evidence of that. Labelling active as "connected"
 * told people a PC was online when it had been shut down for a week.
 */
export function statusLabel(status: string, lastSeen: string | null): string {
  if (status === "pending") return "waiting for your approval";
  if (status !== "active") return status;
  return lastSeen ? "approved" : "approved, never connected";
}

/**
 * How long ago the machine was last seen, coarsely: this is reassurance, not a stopwatch.
 *
 * `now` is a parameter so the answer can be tested without waiting for a clock.
 */
export function lastSeenLabel(value: string | null, now: number = Date.now()): string {
  if (!value) return "never seen";
  const seen = new Date(value);
  const minutes = Math.round((now - seen.getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return seen.toLocaleDateString();
}
