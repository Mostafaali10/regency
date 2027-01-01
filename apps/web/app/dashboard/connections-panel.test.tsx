import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ConnectionsPanel } from './connections-panel';

vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useEffect: () => undefined,
  useCallback: (fn: unknown) => fn,
  useState: vi.fn(),
}));

it('shows only this device and its client permissions', async () => {
  const { useState } = await import('react');
  vi.mocked(useState).mockReturnValueOnce([[
    { client_id: 'a', name: 'Notes', device_id: 'one', scopes: ['devices.read', 'devices.control', 'profile'] },
    { client_id: 'b', name: 'Other', device_id: 'two', scopes: ['devices.control'] },
  ], vi.fn()]).mockReturnValue([null, vi.fn()]);
  const html = renderToStaticMarkup(<ConnectionsPanel device={{ id: 'one', name: 'Study PC' }} />);
  expect(html).toContain('Notes');
  expect(html).toContain('Study PC');
  expect(html).toContain('devices.control');
  expect(html).toContain('profile');
  expect(html).toContain('Revoke');
  expect(html).not.toContain('Other');
});
