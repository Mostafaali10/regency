import { and, asc, eq, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { accounts, inviteRedemptions, invitedEmails, waitlistEntries } from '../db/schema.js';
import { accountForUser, type SessionUser } from './session-account.js';
import { hashEmail, isInvitedEmail, normalizeEmail } from './accounts.js';
import { encryptField, decryptField } from './field-crypto.js';
import type { Config } from './config.js';

/**
 * Who may use the product, decided in one place.
 *
 * Before this, the rule was a single hook in better-auth that refused to create a user whose
 * address was not on the allowlist. That is the right shape for a closed beta of ten known people
 * and the wrong shape for invites: a person who arrives without one still needs a session to read
 * their place in the line, so the refusal has to move from "may you exist" to "may you do
 * anything". This module is that move.
 *
 * The rules, in the order they are applied:
 *  1. An address on the allowlist is admitted. It is the admin override and it survives everything
 *     else, including an invite list that is exhausted (D13).
 *  2. A valid, unspent invite code admits one person and is spent.
 *  3. Anything else waits.
 */

/** Does this look like an address at all? Deliberately loose: the provider is the authority. */
export function looksLikeEmail(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length >= 3 && trimmed.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

export type SignupOutcome =
  | { state: 'admitted'; reason: 'already' | 'allowlist' | 'invite' }
  | { state: 'waitlisted'; position: number; total: number; email: string };

export type RedemptionResult =
  | { ok: true; inviterAccountId: string }
  | { ok: false; reason: 'invalid-code' | 'own-code' | 'exhausted' | 'already-redeemed' };

/**
 * Spend one of an inviter's invites.
 *
 * The whole decision runs in one transaction that locks the inviter's row: two people arriving
 * with the same code at the same moment must not both see a free fifth place. The unique index on
 * the invitee is the second lock, so the same person cannot spend two invites by landing twice.
 */
export async function redeemInvite(
  database: Database,
  input: { code: string; inviteeAccountId: string },
): Promise<RedemptionResult> {
  const code = input.code.trim().toLowerCase();

  return database.transaction(async (tx) => {
    const [inviter] = await tx
      .select({ id: accounts.id, quota: accounts.inviteQuota, code: accounts.inviteCode })
      .from(accounts)
      .where(eq(accounts.inviteCode, code))
      .limit(1)
      .for('update');

    if (!inviter) {
      return { ok: false, reason: 'invalid-code' } as const;
    }
    if (inviter.id === input.inviteeAccountId) {
      return { ok: false, reason: 'own-code' } as const;
    }

    const [used] = await tx
      .select({ count: sql<number>`count(*)` })
      .from(inviteRedemptions)
      .where(eq(inviteRedemptions.inviterAccountId, inviter.id));
    if (Number(used?.count ?? 0) >= inviter.quota) {
      return { ok: false, reason: 'exhausted' } as const;
    }

    const spent = await tx
      .insert(inviteRedemptions)
      .values({
        inviterAccountId: inviter.id,
        inviteeAccountId: input.inviteeAccountId,
        code,
      })
      .onConflictDoNothing()
      .returning({ id: inviteRedemptions.id });
    if (spent.length === 0) {
      return { ok: false, reason: 'already-redeemed' } as const;
    }

    return { ok: true, inviterAccountId: inviter.id } as const;
  });
}

/**
 * Let an account in, and close its waitlist row if it had one.
 *
 * Admission is a column on the account rather than the absence of a row, so this is the only
 * write that flips it. It never demotes: a second call for an admitted account is a no-op.
 */
export async function admitAccount(
  database: Database,
  accountId: string,
  options: { inviterAccountId?: string | null } = {},
): Promise<void> {
  const [account] = await database
    .select({ emailHash: accounts.emailHash, admission: accounts.admission })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  if (!account) {
    return;
  }

  if (account.admission !== 'admitted') {
    await database
      .update(accounts)
      .set({
        admission: 'admitted',
        admittedAt: new Date(),
        invitedByAccountId: options.inviterAccountId ?? null,
      })
      .where(and(eq(accounts.id, accountId), eq(accounts.admission, 'waiting')));
  }

  await database
    .update(waitlistEntries)
    .set({ status: 'admitted', admittedAt: new Date(), accountId })
    .where(and(eq(waitlistEntries.emailHash, account.emailHash), eq(waitlistEntries.status, 'waiting')));
}

export type WaitlistStanding = { position: number; total: number; already: boolean; status: string };

/**
 * Where an address stands in the line.
 *
 * Position counts the waiting entries at or before this one, so it moves up as people ahead are
 * admitted instead of freezing at the number they saw on day one. Ties break on the row id, which
 * is what makes two entries written in the same millisecond deterministic.
 */
export async function waitlistStanding(
  database: Database,
  emailHash: string,
): Promise<WaitlistStanding | null> {
  /**
   * Position and total are counted by the database, against the row itself.
   *
   * The first version read `requested_at` into JavaScript and compared it back. Postgres keeps
   * microseconds and a JavaScript Date keeps milliseconds, so for the row's own value
   * `requested_at <= $1` and `requested_at = $1` were both false: the person's own row never
   * counted, and every position came back 0, or one short of the truth. Nothing crosses the wire
   * now, so there is nothing to lose.
   *
   * The row-value comparison `(a, b) <= (c, d)` is Postgres' own ordering on the pair: earlier
   * `requested_at` first, and the row id breaks a tie between two entries written in the same
   * microsecond, which is what makes the order deterministic.
   */
  const [row] = await database
    .select({
      status: waitlistEntries.status,
      position: sql<number>`(
        select count(*)::int from waitlist_entries ahead
        where ahead.status = 'waiting'
          and (ahead.requested_at, ahead.id) <= (waitlist_entries.requested_at, waitlist_entries.id)
      )`,
      total: sql<number>`(select count(*)::int from waitlist_entries where status = 'waiting')`,
    })
    .from(waitlistEntries)
    .where(eq(waitlistEntries.emailHash, emailHash))
    .limit(1);

  if (!row) {
    return null;
  }
  if (row.status !== 'waiting') {
    return { position: 0, total: Number(row.total), already: true, status: row.status };
  }
  return { position: Number(row.position), total: Number(row.total), already: false, status: row.status };
}

/**
 * Put an address in the line, or find it where it already stands.
 *
 * An address reaches this two ways and both must land on the same row: the landing page's form
 * before any sign-in, and a Google sign-in that carried no invite. The unique index on the hash is
 * what makes that true, and the row keeps the time it first asked, so signing in later does not
 * send a person to the back.
 */
export async function joinWaitlist(
  database: Database,
  config: Config,
  input: { email: string; accountId?: string | null; authUserId?: string | null; source: 'landing' | 'signin' },
): Promise<WaitlistStanding> {
  const normalised = normalizeEmail(input.email);
  const emailHash = hashEmail(normalised);

  await database
    .insert(waitlistEntries)
    .values({
      emailHash,
      emailEncrypted: encryptField(normalised, config.keyRing),
      accountId: input.accountId ?? null,
      authUserId: input.authUserId ?? null,
      source: input.source,
    })
    .onConflictDoNothing();

  // A row written by the landing form has no account yet; this is where it learns one, without
  // moving the person's place.
  if (input.accountId || input.authUserId) {
    await database
      .update(waitlistEntries)
      .set({
        accountId: sql`coalesce(${waitlistEntries.accountId}, ${input.accountId ?? null}::uuid)`,
        authUserId: sql`coalesce(${waitlistEntries.authUserId}, ${input.authUserId ?? null})`,
      })
      .where(eq(waitlistEntries.emailHash, emailHash));
  }

  const standing = await waitlistStanding(database, emailHash);
  return standing ?? { position: 0, total: 0, already: false, status: 'waiting' };
}

/**
 * The landing decision, for a person who has just completed sign-in.
 *
 * The account row is created here rather than in a sign-in hook, because it is the same
 * create-on-demand path every other request already uses: a hook that fails after better-auth has
 * written its user leaves somebody who can sign in and owns nothing.
 */
export async function landSignup(
  database: Database,
  config: Config,
  input: { user: SessionUser; code?: string | null },
): Promise<SignupOutcome> {
  const account = await accountForUser(database, config, input.user, { admission: 'waiting' });

  if (account.admission === 'admitted') {
    await admitAccount(database, account.id);
    return { state: 'admitted', reason: 'already' };
  }

  if (await isInvitedEmail(database, input.user.email)) {
    await admitAccount(database, account.id);
    return { state: 'admitted', reason: 'allowlist' };
  }

  const code = input.code?.trim();
  if (code) {
    const redeemed = await redeemInvite(database, { code, inviteeAccountId: account.id });
    if (redeemed.ok) {
      await admitAccount(database, account.id, { inviterAccountId: redeemed.inviterAccountId });
      return { state: 'admitted', reason: 'invite' };
    }
  }

  const standing = await joinWaitlist(database, config, {
    email: input.user.email,
    accountId: account.id,
    authUserId: input.user.id,
    source: 'signin',
  });

  // An operator may have admitted this address by hand while the person was still signing in.
  if (standing.already && standing.status === 'admitted') {
    await admitAccount(database, account.id);
    return { state: 'admitted', reason: 'already' };
  }

  // The address travels back with the answer so the sign-in screen can put it in the field
  // instead of asking the person to type what Google already told us.
  return { state: 'waitlisted', position: standing.position, total: standing.total, email: input.user.email };
}

export type WaitlistRow = {
  id: string;
  email: string | null;
  unreadable: boolean;
  status: string;
  source: string;
  requestedAt: string;
  admittedAt: string | null;
  position: number | null;
};

/**
 * The line, in order, for the operator page.
 *
 * Waiting entries first and in order, then the ones already admitted, so the top of the table is
 * always the next decision. A row sealed with a key that has left the ring is reported as
 * unreadable rather than taking the page down.
 */
export async function listWaitlist(database: Database, config: Config): Promise<WaitlistRow[]> {
  const rows = await database
    .select({
      id: waitlistEntries.id,
      email: waitlistEntries.emailEncrypted,
      status: waitlistEntries.status,
      source: waitlistEntries.source,
      requestedAt: waitlistEntries.requestedAt,
      admittedAt: waitlistEntries.admittedAt,
    })
    .from(waitlistEntries)
    .orderBy(asc(waitlistEntries.requestedAt), asc(waitlistEntries.id));

  let position = 0;
  return rows.map((row) => {
    let email: string | null = null;
    let unreadable = false;
    try {
      email = decryptField(row.email, config.keyRing);
    } catch {
      unreadable = true;
    }
    const waiting = row.status === 'waiting';
    if (waiting) {
      position += 1;
    }
    return {
      id: row.id,
      email,
      unreadable,
      status: row.status,
      source: row.source,
      requestedAt: row.requestedAt.toISOString(),
      admittedAt: row.admittedAt?.toISOString() ?? null,
      position: waiting ? position : null,
    };
  });
}

export type AdmitResult = { ok: true; accountId: string | null } | { ok: false; reason: 'not-found' };

/**
 * Admit one person from the operator page.
 *
 * Two writes, both of which say the same thing in different places: the waitlist row is closed,
 * and the address goes on the allowlist. The allowlist is the admin override, so an operator
 * admission keeps working even if the account row is later recreated or the person signs in again
 * from a clean browser; the CLI and the page are then two ways to write the same list.
 */
export async function admitWaitlisted(
  database: Database,
  config: Config,
  input: { id: string; operatorAccountId: string },
): Promise<AdmitResult> {
  const [entry] = await database
    .select({
      id: waitlistEntries.id,
      emailHash: waitlistEntries.emailHash,
      emailEncrypted: waitlistEntries.emailEncrypted,
      accountId: waitlistEntries.accountId,
      authUserId: waitlistEntries.authUserId,
      status: waitlistEntries.status,
    })
    .from(waitlistEntries)
    .where(eq(waitlistEntries.id, input.id))
    .limit(1);

  if (!entry) {
    return { ok: false, reason: 'not-found' };
  }

  let accountId = entry.accountId;
  if (!accountId && entry.authUserId) {
    const [matched] = await database
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.authUserId, entry.authUserId))
      .limit(1);
    accountId = matched?.id ?? null;
  }

  await database
    .update(waitlistEntries)
    .set({
      status: 'admitted',
      admittedAt: new Date(),
      admittedBy: input.operatorAccountId,
      accountId,
    })
    .where(eq(waitlistEntries.id, entry.id));

  await database
    .insert(invitedEmails)
    .values({ emailHash: entry.emailHash, emailEncrypted: entry.emailEncrypted })
    .onConflictDoNothing();

  if (accountId) {
    await admitAccount(database, accountId);
  }

  return { ok: true, accountId };
}
