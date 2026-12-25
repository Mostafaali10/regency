import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../src/db/schema.js';
import { inviteEmail, listInvites } from '../src/lib/invites.js';

/**
 * The closed-beta allowlist.
 *
 *   pnpm --filter @regency/server invite someone@example.com
 *   pnpm --filter @regency/server invite --list
 *
 * The hash is what sign-up is checked against; the address beside it is encrypted with
 * EMAIL_ENCRYPTION_KEY so the list can answer who is on it. DATABASE_URL and the key come from the
 * environment, or from the repository .env when the shell has not been sourced.
 */
function fromEnvOrFile(name: string): string {
  const fromEnv = process.env[name];
  if (fromEnv) {
    return fromEnv;
  }
  const envPath = new URL('../../../.env', import.meta.url);
  let text: string;
  try {
    text = readFileSync(envPath, 'utf8');
  } catch {
    throw new Error(`${name} is not set and there is no repository .env`);
  }
  const line = text.split(/\r?\n/).find((entry) => entry.startsWith(`${name}=`));
  if (!line) {
    throw new Error(`${name} is not set and the repository .env has no ${name}`);
  }
  return line.slice(name.length + 1).trim();
}

export const hashEmail = (email: string) => createHash('sha256').update(email).digest('hex');

const pool = new Pool({ connectionString: fromEnvOrFile('DATABASE_URL') });
const database = drizzle(pool, { schema });

try {
  const argument = (process.argv[2] ?? '').trim();

  if (argument === '--list' || argument === 'list') {
    const rows = await listInvites(database, fromEnvOrFile('EMAIL_ENCRYPTION_KEY'));
    if (rows.length === 0) {
      console.log('the allowlist is empty');
    }
    for (const row of rows) {
      const who = row.email ?? '(invited before addresses were stored)';
      console.log(`${who}\t${row.invitedAt}\t${row.signedUp ? 'signed up' : 'not yet'}`);
    }
  } else {
    const email = argument.toLowerCase();
    if (!email || !email.includes('@')) {
      console.error('usage: pnpm --filter @regency/server invite <email> | --list');
      process.exit(64);
    }
    const outcome = await inviteEmail(database, email, fromEnvOrFile('EMAIL_ENCRYPTION_KEY'));
    console.log(outcome === 'invited' ? `invited ${email}` : `${email} was already invited`);
  }
} finally {
  await pool.end();
}
