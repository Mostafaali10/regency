/**
 * What a device's state says, in the person's words.
 *
 * Three different facts get confused here, so they are kept apart:
 *   - `pending` and `revoked` are decisions the person made about the machine.
 *   - `online` and `offline` are facts about right now, and only a live WebSocket proves one.
 *   - `last_seen` is evidence of the past, never of the present.
 *
 * Labelling an approved machine "connected" told people a PC was online when it had been shut
 * down for a week. So an approved machine with no socket is `offline`, whatever it did last week.
 */

export type DeviceState = "pending" | "online" | "offline" | "revoked";

/**
 * The one state a row is in, from the two facts that decide it.
 *
 * `connected` is the server's answer about a live socket right now. It is ignored for a device
 * that is not approved: a revoked machine that still holds a socket, or reconnects, must never be
 * shown as online, because the next thing it does is get closed by the server.
 */
export function deviceState(status: string, connected: boolean): DeviceState {
  if (status === "pending") return "pending";
  if (status === "revoked") return "revoked";
  if (status === "active") return connected ? "online" : "offline";
  // An unknown status is not evidence of a working machine.
  return "offline";
}

/** The label for that state. Short: it sits next to the device name in a list. */
export function deviceStateLabel(state: DeviceState): string {
  switch (state) {
    case "pending":
      return "waiting for your approval";
    case "online":
      return "online";
    case "offline":
      return "offline";
    case "revoked":
      return "revoked";
  }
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
