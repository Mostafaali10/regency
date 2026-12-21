import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { accounts, invitedEmails } from '../db/schema.js';
import type { Config } from './config.js';
import { encryptField } from './field-crypto.js';

/** The identity the sign-in provider vouched for. */
export type Identity = { sub: string; email: string; name: string; emailVerified: boolean };

export type AccountRow = typeof accounts.$inferSelect;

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

/**
 * Is this address on the invitation list (D13)?
 *
 * Exported because two systems now ask the same question: this product's own sign-in, and
 * better-auth's user creation hook. Two copies of the rule is how one path admits someone the
 * other refuses.
 */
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

  const invited = await database
    .select({ emailHash: invitedEmails.emailHash })
    .from(invitedEmails)
    .where(eq(invitedEmails.emailHash, hashEmail(identity.email)))
    .limit(1);
  if (!invited.length) {
    return { ok: false, code: 'E_NOT_INVITED' };
  }

  const normalizedEmail = normalizeEmail(identity.email);
  let rows: AccountRow[];
  try {
    rows = await database
      .insert(accounts)
      .values({
        googleSub: identity.sub,
        email: encryptField(normalizedEmail, config.EMAIL_ENCRYPTION_KEY),
        emailHash: hashEmail(normalizedEmail),
        name: identity.name,
        status: 'active',
      })
      .onConflictDoUpdate({
        target: accounts.googleSub,
        set: {
          // status is deliberately not here: signing in must never lift a suspension or a
          // disablement. The check below refuses instead.
          email: encryptField(normalizedEmail, config.EMAIL_ENCRYPTION_KEY),
          emailHash: hashEmail(normalizedEmail),
          name: identity.name,
        },
      })
      .returning();
  } catch (error) {
    if (isUniqueViolation(error, 'uq_accounts_email_hash')) {
      return { ok: false, code: 'E_EMAIL_IN_USE' };
    }
    throw error;
  }

  const account = rows[0];
  if (!account) {
    throw new Error('account upsert returned no row');
  }
  if (account.status !== 'active') {
    return { ok: false, code: 'E_ACCOUNT_INACTIVE' };
  }
  return { ok: true, account };
}
