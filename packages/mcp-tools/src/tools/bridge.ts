import type { ToolDefinition } from '../definition.js';

/**
 * Definitions in this file are the YourHand baseline, restored verbatim under D27: name,
 * description, inputSchema, annotations, execution and securitySchemes match the owner's
 * tools/list response exactly. Only the icon is Regency's. Do not reword them.
 *
 * The seven tools YourHand does not have keep Regency's own definitions, and their
 * descriptions are the ones that ship.
 */

export const LIST_DEVICE_TOOLS = {
  name: 'list_device_tools',
  description: 'List all local Desktop Commander tools exposed by a device.',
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

export const CALL_DEVICE_TOOL = {
  name: 'call_device_tool',
  description: 'Call any Desktop Commander MCP tool on a connected device. Use list_device_tools first for unfamiliar tools.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      tool: { type: 'string' },
      arguments: { type: 'object', propertyNames: { type: 'string' }, additionalProperties: {} },
    },
    required: ['device', 'tool'],
  },
  annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_UNKNOWN_TOOL', 'E_BAD_ARGS', 'E_RANGE_TOO_LARGE'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const START_PROCESS = {
  name: 'start_process',
  description: 'Start a terminal command or interactive process on a device.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      command: { type: 'string' },
      timeout_ms: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
      shell: { type: 'string' },
      verbose_timing: { type: 'boolean' },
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
  failureModes: ['E_BAD_ARGS', 'E_CWD_DENIED', 'E_LIMIT', 'E_SPAWN_FAILED'],
  class: 'M',
  implemented: true,
  aliasOf: 'process_start',
} as const satisfies ToolDefinition;

export const INTERACT_WITH_PROCESS = {
  name: 'interact_with_process',
  description: 'Send input to a running process and receive its response.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      pid: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
      input: { type: 'string' },
      timeout_ms: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
      wait_for_prompt: { type: 'boolean' },
      verbose_timing: { type: 'boolean' },
    },
    required: ['device', 'pid', 'input'],
  },
  annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_BAD_ARGS', 'E_NOT_FOUND'],
  class: 'M',
  implemented: true,
  aliasOf: 'process_write',
} as const satisfies ToolDefinition;

export const READ_PROCESS_OUTPUT = {
  name: 'read_process_output',
  description: 'Read buffered or new output from a running process.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      pid: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
      offset: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
      length: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
      timeout_ms: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
      verbose_timing: { type: 'boolean' },
    },
    required: ['device', 'pid'],
  },
  annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.read',
  maxPayloadBytes: 1048576,
  failureModes: ['E_BAD_ARGS', 'E_NOT_FOUND'],
  class: 'R',
  implemented: true,
  aliasOf: 'process_read',
} as const satisfies ToolDefinition;

export const LIST_DIRECTORY = {
  name: 'list_directory',
  description: 'List files and folders on a device.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      path: { type: 'string' },
      depth: { type: 'integer', minimum: 1, maximum: 10 },
    },
    required: ['device', 'path'],
  },
  annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.read',
  maxPayloadBytes: 1048576,
  failureModes: ['E_BAD_ARGS', 'E_PATH_DENIED', 'E_NOT_DIR'],
  class: 'R',
  implemented: true,
  aliasOf: 'fs_list',
} as const satisfies ToolDefinition;

export const READ_FILE = {
  name: 'read_file',
  description: 'Read a file using Desktop Commander format-aware readers.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      path: { type: 'string' },
      isUrl: { type: 'boolean' },
      offset: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
      length: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
      sheet: { type: 'string' },
      range: { type: 'string' },
      options: { type: 'object', propertyNames: { type: 'string' }, additionalProperties: {} },
    },
    required: ['device', 'path'],
  },
  annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.read',
  maxPayloadBytes: 1048576,
  failureModes: ['E_BAD_ARGS', 'E_PATH_DENIED', 'E_NOT_FOUND', 'E_RANGE_TOO_LARGE', 'E_NOT_TEXT', 'E_FILE_UNREADABLE'],
  class: 'R',
  implemented: true,
  aliasOf: 'fs_read',
} as const satisfies ToolDefinition;

export const READ_MULTIPLE_FILES = {
  name: 'read_multiple_files',
  description: 'Read several files from a device in one call.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      paths: { minItems: 1, maxItems: 50, type: 'array', items: { type: 'string' } },
    },
    required: ['device', 'paths'],
  },
  annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.read',
  maxPayloadBytes: 1048576,
  failureModes: ['E_BAD_ARGS', 'E_PATH_DENIED', 'E_NOT_FOUND', 'E_RANGE_TOO_LARGE', 'E_NOT_TEXT', 'E_FILE_UNREADABLE'],
  class: 'R',
  implemented: true,
} as const satisfies ToolDefinition;

export const WRITE_FILE = {
  name: 'write_file',
  description: 'Create, rewrite or append a file on a device.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      path: { type: 'string' },
      content: { type: 'string' },
      mode: { type: 'string', enum: ['rewrite', 'append'] },
    },
    required: ['device', 'path', 'content'],
  },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_BAD_ARGS', 'E_PATH_DENIED', 'E_DISK_FULL', 'E_TOO_LARGE'],
  class: 'M',
  implemented: true,
  aliasOf: 'fs_write',
} as const satisfies ToolDefinition;

export const GET_CONFIG = {
  name: 'get_config',
  description: 'Read Desktop Commander configuration from a device.',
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

export const bridgeTools = {
  list_device_tools: LIST_DEVICE_TOOLS,
  call_device_tool: CALL_DEVICE_TOOL,
  start_process: START_PROCESS,
  interact_with_process: INTERACT_WITH_PROCESS,
  read_process_output: READ_PROCESS_OUTPUT,
  list_directory: LIST_DIRECTORY,
  read_file: READ_FILE,
  read_multiple_files: READ_MULTIPLE_FILES,
  write_file: WRITE_FILE,
  get_config: GET_CONFIG,
} as const;
