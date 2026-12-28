import { randomBytes } from 'node:crypto';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { accounts, inviteRedemptions, invitedEmails } from '../db/schema.js';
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

/**
 * The alphabet an invite code is drawn from: no 0, 1, i, l or o, because a code is read aloud and
 * typed, and the link is the primary way in only until somebody reads it out.
 *
 * Ten characters of this alphabet is about 50 bits. That is far more than a guess needs to beat:
 * redeeming a code requires completing a Google sign-in, and the sign-in start is rate limited per
 * address.
 */
const CODE_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
const CODE_LENGTH = 10;

export function newInviteCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let code = '';
  for (let index = 0; index < CODE_LENGTH; index += 1) {
    code += CODE_ALPHABET[bytes[index]! % CODE_ALPHABET.length];
  }
  return code;
}

/** What the dashboard shows: the code, and the count the header reads out. */
export type PersonalInvite = { code: string; used: number; limit: number };

/**
 * The account's personal invite, minting its code the first time it is asked for.
 *
 * Minting on read rather than in the sign-in path keeps one write out of the path that must stay
 * fast, and a code nobody looks at is a code nobody can leak. The unique index is what makes two
 * simultaneous reads safe: the loser reads the winner's code instead of failing.
 */
export async function personalInvite(database: Database, accountId: string): Promise<PersonalInvite | null> {
  const [account] = await database
    .select({ code: accounts.inviteCode, quota: accounts.inviteQuota })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  if (!account) {
    return null;
  }

  let code = account.code;
  if (!code) {
    const minted = newInviteCode();
    const claimed = await database
      .update(accounts)
      .set({ inviteCode: minted })
      .where(and(eq(accounts.id, accountId), isNull(accounts.inviteCode)))
      .returning({ code: accounts.inviteCode });
    if (claimed[0]?.code) {
      code = claimed[0].code;
    } else {
      // Another request minted one between the read and the update.
      const [again] = await database
        .select({ code: accounts.inviteCode })
        .from(accounts)
        .where(eq(accounts.id, accountId))
        .limit(1);
      code = again?.code ?? minted;
    }
  }

  return { code, used: await invitesUsed(database, accountId), limit: account.quota };
}

/** How many people this account has admitted. The count is the rows, not a column. */
export async function invitesUsed(database: Database, accountId: string): Promise<number> {
  const [row] = await database
    .select({ count: sql<number>`count(*)` })
    .from(inviteRedemptions)
    .where(eq(inviteRedemptions.inviterAccountId, accountId));
  return Number(row?.count ?? 0);
}
