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
  const file = `RegencyAgent-${release.version}-win-x64.zip`;
  expect(html).toContain(`https://github.com/Mostafaali10/regency/releases/download/agent-v${release.version}/${file}`);
  expect(release.sha256).toMatch(/^[a-f0-9]{64}$/);
  for (const label of [release.sha256, 'unsigned', 'Keep', 'Windows protected your PC',
    'More info', 'Run anyway', 'Extract All', 'install.cmd', 'Link this PC', 'passkey']) {
    expect(html).toContain(label);
  }
});

it('groups the release details, checksum and ordered installation guide', () => {
  const html = renderToStaticMarkup(<Download />);
  expect(html).toContain('aria-current="page"');
  expect(html).toContain('Copy checksum');
  expect(html).toContain('Copy command');
  expect(html).toContain('href="#installation"');
  expect(html).toMatch(/<ol[^>]*>.*Verify the download.*Install the agent.*Link your PC.*<\/ol>/s);
  expect(html).toContain('href="/dashboard"');
});
