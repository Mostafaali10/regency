/**
 * The audit trail: what a call leaves behind.
 *
 * A tool call is the moment a machine is touched on someone's behalf, so it has to be findable
 * afterwards: which account, which device, which tool, how long, whether it worked, and, when it
 * needed a person's approval, what they answered. These tests drive the real channel with a
 * stand-in device and then read the rows back.
 */
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../src/db/schema.js';
import { sweepUnfinished } from '../src/mcp/receipts.js';
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION } from '@regency/protocol';
import { authenticator } from './authenticator.js';
import { buildApp } from '../src/app.js';
import { authOauthClient, authOauthConsent, authUser } from '../src/db/auth-schema.js';
import { createDb } from '../src/db/client.js';
import { accounts, approvals, auditEvents, deviceAccounts, devices, invitedEmails, mutationReceipts, toolCalls } from '../src/db/schema.js';
import { loadConfig } from '../src/lib/config.js';
import { createJsonRpcHandler } from '../src/mcp/server.js';
import { Scope } from '../src/policy/scopes.js';
import { attachAgentChannel, type AgentChannel } from '../src/ws/channel.js';

const clientId = randomUUID();
const userId = randomUUID();
const EMAIL = 'audit@example.test';
const TEST_TOKEN = 'audit-test-token-0123456789';
// Unique to this suite: the test database is shared, and mcp-client-compatibility uses its own
// fixed device id. Sharing one row made this suite fail in full runs and pass alone.
const DEVICE_ID = '88888888-7777-4666-8555-444444444444';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'test-session-secret-000000000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  MCP_TEST_TOKEN: TEST_TOKEN,
  MCP_TEST_DEVICE_ID: DEVICE_ID,
  LOG_LEVEL: 'silent',
});

const database = createDb(config.DATABASE_URL);

let channel: AgentChannel | null = null;

const app = await buildApp(config, {
  checkDatabase: () => database.ping(),
  database: database.db,
  getChannel: () => channel,
});

function emailHash(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

const keyPair = generateKeyPairSync('ed25519');
const privateKeyPem = keyPair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const publicKeyRaw = keyPair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);

let accountId = '';
let socket: WebSocket | null = null;
let server: ReturnType<typeof createServer>;

/** What the stand-in device should do when a request arrives. */
type DeviceBehaviour = 'answer' | 'fail' | 'approve' | 'deny' | 'auto';
let behaviour: DeviceBehaviour = 'answer';

/**
 * A device that answers the way the agent does, including the approval conversation for a
 * delete: prompt first, then the decision, then the result under the approval id.
 */
function connectDevice(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/agent-ws`);
    ws.on('error', reject);
    ws.on('message', (raw) => {
      const message = JSON.parse(raw.toString()) as {
        id: string;
        type: string;
        payload: Record<string, unknown>;
      };

      const envelope = (type: string, payload: Record<string, unknown>, id: string) =>
        ws.send(
          JSON.stringify({
            v: PROTOCOL_VERSION,
            id,
            type,
            ts: new Date().toISOString(),
            nonce: randomBytes(16).toString('base64url'),
            payload,
          }),
        );

      if (message.type === 'challenge') {
        const signature = sign(
          null,
          Buffer.from(message.payload.nonce as string, 'utf8'),
          privateKeyPem,
        ).toString('base64');
        envelope('auth', { device_id: DEVICE_ID, signature }, randomUUID());
        return;
      }

      if (message.type === 'auth_ok') {
        resolve(ws);
        return;
      }

      if (message.type !== 'request') {
        return;
      }

      const tool = message.payload.tool as string;
      const actionId = message.payload.action_id as string;

      if (behaviour === 'fail') {
        envelope(
          'response',
          { ok: false, error: { code: 'E_NOT_FOUND', message: 'no such file' }, elapsed_ms: 1 },
          message.id,
        );
        return;
      }

      if (behaviour === 'answer') {
        envelope(
          'response',
          { ok: true, result: { tool, text: 'read from the device' }, elapsed_ms: 1 },
          message.id,
        );
        return;
      }

      const approvalId = randomUUID();
      envelope(
        'approval_pending',
        {
          request_id: message.id,
          action_id: actionId,
          expires_at: new Date(Date.now() + 25_000).toISOString(),
        },
        randomUUID(),
      );

      if (behaviour === 'deny') {
        envelope(
          'approval_result',
          { request_id: message.id, action_id: actionId, decision: 'denied' },
          randomUUID(),
        );
        // The result still arrives; the server must refuse to relay it.
        envelope(
          'response',
          { ok: true, result: { tool, deleted: true }, elapsed_ms: 1, approval_id: approvalId },
          message.id,
        );
        return;
      }

      envelope(
        'approval_result',
        { request_id: message.id, action_id: actionId, decision: behaviour === 'auto' ? 'auto' : 'approved', approval_id: approvalId },
        randomUUID(),
      );
      envelope(
        'response',
        { ok: true, result: { tool, deleted: true }, elapsed_ms: 1, approval_id: approvalId },
        message.id,
      );
    });
  });
}

/** The JSON-RPC handler with a caller that carries whatever scopes a case needs. */
const handler = createJsonRpcHandler({
  config,
  database: database.db,
  getChannel: () => channel,
  log: app.log,
});

async function rpc(
  body: Record<string, unknown>,
  scopes: readonly Scope[] = [Scope.Read],
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await handler(
    new Request('http://localhost:3001/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { deviceId: DEVICE_ID, accountId, clientId, scopes },
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** The approval rows are written from a fire-and-forget path, so a case waits for them. */
async function waitFor<T>(read: () => Promise<T | undefined>, label: string): Promise<T> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const found = await read();
    if (found) {
      return found;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}

beforeAll(async () => {
  await database.db
    .insert(invitedEmails)
    .values({ emailHash: emailHash(EMAIL) })
    .onConflictDoNothing();

  await database.db.insert(authUser).values({
    id: userId, email: EMAIL, name: 'Audit Test', createdAt: new Date(), updatedAt: new Date(),
  });
  await database.db.insert(authOauthClient).values({
    id: randomUUID(), clientId, redirectUris: ['https://client.example/callback'],
  });
  await database.db.insert(authOauthConsent).values({
    id: randomUUID(), clientId, userId, referenceId: DEVICE_ID, scopes: ['read', 'write', 'execute'],
    createdAt: new Date(), updatedAt: new Date(),
  });

  const inserted = await database.db
    .insert(accounts)
    .values({
      googleSub: 'google-audit-user',
      authUserId: userId,
      email: 'not-read-here',
      emailHash: emailHash(EMAIL),
      name: 'Audit Test',
      status: 'active',
    })
    .onConflictDoNothing()
    .returning({ id: accounts.id });

  accountId =
    inserted[0]?.id ??
    (
      await database.db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.emailHash, emailHash(EMAIL)))
    )[0]!.id;

  await database.db
    .insert(devices)
    .values({
      id: DEVICE_ID,
      accountId,
      name: 'Audit PC',
      publicKey: publicKeyRaw,
      keyAlg: 'ed25519',
      status: 'active',
    })
    .onConflictDoNothing();

  await authenticator().enrol(database.db, accountId);
  await database.db.insert(deviceAccounts).values({ accountId, deviceId: DEVICE_ID, scope: ['fs.write', 'fs.execute'] });

  server = createServer();
  channel = attachAgentChannel(server, { log: app.log, database: database.db });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  socket = await connectDevice((server.address() as AddressInfo).port);
});

afterAll(async () => {
  socket?.close();
  channel?.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await database.db.delete(mutationReceipts).where(eq(mutationReceipts.accountId, accountId));
  await database.db.delete(accounts).where(eq(accounts.emailHash, emailHash(EMAIL)));
  await database.db.delete(authOauthClient).where(eq(authOauthClient.clientId, clientId));
  await database.db.delete(authUser).where(eq(authUser.id, userId));
  await app.close();
  await database.close();
});

describe('the audit trail of a tool call', () => {
  it('leaves a row with the shape of the arguments, never their values', async () => {
    behaviour = 'answer';
    const answer = await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'fs_read', arguments: { path: 'C:/Users/test/secret-notes.txt' } },
    });

    expect((answer.body.result as { isError: boolean }).isError).toBe(false);

    const row = await waitFor(
      async () =>
        (
          await database.db
            .select()
            .from(toolCalls)
            .where(and(eq(toolCalls.deviceId, DEVICE_ID), eq(toolCalls.tool, 'fs_read')))
            .orderBy(desc(toolCalls.createdAt))
            .limit(1)
        )[0],
      'the fs_read row',
    );

    expect(row.accountId).toBe(accountId);
    expect(row.outcome).toBe('ok');
    expect(row.decision).toBe('not_required');
    expect(row.durationMs).toBeGreaterThanOrEqual(0);
    // The path the person's file lives at is not in the database; its type is.
    expect(row.argsShape).toMatchObject({ path: 'string' });
    expect(JSON.stringify(row)).not.toContain('secret-notes');
    expect(row.argsHash).not.toBeNull();

    const event = await waitFor(
      async () =>
        (
          await database.db
            .select()
            .from(auditEvents)
            .where(and(eq(auditEvents.subjectId, row.id), eq(auditEvents.action, 'tool.call')))
            .limit(1)
        )[0],
      'the tool.call event',
    );
    expect(event.actor).toBe('agent');
    expect((event.meta as { outcome: string }).outcome).toBe('ok');
  });

  it('records a call the device answered with an error', async () => {
    behaviour = 'fail';
    await rpc({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'fs_read', arguments: { path: 'C:/Users/test/missing.txt' } },
    });

    const row = await waitFor(
      async () =>
        (
          await database.db
            .select()
            .from(toolCalls)
            .where(and(eq(toolCalls.deviceId, DEVICE_ID), eq(toolCalls.outcome, 'failed')))
            .orderBy(desc(toolCalls.createdAt))
            .limit(1)
        )[0],
      'the failed row',
    );
    expect(row.errorCode).toBe('E_NOT_FOUND');
  });

  it.each([
    { name: 'fs_write', args: { path: 'C:/Users/test/a.txt', content: 'hello' }, scope: Scope.Write },
    { name: 'run_command', args: { program: 'example', cwd: '.' }, scope: Scope.Execute },
  ])('records consented $name without a local approval', async ({ name, args, scope }) => {
    behaviour = 'answer';
    const answer = await rpc({
      jsonrpc: '2.0', id: 30, method: 'tools/call',
      params: { name, arguments: args, action_id: randomUUID() },
    }, [scope]);
    expect(answer.body.result).toMatchObject({ isError: false });
    const [row] = await database.db.select().from(toolCalls)
      .where(and(eq(toolCalls.deviceId, DEVICE_ID), eq(toolCalls.tool, name)))
      .orderBy(desc(toolCalls.createdAt)).limit(1);
    expect(row).toMatchObject({
      accountId, clientId, deviceId: DEVICE_ID, createdAt: expect.any(Date),
      decision: 'not_required', outcome: 'ok',
    });
    expect(await database.db.select().from(approvals).where(eq(approvals.toolCallId, row!.id))).toEqual([]);
  });

  it('writes the approval the person gave, and closes it when the result is relayed', async () => {
    behaviour = 'approve';
    const answer = await rpc(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'fs_delete',
          arguments: { path: 'C:/Users/test/a.txt' },
          action_id: randomUUID(),
        },
      },
      [Scope.Write],
    );

    expect((answer.body.result as { isError: boolean }).isError).toBe(false);

    const row = await waitFor(
      async () =>
        (
          await database.db
            .select()
            .from(toolCalls)
            .where(and(eq(toolCalls.deviceId, DEVICE_ID), eq(toolCalls.tool, 'fs_delete')))
            .orderBy(desc(toolCalls.createdAt))
            .limit(1)
        )[0],
      'the fs_delete row',
    );
    expect(row).toMatchObject({ clientId, deviceId: DEVICE_ID, createdAt: expect.any(Date) });
    expect(row.decision).toBe('approved');
    expect(row.outcome).toBe('ok');

    const approval = await waitFor(
      async () => {
        const found = (
          await database.db
            .select()
            .from(approvals)
            .where(eq(approvals.toolCallId, row.id))
            .limit(1)
        )[0];
        return found?.decision === 'approved' ? found : undefined;
      },
      'the approved approval row',
    );
    expect(approval.accountId).toBe(accountId);
    // Consumed means the result it authorised was relayed, not that the person clicked.
    await waitFor(
      async () =>
        (
          await database.db
            .select()
            .from(approvals)
            .where(and(eq(approvals.id, approval.id)))
            .limit(1)
        )[0]?.consumedAt ?? undefined,
      'the approval to be consumed',
    );

    const actions = (
      await database.db
        .select({ action: auditEvents.action })
        .from(auditEvents)
        .where(eq(auditEvents.subjectType, 'approval'))
    ).map((entry) => entry.action);
    expect(actions).toContain('approval.requested');
    expect(actions).toContain('approval.approved');
  });

  it('refuses an automatic decision for a delete', async () => {
    behaviour = 'auto';
    const answer = await rpc({
      jsonrpc: '2.0', id: 31, method: 'tools/call',
      params: { name: 'fs_delete', arguments: { path: 'C:/Users/test/c.txt' }, action_id: randomUUID() },
    }, [Scope.Write]);
    expect(answer.body.result).toMatchObject({ isError: true });
    expect(JSON.stringify(answer.body.result)).toContain('E_APPROVAL_REQUIRED');
  });

  it('records a refusal, and does not run the call', async () => {
    behaviour = 'deny';
    const answer = await rpc(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'fs_delete',
          arguments: { path: 'C:/Users/test/b.txt' },
          action_id: randomUUID(),
        },
      },
      [Scope.Write],
    );

    const result = answer.body.result as { isError: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('E_APPROVAL_REQUIRED');

    const row = await waitFor(
      async () =>
        (
          await database.db
            .select()
            .from(toolCalls)
            .where(and(eq(toolCalls.deviceId, DEVICE_ID), eq(toolCalls.decision, 'denied')))
            .orderBy(desc(toolCalls.createdAt))
            .limit(1)
        )[0],
      'the denied row',
    );
    expect(row.outcome).toBe('failed');

    const denied = await waitFor(
      async () =>
        (
          await database.db
            .select()
            .from(approvals)
            .where(and(eq(approvals.toolCallId, row.id), eq(approvals.decision, 'denied')))
            .limit(1)
        )[0],
      'the denied approval row',
    );
    expect(denied.consumedAt).not.toBeNull();
  });

  it('records a tool the credential may not call, and opens no call row', async () => {
    const before = await database.db
      .select({ id: toolCalls.id })
      .from(toolCalls)
      .where(eq(toolCalls.deviceId, DEVICE_ID));

    const response = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TEST_TOKEN}` },
      payload: {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'fs_write', arguments: { path: 'C:/Users/test/c.txt', content: 'x' } },
      },
    });

    expect(response.statusCode).toBe(200);
    expect((response.json() as { error: { message: string } }).error.message).toContain('may not call');

    const refused = await waitFor(
      async () =>
        (
          await database.db
            .select()
            .from(auditEvents)
            .where(
              and(
                eq(auditEvents.action, 'tool.refused'),
                eq(auditEvents.subjectId, DEVICE_ID),
              ),
            )
            .orderBy(desc(auditEvents.createdAt))
            .limit(1)
        )[0],
      'the refusal event',
    );
    expect((refused.meta as { tool: string }).tool).toBe('fs_write');

    const after = await database.db
      .select({ id: toolCalls.id })
      .from(toolCalls)
      .where(eq(toolCalls.deviceId, DEVICE_ID));
    expect(after.length).toBe(before.length);
  });

  it('records a call made over the HTTP endpoint with the development token', async () => {
    behaviour = 'answer';
    const response = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TEST_TOKEN}` },
      payload: {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'get_system_info', arguments: {} },
      },
    });

    expect(response.statusCode).toBe(200);

    const row = await waitFor(
      async () =>
        (
          await database.db
            .select()
            .from(toolCalls)
            .where(and(eq(toolCalls.deviceId, DEVICE_ID), eq(toolCalls.tool, 'get_system_info')))
            .orderBy(desc(toolCalls.createdAt))
            .limit(1)
        )[0],
      'the get_system_info row',
    );
    expect(row.outcome).toBe('ok');
    expect(row.accountId).toBe(accountId);
  });
});

describe('D09 mutation identity', () => {
  const second = randomUUID();
  const write = { path: 'notes.txt', mode: 'append', content: 'one line' };
  // Two tests name a fixed action id on purpose: one for the shape a valid id may have, one for
  // the concurrent case. They are cleared first so a second run sees a first call, not a replay.
  const fixedKeys = ['aB_9-'.repeat(3) + 'X', 'a'.repeat(64)];
  const effects: string[] = [];

  beforeAll(async () => {
    // Every run starts from a clean slate: two of these tests name a fixed action id, and a
    // receipt left by an earlier run would answer them with a conflict instead of a first call.
    await database.db.delete(mutationReceipts).where(eq(mutationReceipts.accountId, accountId));
    for (const key of fixedKeys) {
      await database.db.delete(mutationReceipts).where(eq(mutationReceipts.actionId, key));
    }
    await database.db.delete(toolCalls).where(eq(toolCalls.accountId, accountId));
    await database.db.insert(devices).values({
      id: second, accountId, name: 'Other device', keyAlg: 'ed25519',
      publicKey: randomBytes(32), status: 'active',
    });
  });

  async function call(key: unknown, overrides: {
    name?: string; args?: object; client?: string | null; device?: string; account?: string; lose?: boolean; removeAudit?: boolean;
  } = {}) {
    const endpoint = createJsonRpcHandler({
      config, database: database.db,
      getChannel: () => ({
        isConnected: () => true,
        close: () => {},
        async request(device, message) {
          effects.push(device + '/' + message.actionId);
          if (overrides.removeAudit) {
            await database.db.delete(toolCalls).where(eq(toolCalls.id, message.toolCallId!));
          }
          if (overrides.lose) throw Object.assign(new Error('agent channel dropped'), { code: 'E_DEVICE_OFFLINE' });
          return { ok: true, result: { path: write.path, bytes_written: 8 }, elapsed_ms: 1 };
        },
      }),
    });
    return endpoint(new Request('http://localhost/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'tools/call', params: {
        name: overrides.name ?? 'fs_write', arguments: overrides.args ?? write, action_id: key,
      } }),
    }), { accountId: overrides.account ?? accountId, deviceId: overrides.device ?? DEVICE_ID,
      clientId: overrides.client === null ? undefined : overrides.client ?? 'test-client', scopes: [Scope.Write, Scope.Execute] });
  }

  async function rows() {
    return database.db.select({ id: toolCalls.id }).from(toolCalls).where(eq(toolCalls.accountId, accountId));
  }

  async function completedWrite() {
    const key = randomUUID();
    const device = randomUUID();
    await database.db.insert(devices).values({
      id: device, accountId, name: 'Receipt PC', keyAlg: 'ed25519',
      publicKey: randomBytes(32), status: 'active',
    });
    expect((await call(key, { device })).status).toBe(200);
    const receipt = async () => (await database.db.select().from(mutationReceipts)
      .where(eq(mutationReceipts.actionId, key)))[0];
    const saved = await receipt();
    expect(saved?.receipt).toBeTruthy();
    return { key, device, receipt, saved };
  }

  it('R04a-05 removing a device preserves its completed receipt', async () => {
    const { device, receipt, saved } = await completedWrite();
    expect(await database.db.delete(devices).where(eq(devices.id, device)).returning()).toHaveLength(1);
    expect(await receipt()).toEqual(saved);
  });

  it('R04a-06 deleting only the audit row preserves the completed receipt', async () => {
    const { device, receipt, saved } = await completedWrite();
    expect(await database.db.delete(toolCalls).where(eq(toolCalls.deviceId, device)).returning()).toHaveLength(1);
    expect(await receipt()).toEqual(saved);
  });

  it('R04a-07 retry without the audit row returns the receipt without dispatching again', async () => {
    const { key, device, saved } = await completedWrite();
    expect(await database.db.delete(toolCalls).where(eq(toolCalls.deviceId, device)).returning()).toHaveLength(1);
    const retry = await call(key, { device });
    expect(retry.status).toBe(200);
    expect((await retry.json()).result).toEqual(saved!.receipt);
    expect(effects.filter(v => v.endsWith(key))).toHaveLength(1);
  });

  it('R04a-08 another existing account cannot reuse the same action id', async () => {
    const { key, device } = await completedWrite();
    const other = randomUUID();
    await database.db.insert(accounts).values({ id: other, name: 'Other', email: 'fixture', emailHash: randomUUID() });
    try {
      expect((await call(key, { device, account: other })).status).toBe(409);
      expect(effects.filter(v => v.endsWith(key))).toHaveLength(1);
    } finally {
      await database.db.delete(accounts).where(eq(accounts.id, other));
    }
  });

  it('R04a-09 cleanup keeps the claim inside 24 hours and releases it after the window', async () => {
    const { pruneReceipts } = await import('../src/mcp/receipts.js');
    const { key, device, receipt } = await completedWrite();
    for (const minutes of [1439, 1441]) {
      await database.db.update(mutationReceipts).set({ createdAt: new Date(Date.now() - minutes * 60000) })
        .where(eq(mutationReceipts.actionId, key));
      await pruneReceipts(database.db);
      if (minutes < 1440) {
        expect(await receipt()).toBeDefined();
        expect((await call(key, { device })).status).toBe(200);
        expect(effects.filter(v => v.endsWith(key))).toHaveLength(1);
      }
    }
    expect(await receipt()).toBeUndefined();
  });

  it('leaves the audit client null when absent and still binds retries to the original caller', async () => {
    const key = randomUUID();
    const device = randomUUID();
    await database.db.insert(devices).values({
      id: device, accountId, name: 'Local PC', keyAlg: 'ed25519',
      publicKey: randomBytes(32), status: 'active',
    });
    expect((await call(key, { device, client: null })).status).toBe(200);
    expect((await call(key, { device, client: null })).status).toBe(200);
    expect((await call(key, { device, client: 'local-test-client' })).status).toBe(409);
    const calls = await database.db.select({ clientId: toolCalls.clientId }).from(toolCalls)
      .where(eq(toolCalls.deviceId, device));
    expect(calls).toEqual([{ clientId: null }]);
  });

  it('D09 same id and args twice runs once, answers the first with the result and the retry with a receipt', async () => {
    const key = randomUUID();
    const before = (await rows()).length;
    const first = await call(key);
    expect(first.status).toBe(200);
    const repeat = await call(key, { args: { content: write.content, mode: 'append', path: write.path, create_dirs: false } });
    expect(repeat.status).toBe(200);
    const body = await first.text();
    const again = await repeat.text();
    // The first call answers with the tool's own result, so a caller still sees a command's
    // output. Only the retry is answered from the receipt, and the receipt holds no output.
    expect(body).toContain(write.path);
    expect(again).toContain(key);
    expect(again).not.toContain(write.path);
    expect(again).not.toContain(write.content);
    expect(await rows()).toHaveLength(before + 1);
    expect(effects.filter(v => v.endsWith(key))).toEqual([DEVICE_ID + '/' + key]);
  });

  it.each([
    ['device id', { device: second }],
    ['args', { args: { ...write, content: 'different' } }],
    ['client', { client: 'another-client' }],
    ['account', { account: randomUUID() }],
    ['tool', { name: 'fs_delete', args: { path: write.path } }],
  ] as const)('D09 same id, different %s returns 409 and still one row', async (_, change) => {
    const key = randomUUID();
    const before = (await rows()).length;
    expect((await call(key)).status).toBe(200);
    expect((await call(key, change)).status).toBe(409);
    expect(await rows()).toHaveLength(before + 1);
    expect(effects.filter(v => v.endsWith(key))).toHaveLength(1);
  });

  it('D09 missing, oversized or non-ASCII id returns 400 with no row', async () => {
    const initial = effects.length;
    const before = await rows();
    for (const key of [undefined, '', 'a'.repeat(15), 'a'.repeat(65), 'à'.repeat(16), 'a'.repeat(16) + '\n', 'a.b'.repeat(6), 100]) {
      expect((await call(key)).status).toBe(400);
    }
    expect((await call(undefined, { name: 'run_command', args: { program: 'example', cwd: '.' } })).status).toBe(400);
    expect((await call(undefined, { name: 'fs_delete', args: { path: 'notes.txt' } })).status).toBe(400);
    expect(await rows()).toHaveLength(before.length);
    expect(effects).toHaveLength(initial);
  });

  it('D09 throw after commit then retry still creates one row', async () => {
    const key = fixedKeys[0]!;
    const before = (await rows()).length;
    const lost = async () => {
      const response = await call(key);
      expect(response.status).toBe(200);
      throw new Error('response dropped after commit');
    };
    await expect(lost()).rejects.toThrow('response dropped after commit');
    expect((await call(key)).status).toBe(200);
    expect(await rows()).toHaveLength(before + 1);
    expect(effects.filter(v => v.endsWith(key))).toHaveLength(1);
  });

  it('D09 concurrent retries dispatch at most once', async () => {
    const key = fixedKeys[1]!;
    const before = (await rows()).length;
    await Promise.all([call(key), call(key)]);
    expect(await rows()).toHaveLength(before + 1);
    expect(effects.filter(v => v.endsWith(key))).toHaveLength(1);
  });

  it('only overdue running calls become unknown in the receipt sweep', async () => {
    const call = { accountId, deviceId: DEVICE_ID, tool: 'fs_read', outcome: 'running' };
    const old = new Date(Date.now() - 3600000);
    const rows = await database.db.insert(toolCalls).values([
      { ...call, createdAt: old }, call, { ...call, createdAt: old, outcome: 'ok' },
    ]).returning();
    await sweepUnfinished(database.db);
    const outcomes = await Promise.all(rows.map(async row =>
      (await database.db.select().from(toolCalls).where(eq(toolCalls.id, row.id)))[0]!.outcome));
    expect(outcomes).toEqual(['unknown', 'running', 'ok']);
  });

  // Pin PostgreSQL's now() and hold row locks on a separate connection across statements.
  async function inSweepTransaction(check: (db: typeof database.db) => Promise<void>) {
    const pool = new Pool({ connectionString: config.DATABASE_URL, max: 1, lock_timeout: 1500 });
    const db = drizzle(pool, { schema });
    try {
      await db.execute(sql`BEGIN`);
      await check(db);
    } finally {
      await pool.end();
    }
  }

  const overdue = sql`now() - interval '11 minutes'`;

  it('R04c-07 only calls strictly older than ten minutes get E_ACTION_UNKNOWN', async () => {
    await inSweepTransaction(async db => {
      const created = await db.insert(toolCalls).values([599, 600, 601].map(seconds => ({
        accountId, deviceId: DEVICE_ID, tool: 'fs_read', outcome: 'running',
        createdAt: sql`now() - ${seconds} * interval '1 second'`,
      }))).returning();
      await sweepUnfinished(db);
      for (const [index, row] of created.entries()) {
        const [after] = await db.select().from(toolCalls).where(eq(toolCalls.id, row.id));
        expect(after).toEqual(index === 2 ? { ...row, outcome: 'unknown', errorCode: 'E_ACTION_UNKNOWN' } : row);
      }
      await db.execute(sql`ROLLBACK`);
    });
  });

  it('R04c-08 old terminal calls retain every field', async () => {
    await inSweepTransaction(async db => {
      const completed = await db.insert(toolCalls).values(['ok', 'failed', 'unknown'].map(outcome => ({
        accountId, deviceId: DEVICE_ID, tool: 'fs_read', outcome, createdAt: overdue,
        errorCode: outcome === 'ok' ? null : 'original-code',
      }))).returning();
      await sweepUnfinished(db);
      for (const row of completed) {
        expect(await db.select().from(toolCalls).where(eq(toolCalls.id, row.id))).toEqual([row]);
      }
      await db.execute(sql`ROLLBACK`);
    });
  });

  async function batch(size: number, db = database.db) {
    const tool = 'batch-' + randomUUID();
    // The sweep is global. Put this batch ahead of any stale fixtures without deleting them.
    await db.execute(sql`
      WITH oldest AS (
        SELECT least(now(), min(created_at)) - interval '1 hour' AS start_at
        FROM tool_calls WHERE outcome = 'running'
      )
      INSERT INTO tool_calls (account_id, device_id, tool, outcome, created_at)
      SELECT ${accountId}, ${DEVICE_ID}, ${tool}, 'running', start_at + n * interval '1 ms'
      FROM oldest, generate_series(1, ${size}::int) AS n`);
    return () => db.select({ id: toolCalls.id, outcome: toolCalls.outcome })
      .from(toolCalls).where(eq(toolCalls.tool, tool)).orderBy(toolCalls.createdAt);
  }

  it('R04c-09 processes only the oldest 500 of 501 per tick', async () => {
    const read = await batch(501);
    await sweepUnfinished(database.db);
    expect((await read()).map(row => row.outcome)).toEqual([...Array(500).fill('unknown'), 'running']);
    await sweepUnfinished(database.db);
    expect((await read()).map(row => row.outcome)).toEqual(Array(501).fill('unknown'));

    // A nested-loop semi join can rescan a locking LIMIT for each updated row.
    // Reproduce stale statistics without changing the shared table or other sessions.
    await inSweepTransaction(async db => {
      await db.execute(sql`CREATE TEMP TABLE tool_calls (LIKE public.tool_calls INCLUDING ALL) ON COMMIT DROP`);
      await db.execute(sql`ANALYZE tool_calls`);
      await db.execute(sql`SET LOCAL enable_hashjoin = off`);
      await db.execute(sql`SET LOCAL enable_mergejoin = off`);
      const reread = await batch(501, db);
      await sweepUnfinished(db);
      expect((await reread()).map(row => row.outcome)).toEqual([...Array(500).fill('unknown'), 'running']);
      await db.execute(sql`ROLLBACK`);
    });
  });

  it('R04c-10 skips a locked oldest row and still processes 500 of the other 501', async () => {
    const read = await batch(502);
    const first = (await read())[0]!;
    await database.db.transaction(async tx => {
      await tx.execute(sql`SELECT 1 FROM tool_calls WHERE id = ${first.id} FOR UPDATE`);
      await inSweepTransaction(async db => {
        await sweepUnfinished(db);
        await db.execute(sql`COMMIT`);
      });
      expect((await read()).map(row => row.outcome)).toEqual(['running', ...Array(500).fill('unknown'), 'running']);
    });
    await sweepUnfinished(database.db);
    expect((await read()).map(row => row.outcome)).toEqual(Array(502).fill('unknown'));
  });

  it('R04c-11 sweeping a lost write preserves the claim and cannot redispatch on retry', async () => {
    const key = randomUUID();
    const { device, receipt, saved } = await completedWrite();
    expect((await call(key, { device, lose: true })).status).toBe(409);
    const pending = () => database.db.select().from(mutationReceipts).where(eq(mutationReceipts.actionId, key));
    const before = await pending();
    expect(before[0]?.receipt).toBeNull();
    // Recreate a crash after dispatch but before the final audit update.
    const [lost] = await database.db.update(toolCalls).set({ outcome: 'running', createdAt: overdue, errorCode: null })
      .where(and(eq(toolCalls.deviceId, device), eq(toolCalls.outcome, 'unknown'))).returning();
    expect(lost).toBeDefined();
    await sweepUnfinished(database.db);
    expect(await database.db.select().from(toolCalls).where(eq(toolCalls.id, lost!.id)))
      .toEqual([{ ...lost, outcome: 'unknown', errorCode: 'E_ACTION_UNKNOWN' }]);
    const retry = await call(key, { device });
    expect(retry.status).toBe(409);
    expect(await retry.text()).toContain('E_ACTION_UNKNOWN');
    expect(effects.filter(v => v.endsWith(key))).toHaveLength(1);
    expect(await pending()).toEqual(before);
    expect(await receipt()).toEqual(saved);
  });

  it('R04c-12 concurrent sweep and restart do not rewrite a finished row', async () => {
    const read = await batch(1);
    const id = (await read())[0]!.id;
    const version = async (db: typeof database.db) => (await db.execute(sql`
      SELECT xmin::text, ctid::text, outcome, error_code FROM tool_calls WHERE id = ${id}`)).rows;
    await inSweepTransaction(async db => {
      await sweepUnfinished(db);
      const first = await version(db);
      expect(first[0]).toMatchObject({ outcome: 'unknown', error_code: 'E_ACTION_UNKNOWN' });
      await inSweepTransaction(async concurrent => {
        await sweepUnfinished(concurrent);
        await concurrent.execute(sql`COMMIT`);
      });
      await db.execute(sql`COMMIT`);
      const restarted = createDb(config.DATABASE_URL);
      try {
        await sweepUnfinished(restarted.db);
        expect(await version(restarted.db)).toEqual(first);
      } finally {
        await restarted.close();
      }
    });
  });

  it('D09 cleanup removes only receipts older than 24 hours', async () => {
    const { pruneReceipts } = await import('../src/mcp/receipts.js');
    const key = randomUUID();
    const fresh = randomUUID();
    await call(key);
    await call(fresh);
    await database.db.update(mutationReceipts).set({ createdAt: new Date(Date.now() - 25 * 3600000) })
      .where(eq(mutationReceipts.actionId, key));
    await pruneReceipts(database.db);
    const saved = await database.db.select().from(mutationReceipts);
    expect(saved.some(row => row.actionId === key)).toBe(false);
    expect(saved.some(row => row.actionId === fresh)).toBe(true);
    expect(JSON.stringify(saved)).not.toContain(write.path);
    expect(JSON.stringify(saved)).not.toContain(write.content);
  });

  it('D09 never publishes success if the audit completion cannot commit', async () => {
    const key = randomUUID();
    expect((await call(key, { removeAudit: true })).status).toBe(409);
    expect((await call(key)).status).toBe(409);
    expect(effects.filter(v => v.endsWith(key))).toHaveLength(1);
  });

  it('D09 an unknown device outcome never triggers another mutation', async () => {
    const key = randomUUID();
    const lost = await call(key, { lose: true });
    expect(lost.status).toBe(409);
    expect(await lost.text()).toContain('E_ACTION_UNKNOWN');
    const retry = await call(key);
    expect(retry.status).toBe(409);
    expect(await retry.text()).toContain('E_ACTION_UNKNOWN');
    expect(effects.filter(v => v.endsWith(key))).toHaveLength(1);
  });
});
