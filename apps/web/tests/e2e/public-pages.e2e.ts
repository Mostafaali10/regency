import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import release from '../../agent-release.json';

/**
 * R30 browser journey, part one: the pages anyone can reach.
 *
 * These run in a real Chromium against the real Next.js build, with locators only, so the same
 * commit gives the same result. The signed-in journey (invite, pairing, approval, an MCP client
 * asking for a safe read, the activity list) needs a server, a database and a device, and is
 * covered by the server suites until that stack runs in CI.
 */
test('the landing page offers the way in', async ({ app, screen }) => {
  await app.open();

  await expect(screen.getByRole('heading', { name: /your ai on windows/i })).toBeVisible();
  await expect(screen.getByRole('link', { name: /download/i }).first()).toBeVisible();
});

test('the download page shows the version and checksum of the release', async ({ app, screen }) => {
  await app.open('/download');

  await expect(screen.getByText(`v${release.version}`)).toBeVisible();
  await expect(screen.getByText(release.sha256)).toBeVisible();
  await expect(screen.getByRole('link', { name: /download for windows/i })).toHaveAttribute(
    'href',
    `https://github.com/Mostafaali10/regency/releases/download/agent-v${release.version}/RegencyAgent-${release.version}-setup.exe`,
  );
});

test('the installation guide tells a person to verify the file first', async ({ app, screen }) => {
  await app.open('/download');

  await expect(screen.getByRole('heading', { name: /verify the download/i })).toBeVisible();
  await expect(screen.getByText(/Get-FileHash/).first()).toBeVisible();
});
