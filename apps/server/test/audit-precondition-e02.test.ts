import { describe, expect, it } from 'vitest';
import { beginToolCall } from '../src/mcp/server.js';
import type { Database } from '../src/db/client.js';

describe('E02: a call that cannot be recorded is not sent', () => {
  it('rethrows when the audit row cannot be written', async () => {
    const broken = {
      insert: () => {
        throw new Error('insert failed: duplicate key value (account_id)=(secret-param)');
      },
    } as unknown as Database;

    await expect(
      beginToolCall({
        database: broken,
        accountId: '00000000-0000-0000-0000-000000000000',
        deviceId: '00000000-0000-0000-0000-000000000000',
        tool: 'fs_write',
        ip: null,
        args: { path: 'notes.txt', content: 'x' },
        idempotencyKey: null,
      }),
    ).rejects.toThrow();
  });
});
