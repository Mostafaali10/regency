import { z } from 'zod';
import { KiB, MiB, type ToolDefinition } from '../definition.js';

export const FS_READ = {
  name: 'fs_read',
  description: 'Read one file inside the allowed roots, or one range of it. Returns path, offset, byte count, the file total size, sha256 of the whole file and the content. A file larger than max_bytes is refused with E_RANGE_TOO_LARGE until a range is asked for with offset.',
  scope: 'read',
  requiresApproval: false,
  maxPayloadBytes: 1 * MiB,
  input: z.object({
    path: z.string().min(1),
    encoding: z.enum(['utf8', 'base64']).default('utf8'),
    max_bytes: z.number().int().positive().max(1 * MiB).default(1 * MiB),
    offset: z.number().int().min(0).optional(),
  }),
  failureModes: ['E_NOT_FOUND', 'E_PATH_DENIED', 'E_RANGE_TOO_LARGE', 'E_TOO_LARGE', 'E_NOT_TEXT'],
  class: 'R',
  implemented: true,
} as const satisfies ToolDefinition;

export const FS_LIST = {
  name: 'fs_list',
  description: 'List a directory inside the allowed roots.',
  scope: 'read',
  requiresApproval: false,
  maxPayloadBytes: 256 * KiB,
  input: z.object({
    path: z.string().min(1),
    depth: z.number().int().min(1).max(3).default(1),
    limit: z.number().int().positive().max(500).default(200),
  }),
  failureModes: ['E_PATH_DENIED', 'E_NOT_DIR', 'E_LIMIT'],
  class: 'R',
  implemented: true,
} as const satisfies ToolDefinition;

export const SEARCH_FILES = {
  name: 'search_files',
  description: 'Search by file name or inside file content under a root.',
  scope: 'read',
  requiresApproval: false,
  maxPayloadBytes: 512 * KiB,
  input: z.object({
    root: z.string().min(1),
    pattern: z.string().min(1),
    mode: z.enum(['name', 'content']).default('name'),
    max_results: z.number().int().positive().max(100).default(50),
  }),
  failureModes: ['E_PATH_DENIED', 'E_BAD_PATTERN', 'E_TIMEOUT'],
  class: 'R',
  implemented: true,
} as const satisfies ToolDefinition;

export const FS_WRITE = {
  name: 'fs_write',
  description: 'Write, create or append one file inside the allowed roots. Write permission is granted at consent and managed in the dashboard. No local prompt. Create never replaces an existing file.',
  scope: 'write',
  requiresApproval: false,
  maxPayloadBytes: 1 * MiB,
  input: z.object({
    path: z.string().min(1),
    content: z.string(),
    mode: z.enum(['create', 'overwrite', 'append']).default('create'),
    create_dirs: z.boolean().default(false),
  }),
  failureModes: ['E_PATH_DENIED', 'E_EXISTS', 'E_TOO_LARGE', 'E_DISK_FULL'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const FS_DELETE = {
  name: 'fs_delete',
  description: 'Move one file or folder to the agent quarantine folder. Requires local approval on the device for every delete.',
  scope: 'write',
  requiresApproval: true,
  maxPayloadBytes: 8 * KiB,
  input: z.object({
    path: z.string().min(1),
    recursive: z.boolean().default(false),
  }),
  failureModes: ['E_NOT_FOUND', 'E_PATH_DENIED', 'E_NOT_EMPTY', 'E_QUARANTINE_FAILED'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const FS_STAT = {
  name: 'fs_stat',
  description: 'Get native filesystem metadata from Regency.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    path: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const FS_READ_TEXT = {
  name: 'fs_read_text',
  description: 'Read a text file with offset and bounded byte length.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  aliasOf: 'fs_read',
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    encoding: z.string().optional(),
    length: z.int().min(0).optional(),
    max_bytes: z.int().min(1).max(20971520).optional(),
    offset: z.int().min(0).optional(),
    path: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const FS_READ_BINARY = {
  name: 'fs_read_binary',
  description: 'Read a bounded binary file as base64.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  aliasOf: 'fs_read',
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    max_bytes: z.int().min(1).max(20971520).optional(),
    path: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const FS_WRITE_TEXT = {
  name: 'fs_write_text',
  description: 'Create, overwrite or append a text file.',
  scope: 'write',
  class: 'M',
  requiresApproval: false,
  aliasOf: 'fs_write',
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    append: z.boolean().optional(),
    create_parents: z.boolean().optional(),
    encoding: z.string().optional(),
    path: z.string(),
    text: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const FS_WRITE_BINARY = {
  name: 'fs_write_binary',
  description: 'Create, overwrite or append a binary file from base64.',
  scope: 'write',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    append: z.boolean().optional(),
    base64: z.string(),
    create_parents: z.boolean().optional(),
    path: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const FS_MKDIR = {
  name: 'fs_mkdir',
  description: 'Create a directory.',
  scope: 'write',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    path: z.string(),
    recursive: z.boolean().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const FS_MOVE = {
  name: 'fs_move',
  description: 'Move or rename a file or folder within one allowed root after local approval. Never replaces an existing destination.',
  scope: 'write',
  class: 'M',
  requiresApproval: true,
  implemented: true,
  maxPayloadBytes: 16 * KiB,
  input: z.object({
    path: z.string().min(1),
    destination: z.string().min(1),
    create_parents: z.boolean().default(false),
  }),
  failureModes: ['E_PATH_DENIED', 'E_EXISTS', 'E_NOT_FOUND', 'E_APPROVAL_REQUIRED', 'E_APPROVAL_DENIED', 'E_TOO_LARGE', 'E_INTERNAL'],
} as const satisfies ToolDefinition;

export const FS_COPY = {
  name: 'fs_copy',
  description: 'Copy a file or directory.',
  scope: 'write',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    create_parents: z.boolean().optional(),
    destination: z.string(),
    force: z.boolean().optional(),
    path: z.string(),
    recursive: z.boolean().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const FS_REMOVE = {
  name: 'fs_remove',
  description: 'Move a file or directory into quarantine.',
  scope: 'write',
  class: 'M',
  requiresApproval: true,
  aliasOf: 'fs_delete',
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    force: z.boolean().optional(),
    path: z.string(),
    recursive: z.boolean().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const FS_SEARCH = {
  name: 'fs_search',
  description: 'Search file names and paths under an allowed root.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  aliasOf: 'search_files',
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    include_dirs: z.boolean().optional(),
    max_depth: z.int().min(0).max(64).optional(),
    max_results: z.int().min(1).max(5000).optional(),
    path: z.string(),
    query: z.string().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const filesTools = {
  fs_read: FS_READ,
  fs_list: FS_LIST,
  search_files: SEARCH_FILES,
  fs_write: FS_WRITE,
  fs_delete: FS_DELETE,
  fs_stat: FS_STAT,
  fs_read_text: FS_READ_TEXT,
  fs_read_binary: FS_READ_BINARY,
  fs_write_text: FS_WRITE_TEXT,
  fs_write_binary: FS_WRITE_BINARY,
  fs_mkdir: FS_MKDIR,
  fs_move: FS_MOVE,
  fs_copy: FS_COPY,
  fs_remove: FS_REMOVE,
  fs_search: FS_SEARCH,
} as const;
