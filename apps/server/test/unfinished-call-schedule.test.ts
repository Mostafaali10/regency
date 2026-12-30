import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { sweep, prune, warn, close } = vi.hoisted(() => ({
  sweep: vi.fn(async () => {}),
  prune: vi.fn(async () => {}),
  warn: vi.fn(),
  close: vi.fn(async () => {}),
}));

vi.mock('../src/lib/config.js', () => ({ loadConfig: () => ({}) }));
vi.mock('../src/db/client.js', () => ({ createDb: () => ({ db: {}, close }) }));
vi.mock('../src/app.js', () => ({
  buildApp: async () => ({ log: { warn, info: vi.fn() }, listen: vi.fn(), close: vi.fn() }),
}));
vi.mock('../src/ws/channel.js', () => ({ attachAgentChannel: () => ({ close: vi.fn() }) }));
vi.mock('../src/mcp/receipts.js', () => ({ sweepUnfinished: sweep, pruneReceipts: prune }));

const minute = 60_000;
const handlers = new Map<string, () => void>();

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers();
  // Exercise the entry point without signalling or terminating the test worker.
  const on = process.on.bind(process);
  vi.spyOn(process, 'on').mockImplementation((event, handler) => {
    if (event === 'SIGINT' || event === 'SIGTERM') {
      handlers.set(event, handler);
      return process;
    }
    return on(event, handler);
  });
  vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  await import('../src/index.js');
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  handlers.clear();
});

it('R04c-01 first sweep at five minutes, never before', async () => {
  await vi.advanceTimersByTimeAsync(5 * minute - 1);
  expect(sweep).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(sweep).toHaveBeenCalledTimes(1);
  expect(prune).not.toHaveBeenCalled();
});

it('R04c-02 twelve sweeps and one prune in the first hour', async () => {
  await vi.advanceTimersByTimeAsync(60 * minute - 1);
  expect(prune).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(prune).toHaveBeenCalledTimes(1);
  expect(sweep).toHaveBeenCalledTimes(12);
});

for (const [id, task, run] of [['03', 'sweep', sweep], ['04', 'prune', prune]] as const) {
  it(`R04c-${id} a failed ${task} cannot leak error details or stop either timer`, async () => {
    run.mockRejectedValueOnce(new Error('private-database-error-canary'));
    await vi.advanceTimersByTimeAsync(120 * minute);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/sweep|prune/i));
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private-database-error-canary');
    expect(prune).toHaveBeenCalledTimes(2);
    expect(sweep).toHaveBeenCalledTimes(24);
  });
}

for (const [id, signal] of [['05', 'SIGINT'], ['06', 'SIGTERM']] as const) {
  it(`R04c-${id} ${signal} cancels both timers before the pool closes`, async () => {
    handlers.get(signal)!();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60 * minute);
    expect(close).toHaveBeenCalledTimes(1);
    expect(process.exit).toHaveBeenCalledWith(0);
    expect(sweep).not.toHaveBeenCalled();
    expect(prune).not.toHaveBeenCalled();
  });
}
