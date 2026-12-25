import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../src/db/schema.js';
import type { FieldKey } from '../src/lib/field-crypto.js';
import { sealStoredIps } from '../src/lib/seal-ips.js';

/**
 * Seal addresses stored before `sessions.ip` and `audit_events.ip` held envelopes.
 *
 *   pnpm --filter @regency/server seal-ips
 *
 * Uses the same key ring the server uses, so a row sealed here opens wherever the server can open
 * an account email. Safe to re-run: a sealed row is skipped, and an interrupted run leaves the rest
 * for the next one. When it reports 0 remaining, nothing is stored in the clear.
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

const currentKey = fromEnvOrFile('EMAIL_ENCRYPTION_KEY');
const currentId = fromEnvOrFile('EMAIL_ENCRYPTION_KEY_ID') ?? 'k1';
const previousRaw = fromEnvOrFile('EMAIL_ENCRYPTION_KEYS') ?? '';

if (!currentKey) {
  console.error('EMAIL_ENCRYPTION_KEY must be set (the key new writes should use)');
  process.exit(64);
}

const previous: FieldKey[] = previousRaw
  .split(',')
  .map((pair) => pair.trim())
  .filter((pair) => pair.length > 0)
  .map((pair) => {
    const at = pair.indexOf(':');
    if (at <= 0) {
      console.error('EMAIL_ENCRYPTION_KEYS must be id:base64 pairs');
      process.exit(64);
    }
    return { id: pair.slice(0, at), key: pair.slice(at + 1) };
  });

const pool = new Pool({ connectionString: fromEnvOrFile('DATABASE_URL') });
const database = drizzle(pool, { schema });

try {
  let total = 0;
  for (;;) {
    const result = await sealStoredIps(
      database,
      { current: { id: currentId, key: currentKey }, previous },
      { batchSize: 200, maxBatches: 1 },
    );
    total += result.sealed;
    console.log(
      `sealed ${result.sealed} of ${result.scanned} scanned; ${result.remaining} addresses still in the clear`,
    );
    if (result.remaining === 0 || result.sealed === 0) break;
  }
  console.log(`done: ${total} addresses sealed under ${currentId}`);
} finally {
  await pool.end();
}
