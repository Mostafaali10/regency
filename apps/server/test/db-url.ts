import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Which database the tests use.
 *
 * They never use the one in .env. That database holds real sign-ins, and the suites empty the
 * accounts and invited_emails tables between cases: running them there deleted a real account.
 * Every test run gets `<name>_test` on the same server instead.
 */
export function configuredUrl(): string {
  const fromEnv = process.env.DATABASE_URL;
  if (fromEnv) {
    return fromEnv;
  }
  const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
  let text: string;
  try {
    text = readFileSync(envPath, 'utf8');
  } catch {
    throw new Error('DATABASE_URL is not set and there is no repository .env');
  }
  const line = text.split(/\r?\n/).find((entry) => entry.startsWith('DATABASE_URL='));
  if (!line) {
    throw new Error('DATABASE_URL is not set and the repository .env has no DATABASE_URL');
  }
  return line.slice('DATABASE_URL='.length).trim();
}

export function testUrl(url: string = configuredUrl()): string {
  const parsed = new URL(url);
  const name = parsed.pathname.replace(/^\//, '');
  if (name.endsWith('_test')) {
    return parsed.toString();
  }
  parsed.pathname = `/${name}_test`;
  return parsed.toString();
}

export function testDatabaseName(): string {
  return new URL(testUrl()).pathname.replace(/^\//, '');
}
