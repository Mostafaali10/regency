import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { accounts } from '../db/schema.js';
import type { Auth } from './auth.js';
import { admitAccount, hashEmail, isInvitedEmail, isUniqueViolation, normalizeEmail } from './accounts.js';
import type { Config } from './config.js';
import { encryptField } from './field-crypto.js';

export type AccountRow = typeof accounts.$inferSelect;

/** What better-auth says about the person making the request. */
export type SessionUser = { id: string; email: string; name?: string | null };

/**
 * The signed-in person, as this product knows them.
 *
 * better-auth owns the session and the user row (D18). Devices, pairing requests and the audit
 * trail hang off `accounts`, so the two are joined by `accounts.auth_user_id`. The row is created
 * on first use rather than in a sign-up hook: a hook that fails after the user row exists leaves
 * a person who can sign in but owns nothing, while a lookup that creates on demand heals itself
 * and can be retried safely.
 *
 * A pre-D18 account is matched by its address hash and adopted, so the accounts that already own
 * devices do not lose them when the same person signs in through better-auth.
 */
async function findOrCreateAccount(
  database: Database,
  config: Config,
  user: SessionUser,
): Promise<AccountRow> {
  const byAuthId = await database
    .select()
    .from(accounts)
    .where(eq(accounts.authUserId, user.id))
    .limit(1);

  if (byAuthId[0]) {
    return byAuthId[0];
  }

  const emailHash = hashEmail(user.email);

  const byEmail = await database.select().from(accounts).where(eq(accounts.emailHash, emailHash)).limit(1);
  const existing = byEmail[0];

  if (existing) {
    if (existing.authUserId !== null || existing.status !== 'active' || existing.deletedAt) return existing;
    // Adopt the row this person already owned before better-auth existed. The address is the
    // proof: the hash is what the invite list and the sign-in both keyed on.
    const adopted = await database
      .update(accounts)
      .set({ authUserId: user.id })
      .where(and(eq(accounts.id, existing.id), isNull(accounts.authUserId)))
      .returning();

    if (adopted[0]) return adopted[0];
    // Another first request may have just adopted the same legacy account.
    const [winner] = await database.select().from(accounts).where(eq(accounts.id, existing.id));
    return winner ?? existing;
  }

  try {
    const created = await database
      .insert(accounts)
      .values({
        authUserId: user.id,
        googleSub: null,
        email: encryptField(normalizeEmail(user.email), config.keyRing),
        emailHash,
        name: user.name?.trim() || normalizeEmail(user.email),
        status: 'active',
        // Any authenticated request may arrive before the browser reaches /welcome.
        admission: 'waiting',
      })
      .returning();

    const row = created[0];
    if (!row) {
      throw new Error('account insert returned no row');
    }

    return row;
  } catch (error) {
    // Two requests for a brand-new person can arrive together. The unique index decides; the
    // loser reads the row the winner wrote instead of failing the request.
    if (isUniqueViolation(error, 'uq_accounts_auth_user_id') || isUniqueViolation(error, 'uq_accounts_email_hash')) {
      const raced = await database.select().from(accounts).where(eq(accounts.authUserId, user.id)).limit(1);
      if (raced[0]) {
        return raced[0];
      }

      const racedByEmail = await database.select().from(accounts).where(eq(accounts.emailHash, emailHash)).limit(1);
      if (racedByEmail[0]) {
        return racedByEmail[0];
      }
    }

    throw error;
  }
}

/** D23 allows an operator invitation on first use or after the person joined the line. */
export async function resolveSessionUser(database: Database, config: Config, user: SessionUser) {
  const account = await findOrCreateAccount(database, config, user);
  if (account.status !== 'active' || account.deletedAt || account.authUserId !== user.id ||
      account.emailHash !== hashEmail(user.email)) return null;
  if (account.admission === 'waiting' && await isInvitedEmail(database, user.email)) {
    const admitted = await admitAccount(database, account.id);
    return admitted ? { account: admitted, viaAllowlist: true } : null;
  }
  return { account, viaAllowlist: false };
}

export async function accountForUser(database: Database, config: Config, user: SessionUser): Promise<AccountRow> {
  const resolved = await resolveSessionUser(database, config, user);
  if (!resolved) throw new Error('Account unavailable');
  return resolved.account;
}

/** Turn Fastify's header bag into the Headers better-auth reads. */
export function headersFrom(raw: Record<string, string | string[] | undefined>): Headers {
  const headers = new Headers();

  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        headers.append(name, entry);
      }
    } else {
      headers.set(name, String(value));
    }
  }

  return headers;
}

/**
 * The account behind a request's session, or null when nobody is signed in.
 *
 * One call site, so a route cannot invent its own idea of who is signed in.
 */
export type SessionAccount = AccountRow & {
  sessionId: string;
  signedInAt: Date;
  verifiedEmail: boolean;
  /** The picture the sign-in provider returned, as better-auth keeps it. Null when it sent none. */
  image: string | null;
};

/**
 * Who is signed in, whether or not they have been admitted.
 *
 * Only the sign-up path and the waitlist page use this: a person waiting for a place has a session
 * and a row so they can read where they stand, and nothing else. Every route that reads or changes
 * something calls accountForRequest below, which adds the admission rule.
 */
export async function signedInAccount(
  auth: Auth,
  database: Database,
  config: Config,
  rawHeaders: Record<string, string | string[] | undefined>,
): Promise<SessionAccount | null> {
  const session = await auth.api.getSession({ headers: headersFrom(rawHeaders) });

  if (!session?.user) {
    return null;
  }

  const resolved = await resolveSessionUser(database, config, session.user);
  return resolved
    ? {
        ...resolved.account,
        sessionId: session.session.id,
        signedInAt: session.session.createdAt,
        verifiedEmail: session.user.emailVerified,
        image: session.user.image ?? null,
      }
    : null;
}

/**
 * The account behind a request, or null when nobody signed in or the person is still waiting.
 *
 * Admission is checked here rather than at each route for the same reason the invite check used to
 * live in one better-auth hook: a rule copied into twelve handlers is a rule with twelve chances
 * to be forgotten. An account that is waiting answers as if it were not signed in, which is what
 * it is: it owns nothing, and the only page that speaks to it is the waitlist.
 */
export async function accountForRequest(
  auth: Auth,
  database: Database,
  config: Config,
  rawHeaders: Record<string, string | string[] | undefined>,
): Promise<SessionAccount | null> {
  const account = await signedInAccount(auth, database, config, rawHeaders);
  return account !== null && account.admission === 'admitted' ? account : null;
}
