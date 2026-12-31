import { describe, expect, it } from "vitest";
import { deviceState, deviceStateLabel, lastSeenLabel } from "./device-status";

describe("deviceState", () => {
  it("keeps an unapproved machine waiting, whatever its socket says", () => {
    expect(deviceState("pending", false)).toBe("pending");
    expect(deviceState("pending", true)).toBe("pending");
  });

  it("calls an approved machine online only while a socket is open", () => {
    expect(deviceState("active", true)).toBe("online");
  });

  it("calls an approved machine offline when it disconnects or has never connected", () => {
    expect(deviceState("active", false)).toBe("offline");
  });

  it("never revives a revoked machine, even if it reconnects", () => {
    expect(deviceState("revoked", false)).toBe("revoked");
    expect(deviceState("revoked", true)).toBe("revoked");
  });

  it("treats an unknown status as not-online instead of inventing a friendlier state", () => {
    expect(deviceState("something-new", true)).toBe("offline");
  });

  it("moves a single machine between states without carrying the old one over", () => {
    const late = deviceState("active", false);
    const connected = deviceState("active", true);
    const dropped = deviceState("active", false);
    expect([late, connected, dropped]).toEqual(["offline", "online", "offline"]);
  });
});

describe("deviceStateLabel", () => {
  it("says each state in the person's words", () => {
    expect(deviceStateLabel("pending")).toBe("waiting for your approval");
    expect(deviceStateLabel("online")).toBe("online");
    expect(deviceStateLabel("offline")).toBe("offline");
    expect(deviceStateLabel("revoked")).toBe("revoked");
  });
});

describe("lastSeenLabel", () => {
  const now = Date.parse("2026-12-25T12:00:00.000Z");

  it("reports never seen when there is no evidence", () => {
    expect(lastSeenLabel(null, now)).toBe("never seen");
  });

  it("rounds to the unit a person would use", () => {
    expect(lastSeenLabel("2026-12-25T11:59:40.000Z", now)).toBe("just now");
    expect(lastSeenLabel("2026-12-25T11:55:00.000Z", now)).toBe("5 min ago");
    expect(lastSeenLabel("2026-12-25T09:00:00.000Z", now)).toBe("3 h ago");
  });

  it("falls back to a date once the machine has been away for a day", () => {
    const label = lastSeenLabel("2026-12-20T09:00:00.000Z", now);
    expect(label).not.toMatch(/ago|just now|never seen/);
  });
});
