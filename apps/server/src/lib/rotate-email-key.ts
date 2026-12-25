import { eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { accounts, invitedEmails } from '../db/schema.js';
import { decryptField, encryptField, envelopeKeyId, type KeyRing } from './field-crypto.js';

export type SweepResult = { scanned: number; rotated: number; remaining: number; skipped: number };

/** A stored value that is actually an envelope. A plain row is reported, never guessed at. */
const isSealed = (value: string) => value.startsWith('v1:') || value.startsWith('v2:');

/**
 * Re-seals stored addresses under the current key, a batch at a time.
 *
 * Rotation is gradual on purpose. Adding a key to the ring and making it current changes what new
 * writes use while every old row still decrypts, so this sweep can run at any pace and be stopped
 * and restarted. The alternative, one transaction over every row, is a single failure away from
 * leaving addresses sealed under a key nobody kept.
 *
 * Each row is read back after it is rewritten, so a row that does not open with the new key stops
 * the sweep with the batch intact rather than being counted as done.
 */
export async function sweepFieldKeys(
  database: Database,
  ring: KeyRing,
  options: { batchSize?: number; maxBatches?: number } = {},
): Promise<SweepResult> {
  const batchSize = options.batchSize ?? 200;
  const maxBatches = options.maxBatches ?? Number.POSITIVE_INFINITY;
  let scanned = 0;
  let rotated = 0;
  let skipped = 0;
  let batches = 0;

  for (;;) {
    if (batches >= maxBatches) break;
    batches += 1;
    let touchedThisBatch = 0;

    const accountRows = await database
      .select({ id: accounts.id, email: accounts.email })
      .from(accounts)
      .limit(batchSize);
    for (const row of accountRows) {
      scanned += 1;
      if (!isSealed(row.email)) {
        skipped += 1;
        continue;
      }
      if (envelopeKeyId(row.email) === ring.current.id) continue;
      const plaintext = decryptField(row.email, ring);
      const resealed = encryptField(plaintext, ring);
      if (decryptField(resealed, ring) !== plaintext) {
        throw new Error(`account ${row.id} did not read back after re-sealing; sweep stopped`);
      }
      await database.update(accounts).set({ email: resealed }).where(eq(accounts.id, row.id));
      rotated += 1;
      touchedThisBatch += 1;
    }

    const inviteRows = await database
      .select({ emailHash: invitedEmails.emailHash, emailEncrypted: invitedEmails.emailEncrypted })
      .from(invitedEmails)
      .limit(batchSize);
    for (const row of inviteRows) {
      if (!row.emailEncrypted) continue;
      scanned += 1;
      if (!isSealed(row.emailEncrypted)) {
        skipped += 1;
        continue;
      }
      if (envelopeKeyId(row.emailEncrypted) === ring.current.id) continue;
      const plaintext = decryptField(row.emailEncrypted, ring);
      const resealed = encryptField(plaintext, ring);
      if (decryptField(resealed, ring) !== plaintext) {
        throw new Error(`invite ${row.emailHash} did not read back after re-sealing; sweep stopped`);
      }
      await database
        .update(invitedEmails)
        .set({ emailEncrypted: resealed })
        .where(eq(invitedEmails.emailHash, row.emailHash));
      rotated += 1;
      touchedThisBatch += 1;
    }

    if (touchedThisBatch === 0) break;
  }

  const stale = (value: string) => isSealed(value) && envelopeKeyId(value) !== ring.current.id;
  const remainingAccounts = await database.select({ email: accounts.email }).from(accounts);
  const remainingInvites = await database
    .select({ emailEncrypted: invitedEmails.emailEncrypted })
    .from(invitedEmails);
  const remaining =
    remainingAccounts.filter(row => stale(row.email)).length +
    remainingInvites.filter(row => row.emailEncrypted !== null && stale(row.emailEncrypted)).length;

  return { scanned, rotated, remaining, skipped };
}
