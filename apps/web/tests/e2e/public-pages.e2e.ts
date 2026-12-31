import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import release from '../../agent-release.json';

/**
 * R30 browser journey, part one: the pages anyone can reach, in a real Chromium against the
 * real Next.js build, with locators only, so a commit gives the same result on every run.
 *
 * What these tests do not prove: that the published installer really has the checksum the page
 * shows. Reading the same manifest the page reads would only prove the page renders it, so the
 * e2e job downloads the published installer and hashes it before these run.
 */
test('the landing page leads to the download', async ({ app, screen }) => {
  await app.open();

  await expect(screen.getByRole('heading', { name: /your ai on windows/i })).toBeVisible();

  await screen.getByRole('link', { name: /download/i }).first().click();
  await expect(screen.getByRole('heading', { name: /regency for windows/i })).toBeVisible();
});

test('the download page shows the release, and the guide is one click away', async ({ app, screen }) => {
  await app.open('/download');

  await expect(screen.getByText(`v${release.version}`)).toBeVisible();
  await expect(screen.getByText(release.sha256)).toBeVisible();
  await expect(screen.getByRole('link', { name: /download for windows/i })).toHaveAttribute(
    'href',
    `https://github.com/Mostafaali10/regency/releases/download/agent-v${release.version}/RegencyAgent-${release.version}-setup.exe`,
  );

  await screen.getByRole('link', { name: /installation guide/i }).click();
  await expect(screen.getByRole('heading', { name: /verify the download/i })).toBeVisible();
});

test('the guide sends a person to the dashboard once the agent is installed', async ({ app, screen }) => {
  await app.open('/download');

  await expect(screen.getByText(/Get-FileHash/).first()).toBeVisible();
  await expect(screen.getByRole('link', { name: /dashboard/i }).first()).toBeVisible();
});
