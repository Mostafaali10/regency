import { describe, expect, it, vi } from "vitest";
import {
  deviceDetailHref,
  readDevices,
  resolveDevice,
  type DashboardDevice,
} from "./device-detail";

const pc: DashboardDevice = {
  id: "pc-a",
  name: "Study PC",
  status: "active",
  connected: true,
  last_seen: null,
  agent_version: "1.2.3",
};
const laptop: DashboardDevice = {
  id: "lt b/1",
  name: "Work laptop",
  status: "pending",
  connected: false,
  last_seen: "2026-12-30T10:00:00Z",
  agent_version: null,
};
const list = [pc, laptop];

describe("R13 device detail address", () => {
  it("points the list at the id it shows, and back again", () => {
    expect(deviceDetailHref("pc-a")).toBe("/dashboard/devices/pc-a");
    expect(deviceDetailHref("lt b/1")).toBe("/dashboard/devices/lt%20b%2F1");
    // What the browser sends back is the decoded segment.
    const segment = decodeURIComponent(deviceDetailHref("lt b/1").split("/").pop() ?? "");
    expect(resolveDevice(list, segment)).toEqual({ kind: "found", device: laptop });
  });

  it("finds the device whose id matches, not the one whose name does", () => {
    expect(resolveDevice(list, "pc-a")).toEqual({ kind: "found", device: pc });
    // A name is not an id: two machines may be called the same thing.
    expect(resolveDevice(list, "Study PC")).toEqual({ kind: "missing" });
  });

  it("accepts a link that still carries the encoding", () => {
    expect(resolveDevice(list, "lt%20b%2F1")).toEqual({ kind: "found", device: laptop });
  });

  it("does not throw on an id with a bare percent", () => {
    expect(resolveDevice(list, "pc%")).toEqual({ kind: "missing" });
    const odd = { ...pc, id: "pc%" };
    expect(resolveDevice([odd], "pc%")).toEqual({ kind: "found", device: odd });
  });

  it("answers missing for a deleted device and for another account's id", () => {
    const afterDelete = list.filter((device) => device.id !== "pc-a");
    expect(resolveDevice(afterDelete, "pc-a")).toEqual({ kind: "missing" });
    // The list holds only the signed-in account's devices, so a foreign id is simply absent.
    expect(resolveDevice(list, "someone-else-pc")).toEqual({ kind: "missing" });
    expect(resolveDevice([], "pc-a")).toEqual({ kind: "missing" });
  });
});

describe("R13 device list read", () => {
  it("asks for the list with no cache and sends the session cookie", async () => {
    const fetchImpl = vi.fn(async () => Response.json(list));
    await expect(
      readDevices("http://server:3001", "session=abc", fetchImpl as unknown as typeof fetch),
    ).resolves.toEqual(list);
    expect(fetchImpl).toHaveBeenCalledWith("http://server:3001/api/devices", {
      headers: { cookie: "session=abc" },
      cache: "no-store",
    });
  });

  it("re-reads on every load, so a reload cannot show a revoked machine", async () => {
    const fetchImpl = vi.fn(async () => Response.json(list));
    await readDevices("http://server:3001", "session=abc", fetchImpl as unknown as typeof fetch);
    await readDevices("http://server:3001", "session=abc", fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("returns null on 401 and throws on anything else", async () => {
    const unauthorized = vi.fn(async () => new Response(null, { status: 401 }));
    await expect(
      readDevices("http://server:3001", "c", unauthorized as unknown as typeof fetch),
    ).resolves.toBeNull();
    const broken = vi.fn(async () => new Response(null, { status: 500 }));
    await expect(
      readDevices("http://server:3001", "c", broken as unknown as typeof fetch),
    ).rejects.toThrow("500");
  });
});
