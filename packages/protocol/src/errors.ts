import { z } from 'zod';

/**
 * Error codes the agent channel and the tool catalogue may return.
 * An error code that is not in this list is a bug: see AGENTS.md and packages/mcp-tools/README.md.
 */
export const ErrorCode = z.enum([
  // approval and authority
  'E_APPROVAL_REQUIRED',
  'E_APPROVAL_EXPIRED',
  'E_APPROVAL_MISMATCH',
  // The person at the machine said no. Distinct from E_APPROVAL_REQUIRED, which means no prompt
  // could be shown at all.
  'E_APPROVAL_DENIED',
  'E_NO_INTERACTIVE_SESSION',
  'E_SCOPE_DENIED',
  // channel and device state
  'E_DEVICE_OFFLINE',
  'E_AUTH_FAILED',
  'E_VERSION_UNSUPPORTED',
  'E_INVALID_MESSAGE',
  'E_RATE_LIMITED',
  // the device already has as many calls open as it will take at once
  'E_DEVICE_BUSY',
  // tool failures (appendix B of the plan)
  'E_NOT_FOUND',
  'E_PATH_DENIED',
  'E_RANGE_TOO_LARGE',
  'E_TOO_LARGE',
  'E_NOT_TEXT',
  'E_NOT_DIR',
  'E_NOT_EMPTY',
  'E_EXISTS',
  'E_DISK_FULL',
  // The quarantine move failed: the bytes are neither where they were nor in quarantine.
  'E_QUARANTINE_FAILED',
  'E_LIMIT',
  'E_BAD_PATTERN',
  'E_TIMEOUT',
  'E_CANCELLED',
  'E_SPAWN_FAILED',
  'E_CWD_DENIED',
  'E_CAPTURE_FAILED',
  'E_WINDOW_NOT_FOUND',
  'E_ELEMENT_NOT_FOUND',
  'E_FOCUS_LOST',
  'E_TARGET_GONE',
  'E_NO_SESSION',
  'E_UNKNOWN_TOOL',
  'E_BAD_ARGS',
  'E_NO_JOURNAL',
  'E_ACTION_REPLAYED',
  'E_FILE_CHANGED',
  'E_FILE_UNREADABLE',
  'E_ACTION_UNKNOWN',
  // everything else
  'E_NOT_IMPLEMENTED',
  'E_INTERNAL',
]);

export type ErrorCode = z.infer<typeof ErrorCode>;

/** The short, user-safe message for each code. No stack traces, no internal paths. */
export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  E_APPROVAL_REQUIRED: 'This action needs an approval on the device.',
  E_APPROVAL_EXPIRED: 'The approval expired before the action ran.',
  E_APPROVAL_MISMATCH: 'The approval does not belong to this request.',
  E_APPROVAL_DENIED: 'The person at this machine did not allow the call.',
  E_NO_INTERACTIVE_SESSION: 'Nobody is signed in at the device, so no approval can be shown.',
  E_SCOPE_DENIED: 'The token does not carry the scope this tool needs.',
  E_DEVICE_OFFLINE: 'The device is not connected.',
  E_AUTH_FAILED: 'The device could not be authenticated.',
  E_VERSION_UNSUPPORTED: 'The other side speaks a protocol version this build does not know.',
  E_INVALID_MESSAGE: 'The message did not match the protocol.',
  E_RATE_LIMITED: 'Too many calls in a short window.',
  E_DEVICE_BUSY: 'The device already has as many calls open as it will take at once.',
  E_NOT_FOUND: 'The file or resource does not exist.',
  E_PATH_DENIED: 'The path is outside the allowed roots.',
  E_RANGE_TOO_LARGE: 'The request is larger than one call may carry. Ask for a narrower range.',
  E_TOO_LARGE: 'The result is larger than the limit for this tool.',
  E_NOT_TEXT: 'The file is not UTF-8 text.',
  E_NOT_DIR: 'The path is not a directory.',
  E_NOT_EMPTY: 'The directory is not empty.',
  E_EXISTS: 'The target already exists.',
  E_DISK_FULL: 'There is not enough free space.',
  E_QUARANTINE_FAILED: 'The file could not be moved to the quarantine folder.',
  E_LIMIT: 'The result would exceed the limit for this tool.',
  E_BAD_PATTERN: 'The search pattern is not valid.',
  E_TIMEOUT: 'The action took too long and was stopped.',
  E_CANCELLED: 'The call was cancelled before it finished.',
  E_SPAWN_FAILED: 'The program could not be started.',
  E_CWD_DENIED: 'The working directory is outside the allowed roots.',
  E_CAPTURE_FAILED: 'The screen capture failed.',
  E_WINDOW_NOT_FOUND: 'The window no longer exists.',
  E_ELEMENT_NOT_FOUND: 'The element no longer exists.',
  E_FOCUS_LOST: 'The target field lost focus.',
  E_TARGET_GONE: 'The target is gone.',
  E_NO_SESSION: 'There is no interactive session to act in.',
  E_UNKNOWN_TOOL: 'There is no tool with that name.',
  E_BAD_ARGS: 'The arguments for this tool are not valid.',
  E_NO_JOURNAL: 'This agent has no action journal; refusing to change the machine.',
  E_ACTION_REPLAYED: 'This action was already journaled; use a new action id.',
  E_FILE_CHANGED: 'The file changed while it was being read.',
  E_FILE_UNREADABLE: 'The file could not be opened.',
  E_ACTION_UNKNOWN: 'The outcome of this action is unknown.',
  E_NOT_IMPLEMENTED: 'The agent does not implement this yet.',
  E_INTERNAL: 'Something failed inside the agent.',
};

/** A tool or channel error in the shape every tool returns. */
export const ErrorBodySchema = z.object({
  code: ErrorCode,
  message: z.string().min(1),
});

export type ErrorBody = z.infer<typeof ErrorBodySchema>;

/** Build an error body from a code, using the canonical message unless one is given. */
export function errorBody(code: ErrorCode, message?: string): ErrorBody {
  return { code, message: message ?? ERROR_MESSAGES[code] };
}

/** Thrown inside the server when a call is refused. Carries the protocol code, never a stack. */
export class ProtocolError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message?: string) {
    super(message ?? ERROR_MESSAGES[code]);
    this.name = 'ProtocolError';
    this.code = code;
  }
}
