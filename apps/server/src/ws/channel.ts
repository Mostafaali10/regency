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
import { can, requiresApproval, type Scope } from '../policy/scopes.js';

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
 * Correlation: a `response` envelope reuses the `id` of the `request` it answers, so the same
 * value is the request id an approval is bound to.
 *
 * Approval: the server never creates, forwards or infers one. A `request` carries no approval
 * field. The device reports `approval_pending` and then `approval_result` for an action, and a
 * mutating `response` is relayed to the client only when a matching approved `approval_result`
 * for the same action_id has arrived.
 */

const CHANNEL_PATH = '/agent-ws';
const HEARTBEAT_INTERVAL_MS = 25_000;
/** Two missed heartbeats means offline. The server decides the state, not the agent. */
const HEARTBEAT_MISSES_ALLOWED = 2;
const REQUEST_TIMEOUT_MS = 30_000;

export interface ChannelRequest {
  tool: string;
  args: Record<string, unknown>;
  /** Client-supplied idempotency key; the device journals it before any side effect. */
  actionId: string;
  /** Scopes the calling token carries. Checked here, before anything leaves the server. */
  scopes: readonly Scope[];
}

export interface AgentChannel {
  /** Send a request to one device and wait for its response. */
  request(deviceId: string, message: ChannelRequest): Promise<Response['payload']>;
  /** Drop every socket and stop the heartbeat timers. */
  close(): void;
}

interface PendingRequest {
  deviceId: string;
  tool: string;
  actionId: string;
  resolve: (payload: Response['payload']) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface RecordedApproval {
  approvalId: string;
}

export interface AgentChannelDeps {
  log: FastifyBaseLogger;
}

function approvalKey(deviceId: string, actionId: string): string {
  return `${deviceId}\u0000${actionId}`;
}

/**
 * Attach the channel to the HTTP server.
 *
 * This is a skeleton: it authenticates nothing yet, and an `auth` message is refused until
 * signature verification exists, so an unauthenticated socket can never reach a tool.
 */
export function attachAgentChannel(server: HttpServer, deps: AgentChannelDeps): AgentChannel {
  const wss = new WebSocketServer({ server, path: CHANNEL_PATH });
  const sockets = new Map<string, WebSocket>();
  const pending = new Map<string, PendingRequest>();
  const approvals = new Map<string, RecordedApproval>();

  wss.on('connection', (socket, request) => {
    const log = deps.log.child({ channel: 'agent', remote: request.socket.remoteAddress });
    const nonce = randomBytes(32).toString('base64url');
    // TODO(regency): becomes the authenticated device id once the signature check exists.
    // Until then no connection is ever identified, so no connection can be trusted.
    const deviceId: string | null = null;
    let missedHeartbeats = 0;

    send(socket, 'challenge', { nonce });

    const heartbeat = setInterval(() => {
      if (missedHeartbeats >= HEARTBEAT_MISSES_ALLOWED) {
        log.warn({ deviceId }, 'agent missed two heartbeats, closing');
        socket.close(4408, 'heartbeat timeout');
        return;
      }
      missedHeartbeats += 1;
      send(socket, 'heartbeat', { seq: missedHeartbeats });
    }, HEARTBEAT_INTERVAL_MS);

    socket.on('message', (raw) => {
      const message = parseEnvelope(raw.toString());

      if (!message) {
        log.warn('message did not match the protocol, closing');
        socket.close(4400, 'invalid message');
        return;
      }

      switch (message.type) {
        case 'auth': {
          // TODO(regency): verify the Ed25519 signature over the challenge nonce against the
          // device's stored public key, then mark this connection authenticated.
          // Until that exists every connection is refused on purpose: a channel that accepted
          // unverified devices would be worse than a channel that accepts none.
          log.warn({ deviceId: message.payload.device_id }, 'auth refused: signature verification not implemented');
          socket.close(4401, 'auth failed');
          return;
        }

        case 'hello': {
          if (!deviceId) {
            socket.close(4401, 'hello before auth');
            return;
          }
          // TODO(regency): record host, agent_version and capabilities on the device row.
          return;
        }

        case 'heartbeat': {
          missedHeartbeats = 0;
          return;
        }

        case 'approval_pending': {
          // The device is showing a prompt; nothing has run. The device owns the 60 second
          // window, so the server only records that the action is waiting.
          log.info(
            { requestId: message.payload.request_id, actionId: message.payload.action_id },
            'device is waiting for a local approval',
          );
          // TODO(regency): record the pending approval and surface it in the dashboard timeline.
          return;
        }

        case 'approval_result': {
          if (!deviceId) {
            return;
          }

          const { action_id: actionId, decision, approval_id: approvalId } = message.payload;

          if (decision === 'approved' && approvalId) {
            approvals.set(approvalKey(deviceId, actionId), { approvalId });
          } else {
            approvals.delete(approvalKey(deviceId, actionId));
          }

          // TODO(regency): write the approval row (decision, approval_id, expiry) and notify the
          // dashboard. The server stores what the device reported; it never produces one.
          log.info({ actionId, decision }, 'device reported an approval decision');
          return;
        }

        case 'response': {
          const waiter = pending.get(message.id);

          if (!waiter) {
            // A late result is dropped: a cancelled call never shows a result to the client.
            log.info({ requestId: message.id }, 'response for an unknown or cancelled request, dropped');
            return;
          }

          clearTimeout(waiter.timer);
          pending.delete(message.id);

          // A mutating call is relayed only when the device reported an approval for this
          // action_id and the result carries the same approval_id. Otherwise the result dies
          // here: the client learns the call did not complete, and nothing ran unapproved.
          if (requiresApproval(waiter.tool)) {
            const recorded = approvals.get(approvalKey(waiter.deviceId, waiter.actionId));

            if (!recorded || message.payload.approval_id !== recorded.approvalId) {
              log.warn(
                { requestId: message.id, actionId: waiter.actionId },
                'mutating result without a matching device approval, refusing to relay',
              );
              waiter.reject(new ProtocolError('E_APPROVAL_REQUIRED'));
              return;
            }
          }

          waiter.resolve(message.payload);
          return;
        }

        case 'cancel':
        case 'revoke': {
          // TODO(regency): cancel the local call / close the connection and mark the device revoked.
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
      clearInterval(heartbeat);
      if (deviceId) {
        sockets.delete(deviceId);
      }
      log.info({ deviceId, code }, 'agent disconnected');

      // A dropped channel fails closed: this device's pending requests are rejected, never
      // retried, and the caller learns the outcome is unknown rather than successful.
      for (const [id, waiter] of pending) {
        if (waiter.deviceId !== deviceId) {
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
    request(deviceId, message) {
      const socket = sockets.get(deviceId);

      if (!socket || socket.readyState !== WebSocket.OPEN) {
        return Promise.reject(new ProtocolError('E_DEVICE_OFFLINE'));
      }

      // Scope is checked before the request goes out: a call the token cannot make never
      // reaches a machine, whatever the tool would have done with it.
      if (!can(message.scopes, message.tool)) {
        return Promise.reject(new ProtocolError('E_SCOPE_DENIED'));
      }

      const id = randomUUID();

      return new Promise<Response['payload']>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          send(socket, 'cancel', { request_id: id, reason: 'deadline' });
          reject(new ProtocolError('E_TIMEOUT'));
        }, REQUEST_TIMEOUT_MS);

        pending.set(id, {
          deviceId,
          tool: message.tool,
          actionId: message.actionId,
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
    v: PROTOCOL_VERSION,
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
