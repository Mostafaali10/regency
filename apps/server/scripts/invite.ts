import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';

/**
 * Add an email address to the closed-beta allowlist.
 *
 *   pnpm --filter @regency/server invite someone@example.com
 *
 * The allowlist stores only the SHA-256 hash of the normalised address, so this command cannot
 * list who is invited: run it with the address you mean to check. DATABASE_URL comes from the
 * environment, or from the repository .env when the shell has not been sourced.
 */
function databaseUrl(): string {
  const fromEnv = process.env.DATABASE_URL;
  if (fromEnv) {
    return fromEnv;
  }
  const envPath = new URL('../../../.env', import.meta.url);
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

const email = (process.argv[2] ?? '').trim().toLowerCase();

if (!email || !email.includes('@')) {
  console.error('usage: pnpm --filter @regency/server invite <email>');
  process.exit(64);
}

const emailHash = createHash('sha256').update(email).digest('hex');
const pool = new Pool({ connectionString: databaseUrl() });

try {
  const result = await pool.query(
    'INSERT INTO invited_emails (email_hash) VALUES ($1) ON CONFLICT (email_hash) DO NOTHING',
    [emailHash],
  );
  if (result.rowCount === 1) {
    console.log(`invited ${email}`);
  } else {
    console.log(`${email} was already invited`);
  }
} finally {
  await pool.end();
}
