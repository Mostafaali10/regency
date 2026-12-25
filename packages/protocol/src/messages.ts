import { z } from 'zod';
import { ErrorBodySchema } from './errors.js';
import { envelopeFor } from './envelope.js';

/**
 * Payloads for every message in packages/protocol/README.md.
 * Field names here are the README's; changing one is a protocol version change.
 */

/** server -> agent. First message on a new connection. */
export const ChallengePayload = z.object({
  nonce: z.string().min(16),
});

/** agent -> server. The agent signs the challenge nonce with its Ed25519 key. */
export const AuthPayload = z.object({
  device_id: z.uuid(),
  signature: z.string().min(1),
});

/** server -> agent. Sent only after the signature verifies. */
export const AuthOkPayload = z.object({
  session_id: z.uuid(),
});

/** agent -> server. What the machine is, and what it can do. */
export const HelloPayload = z.object({
  host: z.string().min(1),
  os: z.string().min(1),
  arch: z.string().min(1),
  agent_version: z.string().min(1),
  capabilities: z.array(z.string()),
});

/** both directions, every 25 seconds. */
export const HeartbeatPayload = z.object({
  seq: z.number().int().nonnegative(),
});

/**
 * server -> agent. `args` is validated against the tool's schema in @regency/mcp-tools
 * before it is sent; the envelope `id` is the request id that an approval is bound to.
 *
 * There is deliberately no approval field on this message and there never will be: approval is
 * produced on the device, and a field for it on the wire would only be a bypass. The server
 * cannot create, forward or infer an approval.
 */
export const RequestPayload = z.object({
  tool: z.string().min(1),
  args: z.record(z.string(), z.unknown()),
  /** Client-supplied idempotency key: the device journals it before any side effect. */
  action_id: z.string().min(1),
});

/**
 * agent -> server. `result` is the tool's documented return shape, never free text.
 * A mutating result carries the approval_id it ran under; the server refuses to relay one
 * without a matching approval_result for the same action_id.
 */
export const ResponsePayload = z.object({
  ok: z.boolean(),
  // Nullish, not optional: JSON has no `undefined`, and the agent writes an absent field as
  // null. Accepting only `undefined` refused every answer that did not carry an approval.
  result: z.unknown().nullish(),
  error: ErrorBodySchema.nullish(),
  elapsed_ms: z.number().int().nonnegative(),
  approval_id: z.uuid().nullish(),
});

/** agent -> server. The agent is waiting on a local prompt; nothing has run yet. */
export const ApprovalPendingPayload = z.object({
  request_id: z.uuid(),
  action_id: z.string().min(1),
  // The device writes this with its own clock, which may carry an offset rather than a Z:
  // .NET's round-trip format ends a UTC timestamp in +00:00. Accepting only Z closed the socket
  // on the first approval prompt ever sent, and the call behind it never ran.
  expires_at: z.iso.datetime({ offset: true }),
});

/** agent -> server. What the user decided at the machine, or that the window closed. */
export const ApprovalResultPayload = z.object({
  request_id: z.uuid(),
  action_id: z.string().min(1),
  // "auto" is the machine's own policy answering, not a person at the keyboard: the two are
  // recorded differently, so a trail never claims a click that did not happen.
  decision: z.enum(['approved', 'denied', 'expired', 'auto']),
  // A refusal carries no approval id, and the agent sends it as null rather than leaving it out.
  approval_id: z.uuid().nullish(),
});

/** server -> agent. Sent when the client gave up or the deadline passed. */
export const CancelPayload = z.object({
  request_id: z.uuid(),
  reason: z.string().optional(),
});

/** A stop acknowledgement echoes the pause or revoke envelope id after all calls drain. */
export const PauseMessage = envelopeFor('pause', z.object({}));
export const StopAckMessage = envelopeFor('stop_ack', z.object({}));
export const RevokePayload = z.object({});

export const ChallengeMessage = envelopeFor('challenge', ChallengePayload);
export const AuthMessage = envelopeFor('auth', AuthPayload);
export const AuthOkMessage = envelopeFor('auth_ok', AuthOkPayload);
export const HelloMessage = envelopeFor('hello', HelloPayload);
export const HeartbeatMessage = envelopeFor('heartbeat', HeartbeatPayload);
export const RequestMessage = envelopeFor('request', RequestPayload);
export const ResponseMessage = envelopeFor('response', ResponsePayload);
export const ApprovalPendingMessage = envelopeFor('approval_pending', ApprovalPendingPayload);
export const ApprovalResultMessage = envelopeFor('approval_result', ApprovalResultPayload);
export const CancelMessage = envelopeFor('cancel', CancelPayload);
export const RevokeMessage = envelopeFor('revoke', RevokePayload);

/** Parses any message on the channel. Unknown types fail here, before any handler runs. */
export const MessageSchema = z.discriminatedUnion('type', [
  ChallengeMessage,
  AuthMessage,
  AuthOkMessage,
  HelloMessage,
  HeartbeatMessage,
  RequestMessage,
  ResponseMessage,
  ApprovalPendingMessage,
  ApprovalResultMessage,
  CancelMessage,
  PauseMessage,
  StopAckMessage,
  RevokeMessage,
]);

export type Message = z.infer<typeof MessageSchema>;
export type Challenge = z.infer<typeof ChallengeMessage>;
export type Auth = z.infer<typeof AuthMessage>;
export type AuthOk = z.infer<typeof AuthOkMessage>;
export type Hello = z.infer<typeof HelloMessage>;
export type Heartbeat = z.infer<typeof HeartbeatMessage>;
export type Request = z.infer<typeof RequestMessage>;
export type Response = z.infer<typeof ResponseMessage>;
export type ApprovalPending = z.infer<typeof ApprovalPendingMessage>;
export type ApprovalResult = z.infer<typeof ApprovalResultMessage>;
export type Cancel = z.infer<typeof CancelMessage>;
export type Revoke = z.infer<typeof RevokeMessage>;
