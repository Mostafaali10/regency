import { desc, eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { accounts, invitedEmails } from '../db/schema.js';
import { decryptField, encryptField, type KeyRing } from './field-crypto.js';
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
  /** True when the stored value cannot be opened with the configured key ring. */
  unreadable: boolean;
};

export async function inviteEmail(
  database: Database,
  email: string,
  ring: KeyRing,
): Promise<'invited' | 'already'> {
  const normalised = email.trim().toLowerCase();
  const inserted = await database
    .insert(invitedEmails)
    .values({
      emailHash: hashEmail(normalised),
      emailEncrypted: encryptField(normalised, ring),
    })
    .onConflictDoNothing()
    .returning({ emailHash: invitedEmails.emailHash });
  return inserted.length === 1 ? 'invited' : 'already';
}

/**
 * Read a stored address, or say that it cannot be read.
 *
 * A listing must not die because one row was sealed with a key that has left the ring: the row is
 * reported as unreadable instead. The sweep is where a missing key has to be loud.
 */
function openStored(value: string | null, ring: KeyRing): { email: string | null; unreadable: boolean } {
  if (!value) {
    return { email: null, unreadable: false };
  }
  try {
    return { email: decryptField(value, ring), unreadable: false };
  } catch {
    return { email: null, unreadable: true };
  }
}

export async function listInvites(database: Database, ring: KeyRing): Promise<InviteRow[]> {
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
    ...openStored(row.emailEncrypted, ring),
    invitedAt: row.invitedAt.toISOString(),
    signedUp: row.accountId !== null,
  }));
}
