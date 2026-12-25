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
import { and, desc, eq } from 'drizzle-orm';
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION } from '@regency/protocol';
import { authenticator } from './authenticator.js';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { accounts, approvals, auditEvents, deviceAccounts, devices, invitedEmails, toolCalls } from '../src/db/schema.js';
import { loadConfig } from '../src/lib/config.js';
import { createJsonRpcHandler } from '../src/mcp/server.js';
import { Scope } from '../src/policy/scopes.js';
import { attachAgentChannel, type AgentChannel } from '../src/ws/channel.js';

const EMAIL = 'audit@example.test';
const TEST_TOKEN = 'audit-test-token-0123456789';
const DEVICE_ID = '99999999-8888-4777-8666-555555555555';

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
type DeviceBehaviour = 'answer' | 'fail' | 'approve' | 'deny';
let behaviour: DeviceBehaviour = 'answer';

/**
 * A device that answers the way the agent does, including the approval conversation for a
 * mutating tool: prompt first, then the decision, then the result under the approval id.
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
          { ok: true, result: { tool, wrote: true }, elapsed_ms: 1, approval_id: approvalId },
          message.id,
        );
        return;
      }

      envelope(
        'approval_result',
        { request_id: message.id, action_id: actionId, decision: 'approved', approval_id: approvalId },
        randomUUID(),
      );
      envelope(
        'response',
        { ok: true, result: { tool, wrote: true }, elapsed_ms: 1, approval_id: approvalId },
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
    { deviceId: DEVICE_ID, accountId, scopes },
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

  const inserted = await database.db
    .insert(accounts)
    .values({
      googleSub: 'google-audit-user',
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
  await database.db.insert(deviceAccounts).values({ accountId, deviceId: DEVICE_ID, scope: ['fs.write'] });

  server = createServer();
  channel = attachAgentChannel(server, { log: app.log, database: database.db });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  socket = await connectDevice((server.address() as AddressInfo).port);
});

afterAll(async () => {
  socket?.close();
  channel?.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await database.db.delete(accounts).where(eq(accounts.emailHash, emailHash(EMAIL)));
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

  it('writes the approval the person gave, and closes it when the result is relayed', async () => {
    behaviour = 'approve';
    const answer = await rpc(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'fs_write', arguments: { path: 'C:/Users/test/a.txt', content: 'hello' } },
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
            .where(and(eq(toolCalls.deviceId, DEVICE_ID), eq(toolCalls.tool, 'fs_write')))
            .orderBy(desc(toolCalls.createdAt))
            .limit(1)
        )[0],
      'the fs_write row',
    );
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

  it('records a refusal, and does not run the call', async () => {
    behaviour = 'deny';
    const answer = await rpc(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'fs_write', arguments: { path: 'C:/Users/test/b.txt', content: 'x' } },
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
