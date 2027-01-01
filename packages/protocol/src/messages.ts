import { z } from 'zod';
import { ErrorBodySchema } from './errors.js';
import { EnvelopeSchema, envelopeFor } from './envelope.js';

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
 * before it is sent; the envelope `id` is the request id the answer comes back under.
 *
 * There is no approval field on this message and there will not be one: nothing on the device
 * asks a person before a tool runs (D29). What authorises a call is the token's scopes cut down
 * to the client's consent and the device grant.
 */
export const RequestPayload = z.object({
  tool: z.string().min(1),
  args: z.record(z.string(), z.unknown()),
  /** Client-supplied idempotency key: the device journals it before any side effect. */
  action_id: z.string().min(1),
});

/**
 * agent -> server. `result` is the tool's documented return shape, never free text.
 * Nothing accompanies it: the call ran, or it did not, and the outcome is the whole answer.
 */
export const ResponsePayload = z.object({
  ok: z.boolean(),
  // Nullish, not optional: JSON has no `undefined`, and the agent writes an absent field as
  // null. Accepting only `undefined` refused every answer that carried no result.
  result: z.unknown().nullish(),
  error: ErrorBodySchema.nullish(),
  elapsed_ms: z.number().int().nonnegative(),
});

/**
 * agent -> server. Two message types an agent installed before D29 still sends: it prompts for
 * fs_delete from its own compiled catalogue, and it reports the answer here.
 *
 * Nothing reads them. They stay in the union for one release so an older agent's frame parses
 * and is dropped, instead of failing the union and closing the socket of a machine somebody is
 * using. The next release deletes both names together with the agent version floor.
 */
export const IgnoredApprovalMessage = EnvelopeSchema.extend({
  type: z.literal('approval_pending'),
  payload: z.unknown(),
});
export const IgnoredApprovalResultMessage = EnvelopeSchema.extend({
  type: z.literal('approval_result'),
  payload: z.unknown(),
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
  IgnoredApprovalMessage,
  IgnoredApprovalResultMessage,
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
export type Cancel = z.infer<typeof CancelMessage>;
export type Revoke = z.infer<typeof RevokeMessage>;
