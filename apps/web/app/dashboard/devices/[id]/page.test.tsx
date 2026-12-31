import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The page is a server component: what it does is decide between rendering, notFound() and
// redirect(). Those two Next functions are mocked as what they are at runtime, throws that the
// router catches, so the test can tell the three outcomes apart without a browser.
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ toString: () => "session=abc" }),
}));

const devices = [
  { id: "pc-a", name: "Study PC", status: "revoked", connected: true, last_seen: null, agent_version: null },
  { id: "lt b/1", name: "Work laptop", status: "active", connected: false, last_seen: null, agent_version: null },
];

const request = vi.fn<typeof fetch>();

async function render(id: string) {
  const page = (await import("./page")).default;
  return page({ params: Promise.resolve({ id }) });
}

function texts(node: unknown): string {
  if (node === null || node === undefined || node === false) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(texts).join(" ");
  const props = (node as { props?: { children?: unknown } }).props;
  return props ? texts(props.children) : "";
}

describe("R13 device page", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", request.mockReset());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders the device the URL names, from a fresh read", async () => {
    request.mockResolvedValueOnce(Response.json(devices));
    const html = texts(await render("pc-a"));
    expect(html).toContain("Study PC");
    expect(request).toHaveBeenCalledWith("http://localhost:3001/api/devices", {
      headers: { cookie: "session=abc" },
      cache: "no-store",
    });
  });

  it("says offline for an approved machine with no socket, not active", async () => {
    request.mockResolvedValueOnce(Response.json(devices));
    const html = texts(await render("lt b/1"));
    expect(html).toContain("Work laptop");
    expect(html).toContain("offline");
    expect(html).not.toContain("active");
  });

  it("says revoked for a revoked machine even while it holds a socket", async () => {
    request.mockResolvedValueOnce(Response.json(devices));
    const html = texts(await render("pc-a"));
    expect(html).toContain("revoked");
    expect(html).not.toContain("online");
  });

  it("answers notFound for a deleted device", async () => {
    request.mockResolvedValueOnce(Response.json(devices.filter((device) => device.id !== "pc-a")));
    await expect(render("pc-a")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("answers notFound, never a confirmation, for another account's id", async () => {
    request.mockResolvedValueOnce(Response.json(devices));
    await expect(render("someone-else-pc")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("sends a signed-out request to sign-in", async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(render("pc-a")).rejects.toThrow("NEXT_REDIRECT:/signin");
  });

  it("re-reads on reload instead of serving the previous render", async () => {
    request.mockResolvedValueOnce(Response.json(devices));
    expect(texts(await render("lt b/1"))).toContain("offline");
    // The machine connects; a reload (and a bfcache restore, which triggers the same re-read
    // through RefreshOnRestore) must show the new state, not the snapshot from before.
    request.mockResolvedValueOnce(
      Response.json(devices.map((d) => (d.id === "lt b/1" ? { ...d, connected: true } : d))),
    );
    expect(texts(await render("lt b/1"))).toContain("online");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not hide a real failure as a missing device", async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await expect(render("pc-a")).rejects.toThrow("500");
  });
});
