import { getTool, V1_TOOLS } from '@regency/mcp-tools';
import { sealIp } from '../lib/ip.js';
import { increment, setGauge } from '../lib/metrics.js';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import type { FastifyBaseLogger } from 'fastify';
import { WebSocket, WebSocketServer } from 'ws';
import {
  MessageSchema,
  PROTOCOL_VERSION,
  ProtocolError,
  type Envelope,
  type Message,
  type MessageType,
  type Response,
} from '@regency/protocol';
import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { accounts, auditEvents, devices } from '../db/schema.js';
import { verifyDeviceSignature } from '../lib/ed25519.js';
import type { Config } from '../lib/config.js';
import { activeGrant, brokerGranted, scopesFromGrant } from '../policy/device-grant.js';
import { can, type Scope } from '../policy/scopes.js';

/**
 * The agent channel: one WebSocket the agent dials out to, one envelope per message.
 * The server never opens a port on a user's machine.
 *
 * Shape of a connection:
 *   1. server -> agent  challenge { nonce }
 *   2. agent -> server  auth { device_id, signature }
 *   3. server -> agent  auth_ok { session_id }        (only after the signature verifies)
 *   4. agent -> server  hello { host, os, ... }
 *   5. both ways        heartbeat every 25s, then request/response
 *
 * Correlation: a `response` envelope reuses the `id` of the `request` it answers.
 *
 * Approval: there is none (D29). A `request` carries no approval field and a `response` is
 * relayed as it arrives. The two message types an older agent still sends for a prompt,
 * `approval_pending` and `approval_result`, are parsed and dropped.
 */

const CHANNEL_PATH = '/agent-ws';
const HEARTBEAT_INTERVAL_MS = 25_000;
/** Two missed heartbeats means offline. The server decides the state, not the agent. */
const HEARTBEAT_MISSES_ALLOWED = 2;
/**
 * How long the server waits for one call.
 *
 * A call can legitimately take as long as the longest program the catalogue allows: a hundred and
 * twenty seconds. A deadline shorter than that turned a command that ran to completion into
 * `E_TIMEOUT` on the client's side while the program kept going on the machine, and the result was
 * lost. This is the program, plus room to answer, plus slack for a slow round trip.
 */
const REQUEST_TIMEOUT_MS = 200_000;
/**
 * How long a socket may stay unauthenticated. A connection that has not proved a device key in
 * this window is not an agent; holding the socket open costs a file descriptor and a heartbeat
 * timer, and nothing about it can become legitimate later.
 */
const AUTH_DEADLINE_MS = 10_000;
/**
 * The largest frame the channel accepts.
 *
 * The biggest legitimate message is a tool result carrying a megabyte of base64, which this leaves
 * room for. Without a bound, a socket is a way to make the server hold whatever a stranger sends.
 */
const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
/**
 * How many sockets may sit unauthenticated at once.
 *
 * A device proves its key within ten seconds, so a pile of sockets that never do is a flood rather
 * than a client, and each one costs a file descriptor and a timer until the deadline closes it.
 */
const MAX_UNAUTHENTICATED_SOCKETS = 64;

export interface ChannelRequest {
  /** Only OAuth calls have a client consent to recheck. Never sent over the wire. */
  clientId?: string;
  tool: string;
  args: Record<string, unknown>;
  /** Client-supplied idempotency key; the device journals it before any side effect. */
  actionId: string;
  /** Scopes the calling token carries. Checked here, before anything leaves the server. */
  scopes: readonly Scope[];
  accountId: string;
}

export interface AgentChannel {
  cancelByActionId?(deviceId: string, actionId: string, accountId: string): boolean;
  capabilities?(deviceId: string): readonly string[];
  /** Send a request to one device and wait for its response. */
  request(deviceId: string, message: ChannelRequest): Promise<Response['payload']>;
  /**
   * True while that device holds a live socket. A stored device can be switched off, and the
   * row does not say so: only the socket does.
   */
  isConnected(deviceId: string): boolean;
  /** Drop every socket and stop the heartbeat timers. */
  close(): void;
}

interface PendingRequest {
  socket: WebSocket;
  deviceId: string;
  tool: string;
  actionId: string;
  accountId: string;
  resolve: (payload: Response['payload']) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * How many calls one device may have open at once.
 *
 * A device is a person's machine, not a queue: without a ceiling a client in a loop opens a task
 * per request on the agent side and buries the machine it is meant to be driving.
 */
const MAX_PENDING_PER_DEVICE = 4;

export interface AgentChannelDeps {
  log: FastifyBaseLogger;
  database: Database;
  /** The key ring that seals an address before it is written down. */
  config: Config;
}

/**
 * Live sockets by device id.
 *
 * Module scope on purpose: revoking a device from an HTTP route has to drop its socket, and the
 * route has no handle on the channel instance. One process means one map; when the product runs
 * more than one, this becomes a Redis publish and every node drops its own socket (P6).
 */
// Capability and version state die with the authenticated connection.
const advertised = new WeakMap<WebSocket, readonly string[]>();
const versions = new WeakMap<WebSocket, Envelope['v']>();
const deviceSockets = new Map<string, WebSocket>();

// One process owns all sockets. Queue the send boundary and response delivery with
// the account change, never the wait for a tool result.
const queues = new Map<string, Promise<void>>();
export async function ordered<T>(accountId: string, work: () => Promise<T>): Promise<T> {
  const previous = queues.get(accountId);
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  queues.set(accountId, current);
  await previous;
  try {
    return await work();
  } finally {
    if (queues.get(accountId) === current) queues.delete(accountId);
    release();
  }
}

type Stop = 'pause' | 'revoke';
const controls = new Map<WebSocket, {
  accountId: string;
  deviceId: string;
  stop: (type: Stop) => Promise<boolean>;
}>();

export async function stopAgents(accountId: string, deviceId?: string) {
  const targets = [...controls.values()].filter(agent =>
    agent.accountId === accountId && (!deviceId || agent.deviceId === deviceId));
  if (!targets.length) return 'offline';
  const results = await Promise.all(targets.map(agent => agent.stop(deviceId ? 'revoke' : 'pause')));
  return results.every(Boolean) ? 'acknowledged' : 'unconfirmed';
}

/**
 * Attach the channel to the HTTP server.
 *
 * This is a skeleton: it authenticates nothing yet, and an `auth` message is refused until
 * signature verification exists, so an unauthenticated socket can never reach a tool.
 */
export function attachAgentChannel(server: HttpServer, deps: AgentChannelDeps): AgentChannel {
  const wss = new WebSocketServer({ server, path: CHANNEL_PATH, maxPayload: MAX_MESSAGE_BYTES });
  let unauthenticated = 0;
  // D09: an inbound nonce is spent once, and its timestamp must be current. Without this a
  // recorded result could be replayed by anyone who watched the socket.
  const INBOUND_SKEW_MS = 300_000;
  const spentNonces = new Map<string, number>();
  function inboundIsFresh(message: { nonce?: unknown; ts?: unknown }): boolean {
    const nonce = typeof message.nonce === 'string' ? message.nonce : '';
    const ts = typeof message.ts === 'string' ? Date.parse(message.ts) : Number.NaN;
    if (!nonce || !Number.isFinite(ts) || Math.abs(Date.now() - ts) > INBOUND_SKEW_MS) return false;
    const now = Date.now();
    for (const [seen, at] of spentNonces) if (now - at > 2 * INBOUND_SKEW_MS) spentNonces.delete(seen);
    if (spentNonces.has(nonce)) return false;
    spentNonces.set(nonce, now);
    return true;
  }

  const pending = new Map<string, PendingRequest>();

  wss.on('connection', (socket, request) => {
    if (unauthenticated >= MAX_UNAUTHENTICATED_SOCKETS) {
      socket.close(4429, 'too many unauthenticated connections');
      return;
    }

    unauthenticated += 1;
    let stillUnauthenticated = true;

    const log = deps.log.child({ channel: 'agent', remote: request.socket.remoteAddress });
    const nonce = randomBytes(32).toString('base64url');
    // Set only when a device proves its key. Every other handler refuses without it.
    let deviceId: string | null = null;
    let missedHeartbeats = 0;

    send(socket, 'challenge', { nonce });

    // Nothing is accepted from this socket until it proves its key, and it only has a few
    // seconds to do it.
    const authDeadline = setTimeout(() => {
      if (!deviceId) {
        log.warn('no authentication within the deadline, closing');
        socket.close(4401, 'auth timeout');
      }
    }, AUTH_DEADLINE_MS);

    const heartbeat = setInterval(() => {
      if (missedHeartbeats >= HEARTBEAT_MISSES_ALLOWED) {
        log.warn({ deviceId }, 'agent missed two heartbeats, closing');
        socket.close(4408, 'heartbeat timeout');
        return;
      }
      missedHeartbeats += 1;
      send(socket, 'heartbeat', { seq: missedHeartbeats });
    }, HEARTBEAT_INTERVAL_MS);

    let acknowledgement: { id: string; finish: (ok: boolean) => void } | undefined;
    function stop(type: Stop): Promise<boolean> {
      for (const [id, call] of pending) {
        if (call.socket !== socket) continue;
        clearTimeout(call.timer);
        pending.delete(id);
        call.reject(new ProtocolError('E_CANCELLED'));
        send(socket, 'cancel', { request_id: id, reason: type });
      }
      if (socket.readyState !== WebSocket.OPEN) return Promise.resolve(false);
      const id = randomUUID();
      return new Promise(resolve => {
        const timer = setTimeout(() => finish(false), 2000);
        function finish(ok: boolean) {
          clearTimeout(timer);
          acknowledgement = undefined;
          if (!ok || type === 'revoke') {
            controls.delete(socket);
            if (deviceId && deviceSockets.get(deviceId) === socket) deviceSockets.delete(deviceId);
            if (ok) socket.close(4403, 'revoked');
            else socket.terminate();
          }
          resolve(ok);
        }
        acknowledgement = { id, finish };
        send(socket, type, {}, id);
      });
    }

    socket.on('message', (raw) => {
      const message = parseEnvelope(raw.toString());

      if (!message) {
        log.warn('message did not match the protocol, closing');
        socket.close(4400, 'invalid message');
        return;
      }

      switch (message.type) {
        case 'auth': {
          void (async () => {
            const claimedId = message.payload.device_id;
            // The account's own status is part of the answer. A suspension is meant to stop the
            // machine, not just the next sign-in, and the device row alone cannot say that.
            const rows = await deps.database
              .select({
                id: devices.id,
                publicKey: devices.publicKey,
                status: devices.status,
                accountStatus: accounts.status,
                accountId: accounts.id,
              })
              .from(devices)
              .innerJoin(accounts, eq(accounts.id, devices.accountId))
              .where(and(eq(devices.id, claimedId), isNull(devices.revokedAt), isNull(accounts.deletedAt)))
              .limit(1);

            const row = rows[0];
            if (!row || row.accountStatus !== 'active') {
              log.warn({ deviceId: claimedId }, 'auth refused: unknown or suspended');
              socket.close(4401, 'auth failed');
              return;
            }

            // Every new machine waits for approval in the dashboard. It is a real device with a
            // real key, so it gets its own code: telling it "auth failed" made the agent decide
            // it had been unlinked and stop for good, and the approval that followed never
            // reached a machine that was still listening.
            if (row.status === 'pending') {
              log.info({ deviceId: claimedId }, 'device awaiting dashboard approval');
              socket.close(4402, 'awaiting approval');
              return;
            }

            if (row.status !== 'active') {
              log.warn({ deviceId: claimedId }, 'auth refused: not active');
              socket.close(4401, 'auth failed');
              return;
            }

            const signature = Buffer.from(message.payload.signature, 'base64');

            // The message is the nonce exactly as sent. A signature made with another device's
            // key is refused even when it carries this device's id, because the key that
            // verifies is the one on the row, not the one the caller claims.
            if (!verifyDeviceSignature(row.publicKey, nonce, signature)) {
              log.warn({ deviceId: claimedId }, 'auth refused: bad signature');
              socket.close(4401, 'auth failed');
              return;
            }

            // One live socket per device. A second connection replaces the first, and the first
            // is closed rather than left running as a shadow of the same device.
            const previous = deviceSockets.get(row.id);
            if (previous && previous !== socket) {
              log.info({ deviceId: row.id }, 'replacing an existing socket for this device');
              previous.close(4409, 'replaced by a newer connection');
            }

            deviceId = row.id;
            if (stillUnauthenticated) {
              stillUnauthenticated = false;
              unauthenticated -= 1;
            }
            versions.set(socket, message.v);
            deviceSockets.set(row.id, socket);
            increment('regency_agent_connections_total');
            setGauge('regency_agent_connections_open', deviceSockets.size);
            controls.set(socket, { deviceId: row.id, accountId: row.accountId, stop });
            clearTimeout(authDeadline);
            send(socket, 'auth_ok', { session_id: randomUUID() });
            await deps.database
              .update(devices)
              .set({ lastSeen: new Date() })
              .where(eq(devices.id, row.id));

            // A revoke can land between the status check above and this registration: it finds
            // no socket to close, and the device would stay connected. Ask again after
            // registering, and drop the socket if the answer changed.
            const after = await deps.database
              .select({ status: devices.status })
              .from(devices)
              .innerJoin(accounts, eq(accounts.id, devices.accountId))
              .where(and(eq(devices.id, row.id), isNull(devices.revokedAt),
                eq(accounts.status, 'active'), isNull(accounts.deletedAt)))
              .limit(1);
            if (after[0]?.status !== 'active') {
              log.warn({ deviceId: row.id }, 'device stopped being active during auth, closing');
              deviceSockets.delete(row.id);
              socket.close(4403, 'device revoked');
              return;
            }

            log.info({ deviceId: row.id }, 'agent authenticated');
          })().catch((error: unknown) => {
            log.warn({ err: (error as Error).message }, 'auth failed');
            socket.close(4401, 'auth failed');
          });
          return;
        }

        case 'hello': {
          if (!deviceId) {
            socket.close(4401, 'hello before auth');
            return;
          }
          const names = message.payload.capabilities;
          advertised.set(socket, message.v === 1 || !names.length ? V1_TOOLS : names);
          const authenticatedId = deviceId;
          void deps.database
            .update(devices)
            .set({
              lastSeen: new Date(),
              agentVersion: message.payload.agent_version?.slice(0, 50) ?? null,
            })
            .where(eq(devices.id, authenticatedId))
            .catch((error: unknown) => {
              log.warn({ err: (error as Error).message }, 'could not record hello');
            });
          return;
        }

        case 'heartbeat': {
          // An unauthenticated socket answering heartbeats could keep itself alive forever
          // without ever proving a key, so a heartbeat before auth is treated as a refusal.
          if (!deviceId) {
            socket.close(4401, 'heartbeat before auth');
            return;
          }
          if (!inboundIsFresh(message)) {
            log.warn({ deviceId }, 'heartbeat with a stale or spent nonce, closing');
            socket.close(4408, 'stale or replayed message');
            return;
          }
          missedHeartbeats = 0;

          // Revoking closes the socket directly. Suspending the account has no such hook, so the
          // heartbeat carries the re-check: a suspended account loses its machines within one
          // interval instead of staying connected until the socket happens to drop.
          const checkedId = deviceId;
          void (async () => {
            const live = await deps.database
              .select({ device: devices.status, account: accounts.status })
              .from(devices)
              .innerJoin(accounts, eq(accounts.id, devices.accountId))
              .where(and(eq(devices.id, checkedId), isNull(devices.revokedAt), isNull(accounts.deletedAt)))
              .limit(1);

            const state = live[0];
            if (!state || state.device !== 'active' || state.account !== 'active') {
              log.warn({ deviceId: checkedId }, 'device or account stopped being active, closing');
              socket.close(4403, 'no longer active');
            }
          })().catch((error: unknown) => {
            log.warn({ err: (error as Error).message }, 'status re-check failed');
          });
          return;
        }

        case 'stop_ack': {
          if (acknowledgement?.id === message.id) acknowledgement.finish(true);
          return;
        }

        case 'approval_pending':
        case 'approval_result': {
          // An agent installed before D29 still prompts for a delete from its own compiled
          // catalogue and reports the answer here. Nothing reads it: the call it belongs to was
          // already relayed, and the two names leave the protocol next release. Dropping the
          // frame keeps a machine somebody is using from being disconnected mid-call.
          log.debug({ type: message.type }, 'ignoring a message from an agent that still prompts');
          return;
        }

        case 'response': {
          if (!deviceId) {
            socket.close(4401, 'response before auth');
            return;
          }

          if (!inboundIsFresh(message)) {
            const stale = pending.get(message.id);
            log.warn({ requestId: message.id }, 'result with a stale or spent nonce, refused');
            if (stale?.socket === socket) {
              clearTimeout(stale.timer);
              pending.delete(message.id);
              stale.reject(new ProtocolError('E_DEVICE_OFFLINE'));
            }
            return;
          }

          const waiter = pending.get(message.id);

          // The answer must come from the device the request went to. Without this, any
          // authenticated device could answer another device's request by guessing its id.
          if (waiter && waiter.socket !== socket) {
            log.warn({ requestId: message.id }, 'response from a device the request was not sent to');
            return;
          }

          if (!waiter) {
            // A late result is dropped: a cancelled call never shows a result to the client.
            log.info({ requestId: message.id }, 'response for an unknown or cancelled request, dropped');
            return;
          }

          void ordered(waiter.accountId, async () => {
            if (pending.get(message.id) !== waiter) return;
            clearTimeout(waiter.timer);
            pending.delete(message.id);

            waiter.resolve(message.payload);
          });

          return;
        }

        case 'cancel': {
          // The agent abandoned a call it was running. The caller is told the outcome is unknown
          // now, instead of waiting out the whole deadline for a result that is never coming.
          const abandoned = pending.get(message.id);

          if (abandoned && abandoned.socket === socket) {
            clearTimeout(abandoned.timer);
            pending.delete(message.id);
            abandoned.reject(new ProtocolError('E_CANCELLED'));
          }

          return;
        }

        case 'revoke': {
          // The person unlinked this machine from the agent's own menu. That is a decision, not a
          // disconnect: the row is marked revoked so the next connection is refused, and the socket
          // closes now instead of at the next heartbeat.
          if (!deviceId) {
            return;
          }

          const revokedDevice = deviceId;

          void deps.database
            .update(devices)
            .set({ status: 'revoked', revokedAt: new Date() })
            .where(eq(devices.id, revokedDevice))
            .returning({ accountId: devices.accountId })
            .then(async (rows) => {
              const accountId = rows[0]?.accountId;

              if (!accountId) {
                return;
              }

              // The person is the one who unlinked it; the agent only carried the message.
              await deps.database.insert(auditEvents).values({
                accountId,
                actor: 'user',
                action: 'device.revoked_by_agent',
                subjectType: 'device',
                subjectId: revokedDevice,
                ip: sealIp(request.socket.remoteAddress ?? null, deps.config.keyRing),
                meta: {},
              });
            })
            .catch((error: unknown) => {
              log.error({ err: error, deviceId: revokedDevice }, 'could not mark the device revoked');
            });

          socket.close(4403, 'revoked');
          return;
        }

        default: {
          // challenge and auth_ok are server-to-agent messages; an agent sending them is a bug.
          log.warn({ type: message.type }, 'unexpected message from agent');
          return;
        }
      }
    });

    socket.on('close', (code) => {
      controls.delete(socket);
      acknowledgement?.finish(false);
      clearInterval(heartbeat);
      clearTimeout(authDeadline);

      if (stillUnauthenticated) {
        stillUnauthenticated = false;
        unauthenticated -= 1;
      }
      if (deviceId && deviceSockets.get(deviceId) === socket) {
        // Only drop the entry if it is still this socket: a replacement connection may already
        // own it, and deleting on the old socket's close would make the device look offline.
        deviceSockets.delete(deviceId);
        increment('regency_agent_disconnects_total');
        setGauge('regency_agent_connections_open', deviceSockets.size);
      }
      log.info({ deviceId, code }, 'agent disconnected');

      // A dropped channel fails closed: this device's pending requests are rejected, never
      // retried, and the caller learns the outcome is unknown rather than successful.
      for (const [id, waiter] of pending) {
        if (waiter.socket !== socket) {
          continue;
        }
        clearTimeout(waiter.timer);
        waiter.reject(new ProtocolError('E_DEVICE_OFFLINE'));
        pending.delete(id);
      }
    });

    socket.on('error', (error) => {
      log.warn({ err: error.message }, 'agent socket error');
    });
  });

  return {
    cancelByActionId(deviceId, actionId, accountId) {
      for (const [id, call] of pending) {
        if (call.deviceId !== deviceId || call.accountId !== accountId || call.actionId !== actionId) continue;
        pending.delete(id);
        clearTimeout(call.timer);
        call.reject(new ProtocolError('E_CANCELLED'));
        send(call.socket, 'cancel', { request_id: id, reason: 'cancelled' });
        return true;
      }
      return false;
    },
    capabilities(deviceId) {
      const socket = deviceSockets.get(deviceId);
      return (socket && advertised.get(socket)) ?? V1_TOOLS;
    },

    isConnected(deviceId) {
      return deviceSockets.get(deviceId)?.readyState === WebSocket.OPEN;
    },

    async request(deviceId, message) {
      const socket = deviceSockets.get(deviceId);

      if (!socket || socket.readyState !== WebSocket.OPEN) {
        return Promise.reject(new ProtocolError('E_DEVICE_OFFLINE'));
      }

      // Scope is checked before the request goes out: a call the token cannot make never
      // reaches a machine, whatever the tool would have done with it.
      if (!can(message.scopes, message.tool)) {
        return Promise.reject(new ProtocolError('E_SCOPE_DENIED'));
      }

      const { result } = await ordered(message.accountId, async () => {
        // The route may have waited for audit I/O. Recheck access and socket identity
        // after that wait, leaving no further await before transmission.
        const current = await activeGrant(deps.database, deviceId, message.clientId);
        if (!current || current.accountId !== message.accountId || current.pausedAt ||
            deviceSockets.get(deviceId) !== socket || socket.readyState !== WebSocket.OPEN) {
          throw new ProtocolError('E_DEVICE_OFFLINE');
        }
        const allowed = scopesFromGrant(current.grant);
        const scopes = message.scopes.filter(scope => allowed.includes(scope) &&
          (message.clientId === undefined || current.consent?.includes(scope)));
        if (!can(scopes, message.tool) || (getTool(message.tool)?.broker && !brokerGranted(current.grant))) {
          throw new ProtocolError('E_SCOPE_DENIED');
        }

        // A reconnect between discovery and dispatch may have changed the tool set.
        if (!(advertised.get(socket) ?? V1_TOOLS).includes(message.tool)) {
          throw new ProtocolError('E_UNKNOWN_TOOL');
        }

        let outstanding = 0;
        for (const waiter of pending.values()) {
          if (waiter.deviceId === deviceId) {
            outstanding += 1;
          }
        }

        if (outstanding >= MAX_PENDING_PER_DEVICE) {
          throw new ProtocolError('E_DEVICE_BUSY');
        }

        const id = randomUUID();

        const result = new Promise<Response['payload']>((resolve, reject) => {
          const timer = setTimeout(() => {
            pending.delete(id);
            send(socket, 'cancel', { request_id: id, reason: 'deadline' });
            reject(new ProtocolError('E_TIMEOUT'));
          }, REQUEST_TIMEOUT_MS);

          pending.set(id, {
            socket,
            deviceId,
            tool: message.tool,
            actionId: message.actionId,
            accountId: message.accountId,
            resolve,
            reject,
            timer,
          });

          send(
            socket,
            'request',
            {
              tool: message.tool,
              args: message.args,
              action_id: message.actionId,
            },
            id,
          );
        });
        return { result };
      });
      return result;
    },

    close() {
      for (const socket of wss.clients) {
        socket.close(1001, 'server shutting down');
      }
      wss.close();
    },
  };
}

function send(socket: WebSocket, type: MessageType, payload: unknown, id: string = randomUUID()): void {
  if (socket.readyState !== WebSocket.OPEN) {
    return;
  }

  const envelope: Envelope = {
    v: versions.get(socket) ?? (type === 'challenge' ? (1 as const) : PROTOCOL_VERSION),
    id,
    type,
    ts: new Date().toISOString(),
    nonce: randomBytes(16).toString('base64url'),
    payload,
  };

  socket.send(JSON.stringify(envelope));
}

function parseEnvelope(raw: string): Message | null {
  try {
    const parsed = MessageSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
