import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { requestWaitlist, WaitlistModal } from './waitlist-modal';

const email = 'reader@example.test';
const request = vi.fn<typeof fetch>();
afterEach(() => {
  vi.unstubAllGlobals();
  request.mockReset();
});

it('R09 keeps the invitation path available without a waitlist request', () => {
  vi.stubGlobal('fetch', request);
  const html = renderToStaticMarkup(<WaitlistModal open onClose={() => {}} />);
  expect(html).toContain('href="/join">I have an invitation</a>');
  expect(html).toContain('type="email"');
  expect(html).toContain('required=""');
  expect(request).not.toHaveBeenCalled();
});

it('R09 accepts the same generic receipt on a first request and repeat', async () => {
  vi.stubGlobal('fetch', request.mockImplementation(async () => Response.json({ ok: true })));
  expect(await requestWaitlist(' ' + email + ' ')).toBeNull();
  expect(await requestWaitlist(email)).toBeNull();
  expect(request.mock.calls).toHaveLength(2);
  for (const [url, options] of request.mock.calls) {
    expect(url).toBe('/api/waitlist');
    expect(options).toMatchObject({ method: 'POST', body: JSON.stringify({ email }) });
  }
});

it('R09 reports a lost response safely and lets the visitor retry', async () => {
  vi.stubGlobal('fetch', request.mockRejectedValueOnce(new TypeError('private network details'))
    .mockResolvedValueOnce(Response.json({ ok: true })));
  expect(await requestWaitlist(email)).toBe('We could not confirm your request. Please try again.');
  expect(request).toHaveBeenCalledOnce();
  expect(await requestWaitlist(email)).toBeNull();
});

it.each([
  [400, 'Enter a valid email address.'],
  [429, 'Too many requests. Please try again later.'],
  [503, 'We could not confirm your request. Please try again.'],
  [200, 'We could not confirm your request. Please try again.'],
] as const)('R09 never displays server details or a position on an unexpected response (%i)', async (status, message) => {
  vi.stubGlobal('fetch', request.mockResolvedValueOnce(Response.json({
    position: 0, total: 23, message: 'Private account details',
  }, { status })));
  expect(await requestWaitlist(email)).toBe(message);
});
