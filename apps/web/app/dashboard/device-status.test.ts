import { describe, expect, it } from "vitest";
import { lastSeenLabel, statusLabel } from "./device-status";

describe("statusLabel", () => {
  it("never calls an approved machine connected", () => {
    expect(statusLabel("active", "2026-12-25T10:00:00.000Z")).toBe("approved");
    expect(statusLabel("active", null)).toBe("approved, never connected");
  });

  it("says a device is waiting until the owner approves it", () => {
    expect(statusLabel("pending", null)).toBe("waiting for your approval");
  });

  it("passes an unknown state through instead of inventing a friendlier one", () => {
    expect(statusLabel("revoked", null)).toBe("revoked");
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
