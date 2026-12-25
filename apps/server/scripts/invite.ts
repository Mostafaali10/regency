import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../src/db/schema.js';
import type { FieldKey, KeyRing } from '../src/lib/field-crypto.js';
import { inviteEmail, listInvites } from '../src/lib/invites.js';

/**
 * The closed-beta allowlist.
 *
 *   pnpm --filter @regency/server invite someone@example.com
 *   pnpm --filter @regency/server invite --list
 *
 * The hash is what sign-up is checked against; the address beside it is encrypted with the
 * configured key ring so the list can answer who is on it. DATABASE_URL and the keys come from the
 * environment, or from the repository .env when the shell has not been sourced.
 */
function fromEnvOrFile(name: string): string | undefined {
  const fromEnv = process.env[name];
  if (fromEnv) return fromEnv;
  try {
    const text = readFileSync(new URL('../../../.env', import.meta.url), 'utf8');
    const line = text.split(/\r?\n/).find((entry) => entry.startsWith(`${name}=`));
    return line?.slice(name.length + 1).trim();
  } catch {
    return undefined;
  }
}

function ring(): KeyRing {
  const currentKey = fromEnvOrFile('EMAIL_ENCRYPTION_KEY');
  if (!currentKey) throw new Error('EMAIL_ENCRYPTION_KEY must be set');
  const previous: FieldKey[] = (fromEnvOrFile('EMAIL_ENCRYPTION_KEYS') ?? '')
    .split(',')
    .map((pair) => pair.trim())
    .filter((pair) => pair.length > 0)
    .map((pair) => {
      const at = pair.indexOf(':');
      return { id: pair.slice(0, at), key: pair.slice(at + 1) };
    });
  return { current: { id: fromEnvOrFile('EMAIL_ENCRYPTION_KEY_ID') ?? 'k1', key: currentKey }, previous };
}

const pool = new Pool({ connectionString: fromEnvOrFile('DATABASE_URL') });
const database = drizzle(pool, { schema });

try {
  const argument = (process.argv[2] ?? '').trim();

  if (argument === '--list' || argument === 'list') {
    const rows = await listInvites(database, ring());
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
    const outcome = await inviteEmail(database, email, ring());
    console.log(outcome === 'invited' ? `invited ${email}` : `${email} was already invited`);
  }
} finally {
  await pool.end();
}
