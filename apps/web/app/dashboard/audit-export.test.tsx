import { afterEach, expect, it, vi } from 'vitest';
import { Children, isValidElement } from 'react';
import { SafetyPanel } from './safety-panel';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
let state: unknown[];
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: () => [state.shift(), vi.fn()],
  useEffect: vi.fn(),
  useCallback: (fn: unknown) => fn,
}));
const confirmPage = vi.fn();
vi.mock('./passkey-client', () => ({ sendWithStepUp: (...args: unknown[]) => confirmPage(...args), stepUpMessage: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

it.each([false, true])('confirms each page and never downloads a partial export (cancel=%s)', async cancel => {
  vi.useFakeTimers();
  const at = '2026-12-01T00:00:00.000Z';
  const nextCursor = { calls: null, events: { id: 'last', at } };
  const first = { counts: { calls: 1, events: 5001 }, calls: [{ id: 'call' }],
    events: Array.from({ length: 5000 }, (_, id) => ({ id, at })), complete: false, nextCursor };
  const second = { calls: [], events: [{ id: 5000, at }], complete: true, nextCursor: null };
  const request = vi.fn().mockResolvedValueOnce(Response.json(first)).mockResolvedValueOnce(Response.json(second));
  vi.stubGlobal('fetch', request);
  const click = vi.fn();
  vi.stubGlobal('document', { createElement: () => ({ click }) });
  const file = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
  confirmPage.mockReset().mockImplementation(async (_, send) => {
    if (cancel && request.mock.calls.length) throw new Error('cancelled');
    return send({});
  });
  state = [{ paused: false }, [], '', false, null];
  const button = Children.toArray(SafetyPanel().props.children).find(child =>
    isValidElement<{children: string}>(child) && child.props.children === 'Export activity');
  if (!isValidElement<{onClick: () => void}>(button)) throw new Error('Missing export button');
  button.props.onClick();
  await vi.advanceTimersByTimeAsync(0);
  expect(confirmPage).toHaveBeenCalledTimes(2);
  if (cancel) {
    expect(file).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
    return;
  }
  expect(JSON.parse(request.mock.calls[1]![1].body)).toEqual({ cursor: nextCursor });
  expect(click).toHaveBeenCalledOnce();
  const data = JSON.parse(await (file.mock.calls[0]![0] as Blob).text());
  expect(data).toEqual({ ...first, events: [...first.events, ...second.events], complete: true, nextCursor: null });
});
