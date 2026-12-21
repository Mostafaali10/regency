import { eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { accounts } from '../db/schema.js';
import { decryptField, encryptField } from './field-crypto.js';

export type RotationResult = { rotated: number; verified: number };

/**
 * Re-encrypts every stored account email from one key to another, in one transaction.
 *
 * This exists because EMAIL_ENCRYPTION_KEY cannot simply be swapped: `accounts.email` is
 * ciphertext under the old key, and a new key without this pass makes every stored address
 * unreadable with no way back. Lookups still work (they go through email_hash), which is exactly
 * what makes the damage quiet: sign-in keeps working while every address reads as garbage.
 *
 * The verification pass is inside the same transaction on purpose. A row that does not decrypt
 * with the new key rolls the whole thing back, and the old key is still the right one.
 */
export async function rotateEmailKey(
  database: Database,
  oldKey: string,
  newKey: string,
): Promise<RotationResult> {
  if (oldKey === newKey) {
    throw new Error('the new key is the key that is already in use');
  }

  return database.transaction(async (tx) => {
    const rows = await tx.select({ id: accounts.id, email: accounts.email }).from(accounts);

    for (const row of rows) {
      let plaintext: string;
      try {
        plaintext = decryptField(row.email, oldKey);
      } catch {
        // Better to stop with the transaction intact than to re-encrypt half a table.
        throw new Error(`account ${row.id} does not decrypt with the old key; nothing was changed`);
      }

      await tx
        .update(accounts)
        .set({ email: encryptField(plaintext, newKey) })
        .where(eq(accounts.id, row.id));
    }

    // Read every row back with the new key before this commits.
    const after = await tx.select({ id: accounts.id, email: accounts.email }).from(accounts);

    for (const row of after) {
      let plaintext: string;
      try {
        plaintext = decryptField(row.email, newKey);
      } catch {
        throw new Error(`account ${row.id} does not read back with the new key; nothing was changed`);
      }

      if (plaintext.length === 0) {
        throw new Error(`account ${row.id} read back empty; nothing was changed`);
      }
    }

    return { rotated: rows.length, verified: after.length };
  });
}
