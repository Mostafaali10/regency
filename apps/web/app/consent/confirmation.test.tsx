import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { grantedPermissions, permissions, registeredName } from './permissions';
import { Confirmation } from './confirmation';

let effect: () => () => void;
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useEffect: (run: typeof effect) => { effect = run; },
}));

it('shows the client, device and granted permissions with both navigation options', () => {
  const html = renderToStaticMarkup(
    <Confirmation client="Notes" device="Studio PC" permissions={['Read files', 'View your profile']}
      onContinue={vi.fn()} />,
  );
  expect(html).toContain('Notes');
  expect(html).toContain('Studio PC');
  expect(html).toContain('Read files');
  expect(html).toContain('View your profile');
  expect(html).not.toContain('Run commands');
  expect(html).toContain('href="/dashboard"');
  expect(html).toContain('Continue now');
});

it('continues after six seconds and cancels the redirect on unmount', () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  try {
    const onContinue = vi.fn();
    renderToStaticMarkup(<Confirmation client="Notes" device="PC" permissions={[]} onContinue={onContinue} />);
    const cancel = effect();
    vi.advanceTimersByTime(5999);
    expect(onContinue).not.toHaveBeenCalled();
    cancel();
    vi.advanceTimersByTime(1);
    expect(onContinue).not.toHaveBeenCalled();
    effect();
    vi.advanceTimersByTime(6000);
    expect(onContinue).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('uses only the server grant for this client and device', () => {
  const rows = [
    { client_id: 'a', device_id: 'other', scopes: ['devices.control'] },
    { client_id: 'b', device_id: 'pc', scopes: ['devices.control'] },
    { client_id: 'a', device_id: 'pc', scopes: ['devices.read'] },
  ];
  expect(grantedPermissions(rows, 'a', 'pc')).toEqual([permissions['devices.read']]);
  expect(permissions['devices.read']).toContain('Read files');
  expect(permissions['devices.read']).toContain('screenshots');
  expect(permissions['devices.read']).toContain('clipboard');
  expect(permissions['devices.control']).toContain('keyboard');
  expect(grantedPermissions(rows, 'a', 'unknown')).toBeNull();
  expect(grantedPermissions([...rows, rows[2]!], 'a', 'pc')).toBeNull();
});

it('names the registered client and lists the permissions it was granted', () => {
  expect(registeredName('id', 'Notes')).toBe('Notes');
  expect(registeredName('id', ' ')).toBe('id');
  // D30: one control scope covers what write and execute used to say between them.
  expect(permissions['devices.control']).toContain('overwrite');
  expect(permissions['devices.control']).toContain('append');
  expect(permissions['devices.control']).toContain('inside the folders');
  expect(permissions['devices.control']).toContain('outside the allowed folders');
  expect(permissions['devices.control']).toContain('fs.admin');
});
