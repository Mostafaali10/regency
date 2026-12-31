import { describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

let effect: (() => void | (() => void)) | undefined;
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (fn: () => void | (() => void)) => {
    effect = fn;
  },
}));

describe("R13 back/forward cache restore", () => {
  it("refreshes server data on a persisted pageshow, and only then", async () => {
    const listeners = new Map<string, (event: { persisted: boolean }) => void>();
    vi.stubGlobal("window", {
      addEventListener: (name: string, fn: (event: { persisted: boolean }) => void) =>
        listeners.set(name, fn),
      removeEventListener: (name: string) => listeners.delete(name),
    });
    const { RefreshOnRestore } = await import("./refresh-on-restore");
    RefreshOnRestore();
    const cleanup = effect!();
    const onPageShow = listeners.get("pageshow")!;
    expect(onPageShow).toBeTypeOf("function");

    // A normal load is already fresh; refreshing again would loop work for nothing.
    onPageShow({ persisted: false });
    expect(refresh).not.toHaveBeenCalled();

    // Restored from bfcache: the snapshot may predate a revoke or disconnect, so re-read.
    onPageShow({ persisted: true });
    expect(refresh).toHaveBeenCalledOnce();

    if (cleanup) cleanup();
    expect(listeners.has("pageshow")).toBe(false);
    vi.unstubAllGlobals();
  });
});
