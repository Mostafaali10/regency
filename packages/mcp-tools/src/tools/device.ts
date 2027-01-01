import type { ToolDefinition } from '../definition.js';

/**
 * Definitions in this file are the YourHand baseline, restored verbatim under D27: name,
 * description, inputSchema, annotations, execution and securitySchemes match the owner's
 * tools/list response exactly. Only the icon is Regency's. Do not reword them.
 *
 * The seven tools YourHand does not have keep Regency's own definitions, and their
 * descriptions are the ones that ship.
 */

export const LIST_DEVICES = {
  name: 'list_devices',
  description: 'List YourHand devices authorized for this account, including offline devices.',
  inputSchema: { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: {} },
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

export const CHECKPOINT_SAVE = {
  name: 'checkpoint_save',
  description: 'Persist a concise, confirmed task progress checkpoint. Use before and after lengthy work; do not replay an uncertain action after disconnect.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device_id: { type: 'string' },
      task_id: { type: 'string' },
      expected_revision: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
      status: { type: 'string', enum: ['running', 'paused', 'completed', 'needs_review'] },
      last_confirmed_step: { type: 'string', maxLength: 4000 },
      next_safe_step: { type: 'string', maxLength: 4000 },
      file_path: { type: 'string', maxLength: 2048 },
      notes: { type: 'string', maxLength: 4000 },
    },
    required: [
      'device_id',
      'task_id',
      'expected_revision',
      'status',
      'last_confirmed_step',
      'next_safe_step',
    ],
  },
  annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_BAD_ARGS', 'E_EXISTS'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const CHECKPOINT_GET = {
  name: 'checkpoint_get',
  description: 'Read the latest persisted checkpoint for a task before attempting to resume it. Never assume an unconfirmed step finished.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: { task_id: { type: 'string' } },
    required: ['task_id'],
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

export const CHECKPOINT_LIST = {
  name: 'checkpoint_list',
  description: 'List persisted task checkpoints for the signed-in account.',
  inputSchema: { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: {} },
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

export const DEVICE_LOCK_STATUS = {
  name: 'device_lock_status',
  description: 'See whether a shared device is currently reserved for a task by any account.',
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

export const ACQUIRE_DEVICE_LOCK = {
  name: 'acquire_device_lock',
  description: 'Create an advisory coordination marker for a task. It does not block commands from this or other sessions; YourHand permits concurrent work on the same device.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      task_id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$' },
    },
    required: ['device', 'task_id'],
  },
  annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_EXISTS'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const RELEASE_DEVICE_LOCK = {
  name: 'release_device_lock',
  description: 'Release your advisory task marker. Command execution is never blocked by this marker.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      task_id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$' },
    },
    required: ['device', 'task_id'],
  },
  annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false },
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

export const PING_DEVICE = {
  name: 'ping_device',
  description: 'Measure connectivity to a YourHand device.',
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

export const GET_SYSTEM_INFO = {
  name: 'get_system_info',
  description: 'Get OS, CPU, memory, uptime and runtime information for a device.',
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
  maxPayloadBytes: 16384,
  failureModes: ['E_INTERNAL'],
  class: 'R',
  implemented: true,
} as const satisfies ToolDefinition;

export const WINDOWS_ADMIN_STATUS = {
  name: 'windows_admin_status',
  description: 'Check whether the authenticated YourHand privileged Windows service is provisioned and list its approved capabilities. This never approves UAC or sends secure-desktop input.',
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
  broker: true,
} as const satisfies ToolDefinition;

export const WINDOWS_ADMIN = {
  name: 'windows_admin',
  description: 'Run an explicitly authorized privileged Windows operation through the local authenticated SYSTEM broker. Supports services, elevated background processes, protected text files, and a SYSTEM worker in the active user session. It never automates UAC/Winlogon secure-desktop approval.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      action: {
        type: 'string',
        enum: [
          'service_query',
          'service_control',
          'process_start',
          'file_read_text',
          'file_write_text',
          'native_interactive',
        ],
      },
      arguments: { type: 'object', propertyNames: { type: 'string' }, additionalProperties: {} },
      timeout_ms: { type: 'integer', minimum: 500, maximum: 180000 },
    },
    required: ['device', 'action'],
  },
  annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: [
    'E_BAD_ARGS', 'E_RANGE_TOO_LARGE', 'E_NO_JOURNAL', 'E_ACTION_REPLAYED', 'E_CANCELLED',
    'E_SCOPE_DENIED', 'E_AUTH_FAILED', 'E_TIMEOUT', 'E_NOT_IMPLEMENTED', 'E_SPAWN_FAILED',
    'E_PATH_DENIED', 'E_NOT_TEXT', 'E_NOT_FOUND', 'E_TOO_LARGE', 'E_FILE_UNREADABLE', 'E_INTERNAL',
  ],
  class: 'P',
  implemented: true,
  broker: true,
} as const satisfies ToolDefinition;

export const OFFICE_PROBE = {
  name: 'office_probe',
  description: 'Inspect Microsoft Office applications (Word, Excel, PowerPoint) availability and versions on the target device via COM automation without GUI intervention.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      application: { type: 'string', enum: ['all', 'word', 'excel', 'powerpoint'] },
    },
    required: ['device'],
  },
  annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.read',
  maxPayloadBytes: 1048576,
  failureModes: ['E_BAD_ARGS', 'E_NOT_FOUND', 'E_INTERNAL'],
  class: 'R',
  implemented: true,
} as const satisfies ToolDefinition;

export const SESSION_STATE = {
  name: 'session_state',
  description: 'Report whether the interactive Windows session is locked/unlocked and whether native input is currently available.',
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

export const COMPUTER_DOCTOR = {
  name: 'computer_doctor',
  description: 'Diagnose one of YOUR connected devices without modifying its state. Check remote session lock, native helper, OS/background capabilities, browser CDP status and RPC latency. Report which execution routes are currently available.',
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

export const deviceTools = {
  list_devices: LIST_DEVICES,
  checkpoint_save: CHECKPOINT_SAVE,
  checkpoint_get: CHECKPOINT_GET,
  checkpoint_list: CHECKPOINT_LIST,
  device_lock_status: DEVICE_LOCK_STATUS,
  acquire_device_lock: ACQUIRE_DEVICE_LOCK,
  release_device_lock: RELEASE_DEVICE_LOCK,
  ping_device: PING_DEVICE,
  get_system_info: GET_SYSTEM_INFO,
  windows_admin_status: WINDOWS_ADMIN_STATUS,
  windows_admin: WINDOWS_ADMIN,
  office_probe: OFFICE_PROBE,
  session_state: SESSION_STATE,
  computer_doctor: COMPUTER_DOCTOR,
} as const;
