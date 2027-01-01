import { and, arrayOverlaps, eq, isNull } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { deviceAccounts, devices, deviceLocks as locks, taskCheckpoints as tasks } from '../db/schema.js';

export const accountTools = new Set(['list_devices', 'checkpoint_save', 'checkpoint_list', 'checkpoint_get',
  'device_lock_status', 'acquire_device_lock', 'release_device_lock']);

const success = (result: unknown) => ({ ok: true as const, result });
const failure = (code: 'E_NOT_FOUND' | 'E_EXISTS' | 'E_BAD_ARGS') => ({ ok: false as const, error: { code } });

export async function taskState(db: Database, accountId: string, deviceId: string, name: string,
  args: Record<string, unknown>, connected: (id: string) => boolean) {
  if (name === 'list_devices') {
    const rows = await db.select({ device_id: devices.id, name: devices.name, last_seen: devices.lastSeen })
      .from(devices).innerJoin(deviceAccounts, and(eq(deviceAccounts.deviceId, devices.id),
        eq(deviceAccounts.accountId, accountId)))
      .where(and(eq(devices.accountId, accountId), eq(devices.status, 'active'), isNull(devices.revokedAt),
        arrayOverlaps(deviceAccounts.scope, ['devices.read', 'devices.control'])));
    return success({ devices: rows.map(row => ({ ...row, online: connected(row.device_id) })) });
  }
  const taskId = args.task_id as string;
  const owner = eq(tasks.accountId, accountId);
  const task = and(owner, eq(tasks.taskId, taskId));
  const device = and(eq(locks.accountId, accountId), eq(locks.deviceId, deviceId));
  switch (name) {
    case 'checkpoint_save': {
      if (args.device_id !== deviceId || !taskId.trim()) return failure('E_BAD_ARGS');
      const { status, last_confirmed_step, next_safe_step, file_path, notes } = args;
      const content = { device_id: deviceId, status, last_confirmed_step, next_safe_step, file_path, notes };
      const expected = args.expected_revision as number;
      if (expected >= 2147483647) return failure('E_EXISTS');
      const revision = expected + 1;
      const rows = expected === 0
        ? await db.insert(tasks).values({ accountId, taskId, revision, content }).onConflictDoNothing().returning()
        : await db.update(tasks).set({ revision, content }).where(and(task, eq(tasks.revision, expected))).returning();
      return rows.length ? success({ task_id: taskId, revision }) : failure('E_EXISTS');
    }
    case 'checkpoint_list':
    case 'checkpoint_get': {
      const list = name === 'checkpoint_list';
      const rows = await db.select().from(tasks).where(list ? owner : task);
      const checkpoints = rows.map(row => ({ ...row.content, task_id: row.taskId, revision: row.revision }));
      if (list) {
        if (Buffer.byteLength(JSON.stringify({ checkpoints })) > 1048576)
          return { ok: false as const, error: { code: 'E_RANGE_TOO_LARGE' as const } };
        return success({ checkpoints });
      }
      return checkpoints.length ? success(checkpoints[0]) : failure('E_NOT_FOUND');
    }
    case 'device_lock_status': {
      const [row] = await db.select().from(locks).where(device);
      return success({ locked: !!row, task_id: row?.taskId });
    }
    case 'acquire_device_lock': {
      const rows = await db.insert(locks).values({ accountId, deviceId, taskId }).onConflictDoNothing().returning();
      return rows.length ? success({ locked: true }) : failure('E_EXISTS');
    }
    case 'release_device_lock': {
      const rows = await db.delete(locks).where(and(device, eq(locks.taskId, taskId))).returning();
      return rows.length ? success({ locked: false }) : failure('E_NOT_FOUND');
    }
    default: return failure('E_BAD_ARGS');
  }
}
