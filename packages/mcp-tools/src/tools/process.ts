import type { ToolDefinition } from '../definition.js';

/**
 * Definitions in this file are the YourHand baseline, restored verbatim under D27: name,
 * description, inputSchema, annotations, execution and securitySchemes match the owner's
 * tools/list response exactly. Only the icon is Regency's. Do not reword them.
 *
 * The seven tools YourHand does not have keep Regency's own definitions, and their
 * descriptions are the ones that ship.
 */

export const EXEC_COMMAND = {
  name: 'exec_command',
  description: 'Execute a one-shot PowerShell or cmd command through YourHand. It runs with normal user rights, not as Administrator. For work that needs Administrator, use windows_admin (for example action process_start) instead. For commands expected to run longer than an interactive RPC, set background=true; YourHand will return a managed process session immediately and use process_read for progress/result.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      command: { type: 'string' },
      shell: { type: 'string', enum: ['powershell', 'cmd'] },
      cwd: { type: 'string' },
      timeout_ms: { type: 'integer', minimum: 500, maximum: 300000 },
      max_bytes: { type: 'integer', minimum: 1024, maximum: 20971520 },
      background: { type: 'boolean' },
    },
    required: ['device', 'command'],
  },
  annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_BAD_ARGS', 'E_CWD_DENIED', 'E_SPAWN_FAILED', 'E_TIMEOUT'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const PROCESS_START = {
  name: 'process_start',
  description: 'Start a native YourHand-managed process session. Interactive sessions keep stdin/stdout open for later calls.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      command: { type: 'string' },
      shell: { type: 'string', enum: ['powershell', 'cmd'] },
      interactive: { type: 'boolean' },
      executable: { type: 'string' },
      arguments: { type: 'array', items: { type: 'string' } },
      cwd: { type: 'string' },
      show_window: { type: 'boolean' },
    },
    required: ['device'],
  },
  annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_BAD_ARGS', 'E_CWD_DENIED', 'E_SPAWN_FAILED', 'E_LIMIT'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const PROCESS_SESSIONS = {
  name: 'process_sessions',
  description: 'List YourHand-managed process sessions.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: { device: { type: 'string', description: 'Connected YourHand device name' } },
    required: ['device'],
  },
  annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.read',
  maxPayloadBytes: 1048576,
  failureModes: ['E_INTERNAL'],
  class: 'R',
  implemented: true,
} as const satisfies ToolDefinition;

export const PROCESS_READ = {
  name: 'process_read',
  description: 'Read incremental buffered stdout/stderr from a YourHand process session.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      session_id: { type: 'string' },
      offset: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
    },
    required: ['device', 'session_id'],
  },
  annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.read',
  maxPayloadBytes: 1048576,
  failureModes: ['E_NOT_FOUND'],
  class: 'R',
  implemented: true,
} as const satisfies ToolDefinition;

export const PROCESS_WRITE = {
  name: 'process_write',
  description: 'Write stdin to a YourHand interactive process session.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      session_id: { type: 'string' },
      input: { type: 'string' },
    },
    required: ['device', 'session_id', 'input'],
  },
  annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_NOT_FOUND', 'E_BAD_ARGS'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const PROCESS_KILL = {
  name: 'process_kill',
  description: 'Terminate a YourHand-managed process session.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      session_id: { type: 'string' },
      signal: { type: 'string' },
    },
    required: ['device', 'session_id'],
  },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_NOT_FOUND'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const PROCESS_CLOSE_STDIN = {
  name: 'process_close_stdin',
  description: 'Close stdin for a YourHand-managed process session.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      session_id: { type: 'string' },
    },
    required: ['device', 'session_id'],
  },
  annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_NOT_FOUND'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const PROCESS_FORGET = {
  name: 'process_forget',
  description: 'Forget a completed YourHand process session and release its buffered history.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      session_id: { type: 'string' },
      force: { type: 'boolean' },
    },
    required: ['device', 'session_id'],
  },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_NOT_FOUND', 'E_DEVICE_BUSY'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const RUN_COMMAND = {
  name: 'run_command',
  description: 'Run one program with an argument list, no shell. Execute permission is granted at consent and managed in the dashboard. No local prompt.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      program: { type: 'string', minLength: 1 },
      args: { type: 'array', items: { type: 'string' }, default: [] },
      cwd: { type: 'string', minLength: 1 },
      timeout_s: { type: 'number', minimum: 1, maximum: 120, default: 30 },
    },
    required: ['program', 'cwd'],
  },
  annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_TIMEOUT', 'E_SPAWN_FAILED', 'E_CWD_DENIED', 'E_TOO_LARGE'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const processTools = {
  exec_command: EXEC_COMMAND,
  process_start: PROCESS_START,
  process_sessions: PROCESS_SESSIONS,
  process_read: PROCESS_READ,
  process_write: PROCESS_WRITE,
  process_kill: PROCESS_KILL,
  process_close_stdin: PROCESS_CLOSE_STDIN,
  process_forget: PROCESS_FORGET,
  run_command: RUN_COMMAND,
} as const;
