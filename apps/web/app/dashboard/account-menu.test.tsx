import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountMenu } from './account-menu';
import DashboardLayout from './layout';

vi.mock('next/headers', () => ({ cookies: async () => ({ toString: () => '' }) }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: (initial: unknown) => [initial, vi.fn()],
  useEffect: vi.fn(),
}));

const member = { name: 'Test Member', image: null, invite: { code: 'fake', used: 2, limit: 5 } };
afterEach(() => vi.unstubAllGlobals());

it('wires the account disclosure to the dashboard, real destinations and sign out', async () => {
  vi.stubGlobal('fetch', async () => Response.json(member));
  const html = renderToStaticMarkup(await DashboardLayout({ children: null }));
  expect(html).toContain('aria-label="Account menu"');
  expect(html).toContain('Invite friends (2 of 5)');
  for (const href of ['/dashboard#devices', '/dashboard#passkeys', '/dashboard/connect']) {
    expect(html).toContain('href="' + href + '"');
  }
  expect(html.match(/>Sign out</g)).toHaveLength(1);
  expect(html).not.toContain('Delete account');
});

it('keeps navigation and sign out available without a personal invite', () => {
  const html = renderToStaticMarkup(<AccountMenu {...member} invite={null} />);
  expect(html).toContain('Sign out');
  expect(html).not.toContain('Invite friends');
});

it('moves focus between controls and returns it to the summary on Escape', () => {
  const view = AccountMenu(member);
  const trigger = { focus: vi.fn() };
  const items = [{ focus: vi.fn() }, { focus: vi.fn() }];
  const currentTarget = { open: true, querySelector: () => trigger, querySelectorAll: () => items };
  const key = (key: string, target: object) =>
    view.props.onKeyDown({ key, currentTarget, target, preventDefault: vi.fn() });
  key('ArrowDown', trigger);
  expect(items[0]!.focus).toHaveBeenCalledOnce();
  key('ArrowUp', items[0]!);
  expect(items[1]!.focus).toHaveBeenCalledOnce();
  key('Escape', items[1]!);
  expect(currentTarget.open).toBe(false);
  expect(trigger.focus).toHaveBeenCalledOnce();
});
