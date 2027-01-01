import { ErrorCode, errorBody } from '@regency/protocol';
import { accountTools, taskState } from './task-state.js';
import { sealIp } from '../lib/ip.js';
import { createHash, randomUUID } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { requireMcpAuth } from '@better-auth/mcp';
import { ALL_TOOLS, V1_TOOLS, getTool, toMcpTool, validateArguments } from '@regency/mcp-tools';
import { receiptFor, reserveMutation, saveReceipt, type MutationClaim } from './receipts.js';
import { activeGrant, brokerGranted, scopesFromGrant } from '../policy/device-grant.js';
export { scopesFromGrant } from '../policy/device-grant.js';
import type { Database } from '../db/client.js';
import { accounts, auditEvents, devices, toolCalls } from '../db/schema.js';
import type { createAuth } from '../lib/auth.js';
import type { Config } from '../lib/config.js';
import { createRateLimiter } from '../lib/rate-limit.js';
import { Scope, can } from '../policy/scopes.js';
import type { AgentChannel } from '../ws/channel.js';

/** The auth instance buildApp created: the same one every other route reads. */
type Auth = ReturnType<typeof createAuth>;

/**
 * The MCP endpoint AI clients connect to.
 *
 * This speaks JSON-RPC 2.0 over POST, which is what the streamable HTTP transport uses for
 * requests; there is no SSE stream yet, so a client that opens one gets a plain error rather than
 * a hang.
 *
 * The handler is a `Request -> Response` function rather than a Fastify handler on purpose: that
 * is the shape @better-auth/mcp's `requireMcpAuth` wraps, and the OAuth work (D18) needs the
 * request to pass through it before a single line of JSON-RPC runs. Fastify reaches it through
 * `registerMcpRoute` at the bottom of this file.
 *
 * Two credentials reach it. A real caller arrives with an OAuth access token, and `requireMcpAuth`
 * verifies that token before a line of JSON-RPC runs: signature against the auth server's JWKS,
 * issuer, expiry, and an audience that has to name this endpoint. The development test token is
 * still accepted, for the agent and the test suite, and only outside production.
 */

export interface McpOptions {
  config: Config;
  database: Database;
  /** The agent channel, once index.ts has attached it. Null before that. */
  getChannel: () => AgentChannel | null;
  /** Where an audit write that failed is reported. Absent in tests that do not care. */
  log?: FastifyBaseLogger;
}

type JsonRpcId = string | number | null;

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
};

const SUPPORTED_PROTOCOL_VERSION = '2025-06-18';

/**
 * What the test token is allowed to do. A real token carries its own scopes (D18); this one is
 * read-only on purpose, so the only tools it can reach are the ones that change nothing.
 */
const TOKEN_SCOPES = [Scope.Read] as const;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function rpcError(id: JsonRpcId, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/**
 * The idempotency key a client attached to this call, if it attached one.
 *
 * MCP carries per-call metadata in params._meta; a client that wants a retry to be safe puts a
 * stable key there. Nothing is invented when it is absent: a made-up key would defeat the device
 * journal rather than help it.
 */
function idempotencyKey(params: Record<string, unknown>): string | null {
  const meta = params._meta as { idempotencyKey?: unknown } | undefined;
  const key = meta?.idempotencyKey;
  return typeof key === 'string' && key.trim().length > 0 ? key : null;
}

/** D09: the id a mutating call names, and the only shape one may have. */
const ACTION_ID = /^[A-Za-z0-9_-]{16,64}$/;

function actionIdOf(params: Record<string, unknown>): string | null {
  const value = params.action_id;
  return typeof value === 'string' && ACTION_ID.test(value) ? value : null;
}

function rpcResult(id: JsonRpcId, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, result };
}

/** The token inside an Authorization header value, or null. */
function parseBearer(header: string | null | undefined): string | null {
  if (!header || !header.toLowerCase().startsWith('bearer ')) {
    return null;
  }
  return header.slice('bearer '.length).trim() || null;
}

/** The bearer token a web request carried, or null. */
function bearerToken(request: Request): string | null {
  return parseBearer(request.headers.get('authorization'));
}

/**
 * The JSON-RPC handler itself, as a web handler.
 *
 * Everything it needs about the caller arrives as arguments, so the day the credential changes
 * from a shared test token to an OAuth access token, this function does not change: only what
 * fills `caller` does.
 */
/** Who is calling, and what that caller may do. Filled by the credential, never by the body. */
export interface McpCaller {
  clientId?: string;
  /** The device this caller's tools run on. */
  deviceId: string;
  /** The account that device belongs to: what every audit row is keyed by. */
  accountId: string;
  /** Tool scopes the credential carries. */
  scopes: readonly Scope[];
  /**
   * Whether this machine's grant carries `fs.admin`, the broker grant (D30). Read from the
   * device grant, never from the token: `windows_admin` needs it on top of `devices.control`.
   */
  brokerGranted?: boolean;
}

export type McpRequestHandler = (request: Request, caller: McpCaller) => Promise<Response>;

/** A stable JSON form, so the same arguments always produce the same digest. */
function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalJson);
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return Object.fromEntries(entries.map(([key, entry]) => [key, canonicalJson(entry)]));
  }
  return value;
}

/**
 * The names and types of a call's arguments, never their values.
 *
 * A path or a file body must not land in the database: the trail records that a call happened,
 * what it was and whether it was allowed, not what it touched.
 */
function argsShapeOf(args: Record<string, unknown>): Record<string, string> {
  const shape: Record<string, string> = {};
  for (const [key, value] of Object.entries(args)) {
    shape[key] = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  }
  return shape;
}

function argsDigestOf(args: Record<string, unknown>): Buffer {
  return createHash('sha256').update(JSON.stringify(canonicalJson(args))).digest();
}

/**
 * The address Fastify saw. `toWebRequest` writes this header last, after copying the caller's
 * own headers, so a client cannot choose what its audit row says about where it came from.
 */
function clientIp(request: Request): string | null {
  return request.headers.get('x-regency-ip');
}

/** What one call carries from its first row to its last. */
interface ToolCallTrail {
  clientId?: string;
  database: Database;
  log?: FastifyBaseLogger;
  accountId: string;
  deviceId: string;
  tool: string;
  ip: string | null;
}

/**
 * Open the row for a call before anything leaves the server, so a call that never comes back
 * still left a trace. If the insert fails, the caller stops before dispatch.
 */
export async function beginToolCall(
  input: ToolCallTrail & { args: Record<string, unknown>; idempotencyKey: string | null },
): Promise<string | null> {
  try {
    const inserted = await input.database
      .insert(toolCalls)
      .values({
        accountId: input.accountId,
        clientId: input.clientId,
        deviceId: input.deviceId,
        tool: input.tool,
        argsShape: argsShapeOf(input.args),
        argsHash: argsDigestOf(input.args),
        outcome: 'running',
        idempotencyKey: input.idempotencyKey,
      })
      .returning({ id: toolCalls.id });
    return inserted[0]?.id ?? null;
  } catch (error) {
    // E02: the audit row is a precondition, not a courtesy. A call that cannot be recorded is
    // not dispatched at all, and the caller is told why.
    input.log?.warn({ tool: input.tool }, 'could not open a tool call row');
    throw error;
  }
}

/**
 * How the call ended, in the row and in the timeline.
 *
 * There is no decision to record beside it (D29): the row's `outcome` and `error_code` are the
 * whole of what happened.
 */
export async function finishToolCall(
  input: ToolCallTrail & {
    toolCallId: string | null;
    claim?: MutationClaim | null;
    outcome: 'ok' | 'failed' | 'unknown';
    errorCode: string | null;
    durationMs: number;
  },
): Promise<unknown> {
  try {
    return await input.database.transaction(async tx => {
      if (input.toolCallId) {
        const [updated] = await tx
          .update(toolCalls)
          .set({
            outcome: input.outcome,
            errorCode: input.errorCode,
            durationMs: input.durationMs,
          })
          .where(eq(toolCalls.id, input.toolCallId)).returning({ id: toolCalls.id });
        if (!updated) throw new Error('Action audit unavailable');
      }

      await tx.insert(auditEvents).values({
        accountId: input.accountId,
        actor: 'agent',
        action: 'tool.call',
        subjectType: 'tool_call',
        subjectId: input.toolCallId,
        ip: input.ip,
        meta: {
          tool: input.tool,
          deviceId: input.deviceId,
          outcome: input.outcome,
          errorCode: input.errorCode,
          durationMs: input.durationMs,
        },
      });
      if (input.claim && input.outcome !== 'unknown') {
        return saveReceipt(tx, input.claim, receiptFor(input.claim.actionId, input.outcome, input.errorCode));
      }
      return null;
    });
  } catch {
    input.log?.warn({ tool: input.tool, toolCallId: input.toolCallId }, 'could not close a tool call row');
    return null;
  }
}

/** A call the credential could not make: the shape an over-broad client or a stolen token makes. */
async function auditToolRefused(
  input: ToolCallTrail & { reason: string },
): Promise<void> {
  try {
    await input.database.insert(auditEvents).values({
      accountId: input.accountId,
      actor: 'agent',
      action: 'tool.refused',
      subjectType: 'device',
      subjectId: input.deviceId,
      ip: input.ip,
      meta: { tool: input.tool, deviceId: input.deviceId, reason: input.reason },
    });
  } catch (error) {
    input.log?.warn(
      { err: (error as Error).message, tool: input.tool },
      'could not record a refused call',
    );
  }
}


/**
 * The JSON-RPC handler. It trusts the `caller` it is given, so it must only ever be reached
 * through something that established one: the OAuth wrapper below, or the development token.
 */
export function createJsonRpcHandler(options: McpOptions): McpRequestHandler {
  return async (request: Request, caller: McpCaller): Promise<Response> => {
    let body: JsonRpcRequest | undefined;
    try {
      body = (await request.json()) as JsonRpcRequest;
    } catch {
      body = undefined;
    }

    if (!body || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
      return json(rpcError(body?.id ?? null, -32600, 'Not a JSON-RPC 2.0 request.'));
    }

    const id = body.id ?? null;

    switch (body.method) {
      case 'initialize': {
        // The spec lets the server answer with the version it speaks and leaves the decision to
        // the client. What it does not do is tell anyone: a client that asked for another version
        // and stayed anyway fails on its first tool call, where it reads as a broken tool. This
        // line is the only place that mismatch is visible for what it is.
        const requested = (body.params as { protocolVersion?: unknown } | undefined)?.protocolVersion;

        if (typeof requested === 'string' && requested !== SUPPORTED_PROTOCOL_VERSION) {
          // The handler is given a fetch Request and the Fastify logger separately: the request has
          // no log of its own here, which the compiler said plainly the first time.
          options.log?.info(
            { requested, supported: SUPPORTED_PROTOCOL_VERSION },
            'client asked for another protocol version',
          );
        }

        return json(
          rpcResult(id, {
            protocolVersion: SUPPORTED_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'regency', version: '0.1.0' },
          }),
        );
      }

      // A notification: JSON-RPC says no response, and the transport wants 202 with no body.
      case 'notifications/initialized':
        return new Response(null, { status: 202 });

      case 'ping':
        return json(rpcResult(id, {}));

      case 'tools/list': {
        const capabilities = options.getChannel()?.capabilities?.(caller.deviceId) ?? V1_TOOLS;
        return json(
          rpcResult(id, {
            // Only what this token could actually call. Listing fs_write to a read-only token
            // offers a tool that is guaranteed to fail, which reads as a broken server.
            tools: ALL_TOOLS.filter(tool =>
              tool.implemented && can(caller.scopes, tool.name) &&
              (tool.broker !== true || caller.brokerGranted === true) &&
              capabilities.includes(tool.name)
            ).map(toMcpTool),
          }),
        );
      }

      case 'tools/call': {
        const params = body.params ?? {};
        const name = typeof params.name === 'string' ? params.name : '';
        const tool = getTool(name);

        if (!tool) {
          // -32602 is "invalid params"; an unknown tool is exactly that, not a server fault.
          return json(rpcError(id, -32602, `There is no tool named '${name}'.`));
        }

        if (!can(caller.scopes, tool.name)) {
          void auditToolRefused({
            database: options.database,
            log: options.log,
            accountId: caller.accountId,
            deviceId: caller.deviceId,
            tool: name,
            ip: sealIp(clientIp(request), options.config.keyRing),
            reason: 'scope',
          });
          return json(rpcError(id, -32602, `This token may not call ${name}.`));
        }

        // D30: the broker is not a scope. `windows_admin` needs control from the token and
        // `fs.admin` from the machine, so a token alone can never reach the privileged path.
        if (tool.broker === true && caller.brokerGranted !== true) {
          void auditToolRefused({
            database: options.database,
            log: options.log,
            accountId: caller.accountId,
            deviceId: caller.deviceId,
            tool: name,
            ip: sealIp(clientIp(request), options.config.keyRing),
            reason: 'scope',
          });
          return json(rpcError(id, -32602, 'This machine has not granted the privileged broker.'));
        }

        const channel = options.getChannel();
        const capabilities = channel?.capabilities?.(caller.deviceId) ?? V1_TOOLS;
        if (!tool.implemented || !capabilities.includes(name)) {
          return json(rpcError(id, -32602, 'This device does not advertise the ' + name + ' capability.'));
        }

        // D09: a mutating call names the action it performs, and names it once. A read may be
        // repeated freely; a write or a command may not run twice because a response was lost.
        const mutating = tool.class !== 'R';
        const guarded = name === 'computer' || name.startsWith('computer_');
        const raw = params.arguments as Record<string, unknown> | undefined;
        const cancel = name === 'computer_cancel' || (name === 'computer' && raw?.action === 'cancel');
        const lookup = cancel || name === 'computer_operation_status' || (name === 'computer' && raw?.action === 'operation_status');
        const key = guarded && typeof raw?.idempotency_key === 'string' ? raw.idempotency_key : null;
        if (key && !lookup && params.action_id !== undefined && params.action_id !== key)
          return json(rpcError(id, -32602, 'The call contains conflicting action IDs.'));
        const actionId = key && !lookup ? actionIdOf({ action_id: key }) : actionIdOf(params);
        if (cancel && (!key || key === actionId)) return json(rpcError(id, -32602, 'Cancellation needs a separate action ID.'));
        if (mutating && actionId === null) {
          return json(
            rpcError(
              id,
              -32602,
              'A mutating call needs params.action_id: 16 to 64 characters of A-Z, a-z, 0-9, - or _.',
            ),
            400,
          );
        }

        // D27: the schema in the catalogue is the contract, so a call is checked against the
        // exact schema the client was shown rather than a second description of the tool.
        const validation = validateArguments(tool.inputSchema, params.arguments ?? {});
        if (!validation.ok) {
          const detail = validation.errors.map((issue) => issue.message).join(', ');
          return json(rpcError(id, -32602, `Arguments for ${name} are not valid: ${detail}`));
        }
        const parsed = { data: validation.value };
        const fields = parsed.data as Record<string, unknown>;
        if (Buffer.byteLength(JSON.stringify(fields)) > tool.maxPayloadBytes) {
          return json(rpcError(id, -32602, 'Arguments exceed the tool limit.'));
        }
        const targetDevice = name === 'checkpoint_save' ? fields.device_id : fields.device;
        if (typeof targetDevice === 'string' && targetDevice.toLowerCase() !== caller.deviceId.toLowerCase()) {
          const [bound] = await options.database.select({ name: devices.name }).from(devices)
            .where(eq(devices.id, caller.deviceId));
          if (name === 'checkpoint_save' || bound?.name.toLowerCase() !== targetDevice.toLowerCase()) {
            await auditToolRefused({ database: options.database, log: options.log, accountId: caller.accountId,
              deviceId: caller.deviceId, clientId: caller.clientId, tool: name,
              ip: sealIp(clientIp(request), options.config.keyRing), reason: 'device' });
            return json(rpcError(id, -32602, 'Device unavailable.'));
          }
        }
        if (name === 'checkpoint_save') fields.device_id = caller.deviceId;
        if (name === 'call_device_tool') {
          const outer = parsed.data as Record<string, unknown>;
          const target = getTool(String(outer.tool));
          // A nested target the server cannot vouch for is refused here. It must never fall through
          // to the device, where it would run on the outer call's authority.
          if (!target?.implemented || target.broker || target.name === name || accountTools.has(target.name)) {
            return json(rpcError(id, -32602, 'Unavailable device tool.'));
          }
          if (!capabilities.includes(target.name) || !can(caller.scopes, target.name)) {
            return json(rpcError(id, -32602, 'Unavailable device tool.'));
          }
          const args = outer.arguments ?? {};
          const nested = validateArguments(target.inputSchema, {
            ...args, ...(Object.hasOwn(target.inputSchema.properties ?? {}, 'device') ? { device: outer.device } : {}),
          });
          if (!nested.ok) return json(rpcError(id, -32602, 'Invalid device tool arguments.'));
          outer.arguments = nested.value;
        }

        if (!channel) {
          return json(rpcError(id, -32603, 'The agent channel is not running.'));
        }

        const trail: ToolCallTrail = {
          database: options.database,
          log: options.log,
          accountId: caller.accountId,
          deviceId: caller.deviceId,
          clientId: caller.clientId,
          tool: name,
          ip: sealIp(clientIp(request), options.config.keyRing),
        };

        // The claim is committed before the device hears anything, so a crash on the way back
        // leaves an unknown outcome rather than permission to run the tool a second time.
        const claim: MutationClaim | null =
          mutating && actionId
            ? {
                actionId,
                accountId: caller.accountId,
                clientId: caller.clientId ?? null,
                deviceId: caller.deviceId,
                tool: name,
                argsHash: argsDigestOf(parsed.data as Record<string, unknown>),
              }
            : null;

        let toolCallId: string | null;
        const unknown = () => json(rpcResult(id, receiptFor(claim!.actionId, 'failed', 'E_ACTION_UNKNOWN')), 409);
        if (claim) {
          const reserved = await reserveMutation(options.database, claim,
            argsShapeOf(parsed.data as Record<string, unknown>)).catch(() => null);
          if (!reserved) return json(rpcError(id, -32603, 'Action reservation unavailable.'), 503);
          if (reserved.kind === 'conflict') {
            return json(rpcError(id, -32602, 'That action id already names a different call.'), 409);
          }
          if (reserved.kind === 'unknown') return unknown();
          if (reserved.kind === 'repeat') return json(rpcResult(id, reserved.receipt));
          toolCallId = reserved.toolCallId;
        } else {
          toolCallId = await beginToolCall({
            ...trail, args: parsed.data as Record<string, unknown>, idempotencyKey: idempotencyKey(params),
          }).catch(() => null);
        }
        const startedAt = Date.now();
        if (toolCallId === null) {
          // E02: the row is a precondition. Without it there is nothing to say this ran.
          return json(
            rpcError(id, -32603, 'This call could not be recorded, so it was not sent to the device.'),
            503,
          );
        }

        try {
          const accountTool = accountTools.has(name);
          const args = parsed.data as Record<string, unknown>;
          // The agent journals the action id before a D31 mutation. Task content stays here.
          const ack = await channel.request(caller.deviceId, {
            tool: name,
            args: accountTool ? {} : args,
            // The idempotency key the device journals before any side effect.
            // A client that retries a call it never heard back on sends the same key, and the
            // device journal refuses a repeated action id, so the retry is refused instead of
            // writing a second time. Without a key there is nothing to deduplicate on.
            actionId: actionId ?? idempotencyKey(params) ?? randomUUID(),
            // The scopes the credential carried, not the ones the tool would like.
            scopes: [...caller.scopes],
            accountId: caller.accountId,
            clientId: caller.clientId,
          });

          if (ack.ok && cancel && key && channel.cancelByActionId?.(caller.deviceId, key, caller.accountId)) {
            ack.result = { state: 'needs_review' };
          }
          let answer = accountTool && ack.ok
            ? await taskState(options.database, caller.accountId, caller.deviceId, name, args, id => channel.isConnected(id))
            : ack;
          if (answer.ok && (name === 'ping_device' || name === 'computer_doctor')) {
            const latency = Date.now() - startedAt;
            const [hello] = await options.database.select({ last_seen: devices.lastSeen, agent_version: devices.agentVersion })
              .from(devices).where(eq(devices.id, caller.deviceId));
            answer.result = { ...Object(answer.result), ...hello, online: channel.isConnected(caller.deviceId), rpc_latency_ms: latency };
          }
          const image = answer.ok && answer.result && typeof answer.result === 'object' && 'image_base64' in answer.result
            ? answer.result as Record<string, unknown> : undefined;
          const data = image?.image_base64;
          if (typeof data === 'string' && data.length > 2 * 1024 * 1024) {
            answer = { ok: false, elapsed_ms: ack.elapsed_ms, error: errorBody('E_RANGE_TOO_LARGE') };
          }
          const errorCode = answer.ok ? null : (answer.error?.code ?? 'E_INTERNAL');
          const saved = await finishToolCall({
            claim,
            ...trail,
            toolCallId,
            outcome: answer.ok ? 'ok' : 'failed',
            errorCode,
            durationMs: Date.now() - startedAt,
          });
          // The caller gets the tool's own result, so a command's output and a write's path
          // still reach the model. Only a retry, answered from the stored receipt, comes back
          // without them. When the receipt could not be committed there is no honest answer to
          // give, so the call reports unknown instead of success.
          if (claim && !saved) return unknown();

          return json(
            rpcResult(id, {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(answer.ok ? (image ? { ...image, image_base64: undefined } : answer.result)
                    : { error: errorBody(errorCode ?? 'E_INTERNAL') }),
                },
                ...(answer.ok && typeof data === 'string'
                  ? [{ type: 'image', data, mimeType: image?.mimeType === 'image/png' ? 'image/png' : 'image/jpeg' }] : []),
              ],
              isError: !answer.ok,
            }),
          );
        } catch (error) {
          // The device dropped, timed out, or refused the scope. That is a tool failure the
          // client can act on, not a broken server, so it comes back inside the result.
          const code = ErrorCode.safeParse((error as { code?: unknown } | null)?.code).data ?? 'E_INTERNAL';
          // A refusal the device stated is a failure the client can act on, so it comes back with
          // its reason. A dropped channel is not: nothing says whether the call ran, so the receipt
          // is the only honest answer, and the claim keeps a retry from running it a second time.
          const refused =
            code === 'E_UNKNOWN_TOOL' || code === 'E_SCOPE_DENIED' || code === 'E_DEVICE_BUSY';
          const outcome = claim && !refused ? 'unknown' : 'failed';
          const saved = await finishToolCall({
            ...trail,
            claim,
            toolCallId,
            outcome,
            errorCode: outcome === 'unknown' ? 'E_ACTION_UNKNOWN' : code,
            durationMs: Date.now() - startedAt,
          });
          if (outcome === 'unknown') {
            return saved ? json(rpcResult(id, saved)) : unknown();
          }
          return json(
            rpcResult(id, {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({ error: errorBody(code) }),
                },
              ],
              isError: true,
            }),
          );
        }
      }

      default:
        return json(rpcError(id, -32601, `Unknown method '${body.method}'.`));
    }
  };
}

/** The MCP path. One constant, so the route and the discovery metadata cannot disagree. */
export const MCP_PATH = '/mcp';

/** Turn a Fastify request into the web Request the handler expects. */
export function toWebRequest(request: FastifyRequest, base: string): Request {
  const url = new URL(request.url, base);

  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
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

  // The socket address Fastify saw, written after the caller's own headers are copied above, so
  // a client cannot choose what its audit row says about where it came from.
  if (request.ip) {
    headers.set('x-regency-ip', request.ip);
  }

  const method = request.method.toUpperCase();
  let body: string | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    if (typeof request.body === 'string') {
      body = request.body;
    } else if (request.body !== undefined && request.body !== null) {
      body = JSON.stringify(request.body);
    }
  }

  return new Request(url, { method, headers, body });
}

/** Copy a web Response back onto a Fastify reply. */
export async function fromWebResponse(
  response: Response,
  reply: FastifyReply,
): Promise<FastifyReply> {
  reply.code(response.status);

  response.headers.forEach((value, name) => {
    if (name.toLowerCase() !== 'set-cookie') {
      reply.header(name, value);
    }
  });

  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) {
    reply.header('set-cookie', cookies);
  }

  const payload = Buffer.from(await response.arrayBuffer());
  return reply.send(payload.length > 0 ? payload : null);
}

/**
 * The development token, as a caller.
 *
 * One shared secret for one device, refused in production, kept for the agent and the test suite
 * so the JSON-RPC layer can be exercised without a browser. It is read-only on purpose.
 */
export function createMcpHandler(options: McpOptions): (request: Request) => Promise<Response> {
  const handler = createJsonRpcHandler(options);
  const { config } = options;

  return async (request: Request): Promise<Response> => {
    if (config.NODE_ENV === 'production' && config.MCP_TEST_TOKEN) {
      return json(
        {
          error: {
            code: 'E_NOT_IMPLEMENTED',
            message: 'The MCP endpoint needs OAuth in production; the test token is refused here.',
          },
        },
        501,
      );
    }

    if (!config.MCP_TEST_TOKEN || !config.MCP_TEST_DEVICE_ID) {
      return json(
        {
          error: {
            code: 'E_NOT_IMPLEMENTED',
            message: 'The MCP endpoint is not configured on this deployment yet.',
          },
        },
        501,
      );
    }

    if (bearerToken(request) !== config.MCP_TEST_TOKEN) {
      return new Response(
        JSON.stringify({ error: { code: 'E_UNAUTHENTICATED', message: 'A bearer token is required.' } }),
        {
          status: 401,
          headers: {
            'content-type': 'application/json',
            // A client finds its authorization server from this metadata URL.
            'www-authenticate': `Bearer resource_metadata="${config.MCP_BASE_URL}/.well-known/oauth-protected-resource"`,
          },
        },
      );
    }

    const device = await activeGrant(options.database, config.MCP_TEST_DEVICE_ID);
    if (!device) {
      return json(
        {
          error: {
            code: 'E_NO_DEVICE',
            message: 'The device this token names is not on any account.',
          },
        },
        409,
      );
    }

    if (device.pausedAt) {
      return json({ error: { code: 'E_PAUSED', message: device.reason?.trim() || 'Tool calls are paused.' } }, 423);
    }
    const scopes = effectiveScopes(TOKEN_SCOPES, device.grant);
    if (!scopes.length) {
      return json({ error: { code: 'E_SCOPE_DENIED', message: 'No authorized tool scopes.' } }, 403);
    }
    return handler(request, {
      deviceId: device.deviceId, accountId: device.accountId, scopes,
      brokerGranted: brokerGranted(device.grant),
    });
  };
}

/** The claims of a verified access token that this endpoint reads. */
type AccessTokenClaims = { sub?: string; scope?: string; client_id?: string; device_id?: string };

/**
 * Our tool scopes, as they would appear in a token's `scope` claim (D30).
 *
 * Two values and no more. `fs.admin` is deliberately absent: it is a device grant the privileged
 * path requires, so a token that asks for it gets nothing, and a stolen token can never reach the
 * broker through its own claims.
 */
const TOOL_SCOPES: readonly Scope[] = [Scope.Read, Scope.Control];

function scopesFromClaims(claims: AccessTokenClaims): readonly Scope[] {
  const granted = (claims.scope ?? '').split(/\s+/).filter(Boolean);
  return granted.filter((scope): scope is Scope => TOOL_SCOPES.some((known) => known === scope));
}

/**
 * What a caller may actually do: the token's own scopes, cut down to what the machine allows.
 *
 * The person's grant on the device is the ceiling. A token cannot widen it, so a client that
 * asked for write on a read-only machine is refused here rather than at the machine, and the
 * refusal is recorded.
 */
export function effectiveScopes(
  tokenScopes: readonly Scope[],
  grant: readonly string[],
): readonly Scope[] {
  const allowed = scopesFromGrant(grant);
  return tokenScopes.filter((scope) => allowed.includes(scope));
}

/**
 * The message to refuse a call with when the person has stopped tool calls, or null when they
 * have not.
 *
 * Read on the request rather than cached: a stop that takes effect after a cache expires is not a
 * stop. It returns the reason the person typed, which is what the client should be shown.
 */
export async function accountPaused(
  database: Database,
  accountId: string,
): Promise<string | null> {
  const rows = await database
    .select({ pausedAt: accounts.pausedAt, reason: accounts.pausedReason })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  const row = rows[0];
  if (!row?.pausedAt) {
    return null;
  }
  return row.reason?.trim() || 'Tool calls are paused on this account.';
}

/**
 * The endpoint as the product uses it: an OAuth access token, verified before any JSON-RPC runs,
 * then mapped to the person's own device and the scopes the token carries.
 */
export function createOAuthMcpHandler(
  auth: Auth,
  options: McpOptions,
): (request: Request) => Promise<Response> {
  const handler = createJsonRpcHandler(options);
  const { config, database } = options;
  const resource = `${config.MCP_BASE_URL}/mcp`;
  const devToken = createMcpHandler(options);

  // The cast is the same version skew as the plugin array in lib/auth.ts: @better-auth/mcp types
  // its auth argument against its own copy of the core type, and the runtime object is the same.
  const verified = requireMcpAuth(
    auth as unknown as Parameters<typeof requireMcpAuth>[0],
    async (request: Request, claims: AccessTokenClaims) => {
      const authUserId = claims.sub;
      if (!authUserId || !claims.client_id) {
        return json({ error: { code: 'E_UNAUTHENTICATED', message: 'A user and client are required.' } }, 401);
      }
      const chosen = await activeGrant(database, claims.device_id ?? '', claims.client_id);
      if (!chosen || chosen.authUserId !== authUserId) {
        return json({ error: { code: 'E_NO_DEVICE', message: 'The authorized device is unavailable.' } }, 409);
      }
      if (chosen.pausedAt) {
        return json({ error: { code: 'E_PAUSED', message: chosen.reason?.trim() || 'Tool calls are paused.' } }, 423);
      }
      const scopes = effectiveScopes(
        scopesFromClaims(claims).filter(scope => chosen.consent?.includes(scope)), chosen.grant,
      );
      if (!scopes.length) {
        return json({ error: { code: 'E_SCOPE_DENIED', message: 'No authorized tool scopes.' } }, 403);
      }
      return handler(request, {
        deviceId: chosen.deviceId, accountId: chosen.accountId, clientId: claims.client_id, scopes,
        brokerGranted: brokerGranted(chosen.grant),
      });
    },
    { resource },
  );

  return async (request: Request): Promise<Response> => {
    // The shared development token answers first, and only where it is allowed to exist.
    if (
      config.NODE_ENV !== 'production' &&
      config.MCP_TEST_TOKEN &&
      bearerToken(request) === config.MCP_TEST_TOKEN
    ) {
      return devToken(request);
    }
    return verified(request);
  };
}

/**
 * How many JSON-RPC requests one credential may make in a minute.
 *
 * A client in a loop is the normal way this endpoint gets hammered: a prompt that keeps calling a
 * tool costs a round trip to a real machine each time, and the person watching sees a computer
 * that will not stop. This is high enough for real work and low enough that a runaway loop is
 * refused instead of draining the device.
 */
const MCP_REQUESTS_PER_MINUTE = 120;

export async function registerMcpRoute(
  app: FastifyInstance,
  options: McpOptions & { auth: Auth },
): Promise<void> {
  const handler = createOAuthMcpHandler(options.auth, { ...options, log: app.log });

  // Keyed by the credential rather than the address: every caller arrives through the same tunnel,
  // so an address-keyed limit would be one budget shared by the whole internet. A caller with no
  // credential falls back to the address, which is what stops an unauthenticated flood from
  // spending the process on signature checks.
  const limiter = createRateLimiter({ name: 'mcp', windowMs: 60_000, max: MCP_REQUESTS_PER_MINUTE });

  app.post(MCP_PATH, async (request, reply) => {
    if (!(await limiter.check(parseBearer(request.headers.authorization) ?? request.ip))) {
      reply.header('retry-after', '60');
      return reply.code(429).send({
        code: 'E_RATE_LIMITED',
        message: 'Too many MCP requests. Try again in a minute.',
      });
    }

    return fromWebResponse(
      await handler(toWebRequest(request, options.config.PUBLIC_BASE_URL)),
      reply,
    );
  });
}
