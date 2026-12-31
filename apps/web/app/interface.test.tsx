import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import NotFound from './not-found';
import SignIn from './signin/page';
import Join from './join/page';
import { WaitlistModal } from './waitlist-modal';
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

it('renders the session, remote device, examples, setup and prompt library in the walkthrough', () => {
  const html = renderToStaticMarkup(<Home />);
  for (const id of ['session','install','remote','examples','setup','prompts','clients','security','access','faq']) {
    expect(html).toContain(`id="${id}"`);
  }
  for (const label of ['Resources','Example session','Troubleshooting','Copy prompt','Windows PC','Remote MCP','Pause examples','https://regencyx.me/mcp']) {
    expect(html).toContain(label);
  }
  expect(html).not.toMatch(/testimonials|weekly downloads|GitHub stars/i);
});

it('places the invitation next to sign in and takes device owners from the hero to the dashboard', () => {
  const html = renderToStaticMarkup(<Home />);
  const header = html.split('</header>')[0]!;
  const hero = html.split('<section class="hero">')[1]!.split('</section>')[0]!;
  expect(header).toMatch(/href="\/join"[^>]*>I have an invitation<\/a><a href="\/signin"/);
  for (const id of ['session', 'examples', 'security']) {
    expect(header).toContain(`href="#${id}"`);
  }
  expect(hero).toContain('href="/dashboard">Manage devices');
  expect(hero).not.toContain('href="/join"');
  expect(hero).toContain('Join the waitlist');
});

it('shows a timed tool preview and a clearly simulated phone with playback controls', () => {
  const html = renderToStaticMarkup(<Home />);
  const demo = html.split('id="session"')[1]!.split('</section>')[0]!;
  expect(demo).toMatch(/\d+ ms/);
  expect(demo).toContain('openai.svg');
  const phone = html.split('id="remote"')[1]!.split('</section>')[0]!;
  expect(phone).toContain('Simulated mobile conversation');
  expect(phone).toContain('Pause examples');
  expect(phone).toContain('Example devices');
});

it('separates installation from linking in the five setup steps', () => {
  const setup = renderToStaticMarkup(<Home />).split('id="setup"')[1]!.split('</section>')[0]!;
  expect(setup.match(/<li\b/g)).toHaveLength(5);
  expect(setup).toContain('Install the agent');
  expect(setup).toContain('Link your Windows PC');
  expect(setup).toContain('01 / 05');
  expect(setup).toContain('google-color.svg');
});

it('R05 shows the waitlisted visitor their next step without an email field', () => {
  const modal = renderToStaticMarkup(<WaitlistModal open invitationOnly onClose={() => {}} />);
  expect(modal).not.toContain('type="email"');
  expect(modal).toContain('href="/waitlist"');
  expect(modal).toContain('href="/join"');
});

it('R05 does not pass the signed-in address between pages through browser storage', () => {
  for (const path of ['./welcome/page.tsx', './signin/page.tsx']) {
    const page = readFileSync(new URL(path, import.meta.url), 'utf8');
    expect(page).not.toMatch(/(?:sessionStorage|localStorage)\.(?:setItem|getItem)\(['"]regency\.waitlist\.email/);
  }
});

it('connects both account screens and the waitlist without losing Google sign-in', () => {
  const sign = renderToStaticMarkup(<SignIn />);
  const join = renderToStaticMarkup(<Join />);
  const modal = renderToStaticMarkup(<WaitlistModal open onClose={() => {}} />);
  expect(sign).toContain('google-color.svg');
  expect(sign).toContain('href="/join"');
  expect(join).toContain('aria-haspopup="dialog"');
  for (const screen of [sign, join, modal]) {
    expect(screen).toContain('access-card');
    expect(screen).toContain('Regency');
  }
  expect(modal).toContain('type="email"');
  expect(modal).toContain('href="/signin"');
});

it('links every branded client card to MCP setup, including Gemini CLI and Grok Build', () => {
  const html = renderToStaticMarkup(<Home />);
  const clients = html.split('id="clients"')[1]!.split('</section>')[0]!;
  for (const label of ['Gemini','Grok','gemini-color.svg','grok.svg','href="#gemini"','href="#grok"']) expect(clients).toContain(label);
  expect(clients.match(/Remote MCP/g)).toHaveLength(8);
  expect(clients).not.toContain('Not verified');
  expect(html.split('id="gemini"')[1]!.split('</details>')[0]).toContain('gemini mcp add --transport http regency https://regencyx.me/mcp');
  expect(html.split('id="grok"')[1]!.split('</details>')[0]).toContain('mcpServers');
});

it('shows the verification phase, follow-up and distinct prompt titles in completed previews', () => {
  const html = renderToStaticMarkup(<Home />);
  expect(html).toContain('Verify result');
  expect(html).toContain('Which is newer?');
  expect(html.match(/class="prompt-title"/g)).toHaveLength(3);
});

it('uses a black launch surface and browser theme for installed web apps', () => {
  const manifest = JSON.parse(readFileSync(new URL('../public/site.webmanifest', import.meta.url), 'utf8'));
  expect(manifest).toMatchObject({ background_color: '#000000', theme_color: '#000000' });
});
