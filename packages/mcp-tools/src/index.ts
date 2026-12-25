import { z } from 'zod';
import type { ErrorCode } from '@regency/protocol';

/**
 * The tool catalogue. One entry per tool, defined once, used by the server's policy
 * checks, by the docs and by the tests. See packages/mcp-tools/README.md.
 *
 * A tool that changes state always needs an approval. There is no "safe write".
 */

export const ToolScope = z.enum(['read', 'write', 'execute']);
export type ToolScope = z.infer<typeof ToolScope>;

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly scope: ToolScope;
  readonly requiresApproval: boolean;
  /** Hard cap for one call. Above it the tool returns E_RANGE_TOO_LARGE. */
  readonly maxPayloadBytes: number;
  readonly input: z.ZodType;
  readonly failureModes: readonly ErrorCode[];
  /** Post-beta tools are not built before P7 and are not part of any beta acceptance test. */
  readonly postBeta: boolean;
}

const KiB = 1024;
const MiB = 1024 * KiB;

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
  postBeta: false,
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
  postBeta: false,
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
  postBeta: false,
} as const satisfies ToolDefinition;

export const GET_SYSTEM_INFO = {
  name: 'get_system_info',
  description: 'Basic information about the machine: OS, agent version, runtime version, free disk, uptime.',
  scope: 'read',
  requiresApproval: false,
  maxPayloadBytes: 16 * KiB,
  input: z.object({}),
  failureModes: ['E_INTERNAL'],
  postBeta: false,
} as const satisfies ToolDefinition;

export const FS_WRITE = {
  name: 'fs_write',
  description: 'Write, create or append one file inside the allowed roots. Needs a device approval only when the target already exists and would be changed: a write to a path that is not there yet runs without a window, and mode "create" on an existing path is refused with E_EXISTS instead of replacing it.',
  scope: 'write',
  requiresApproval: true,
  maxPayloadBytes: 1 * MiB,
  input: z.object({
    path: z.string().min(1),
    content: z.string(),
    mode: z.enum(['create', 'overwrite', 'append']).default('create'),
    create_dirs: z.boolean().default(false),
  }),
  failureModes: ['E_PATH_DENIED', 'E_EXISTS', 'E_TOO_LARGE', 'E_DISK_FULL'],
  postBeta: false,
} as const satisfies ToolDefinition;

export const FS_DELETE = {
  name: 'fs_delete',
  description: 'Move one file or folder to the agent quarantine folder. Needs a device approval, always.',
  scope: 'write',
  requiresApproval: true,
  maxPayloadBytes: 8 * KiB,
  input: z.object({
    path: z.string().min(1),
    recursive: z.boolean().default(false),
  }),
  failureModes: ['E_NOT_FOUND', 'E_PATH_DENIED', 'E_NOT_EMPTY', 'E_QUARANTINE_FAILED'],
  postBeta: false,
} as const satisfies ToolDefinition;

export const RUN_COMMAND = {
  name: 'run_command',
  description: 'Run one program with an argument list, no shell. Needs a device approval for every call.',
  scope: 'execute',
  requiresApproval: true,
  maxPayloadBytes: 1 * MiB,
  input: z.object({
    program: z.string().min(1),
    args: z.array(z.string()).default([]),
    cwd: z.string().min(1),
    timeout_s: z.number().int().positive().max(120).default(30),
  }),
  failureModes: ['E_TIMEOUT', 'E_SPAWN_FAILED', 'E_CWD_DENIED', 'E_TOO_LARGE'],
  postBeta: false,
} as const satisfies ToolDefinition;

// Post-beta. Not built before P7, not counted in any beta acceptance test.

export const UI_CLICK = {
  name: 'ui_click',
  description: 'Click an element or a coordinate in a named window.',
  scope: 'execute',
  requiresApproval: true,
  maxPayloadBytes: 16 * KiB,
  input: z.object({
    window: z.string().min(1),
    element: z.string().min(1).optional(),
    coords: z.object({ x: z.number().int(), y: z.number().int() }).optional(),
  }),
  failureModes: ['E_WINDOW_NOT_FOUND', 'E_ELEMENT_NOT_FOUND'],
  postBeta: true,
} as const satisfies ToolDefinition;

export const UI_TYPE = {
  name: 'ui_type',
  description: 'Type text into a field of a named window.',
  scope: 'execute',
  requiresApproval: true,
  maxPayloadBytes: 64 * KiB,
  input: z.object({
    text: z.string().min(1),
    target: z.string().min(1),
  }),
  failureModes: ['E_FOCUS_LOST', 'E_TARGET_GONE'],
  postBeta: true,
} as const satisfies ToolDefinition;

export const SCREENSHOT = {
  name: 'screenshot',
  description: 'Capture the screen or one window as an inline image.',
  scope: 'read',
  requiresApproval: false,
  maxPayloadBytes: 2 * MiB,
  input: z.object({
    region: z.enum(['full', 'window']).default('window'),
    format: z.enum(['png', 'jpeg']).default('png'),
  }),
  failureModes: ['E_CAPTURE_FAILED', 'E_NO_SESSION', 'E_RANGE_TOO_LARGE', 'E_TOO_LARGE'],
  postBeta: true,
} as const satisfies ToolDefinition;

export const TOOLS = {
  fs_read: FS_READ,
  fs_list: FS_LIST,
  search_files: SEARCH_FILES,
  get_system_info: GET_SYSTEM_INFO,
  fs_write: FS_WRITE,
  fs_delete: FS_DELETE,
  run_command: RUN_COMMAND,
  ui_click: UI_CLICK,
  ui_type: UI_TYPE,
  screenshot: SCREENSHOT,
} as const satisfies Record<string, ToolDefinition>;

export type ToolName = keyof typeof TOOLS;

/** The beta catalogue: everything that is not marked post-beta. */
export const BETA_TOOLS: readonly ToolDefinition[] = Object.values(TOOLS).filter((tool) => !tool.postBeta);

/** Every tool, in catalogue order. */
export const ALL_TOOLS: readonly ToolDefinition[] = Object.values(TOOLS);

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(TOOLS, name);
}

/** The definition for a tool, or undefined when the name is not in the catalogue. */
export function getTool(name: string): ToolDefinition | undefined {
  return isToolName(name) ? TOOLS[name] : undefined;
}

/** Approval is required for anything that changes state, and for anything unknown. */
export function requiresApproval(name: string): boolean {
  const tool = getTool(name);
  return tool ? tool.requiresApproval : true;
}

/** The scope a token must carry to call this tool, or undefined when the tool is unknown. */
export function requiredScope(name: string): ToolScope | undefined {
  return getTool(name)?.scope;
}

export function toolsByScope(scope: ToolScope): readonly ToolDefinition[] {
  return ALL_TOOLS.filter((tool) => tool.scope === scope);
}
