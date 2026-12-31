import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchPairing } from "./pairing-refresh";

const pc = { id: "desktop", status: "pending" };
const laptop = { id: "laptop", status: "pending" };
const tick = () => vi.advanceTimersByTimeAsync(3000);

function setup() {
  const load = vi.fn<(signal: AbortSignal) => Promise<typeof pc[] | null>>().mockResolvedValue([]);
  const replace = vi.fn<(rows: typeof pc[]) => void>();
  const done = vi.fn();
  const start = (known: string[] = [], seconds = 600) =>
    watchPairing({ known, expiresAt: Date.now() + seconds * 1000 }, load, replace, done);
  return { load, replace, done, start };
}

describe("R10 pairing refresh", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("replaces the list with one new pending device and stops without approving it", async () => {
    const { load, replace, done, start } = setup();
    load.mockResolvedValueOnce([]).mockResolvedValue([pc]);
    start();
    expect(load).not.toHaveBeenCalled();
    await tick();
    await tick();
    await tick();
    expect(load).toHaveBeenCalledTimes(2);
    expect(replace.mock.calls).toEqual([[[]], [[pc]]]);
    expect(done).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps watching past an existing pending row and never appends repeated snapshots", async () => {
    const { load, replace, done, start } = setup();
    load.mockResolvedValueOnce([pc]).mockResolvedValueOnce([pc]).mockResolvedValue([laptop, pc]);
    start([pc.id]);
    await tick();
    await tick();
    expect(done).not.toHaveBeenCalled();
    await tick();
    expect(replace.mock.calls).toEqual([[[pc]], [[pc]], [[laptop, pc]]]);
    expect(done).toHaveBeenCalledOnce();
  });

  it("cancels on navigation before the first request", async () => {
    const { load, done, start } = setup();
    const leave = start();
    leave();
    await tick();
    expect(load).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("allows one in-flight read and ignores a late reply after cleanup", async () => {
    const { load, replace, done, start } = setup();
    let resolve!: (rows: typeof pc[]) => void;
    load.mockReturnValueOnce(new Promise(accept => { resolve = accept; }));
    const leave = start();
    await tick();
    await tick();
    expect(load).toHaveBeenCalledOnce();
    leave();
    expect(load.mock.calls[0]![0].aborted).toBe(true);
    resolve([pc]);
    await tick();
    expect(replace).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("recovers from a transient read failure without clearing the existing list", async () => {
    const { load, replace, done, start } = setup();
    load.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([pc]);
    start();
    await tick();
    expect(replace).not.toHaveBeenCalled();
    await tick();
    expect(replace).toHaveBeenCalledExactlyOnceWith([pc]);
    expect(done).toHaveBeenCalledOnce();
  });

  it("stops when the session ends", async () => {
    const { load, replace, start } = setup();
    load.mockResolvedValue(null);
    start();
    await tick();
    await tick();
    expect(load).toHaveBeenCalledOnce();
    expect(replace).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("catches a confirmation between the last regular read and expiry", async () => {
    const { load, replace, done, start } = setup();
    load.mockResolvedValueOnce([]).mockResolvedValue([pc]);
    start([], 5);
    await vi.advanceTimersByTimeAsync(5000);
    expect(replace).toHaveBeenLastCalledWith([pc]);
    expect(done).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops at the issued lifetime, even with a stalled request", async () => {
    const { load, done, start } = setup();
    load.mockReturnValueOnce(new Promise(() => {}));
    start([], 5);
    await tick();
    await vi.advanceTimersByTimeAsync(2000);
    expect(load.mock.calls[0]![0].aborted).toBe(true);
    expect(done).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
