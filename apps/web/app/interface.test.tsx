import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import NotFound from './not-found';
import Home from './page';
import Dashboard from './dashboard/page';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));

it('gives visitors distinct paths for invitations, waitlist and returning members', () => {
  const html = renderToStaticMarkup(<Home />);
  for (const href of ['/join', '/signin', '/privacy', '/terms', '#setup', '#faq']) {
    expect(html).toContain(`href="${href}"`);
  }
  expect(html).toContain('Join the waitlist');
  expect(html).toContain('Your AI client connects through Regency to your Windows PC');
  expect(html).toContain('Pause animation');
  expect(html).not.toMatch(/Replace this file|Allow once|Deny/);
  expect(html).toContain('Regency Data');
  expect(html).toContain('10 MiB');
  expect(html.match(/<details/g)?.length).toBeGreaterThanOrEqual(6);
});

it('keeps setup, device access and the stop switch reachable from the dashboard', () => {
  const html = renderToStaticMarkup(<Dashboard />);
  for (const target of ['passkeys', 'devices', 'safety']) {
    expect(html).toContain(`href="#${target}"`);
    expect(html).toContain(`id="${target}"`);
  }
  expect(html).toContain('href="/download"');
  expect(html).toContain('href="/dashboard/connect"');
});

it('gives visitors a way home from a missing link', () => {
  const html = renderToStaticMarkup(<NotFound />);
  expect(html).toContain('404');
  expect(html).toContain('href="/"');
});
