import type { ToolDefinition } from '../definition.js';

/**
 * Definitions in this file are the YourHand baseline, restored verbatim under D27: name,
 * description, inputSchema, annotations, execution and securitySchemes match the owner's
 * tools/list response exactly. Only the icon is Regency's. Do not reword them.
 *
 * The seven tools YourHand does not have keep Regency's own definitions, and their
 * descriptions are the ones that ship.
 */

export const FS_STAT = {
  name: 'fs_stat',
  description: 'Get native filesystem metadata directly from YourHand.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      path: { type: 'string' },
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
  failureModes: ['E_PATH_DENIED', 'E_FILE_UNREADABLE'],
  class: 'R',
  implemented: true,
} as const satisfies ToolDefinition;

export const FS_LIST = {
  name: 'fs_list',
  description: 'List a directory directly through YourHand native filesystem.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      path: { type: 'string' },
    },
    required: ['device', 'path'],
  },
  annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.read',
  maxPayloadBytes: 262144,
  failureModes: ['E_PATH_DENIED', 'E_NOT_DIR', 'E_LIMIT'],
  class: 'R',
  implemented: true,
} as const satisfies ToolDefinition;

export const FS_READ_TEXT = {
  name: 'fs_read_text',
  description: 'Read a text file directly with offset and bounded byte length.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      path: { type: 'string' },
      offset: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
      length: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
      max_bytes: { type: 'integer', minimum: 1, maximum: 20971520 },
      encoding: { type: 'string' },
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
  failureModes: ['E_PATH_DENIED', 'E_NOT_FOUND', 'E_RANGE_TOO_LARGE', 'E_NOT_TEXT'],
  class: 'R',
  implemented: true,
  aliasOf: 'fs_read',
} as const satisfies ToolDefinition;

export const FS_READ_BINARY = {
  name: 'fs_read_binary',
  description: 'Read a bounded binary file directly as base64.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      path: { type: 'string' },
      max_bytes: { type: 'integer', minimum: 1, maximum: 20971520 },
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
  failureModes: ['E_PATH_DENIED', 'E_NOT_FOUND', 'E_RANGE_TOO_LARGE'],
  class: 'R',
  implemented: true,
  aliasOf: 'fs_read',
} as const satisfies ToolDefinition;

export const FS_WRITE_TEXT = {
  name: 'fs_write_text',
  description: 'Create, overwrite or append a text file directly through YourHand.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      path: { type: 'string' },
      text: { type: 'string' },
      append: { type: 'boolean' },
      encoding: { type: 'string' },
      create_parents: { type: 'boolean' },
    },
    required: ['device', 'path', 'text'],
  },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_PATH_DENIED', 'E_EXISTS', 'E_TOO_LARGE'],
  class: 'M',
  implemented: true,
  aliasOf: 'fs_write',
} as const satisfies ToolDefinition;

export const FS_WRITE_BINARY = {
  name: 'fs_write_binary',
  description: 'Create, overwrite or append a binary file from base64 directly through YourHand.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      path: { type: 'string' },
      base64: { type: 'string' },
      append: { type: 'boolean' },
      create_parents: { type: 'boolean' },
    },
    required: ['device', 'path', 'base64'],
  },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_PATH_DENIED', 'E_EXISTS', 'E_RANGE_TOO_LARGE', 'E_BAD_ARGS'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const FS_MKDIR = {
  name: 'fs_mkdir',
  description: 'Create a directory directly through YourHand.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      path: { type: 'string' },
      recursive: { type: 'boolean' },
    },
    required: ['device', 'path'],
  },
  annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_PATH_DENIED', 'E_EXISTS', 'E_NOT_FOUND'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const FS_MOVE = {
  name: 'fs_move',
  description: 'Move or rename a filesystem item directly through YourHand.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      path: { type: 'string' },
      destination: { type: 'string' },
      create_parents: { type: 'boolean' },
    },
    required: ['device', 'path', 'destination'],
  },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 16384,
  failureModes: ['E_PATH_DENIED', 'E_EXISTS', 'E_NOT_FOUND', 'E_TOO_LARGE', 'E_INTERNAL'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const FS_COPY = {
  name: 'fs_copy',
  description: 'Copy a file or directory directly through YourHand.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      path: { type: 'string' },
      destination: { type: 'string' },
      recursive: { type: 'boolean' },
      force: { type: 'boolean' },
      create_parents: { type: 'boolean' },
    },
    required: ['device', 'path', 'destination'],
  },
  annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_PATH_DENIED', 'E_NOT_FOUND', 'E_EXISTS', 'E_BAD_ARGS'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const FS_REMOVE = {
  name: 'fs_remove',
  description: 'Remove a file or directory directly through YourHand.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      path: { type: 'string' },
      recursive: { type: 'boolean' },
      force: { type: 'boolean' },
    },
    required: ['device', 'path'],
  },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_PATH_DENIED', 'E_NOT_FOUND'],
  class: 'M',
  implemented: true,
  aliasOf: 'fs_delete',
} as const satisfies ToolDefinition;

export const FS_SEARCH = {
  name: 'fs_search',
  description: 'Search filenames/paths recursively on the device without Desktop Commander.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      path: { type: 'string' },
      query: { type: 'string' },
      max_results: { type: 'integer', minimum: 1, maximum: 5000 },
      max_depth: { type: 'integer', minimum: 0, maximum: 64 },
      include_dirs: { type: 'boolean' },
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
  failureModes: ['E_PATH_DENIED', 'E_NOT_FOUND'],
  class: 'R',
  implemented: true,
  aliasOf: 'search_files',
} as const satisfies ToolDefinition;

export const FS_READ = {
  name: 'fs_read',
  description: 'Read one file inside the allowed roots, or one range of it. Returns path, offset, byte count, the file total size, sha256 of the whole file and the content. A file larger than max_bytes is refused with E_RANGE_TOO_LARGE until a range is asked for with offset.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      path: { type: 'string', minLength: 1 },
      encoding: { type: 'string', enum: ['utf8', 'base64'], default: 'utf8' },
      max_bytes: { type: 'integer', minimum: 1, maximum: 1048576, default: 1048576 },
      offset: { type: 'integer', minimum: 0 },
    },
    required: ['path'],
  },
  annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.read',
  maxPayloadBytes: 1048576,
  failureModes: ['E_NOT_FOUND', 'E_PATH_DENIED', 'E_RANGE_TOO_LARGE', 'E_TOO_LARGE', 'E_NOT_TEXT'],
  class: 'R',
  implemented: true,
} as const satisfies ToolDefinition;

export const SEARCH_FILES = {
  name: 'search_files',
  description: 'Search by file name or inside file content under a root.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      root: { type: 'string', minLength: 1 },
      pattern: { type: 'string', minLength: 1 },
      mode: { type: 'string', enum: ['name', 'content'], default: 'name' },
      max_results: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
    },
    required: ['root', 'pattern'],
  },
  annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.read',
  maxPayloadBytes: 524288,
  failureModes: ['E_PATH_DENIED', 'E_BAD_PATTERN', 'E_TIMEOUT'],
  class: 'R',
  implemented: true,
} as const satisfies ToolDefinition;

export const FS_WRITE = {
  name: 'fs_write',
  description: 'Write, create or append one file inside the allowed roots. Write permission is granted at consent and managed in the dashboard. No local prompt. Create never replaces an existing file.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      path: { type: 'string', minLength: 1 },
      content: { type: 'string' },
      mode: { type: 'string', enum: ['create', 'overwrite', 'append'], default: 'create' },
      create_dirs: { type: 'boolean', default: false },
    },
    required: ['path', 'content'],
  },
  annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_PATH_DENIED', 'E_EXISTS', 'E_TOO_LARGE', 'E_DISK_FULL'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const FS_DELETE = {
  name: 'fs_delete',
  description: 'Move one file or folder to the agent quarantine folder. The delete is a move: nothing is destroyed, and the quarantined copy can be restored by hand.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: { path: { type: 'string', minLength: 1 }, recursive: { type: 'boolean', default: false } },
    required: ['path'],
  },
  annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 8192,
  failureModes: ['E_NOT_FOUND', 'E_PATH_DENIED', 'E_NOT_EMPTY', 'E_QUARANTINE_FAILED'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const filesTools = {
  fs_stat: FS_STAT,
  fs_list: FS_LIST,
  fs_read_text: FS_READ_TEXT,
  fs_read_binary: FS_READ_BINARY,
  fs_write_text: FS_WRITE_TEXT,
  fs_write_binary: FS_WRITE_BINARY,
  fs_mkdir: FS_MKDIR,
  fs_move: FS_MOVE,
  fs_copy: FS_COPY,
  fs_remove: FS_REMOVE,
  fs_search: FS_SEARCH,
  fs_read: FS_READ,
  search_files: SEARCH_FILES,
  fs_write: FS_WRITE,
  fs_delete: FS_DELETE,
} as const;
