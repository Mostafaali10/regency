import { desc, eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { accounts, invitedEmails } from '../db/schema.js';
import { decryptField, encryptField } from './field-crypto.js';
import { hashEmail } from './accounts.js';

/**
 * The closed-beta allowlist, which used to be write-only.
 *
 * The hash is what a sign-up is checked against, so it has to stay. Keeping the address encrypted
 * beside it costs one column and makes the list answerable: who was invited, when, and whether
 * they have signed up yet. The address is never used for a lookup, so encryption cannot break one.
 */
export type InviteRow = {
  email: string | null;
  invitedAt: string;
  signedUp: boolean;
};

export async function inviteEmail(
  database: Database,
  email: string,
  keyBase64: string,
): Promise<'invited' | 'already'> {
  const normalised = email.trim().toLowerCase();
  const inserted = await database
    .insert(invitedEmails)
    .values({
      emailHash: hashEmail(normalised),
      emailEncrypted: encryptField(normalised, keyBase64),
    })
    .onConflictDoNothing()
    .returning({ emailHash: invitedEmails.emailHash });
  return inserted.length === 1 ? 'invited' : 'already';
}

export async function listInvites(database: Database, keyBase64: string): Promise<InviteRow[]> {
  const rows = await database
    .select({
      emailEncrypted: invitedEmails.emailEncrypted,
      invitedAt: invitedEmails.invitedAt,
      accountId: accounts.id,
    })
    .from(invitedEmails)
    .leftJoin(accounts, eq(accounts.emailHash, invitedEmails.emailHash))
    .orderBy(desc(invitedEmails.invitedAt));
  return rows.map(row => ({
    // A row invited before addresses were stored has no address to show, and guessing is worse
    // than saying so.
    email: row.emailEncrypted ? decryptField(row.emailEncrypted, keyBase64) : null,
    invitedAt: row.invitedAt.toISOString(),
    signedUp: row.accountId !== null,
  }));
}
