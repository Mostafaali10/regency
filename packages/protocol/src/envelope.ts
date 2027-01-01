import { z } from 'zod';

/**
 * Version of the agent channel protocol. The envelope carries it on every message;
 * a receiver that does not know the version must reject the message rather than guess.
 * See packages/protocol/README.md ("Envelope" and "Rules").
 */
export const PROTOCOL_VERSION = 3;

/**
 * Every message type on the channel. This list is the README's table, nothing more:
 * adding one here without an acceptance test on both sides is a bug.
 *
 * `approval_pending` and `approval_result` are not here. D29 removed device-side approval, and
 * the two names survive for one release as messages the channel parses and drops (see
 * messages.ts), so an agent installed before the change is not disconnected mid-call.
 */
export const MessageType = z.enum([
  'challenge',
  'auth',
  'auth_ok',
  'hello',
  'heartbeat',
  'request',
  'response',
  'cancel',
  'pause',
  'stop_ack',
  'revoke',
]);

export type MessageType = z.infer<typeof MessageType>;

/**
 * One envelope per message, one message per frame.
 *   { "v": 3, "id": "<uuid>", "type": "<message-type>", "ts": "<iso8601>", "nonce": "<base64>", "payload": { } }
 */
export const EnvelopeSchema = z.object({
  v: z.literal([1, PROTOCOL_VERSION]),
  /** Message id. For a `request` this is also the request id its answer carries. */
  id: z.uuid(),
  type: MessageType,
  /** ISO-8601 timestamp, always UTC. */
  ts: z.iso.datetime(),
  /** base64url nonce. The server's challenge nonce is echoed on `auth`. */
  nonce: z.string().min(1),
  payload: z.unknown(),
});

export type EnvelopeSchema = typeof EnvelopeSchema;

export type Envelope<P = unknown> = Omit<z.infer<typeof EnvelopeSchema>, 'payload'> & {
  payload: P;
};

/**
 * Build the envelope for one message type. Each message module uses this so the
 * envelope shape is defined once.
 */
export function envelopeFor<T extends MessageType, P extends z.ZodType>(type: T, payload: P) {
  return EnvelopeSchema.extend({
    type: z.literal(type),
    payload,
  });
}
