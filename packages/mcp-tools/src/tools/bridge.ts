import { z } from 'zod';
import { MiB, type ToolDefinition } from '../definition.js';

export const LIST_DEVICE_TOOLS = {
  name: 'list_device_tools',
  description: 'List implemented device tools.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({}),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const CALL_DEVICE_TOOL = {
  name: 'call_device_tool',
  description: 'Invoke a named tool in the closed device registry.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    arguments: z.record(z.string(), z.unknown()).optional(),
    tool: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const START_PROCESS = {
  name: 'start_process',
  description: 'Start a terminal command or interactive process on a device.',
  scope: 'execute',
  class: 'M',
  requiresApproval: false,
  aliasOf: 'process_start',
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    command: z.string(),
    shell: z.string().optional(),
    timeout_ms: z.int().optional(),
    verbose_timing: z.boolean().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const INTERACT_WITH_PROCESS = {
  name: 'interact_with_process',
  description: 'Resolve the process ID to a session, send input and read the response.',
  scope: 'execute',
  class: 'M',
  requiresApproval: false,
  aliasOf: 'process_write',
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    input: z.string(),
    pid: z.int(),
    timeout_ms: z.int().optional(),
    verbose_timing: z.boolean().optional(),
    wait_for_prompt: z.boolean().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const READ_PROCESS_OUTPUT = {
  name: 'read_process_output',
  description: 'Read buffered or new output from a running process.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  aliasOf: 'process_read',
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    length: z.int().optional(),
    offset: z.int().optional(),
    pid: z.int(),
    timeout_ms: z.int().optional(),
    verbose_timing: z.boolean().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const LIST_DIRECTORY = {
  name: 'list_directory',
  description: 'List files and folders on a device.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  aliasOf: 'fs_list',
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    depth: z.int().min(1).max(10).optional(),
    path: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const READ_FILE = {
  name: 'read_file',
  description: 'Read a file under an allowed root.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  aliasOf: 'fs_read',
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    isUrl: z.boolean().optional(),
    length: z.int().optional(),
    offset: z.int().optional(),
    options: z.record(z.string(), z.unknown()).optional(),
    path: z.string(),
    range: z.string().optional(),
    sheet: z.string().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const READ_MULTIPLE_FILES = {
  name: 'read_multiple_files',
  description: 'Read several files from a device in one call.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    paths: z.array(z.string()),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const WRITE_FILE = {
  name: 'write_file',
  description: 'Create, rewrite or append a file on a device.',
  scope: 'write',
  class: 'M',
  requiresApproval: false,
  aliasOf: 'fs_write',
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    content: z.string(),
    mode: z.enum(['rewrite', 'append']).optional(),
    path: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const GET_CONFIG = {
  name: 'get_config',
  description: 'Read agent settings with secrets redacted.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({}),
  failureModes: ['E_NOT_IMPLEMENTED'],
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
