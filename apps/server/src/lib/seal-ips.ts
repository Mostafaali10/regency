import { eq, isNotNull, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { auditEvents, sessions } from '../db/schema.js';
import type { KeyRing } from './field-crypto.js';
import { isUnsealedIp, sealIp } from './ip.js';

export type SealResult = { scanned: number; sealed: number; remaining: number };

/**
 * Seal addresses that were stored before the columns held envelopes.
 *
 * Run after the migration that turns `ip` into text, and safe to run again: a row that is already
 * sealed is skipped. Paged by id and capped per call for the same reason the key sweep is, so a run
 * that is interrupted leaves the rest for the next one.
 */
export async function sealStoredIps(
  database: Database,
  ring: KeyRing,
  options: { batchSize?: number; maxBatches?: number } = {},
): Promise<SealResult> {
  const batchSize = options.batchSize ?? 200;
  let batchesLeft = options.maxBatches ?? Number.POSITIVE_INFINITY;
  let scanned = 0;
  let sealed = 0;

  let offset = 0;
  while (batchesLeft > 0) {
    const rows = await database
      .select({ id: sessions.id, ip: sessions.ip })
      .from(sessions)
      .where(isNotNull(sessions.ip))
      .orderBy(sessions.id)
      .limit(batchSize)
      .offset(offset);
    batchesLeft -= 1;
    scanned += rows.length;
    for (const row of rows) {
      if (!isUnsealedIp(row.ip)) continue;
      await database.update(sessions).set({ ip: sealIp(row.ip, ring) }).where(eq(sessions.id, row.id));
      sealed += 1;
    }
    offset += rows.length;
    if (rows.length < batchSize) break;
  }

  offset = 0;
  while (batchesLeft > 0) {
    const rows = await database
      .select({ id: auditEvents.id, ip: auditEvents.ip })
      .from(auditEvents)
      .where(isNotNull(auditEvents.ip))
      .orderBy(auditEvents.id)
      .limit(batchSize)
      .offset(offset);
    batchesLeft -= 1;
    scanned += rows.length;
    for (const row of rows) {
      if (!isUnsealedIp(row.ip)) continue;
      await database.update(auditEvents).set({ ip: sealIp(row.ip, ring) }).where(eq(auditEvents.id, row.id));
      sealed += 1;
    }
    offset += rows.length;
    if (rows.length < batchSize) break;
  }

  return { scanned, sealed, remaining: await countUnsealed(database) };
}

/**
 * How many addresses are still in the clear.
 *
 * Counted in the database rather than by reading every row back: the only two shapes an address is
 * stored in are the `v1:` and `v2:` envelopes, so anything else is a bare address.
 */
export async function countUnsealed(database: Database): Promise<number> {
  const [sessionRows, auditRows] = await Promise.all([
    database
      .select({ count: sql<number>`count(*)::int` })
      .from(sessions)
      .where(sql`${sessions.ip} is not null and ${sessions.ip} not like 'v1:%' and ${sessions.ip} not like 'v2:%'`),
    database
      .select({ count: sql<number>`count(*)::int` })
      .from(auditEvents)
      .where(sql`${auditEvents.ip} is not null and ${auditEvents.ip} not like 'v1:%' and ${auditEvents.ip} not like 'v2:%'`),
  ]);
  return (sessionRows[0]?.count ?? 0) + (auditRows[0]?.count ?? 0);
}
