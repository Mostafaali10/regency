import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { auditEvents, operatorInvitations as invites } from '../db/schema.js';

const digest = (code: string) => createHash('sha256').update(code).digest('hex');
const active = () => and(isNull(invites.redeemedAt), isNull(invites.revokedAt), gt(invites.expiresAt, sql`now()`));

export async function issueOperatorInvite(db: Database, accountId: string) {
  // 128 bits from the operating system CSPRNG (node:crypto randomBytes); only its hash is stored.
  const code = randomBytes(16).toString('hex');
  return db.transaction(async tx => {
    const [row] = await tx.insert(invites).values({
      codeHash: digest(code), expiresAt: sql`now() + interval '24 hours'`,
    }).returning({ id: invites.id, expiresAt: invites.expiresAt });
    await tx.insert(auditEvents).values({
      accountId, actor: 'operator', action: 'invitation.issued', subjectType: 'invitation', subjectId: row!.id,
    });
    return { ...row!, code };
  });
}

export async function activeOperatorInvites(db: Database) {
  return db.select({ id: invites.id, expiresAt: invites.expiresAt }).from(invites)
    .where(active()).orderBy(invites.expiresAt);
}

// Called inside the landing or revocation transaction. Only one terminal update can win.
export async function finishOperatorInvite(db: Database, accountId: string,
  action: { revoke: string } | { redeem: string }) {
  const revoke = 'revoke' in action;
  const [row] = await db.update(invites)
    .set(revoke ? { revokedAt: sql`now()` } : { redeemedAt: sql`now()` })
    .where(and(active(), revoke ? eq(invites.id, action.revoke) : eq(invites.codeHash, digest(action.redeem))))
    .returning({ id: invites.id });
  if (!row) return false;
  await db.insert(auditEvents).values({
    accountId, actor: revoke ? 'operator' : 'user',
    action: revoke ? 'invitation.revoked' : 'invitation.redeemed', subjectType: 'invitation', subjectId: row.id,
  });
  return true;
}
