/**
 * Which device a detail URL is about, and how the dashboard reads the list that answers it.
 *
 * A device page is reached two ways: a click from the list, and a URL someone kept, pasted or
 * reloaded. Both have to land on the same machine, or on nothing at all, so the rule lives here
 * once instead of inside the page, where it could drift away from the list's own link.
 *
 * There is no third answer. A revoked device that was deleted, an id that never existed, and an id
 * that belongs to another account are all `missing`: the list this runs against holds only the
 * signed-in account's devices, so the page cannot confirm that someone else's id exists.
 */

export type DashboardDevice = {
  id: string;
  name: string;
  status: string;
  scopes?: string[];
  /** Live socket right now, from the server; optional so an older payload still reads. */
  connected?: boolean;
  last_seen: string | null;
  agent_version: string | null;
};

export type DeviceLookup<T extends { id: string }> =
  | { kind: "found"; device: T }
  | { kind: "missing" };

/** The detail page's own address, encoded so a space or a slash survives the round trip. */
export function deviceDetailHref(id: string): string {
  return `/dashboard/devices/${encodeURIComponent(id)}`;
}

/**
 * The device this URL names, or `missing`.
 *
 * Next hands the segment over already decoded, but a link can also arrive still encoded (copied
 * out of a redirect, a log or a chat). Both are tried, and an id carrying a bare `%` that cannot
 * be decoded is compared as it is rather than thrown away.
 */
export function resolveDevice<T extends { id: string }>(
  devices: readonly T[],
  id: string,
): DeviceLookup<T> {
  let decoded = id;
  try {
    decoded = decodeURIComponent(id);
  } catch {
    decoded = id;
  }
  const device =
    devices.find((entry) => entry.id === decoded) ?? devices.find((entry) => entry.id === id);
  return device ? { kind: "found", device } : { kind: "missing" };
}

/**
 * The account's devices, read fresh every time.
 *
 * `no-store` is the point: a reload, or a back button onto a page the browser kept, must not show
 * a machine that was revoked since. A 401 is the one answer the caller acts on, so it comes back
 * as `null` instead of thrown; any other non-ok answer is a real failure and is thrown.
 */
export async function readDevices(
  base: string,
  cookie: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DashboardDevice[] | null> {
  const response = await fetchImpl(`${base}/api/devices`, {
    headers: { cookie },
    cache: "no-store",
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(`the device list failed with ${response.status}`);
  return (await response.json()) as DashboardDevice[];
}
