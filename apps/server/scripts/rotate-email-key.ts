/**
 * Re-encrypt stored account emails with a new EMAIL_ENCRYPTION_KEY.
 *
 *   EMAIL_ENCRYPTION_KEY=<current> \
 *   EMAIL_ENCRYPTION_KEY_NEW=<new> \
 *   DATABASE_URL=... \
 *   pnpm --filter @regency/server exec tsx scripts/rotate-email-key.ts
 *
 * After it reports success, put the new key in .env and restart the server: until that happens the
 * process is still holding the old key and will decrypt nothing it reads. The old key stays valid
 * until you do, which is the safe order.
 *
 * Neither key is printed. The count is the only output.
 */
import { createDb } from '../src/db/client.js';
import { loadConfig } from '../src/lib/config.js';
import { rotateEmailKey } from '../src/lib/rotate-email-key.js';

const oldKey = process.env.EMAIL_ENCRYPTION_KEY;
const newKey = process.env.EMAIL_ENCRYPTION_KEY_NEW;

if (!oldKey || !newKey) {
  console.error('EMAIL_ENCRYPTION_KEY (current) and EMAIL_ENCRYPTION_KEY_NEW (new) must both be set');
  process.exit(64);
}

const config = loadConfig(process.env);
const database = createDb(config.DATABASE_URL);

try {
  const result = await rotateEmailKey(database.db, oldKey, newKey);
  console.log(`re-encrypted ${result.rotated} account email(s); ${result.verified} verified`);
  console.log('now put the new key in .env as EMAIL_ENCRYPTION_KEY and restart the server');
} finally {
  await database.close();
}
