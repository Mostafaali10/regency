// A pairing code is the only reason to poll. Wait for each read to finish before scheduling another.
export function watchPairing<T extends { id: string; status: string }>(
  pairing: { known: string[]; expiresAt: number },
  load: (signal: AbortSignal) => Promise<T[] | null>,
  replace: (devices: T[]) => void,
  done: () => void,
) {
  const controller = new AbortController();
  const { signal } = controller;
  const interval = 3000;
  const remaining = () => Math.max(0, pairing.expiresAt - Date.now());
  const schedule = () => setTimeout(refresh, Math.min(interval, remaining()));
  let timer = schedule();

  function stop() {
    clearTimeout(timer);
    controller.abort();
  }

  function finish() {
    stop();
    done();
  }

  async function refresh() {
    // One bounded final read covers a confirmation just before the code expired.
    const left = remaining();
    timer = setTimeout(finish, left || interval);
    const devices = await load(signal).catch(() => undefined);
    if (signal.aborted) return;
    clearTimeout(timer);
    if (devices === null) return finish();
    if (devices) {
      replace(devices);
      if (devices.some(device => device.status === "pending" && !pairing.known.includes(device.id))) {
        return finish();
      }
    }
    if (!left) return finish();
    // A transient failure keeps the previous snapshot until the next successful read.
    timer = schedule();
  }

  return stop;
}
