import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../src/db/schema.js';
import type { FieldKey } from '../src/lib/field-crypto.js';
import { sweepFieldKeys } from '../src/lib/rotate-email-key.js';

/**
 * Re-seal every stored address under the current key.
 *
 *   EMAIL_ENCRYPTION_KEY_ID=k2 \
 *   EMAIL_ENCRYPTION_KEY=<new base64> \
 *   EMAIL_ENCRYPTION_KEYS="k1:<old base64>" \
 *   pnpm --filter @regency/server rotate-email-key
 *
 * The ring is what makes this safe to run at any pace: rows sealed under k1 still open while the
 * sweep walks them, and a run that is interrupted simply leaves the rest for the next one. When it
 * reports remaining 0, k1 can leave EMAIL_ENCRYPTION_KEYS.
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
    const result = await sweepFieldKeys(
      database,
      { current: { id: currentId, key: currentKey }, previous },
      { batchSize: 200, maxBatches: 1 },
    );
    total += result.rotated;
    console.log(`rotated ${result.rotated} of ${result.scanned} scanned; ${result.remaining} still under an older key`);
    if (result.remaining === 0 || result.rotated === 0) break;
  }
  console.log(`done: ${total} rows re-sealed under ${currentId}`);
} finally {
  await pool.end();
}
