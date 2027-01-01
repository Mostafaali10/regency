import { Children, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DevicesPanel } from "./devices-panel";

// Vitest runs in Node. Keep hook values across explicit renders and run the panel's
// real effect cleanups. The code button, polling, and device rows are production code.
const router = { replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

type Slot = { value?: unknown; deps?: unknown[]; cleanup?: () => void };
const slots: Slot[] = [];
let cursor = 0;
const slot = (): Slot => slots[cursor++] ??= {};
function changed(cell: Slot, deps: unknown[]) {
  const previous = cell.deps;
  cell.deps = deps;
  return !previous || deps.length !== previous.length || deps.some((d, i) => !Object.is(d, previous[i]));
}

vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useState(initial: unknown) {
    const cell = slot();
    if (!("value" in cell)) cell.value = initial;
    return [cell.value, (value: unknown) => { cell.value = value; }];
  },
  useCallback(fn: unknown, deps: unknown[]) {
    const cell = slot();
    if (changed(cell, deps)) cell.value = fn;
    return cell.value;
  },
  useEffect(setup: () => (() => void) | undefined, deps: unknown[]) {
    const cell = slot();
    if (!changed(cell, deps)) return;
    cell.cleanup?.();
    cell.cleanup = setup();
  },
}));

function render() {
  cursor = 0;
  return renderToStaticMarkup(<DevicesPanel />);
}

function unmount() {
  for (const cell of slots.splice(0)) cell.cleanup?.();
}

function findAddButton(node: ReactNode): (() => void) | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(child)) continue;
    if (child.type === "button" && child.props.children === "Add a device") return child.props.onClick;
    const inner = typeof child.type === "function"
      ? (child.type as (props: unknown) => ReactNode)(child.props)
      : child.props.children;
    const click = findAddButton(inner);
    if (click) return click;
  }
}

const request = vi.fn<typeof fetch>();
async function issueCode() {
  request.mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json({ code: "ABCD-2345", expires_in: 600 }, { status: 201 }));
  render();
  await vi.advanceTimersByTimeAsync(3000);
  expect(request).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith("/api/devices", expect.objectContaining({ cache: "no-store" }));
  cursor = 0;
  const click = findAddButton(DevicesPanel());
  if (!click) throw new Error("Expected Add a device");
  click();
  await vi.advanceTimersByTimeAsync(0);
  expect(request).toHaveBeenLastCalledWith("/api/pair/codes", expect.objectContaining({ method: "POST" }));
  expect(render()).toContain("ABCD-2345");
}

describe("R10 device panel", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", request.mockReset());
  });
  afterEach(() => {
    unmount();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([
    ["new", false, "0 of 3", "Link your PC"],
    ["revoked", true, "0 of 3", "Link your PC"],
    ["pending", true, "1 of 3", "Approve your PC"],
    ["active", false, "2 of 3", "Start the agent"],
    ["active", true, "3 of 3", "PC ready"],
  ] as const)("R20 shows real setup progress without a passkey for %s connected=%s",
    async (status, connected, progress, next) => {
      const rows = status === "new" ? [] : [{
        id: "pc", name: "Study PC", status, connected, last_seen: null, agent_version: null, scopes: ["devices.read"],
      }];
      request.mockResolvedValueOnce(Response.json(rows));
      render();
      await vi.advanceTimersByTimeAsync(0);
      const html = render();
      expect(html).toContain(progress);
      expect(html).toContain(next);
      expect(request).toHaveBeenCalledOnce();
    });


  it("shows one pending row after Add a device without reload or automatic approval", async () => {
    await issueCode();
    request.mockResolvedValueOnce(Response.json([
      { id: "pc", name: "Study PC", status: "pending", last_seen: null, agent_version: null, scopes: ["devices.read"] },
    ]));
    await vi.advanceTimersByTimeAsync(3000);
    const html = render();
    expect(html.match(/Study PC/g)).toEqual(["Study PC"]);
    expect(html).toContain("waiting for your approval");
    expect(html.match(/Approve this device/g)).toEqual(["Approve this device"]);
    expect(html).not.toContain("ABCD-2345");
    await vi.advanceTimersByTimeAsync(6000);
    expect(request.mock.calls.map(([url, options]) => [url, options?.method ?? "GET"])).toEqual([
      ["/api/devices", "GET"], ["/api/pair/codes", "POST"], ["/api/devices", "GET"],
    ]);
  });

  it("aborts the panel's in-flight refresh on navigation and schedules no more reads", async () => {
    await issueCode();
    request.mockReturnValueOnce(new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(3000);
    expect(request).toHaveBeenCalledTimes(3);
    const signal = request.mock.lastCall?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(6000);
    expect(request).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });
});


describe("R13 device rows", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", request.mockReset());
  });
  afterEach(() => {
    unmount();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("links each row to its own device, so the list opens the right one", async () => {
    request.mockResolvedValueOnce(Response.json([
      { id: "pc-a", name: "Study PC", status: "active", connected: true, last_seen: null, agent_version: null, scopes: ["devices.read"] },
      { id: "lt b/1", name: "Work laptop", status: "pending", connected: false, last_seen: null, agent_version: null, scopes: ["devices.read"] },
    ]));
    render();
    await vi.advanceTimersByTimeAsync(0);
    const html = render();
    const first = html.indexOf('href="/dashboard/devices/pc-a"');
    const second = html.indexOf('href="/dashboard/devices/lt%20b%2F1"');
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(-1);
    // Each name sits inside its own row's link, not the other row's.
    expect(first).toBeLessThan(html.indexOf("Study PC"));
    expect(html.indexOf("Study PC")).toBeLessThan(second);
    expect(second).toBeLessThan(html.indexOf("Work laptop"));
  });
});
