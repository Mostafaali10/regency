import { Children, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignOutButton } from './sign-out-button';

// This suite runs in Node. Retain the button's state between renders and
// exercise its real click handler, request and rendered retry controls.
let state: unknown;
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: unknown) => [state ?? initial, (next: unknown) => { state = next; }],
  useCallback: (fn: unknown) => fn,
}));

function button() {
  const view = SignOutButton();
  const controls: ReactNode[] = view.type === 'button' ? [view] : Children.toArray(view.props.children);
  const control = controls.find(child => isValidElement(child) && child.type === 'button');
  if (!isValidElement<{ onClick: () => Promise<void> }>(control)) throw new Error('Missing sign-out button');
  return { click: control.props.onClick, html: renderToStaticMarkup(view) };
}

const request = vi.fn<typeof fetch>();
const replace = vi.fn();

beforeEach(() => {
  state = undefined;
  vi.stubGlobal('fetch', request.mockReset());
  vi.stubGlobal('window', { location: { replace: replace.mockReset() } });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('R07 sign-out confirmation', () => {
  it.each([
    ['server refusal', () => Response.json({ success: true }, { status: 503 })],
    ['expired request', () => new Response(null, { status: 401 })],
    ['negative acknowledgement', () => Response.json({ success: false })],
    ['unexpected HTML', () => new Response('<html>sign in</html>')],
    ['no response', () => { throw new Error('private network details'); }],
  ] as const)('stays on the page after %s and allows an explicit retry', async (_, failure) => {
    request.mockImplementationOnce(async () => failure());
    await button().click();
    expect(replace).not.toHaveBeenCalled();
    const retry = button();
    expect(retry.html).toContain('role="alert"');
    expect(retry.html).toContain('Retry sign out');
    expect(retry.html).not.toContain('disabled');
    expect(retry.html).not.toContain('private network details');
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce(Response.json({ success: true }));
    await retry.click();
    expect(request).toHaveBeenCalledTimes(2);
    expect(replace).toHaveBeenCalledExactlyOnceWith('/signin');
  });

  it('disables the button and waits for positive confirmation before leaving', async () => {
    let confirm!: (response: Response) => void;
    request.mockReturnValueOnce(new Promise(resolve => { confirm = resolve; }));
    const done = button().click();
    expect(button().html).toContain('disabled');
    expect(replace).not.toHaveBeenCalled();
    confirm(Response.json({ success: true }));
    await done;
    expect(request).toHaveBeenCalledWith('/api/auth/sign-out', expect.objectContaining({
      method: 'POST', redirect: 'error', body: '{}',
    }));
    expect(replace).toHaveBeenCalledExactlyOnceWith('/signin');
  });
});
