import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Appendix A of the plan, one table per row. Column names match the plan; index names are
 * spelled out here because the plan lists each index's columns and predicate, not its name.
 *
 * Two rules that shape this file:
 *  - Only hashes are stored for anything that acts as a credential (session tokens, OAuth
 *    tokens, pairing codes). A stolen backup must not be enough to impersonate a session.
 *  - `email` is plain text today and must be encrypted at rest before the first real
 *    account exists (P1). `email_hash` is what lookups use, so encryption can be added
 *    without touching a single query. An earlier version of this comment claimed the column
 *    was already encrypted; it was not, and a false guarantee is worse than none.
 */

/** Postgres bytea, which drizzle has no first-class column for. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

export const accounts = pgTable(
  'accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /**
     * The Google subject, when this account came from Google. Nullable since D18: better-auth
     * creates the user row first and keeps the subject in its own `account` table, so this
     * product no longer needs a non-null copy of it to exist.
     */
    googleSub: text('google_sub'),
    /**
     * The better-auth user id this account belongs to. One identity per person: better-auth owns
     * sign-in, this schema owns devices, pairing requests and the audit trail, and this column
     * is the join between them.
     */
    authUserId: text('auth_user_id'),
    /**
     * Ciphertext (lib/field-crypto.ts, AES-256-GCM, `v1:iv:tag:data`). Never read directly and
     * never searched: lookups go through emailHash. Losing EMAIL_ENCRYPTION_KEY makes this
     * column unreadable, so the key belongs with the backups.
     */
    email: text('email').notNull(),
    /** SHA-256 of the normalised address, for lookup and uniqueness. */
    emailHash: text('email_hash').notNull(),
    name: text('name').notNull(),
    status: text('status').notNull().default('active'),
    /**
     * Set when the person stopped tool calls on this account. While it is set nothing reaches a
     * machine, whatever a token carries, and clearing it is the same switch in reverse. It lives
     * here rather than in memory so a restart cannot silently undo a stop.
     */
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    pausedReason: text('paused_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    /**
     * The tail of this account's personal join link (`/join/<code>`). Minted when the dashboard
     * first asks for it, and backfilled by migration 0014 for the accounts that existed before
     * invites did. Unique, because a code that resolved to two people would admit the wrong one.
     */
    inviteCode: text('invite_code'),
    /**
     * How many people this account may admit. A cap, never a counter: the number used is the
     * count of `invite_redemptions` rows, so editing one number cannot hand back an invite that
     * was already spent.
     */
    inviteQuota: integer('invite_quota').notNull().default(5),
    /**
     * 'admitted' or 'waiting'.
     *
     * A person who signs in without an invite gets a user row and a session, because the waitlist
     * page is behind a session and has to show them their place. What they do not get is an
     * account: every route that reads or changes something asks for 'admitted'.
     *
     * The default is 'admitted' on purpose. A row written by an operator action, a migration or a
     * test is admitted; only the public sign-up path marks a row as waiting, so it is the one
     * place that can hold somebody back.
     */
    admission: text('admission').notNull().default('admitted'),
    /** The account whose invite admitted this one. Null when the allowlist or an operator did. */
    invitedByAccountId: uuid('invited_by_account_id'),
    admittedAt: timestamp('admitted_at', { withTimezone: true }),
  },
  (table) => [
    check('ck_accounts_status', sql`${table.status} IN ('active', 'suspended')`),
    check('ck_accounts_admission', sql`${table.admission} IN ('admitted', 'waiting')`),
    // Postgres treats NULLs as distinct in a unique index, so a row with no Google subject is
    // not a conflict with another one.
    uniqueIndex('uq_accounts_google_sub').on(table.googleSub),
    uniqueIndex('uq_accounts_auth_user_id').on(table.authUserId),
    uniqueIndex('uq_accounts_email_hash').on(table.emailHash),
    uniqueIndex('uq_accounts_invite_code').on(table.inviteCode),
  ],
);

/** A global action id cannot move between tenants, devices or callers.
 * Keep the claim even if the device or the corresponding audit row is removed. */
export const mutationReceipts = pgTable('mutation_receipts', {
  actionId: text('action_id').primaryKey(),
  accountId: uuid('account_id').notNull().references(() => accounts.id, { onDelete: 'restrict' }),
  clientId: text('client_id').notNull(),
  deviceId: uuid('device_id').notNull(),
  tool: text('tool').notNull(),
  argsHash: bytea('args_hash').notNull(),
  receipt: jsonb('receipt'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [index('idx_mutation_receipts_created').on(table.createdAt)]);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** SHA-256 of the session token. The token itself is never stored. */
    tokenHash: bytea('token_hash').notNull(),
    ua: text('ua'),
    /** Sealed address (lib/ip.ts): the plan asks for it encrypted where it is stored. */
    ip: text('ip'),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_sessions_token_hash').on(table.tokenHash),
    index('idx_sessions_account_expires').on(table.accountId, table.expiresAt),
  ],
);

/** Independent of the reusable personal codes in D23. */
export const operatorInvitations = pgTable('operator_invitations', {
  id: uuid('id').primaryKey().defaultRandom(),
  codeHash: text('code_hash').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
}, table => [check('invitation_terminal_state', sql`${table.revokedAt} is null or ${table.redeemedAt} is null`)]);


export const invitedEmails = pgTable(
  'invited_emails',
  {
    emailHash: text('email_hash').primaryKey(),
    // The address in clear is never needed: this is for the operator to read the list back.
    emailEncrypted: text('email_encrypted'),
    invitedAt: timestamp('invited_at', { withTimezone: true }).notNull().defaultNow(),
  },
);

/**
 * One row per person an invite admitted.
 *
 * The row is the invite being spent, and it is the only record of who invited whom: the unique
 * index on the invitee is what makes "each invite works once" true per person, and the count of
 * rows for an inviter is what the quota is measured against. Both are enforced by the database
 * rather than by a check the caller is trusted to have made.
 */
export const inviteRedemptions = pgTable(
  'invite_redemptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    inviterAccountId: uuid('inviter_account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    inviteeAccountId: uuid('invitee_account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** The code as it was at the time: the inviter may rotate theirs later. */
    code: text('code').notNull(),
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // One redemption per admitted person, so a second sign-in cannot spend a second invite.
    uniqueIndex('uq_invite_redemptions_invitee').on(table.inviteeAccountId),
    index('idx_invite_redemptions_inviter').on(table.inviterAccountId),
  ],
);

/**
 * The line, in the order people joined it.
 *
 * An address reaches this table two ways: the landing page's own form, before any sign-in, and a
 * Google sign-in that carried no invite. Both write the same row, so somebody who asked early
 * keeps the place they asked for even if they later sign in.
 *
 * `account_id` is deliberately not a foreign key: the row outlives the account it was later
 * matched to, and losing an account must not erase the evidence that the person was in the line.
 */
export const waitlistEntries = pgTable(
  'waitlist_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** SHA-256 of the normalised address: the same key the allowlist uses, so the two can meet. */
    emailHash: text('email_hash').notNull(),
    /** The address sealed (lib/field-crypto.ts). Never read by a query, only shown to an operator. */
    emailEncrypted: text('email_encrypted').notNull(),
    /** better-auth's user id, once this address has signed in. Null for the landing-page form. */
    authUserId: text('auth_user_id'),
    accountId: uuid('account_id'),
    /** 'waiting' or 'admitted'. */
    status: text('status').notNull().default('waiting'),
    /** How the row arrived: 'landing' for the public form, 'signin' for a Google sign-in. */
    source: text('source').notNull().default('landing'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    admittedAt: timestamp('admitted_at', { withTimezone: true }),
    /** The operator account that let them in, when a person did it by hand. */
    admittedBy: uuid('admitted_by'),
  },
  (table) => [
    check('ck_waitlist_entries_status', sql`${table.status} IN ('waiting', 'admitted')`),
    uniqueIndex('uq_waitlist_entries_email').on(table.emailHash),
    index('idx_waitlist_entries_requested').on(table.requestedAt),
  ],
);

export const devices = pgTable(
  'devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Ed25519 public key. Public keys are stored as-is, never encrypted. */
    publicKey: bytea('public_key').notNull(),
    keyAlg: text('key_alg').notNull().default('ed25519'),
    status: text('status').notNull().default('pending'),
    lastSeen: timestamp('last_seen', { withTimezone: true }),
    agentVersion: text('agent_version'),
    runtimeVersion: text('runtime_version'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    check('ck_devices_status', sql`${table.status} IN ('pending', 'active', 'revoked')`),
    index('idx_devices_account_active')
      .on(table.accountId)
      .where(sql`${table.status} = 'active'`),
    index('idx_devices_last_seen').on(table.lastSeen),
  ],
);

/** Which accounts may use a device, and with what scope. Composite primary key. */
export const deviceAccounts = pgTable(
  'device_accounts',
  {
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('owner'),
    scope: text('scope').array().notNull().default(sql`ARRAY[]::text[]`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.deviceId, table.accountId] }),
    index('idx_device_accounts_account').on(table.accountId),
  ],
);

/** A pairing attempt. Holds no secret: the link is confirmed on the device itself. */
export const pairingRequests = pgTable(
  'pairing_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    publicKey: bytea('public_key').notNull(),
    status: text('status').notNull().default('pending'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  },
  (table) => [
    check('ck_pairing_requests_status', sql`${table.status} IN ('pending', 'confirmed')`),
    index('idx_pairing_requests_device_status').on(table.deviceId, table.status),
    index('idx_pairing_requests_expires').on(table.expiresAt),
  ],
);

/**
 * Every revocation, kept where a restore cannot reach it.
 *
 * A backup is a photograph of a moment, and restoring it puts back credentials that were revoked
 * after that moment: a stolen passkey, a device somebody threw out, a grant that was narrowed.
 * The dump excludes this table on purpose, so it survives the restore and is the one record that
 * still remembers what must stay dead.
 */
export const revocations = pgTable('revocations', {
  id: uuid('id').primaryKey().defaultRandom(),
  accountId: uuid('account_id').notNull(),
  subjectType: text('subject_type').notNull(),
  subjectId: text('subject_id').notNull(),
  reason: text('reason'),
  revokedAt: timestamp('revoked_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [index('idx_revocations_subject').on(table.subjectType, table.subjectId)]);

export const oauthClients = pgTable('oauth_clients', {
  clientId: text('client_id').primaryKey(),
  name: text('name').notNull(),
  redirectUris: text('redirect_uris').array().notNull(),
  grantTypes: text('grant_types').array().notNull(),
  authMethod: text('auth_method').notNull(),
  metadata: jsonb('metadata'),
});

export const oauthTokens = pgTable(
  'oauth_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id').references(() => devices.id, { onDelete: 'cascade' }),
    accessHash: bytea('access_hash').notNull(),
    refreshHash: bytea('refresh_hash'),
    familyId: uuid('family_id').notNull(),
    rotatedFrom: uuid('rotated_from'),
    scope: text('scope').array().notNull(),
    aud: text('aud').notNull(),
    accessExpiresAt: timestamp('access_expires_at', { withTimezone: true }).notNull(),
    refreshExpiresAt: timestamp('refresh_expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_oauth_tokens_access_hash').on(table.accessHash),
    index('idx_oauth_tokens_family').on(table.familyId),
    index('idx_oauth_tokens_account_client').on(table.accountId, table.clientId),
  ],
);

/** One row per tool call: metadata only. Arguments are stored as a shape, never as values. */
export const toolCalls = pgTable(
  'tool_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    // Preserve attribution after client revocation. Older rows have no client ID.
    clientId: text('client_id'),
    tool: text('tool').notNull(),
    /** Names and types only, no values: a path or a file body never lands in the database. */
    argsShape: jsonb('args_shape'),
    argsHash: bytea('args_hash'),
    decision: text('decision'),
    outcome: text('outcome'),
    durationMs: integer('duration_ms'),
    errorCode: text('error_code'),
    /** Client-supplied idempotency key; the device journal uses the same value. */
    idempotencyKey: text('idempotency_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('ck_tool_calls_decision', sql`${table.decision} IN ('requested', 'not_required', 'approved', 'denied')`),
    check('ck_tool_calls_outcome', sql`${table.outcome} IN ('running', 'ok', 'failed', 'unknown')`),
    uniqueIndex('uq_tool_calls_account_idempotency')
      .on(table.accountId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    index('idx_tool_calls_device_created').on(table.deviceId, table.createdAt),
  ],
);

/**
 * A device-local approval. The plan's appendix A calls this table `confirmations`; it is
 * renamed here to match the approval vocabulary the rest of the repo uses.
 */
export const approvals = pgTable(
  'approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    toolCallId: uuid('tool_call_id')
      .notNull()
      .references(() => toolCalls.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id').references(() => sessions.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    decision: text('decision'),
  },
  (table) => [
    check('ck_approvals_decision', sql`${table.decision} IN ('approved', 'denied', 'expired', 'auto')`),
    index('idx_approvals_expires').on(table.expiresAt).where(sql`${table.consumedAt} is null`),
  ],
);

/** Everything that happened, for the user and for an incident review. Meta is redacted. */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'cascade' }),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    subjectType: text('subject_type').notNull(),
    subjectId: uuid('subject_id'),
    /** Sealed address (lib/ip.ts), same envelope as everywhere else. */
    ip: text('ip'),
    meta: jsonb('meta'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_audit_events_account_created').on(table.accountId, table.createdAt),
    index('idx_audit_events_action_created').on(table.action, table.createdAt),
  ],
);

/**
 * A WebAuthn credential the owner enrolled. The private key never leaves the authenticator: this
 * row is the public half, and a signature checked against it is the only proof the site accepts
 * that a person was physically present.
 *
 * One row per credential rather than per account: a phone and a laptop are two, and losing one
 * must not lock the owner out of the other.
 */
export const passkeys = pgTable(
  'passkeys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** The credential id the authenticator chose, base64url. Unique across the whole site. */
    credentialId: text('credential_id').notNull(),
    /** COSE public key, base64url. Public material, so it is stored as-is. */
    publicKey: text('public_key').notNull(),
    /** The signature counter, when the authenticator keeps one. A counter that goes backwards is a clone. */
    counter: integer('counter').notNull().default(0),
    transports: text('transports').array().notNull().default(sql`ARRAY[]::text[]`),
    /** 'singleDevice' or 'multiDevice', as the authenticator reported it. */
    deviceType: text('device_type'),
    /** Whether the credential is synced by a platform (iCloud Keychain, Google Password Manager). */
    backedUp: boolean('backed_up').notNull().default(false),
    /** What the owner called it, for the list on the dashboard. */
    name: text('name'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_passkeys_credential').on(table.credentialId),
    index('idx_passkeys_account').on(table.accountId),
  ],
);

/**
 * One step-up challenge, waiting to be answered.
 *
 * The challenge lives on the server rather than in the browser so it cannot be replayed or
 * invented: the row is created for one action, expires in minutes, and is consumed by the
 * verification that answers it.
 */
export const stepUps = pgTable(
  'step_ups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** Old unbound challenges cannot satisfy the new gate. */
    binding: text('binding'),
    signerId: uuid('signer_id').references(() => passkeys.id, { onDelete: 'cascade' }),
    action: text('action').notNull(),
    /** base64url challenge handed to the authenticator. */
    challenge: text('challenge').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** When the signature answered it. Set once; the row is dead after that. */
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    /** When the action it was taken for actually spent it. One confirmation, one action. */
    usedForAt: timestamp('used_for_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_step_ups_challenge').on(table.challenge),
    index('idx_step_ups_account_action').on(table.accountId, table.action, table.createdAt),
  ],
);

