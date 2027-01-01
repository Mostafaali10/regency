import { requiresApproval } from '../policy/scopes.js';
import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { mutationReceipts, toolCalls } from '../db/schema.js';

/** What one mutating call claims: the id it names, and everything it may not be moved between. */
export type MutationClaim = {
  actionId: string;
  accountId: string;
  clientId: string | null;
  deviceId: string;
  tool: string;
  argsHash: Buffer;
};

/**
 * The answer to a claim.
 *
 * `new` is the only one that may run the tool. `repeat` is the receipt the first call earned,
 * `conflict` is the same id used for a different call, and `unknown` is an id whose first attempt
 * never reported back: it must never be run again, because the machine may already have acted.
 */
export type Reservation =
  | { kind: 'new'; toolCallId: string }
  | { kind: 'repeat'; receipt: unknown }
  | { kind: 'conflict' }
  | { kind: 'unknown' };

/** The one line a completed call leaves behind. It holds no tool output, on purpose. */
export function receiptFor(actionId: string, outcome: 'ok' | 'failed', errorCode?: string | null) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          action_id: actionId,
          outcome,
          ...(errorCode ? { error: { code: errorCode } } : {}),
        }),
      },
    ],
    isError: outcome !== 'ok',
  };
}

// Every five minutes. Materialize once so a nested loop cannot rescan the locking LIMIT.
// Ten minutes exceeds the 200-second channel deadline.
export async function sweepUnfinished(db: Database): Promise<void> {
  await db.execute(sql`
    with batch as materialized (
      select id from tool_calls where outcome = 'running'
        and created_at < now() - interval '10 minutes'
      order by created_at, id limit 500 for update skip locked
    )
    update tool_calls set outcome = 'unknown', error_code = 'E_ACTION_UNKNOWN'
    from batch where tool_calls.id = batch.id and tool_calls.outcome = 'running'`);
}

/** Receipts live for a day: long enough for a retry, short enough to forget. */
export async function pruneReceipts(db: Database): Promise<void> {
  await db
    .delete(mutationReceipts)
    .where(lt(mutationReceipts.createdAt, sql`now() - interval '24 hours'`));
}

/**
 * Claim an action id before anything is dispatched.
 *
 * The insert is the lock: two concurrent retries race on the primary key, one wins, and the other
 * reads the row the winner left. Committing before the socket write is what turns a crash on the
 * way back into an unknown outcome instead of a second execution.
 */
export async function reserveMutation(db: Database, claim: MutationClaim,
  argsShape: Record<string, string>): Promise<Reservation> {
  return db.transaction(async tx => {
    // The receipt key is non-nullable. Only that key uses the legacy empty value.
    const receiptClient = claim.clientId ?? '';
    const [won] = await tx
      .insert(mutationReceipts)
      .values({ ...claim, clientId: receiptClient })
      .onConflictDoNothing()
      .returning({ actionId: mutationReceipts.actionId });

    if (won) {
      // A call made before this table existed used the same id as an idempotency key. That row
      // says nothing about what the machine did, so the id is refused instead of run again.
      const [legacy] = await tx
        .select({ id: toolCalls.id })
        .from(toolCalls)
        .where(eq(toolCalls.idempotencyKey, claim.actionId))
        .limit(1);
      if (legacy) {
        await tx.delete(mutationReceipts).where(eq(mutationReceipts.actionId, claim.actionId));
        return { kind: 'conflict' } as const;
      }
      const [call] = await tx.insert(toolCalls).values({
        accountId: claim.accountId, deviceId: claim.deviceId, clientId: claim.clientId, tool: claim.tool,
        argsHash: claim.argsHash, argsShape, outcome: 'running',
        decision: requiresApproval(claim.tool) ? 'requested' : 'not_required',
      }).returning({ id: toolCalls.id });
      if (!call) throw new Error('Action audit unavailable');
      return { kind: 'new', toolCallId: call.id } as const;
    }

    const [row] = await tx
      .select()
      .from(mutationReceipts)
      .where(eq(mutationReceipts.actionId, claim.actionId));
    if (!row) return { kind: 'conflict' } as const;

    const same =
      row.accountId === claim.accountId &&
      row.clientId === receiptClient &&
      row.deviceId === claim.deviceId &&
      row.tool === claim.tool &&
      Buffer.from(row.argsHash).equals(claim.argsHash);
    if (!same) return { kind: 'conflict' } as const;
    if (row.receipt === null) return { kind: 'unknown' } as const;
    return { kind: 'repeat', receipt: row.receipt } as const;
  });
}

/** Record what the call ended as. The first answer wins; a later one changes nothing. */
export async function saveReceipt(db: Pick<Database, "update">, claim: MutationClaim, receipt: ReturnType<typeof receiptFor>) {
  const [saved] = await db
    .update(mutationReceipts)
    .set({ receipt })
    .where(
      and(
        eq(mutationReceipts.actionId, claim.actionId),
        eq(mutationReceipts.accountId, claim.accountId),
        eq(mutationReceipts.clientId, claim.clientId ?? ''),
        eq(mutationReceipts.deviceId, claim.deviceId),
        eq(mutationReceipts.tool, claim.tool),
        eq(mutationReceipts.argsHash, claim.argsHash),
        isNull(mutationReceipts.receipt),
      ),
    ).returning({ receipt: mutationReceipts.receipt });
  if (!saved) throw new Error('Action receipt unavailable');
  return saved.receipt;
}
