import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { SafetyPanel } from './safety-panel';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
let state: unknown[];
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: () => [state.shift(), vi.fn()],
  useEffect: vi.fn(),
  useCallback: (fn: unknown) => fn,
}));

it.each([
  [null, 'Loading…'],
  [[], 'Nothing has happened'],
  ['ok', 'ran'],
  ['failed', 'failed'],
  ['running', 'in progress'],
  ['unknown', 'outcome unknown'],
  ['unrecognized', 'outcome unknown'],
] as const)('shows activity %s without inventing an outcome', (value, label) => {
  const rows = typeof value === 'string'
    ? [{ kind: 'call', tool: 'fs_read', at: '2026-01-01T12:00:00Z', outcome: value }]
    : value;
  state = [{ paused: false }, rows, '', false, null];
  const html = renderToStaticMarkup(<SafetyPanel />).split('Recent activity')[1]!;
  expect(html).toContain(label);
  if (value !== 'ok') expect(html).not.toContain(' ran');
});
