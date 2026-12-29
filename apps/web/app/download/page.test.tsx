import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import release from '../../agent-release.json';
import Download from './page';
import Dashboard from '../dashboard/page';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));

it('links the installation step to the Windows download', () => {
  expect(renderToStaticMarkup(<Dashboard />)).toContain('href="/download"');
});

it('offers the versioned release, matching checksum and unsigned installer guidance', () => {
  const html = renderToStaticMarkup(<Download />);
  const file = `RegencyAgent-${release.version}-setup.exe`;
  expect(html).toContain(`https://github.com/Mostafaali10/regency/releases/download/agent-v${release.version}/${file}`);
  expect(release.sha256).toMatch(/^[a-f0-9]{64}$/);
  for (const label of [release.sha256, 'unsigned', 'Keep', 'Windows protected your PC',
    'More info', 'Run anyway', 'Run the installer', 'Link this PC']) {
    expect(html).toContain(label);
  }
});

it('groups the release details, checksum and ordered installation guide', () => {
  const html = renderToStaticMarkup(<Download />);
  expect(html).toContain('aria-current="page"');
  expect(html).toContain('Copy checksum');
  expect(html).toContain('Copy command');
  expect(html).toContain('href="#installation"');
  const guide = html.split('id="installation"')[1]!.split('</section>')[0]!;
  const steps = guide.split('<li>').slice(1);
  expect(steps.map(step => step.match(/<h3>(.*?)<\/h3>/)?.[1])).toEqual([
    'Verify the download', 'Install the agent', 'Get a pairing code',
    'Link this PC', 'Approve the device', 'Check it any time',
  ]);
  expect(steps[1]).toContain('It stops the running agent first');
  expect(steps[2]).toMatch(/Add a device.*ABCD-2345.*works once and expires in ten minutes/s);
  expect(steps[2]).toContain('A passkey is recommended, not required.');
  expect(steps[2]).toContain('href="/dashboard">Go to your dashboard →</a>');
  expect(steps[3]).toMatch(/Link this PC.*Type the code.*Continue.*account.*Link this PC/s);
  expect(guide).not.toContain('Sign in with your invited account');
  expect(steps[4]).toMatch(/Approve this device.*passkey or by signing in again.*Connected - you@example.com/s);
  expect(steps[5]).toContain('Device manager');
  expect(html).toContain('href="/dashboard"');
});

it('keeps signing information in the SmartScreen details without a separate banner', () => {
  const html = renderToStaticMarkup(<Download />);
  expect(html).not.toContain('class="warning"');
  expect(html).toMatch(/SmartScreen blocks the installer.*unsigned.*<\/details>/s);
});
