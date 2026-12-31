import { createHash } from 'node:crypto';
import { and, eq, isNull, or } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { accounts, invitedEmails, waitlistEntries } from '../db/schema.js';
import type { Config } from './config.js';
import { encryptField } from './field-crypto.js';

/** The identity the sign-in provider vouched for. */
export type Identity = { sub: string; email: string; name: string; emailVerified: boolean };

export type AccountRow = typeof accounts.$inferSelect;

/** Recheck stored admission whenever a grant or an existing session is used. */
export const admittedAccount = and(
  eq(accounts.status, 'active'), isNull(accounts.deletedAt), eq(accounts.admission, 'admitted'),
);

export type ResolveResult =
  | { ok: true; account: AccountRow }
  | { ok: false; code: 'E_EMAIL_UNVERIFIED' | 'E_NOT_INVITED' | 'E_EMAIL_IN_USE' | 'E_ACCOUNT_INACTIVE' };

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function hashEmail(email: string): string {
  return createHash('sha256').update(normalizeEmail(email)).digest('hex');
}

/** Postgres unique_violation on a named constraint, walking the wrapped driver error. */
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    const code = (current as { code?: unknown }).code;
    const name = (current as { constraint?: unknown }).constraint;
    if (code === '23505' && name === constraint) {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** The operator override in D23, also used by the invite CLI. */
export async function isInvitedEmail(database: Database, email: string): Promise<boolean> {
  const rows = await database
    .select({ emailHash: invitedEmails.emailHash })
    .from(invitedEmails)
    .where(eq(invitedEmails.emailHash, hashEmail(email)))
    .limit(1);

  return rows.length > 0;
}

/**
 * The one place a provider identity becomes an account.
 *
 * Both sign-in paths call it: the browser flow and the agent's in-app flow. Duplicating the
 * invite check or the status rule is how one of them ends up admitting someone the other
 * refuses, so neither path owns its own copy.
 */
export async function resolveAccount(
  database: Database,
  config: Config,
  identity: Identity,
): Promise<ResolveResult> {
  if (!identity.emailVerified) {
    return { ok: false, code: 'E_EMAIL_UNVERIFIED' };
  }

  const normalizedEmail = normalizeEmail(identity.email);
  const emailHash = hashEmail(normalizedEmail);

  let rows: AccountRow[];
  try {
    // The row is found by its address hash first, not by the Google subject. Since D18 a row can
    // exist without a subject at all (better-auth created it), and an insert that conflicts on
    // the subject would then miss it and trip the email uniqueness instead - which is what turned
    // a normal second sign-in into E_EMAIL_IN_USE. One address is one account, whichever system
    // wrote the row first.
    const byEmail = await database.select().from(accounts).where(eq(accounts.emailHash, emailHash)).limit(1);
    const existing = byEmail[0];

    if (existing?.admission !== 'admitted' && !(await isInvitedEmail(database, normalizedEmail))) {
      return { ok: false, code: 'E_NOT_INVITED' };
    }

    if (existing) {
      if (existing.status !== 'active' || existing.deletedAt) {
        return { ok: false, code: 'E_ACCOUNT_INACTIVE' };
      }
      // A row written by better-auth has no subject yet, so this sign-in claims it. A row that
      // already belongs to a *different* Google subject is the case the P1 rule refuses: two
      // Google identities on one address is either a mistake or an attempt, and neither is a
      // silent merge.
      if (existing.googleSub !== null && existing.googleSub !== identity.sub) {
        return { ok: false, code: 'E_EMAIL_IN_USE' };
      }

      rows = await database
        .update(accounts)
        .set({
          // status is deliberately not here: signing in must never lift a suspension or a
          // disablement. The check below refuses instead.
          googleSub: identity.sub,
          email: encryptField(normalizedEmail, config.keyRing),
          name: identity.name,
        })
        .where(and(eq(accounts.id, existing.id), or(isNull(accounts.googleSub), eq(accounts.googleSub, identity.sub))))
        .returning();
    } else {
      rows = await database
        .insert(accounts)
        .values({
          googleSub: identity.sub,
          email: encryptField(normalizedEmail, config.keyRing),
          emailHash,
          name: identity.name,
          status: 'active',
          admission: 'admitted',
        })
        .returning();
    }
  } catch (error) {
    if (isUniqueViolation(error, 'uq_accounts_email_hash') || isUniqueViolation(error, 'uq_accounts_google_sub')) {
      return { ok: false, code: 'E_EMAIL_IN_USE' };
    }
    throw error;
  }

  const account = rows[0];
  if (!account) {
    return { ok: false, code: 'E_EMAIL_IN_USE' };
  }
  if (account.status !== 'active' || account.deletedAt) {
    return { ok: false, code: 'E_ACCOUNT_INACTIVE' };
  }
  if (account.admission === 'admitted') return { ok: true, account };
  if (!(await isInvitedEmail(database, normalizedEmail))) return { ok: false, code: 'E_NOT_INVITED' };
  const admitted = await admitAccount(database, account.id);
  return admitted ? { ok: true, account: admitted } : { ok: false, code: 'E_ACCOUNT_INACTIVE' };
}

/** Grant admission once and close any outstanding waitlist entry for the same address. */
export async function admitAccount(
  database: Database,
  accountId: string,
  options: { inviterAccountId?: string | null } = {},
): Promise<AccountRow | null> {
  const [updated] = await database.update(accounts)
    .set({ admission: 'admitted', admittedAt: new Date(), invitedByAccountId: options.inviterAccountId ?? null })
    .where(and(eq(accounts.id, accountId), eq(accounts.admission, 'waiting'),
      eq(accounts.status, 'active'), isNull(accounts.deletedAt)))
    .returning();

  // A concurrent request may already have admitted this account. Never overwrite its inviter.
  const account = updated ?? (await database.select().from(accounts)
    .where(and(eq(accounts.id, accountId), admittedAccount)))[0];
  if (!account) return null;
  await database.update(waitlistEntries)
    .set({ status: 'admitted', admittedAt: new Date(), accountId })
    .where(and(eq(waitlistEntries.emailHash, account.emailHash), eq(waitlistEntries.status, 'waiting')));
  return account;
}
