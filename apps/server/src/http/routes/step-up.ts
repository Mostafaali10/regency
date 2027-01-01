import { createHash } from 'node:crypto';
import { and, eq, gt, isNotNull, isNull, like, notExists, or } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from '../../db/client.js';
import { accounts, deviceAccounts, devices, passkeys, stepUps } from '../../db/schema.js';
import type { SessionAccount } from '../../lib/session-account.js';

export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export const actions = z.enum(['device.add', 'device.scopes', 'device.revoke', 'audit.export', 'passkey.add', 'passkey.remove', 'account.resume', 'client.revoke', 'client.scopes']);
type Action = z.infer<typeof actions>;
export type Intent = { action: Action; resourceId?: string; deviceId?: string; scopes?: unknown; name?: unknown };

export function refuse(statusCode: number, code: string, message: string): never {
  throw Object.assign(new Error(message), { statusCode, code });
}

// D24 permits a recent sign-in proof only while the account has no passkey.
export const SIGN_IN_PROOF_PREFIX = 'sign-in:';

export function enrolledPasskey(tx: Transaction, account: SessionAccount) {
  return tx.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.accountId, account.id)).limit(1);
}

const FRESH_SIGN_IN_MS = 5 * 60_000;

export function signedInRecently(account: SessionAccount) {
  return account.signedInAt.getTime() > Date.now() - FRESH_SIGN_IN_MS;
}

export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const sessionTag = (account: SessionAccount) => digest([account.id, account.sessionId]) + '.';
export const keyName = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 80) : '';

/**
 * The values a device grant may hold (D30).
 *
 * Two tool scopes plus the broker grant. `fs.admin` is a grant and not a scope: it is required by
 * `windows_admin` on top of `devices.control`, and it is never put in a token.
 */
export const DEVICE_GRANT_VALUES = ['devices.read', 'devices.control', 'fs.admin'] as const;

export function requestedScopes(value: unknown) {
  const checked = z.array(z.enum(['devices.read', 'devices.control', 'fs.admin'])).safeParse(value);
  if (!checked.success) refuse(400, 'E_INVALID', 'Invalid device permissions.');
  const scopes = new Set<string>(checked.data);
  if (scopes.has('devices.control')) scopes.add('devices.read');
  // Canonical order, read first, so the stored array and the screen agree whatever came in.
  const order = (name: string) => DEVICE_GRANT_VALUES.findIndex(entry => entry === name);
  return [...scopes].sort((a, b) => order(a) - order(b));
}

// Pairing and credential changes take this same lock. Two concurrent removals
// must never both observe a replacement that the other transaction deletes.
export async function lockAccount(tx: Transaction, account: SessionAccount) {
  const [row] = await tx.select({ id: accounts.id }).from(accounts)
    .where(and(eq(accounts.id, account.id), eq(accounts.status, 'active'), isNull(accounts.deletedAt)))
    .for('update');
  if (!row) refuse(401, 'E_UNAUTHENTICATED', 'Sign-in required.');
}

export async function bindingFor(tx: Transaction, account: SessionAccount, intent: Intent) {
  const { action, resourceId: id } = intent;
  const bind = (resource: string, payload: unknown) =>
    sessionTag(account) + digest([action, resource, payload]);
  if (action === 'audit.export') return bind(account.id, {});
  if (action === 'account.resume') {
    const [row] = await tx.select({ since: accounts.pausedAt }).from(accounts).where(eq(accounts.id, account.id));
    if (!row?.since) refuse(428, 'E_STEP_UP_REQUIRED', 'No current pause to resume.');
    return bind(account.id, { paused: false, since: row.since });
  }
  if (action === 'passkey.add') return bind(account.id, keyName(intent.name));
  // A client id is the client's own identifier, not one of our uuids.
  if (action === 'client.scopes') {
    if (!id || !/^[A-Za-z0-9._-]{1,128}$/.test(id)) refuse(404, 'E_NOT_FOUND', 'No such connection.');
    return bind(id, { deviceId: intent.deviceId, scopes: intent.scopes });
  }
  if (action === 'client.revoke') {
    if (!id || !/^[A-Za-z0-9._-]{1,128}$/.test(id)) refuse(404, 'E_NOT_FOUND', 'No such connection.');
    return bind(id, { deviceId: intent.deviceId });
  }
  if (!id || !z.uuid().safeParse(id).success) refuse(404, 'E_NOT_FOUND', 'No such resource.');
  if (action === 'passkey.remove') {
    const keys = await tx.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.accountId, account.id));
    if (!keys.some(key => key.id === id)) refuse(404, 'E_NOT_FOUND', 'No such passkey.');
    if (keys.length < 2) refuse(409, 'E_LAST_PASSKEY', 'Add another passkey first.');
    return bind(id, {});
  }
  const [device] = await tx.select({ key: devices.publicKey, status: devices.status })
    .from(devices).where(and(eq(devices.id, id), eq(devices.accountId, account.id), isNull(devices.revokedAt)))
    .for('update');
  if (!device || (action === 'device.add' && device.status !== 'pending') ||
      (action === 'device.scopes' && device.status !== 'active')) {
    refuse(404, 'E_NOT_FOUND', 'No such device.');
  }
  if (action === 'device.scopes' || action === 'device.add') {
    const [grant] = await tx.select({ id: deviceAccounts.deviceId }).from(deviceAccounts)
      .where(and(eq(deviceAccounts.deviceId, id), eq(deviceAccounts.accountId, account.id))).for('update');
    if (!grant) refuse(404, 'E_NOT_FOUND', 'No such device.');
  }
  return bind(id, [device.key.toString('base64url'), action === 'device.scopes' ? requestedScopes(intent.scopes) : null]);
}

export async function checkProof(tx: Transaction, account: SessionAccount, request: FastifyRequest,
  action: Action, binding: string, spend: boolean) {
  const proof = request.headers['x-regency-step-up'];
  const denied = () => refuse(428, 'E_STEP_UP_REQUIRED', 'Confirm this action.');
  if (typeof proof !== 'string' || !z.uuid().safeParse(proof).success) return denied();
  // Enrollment may have happened after a sign-in proof was issued.
  const match = and(eq(stepUps.id, proof), eq(stepUps.accountId, account.id),
    eq(stepUps.action, action), eq(stepUps.binding, binding),
    or(isNotNull(stepUps.signerId),
      and(like(stepUps.challenge, SIGN_IN_PROOF_PREFIX + '%'), notExists(enrolledPasskey(tx, account)))),
    isNull(stepUps.usedForAt), gt(stepUps.consumedAt, new Date(Date.now() - 120_000)));
  const rows = spend
    ? await tx.update(stepUps).set({ usedForAt: new Date() }).where(match).returning({ id: stepUps.id })
    : await tx.select({ id: stepUps.id }).from(stepUps).where(match);
  if (rows.length !== 1) return denied();
  return proof;
}

export function authorized<T>(database: Database, account: SessionAccount, request: FastifyRequest,
  intent: Intent, change: (tx: Transaction) => Promise<T>) {
  return database.transaction(async tx => {
    await lockAccount(tx, account);
    const binding = await bindingFor(tx, account, intent);
    await checkProof(tx, account, request, intent.action, binding, true);
    return change(tx);
  });
}
