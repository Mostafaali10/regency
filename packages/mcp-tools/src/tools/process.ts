import { z } from 'zod';
import { MiB, type ToolDefinition } from '../definition.js';

export const RUN_COMMAND = {
  name: 'run_command',
  description: 'Run one program with an argument list, no shell. Execute permission is granted at consent and managed in the dashboard. No local prompt.',
  scope: 'execute',
  requiresApproval: false,
  maxPayloadBytes: 1 * MiB,
  input: z.object({
    program: z.string().min(1),
    args: z.array(z.string()).default([]),
    cwd: z.string().min(1),
    timeout_s: z.number().int().positive().max(120).default(30),
  }),
  failureModes: ['E_TIMEOUT', 'E_SPAWN_FAILED', 'E_CWD_DENIED', 'E_TOO_LARGE'],
  class: 'M',
  implemented: true,
} as const satisfies ToolDefinition;

export const EXEC_COMMAND = {
  name: 'exec_command',
  description: 'Execute a one-shot PowerShell or cmd command through Regency.',
  scope: 'execute',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    background: z.boolean().optional(),
    command: z.string(),
    cwd: z.string().optional(),
    max_bytes: z.int().min(1024).max(20971520).optional(),
    shell: z.enum(['powershell', 'cmd']).optional(),
    timeout_ms: z.int().min(500).max(300000).optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const PROCESS_START = {
  name: 'process_start',
  description: 'Start a native Regency-managed process session.',
  scope: 'execute',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    arguments: z.array(z.string()).optional(),
    command: z.string().optional(),
    cwd: z.string().optional(),
    executable: z.string().optional(),
    interactive: z.boolean().optional(),
    shell: z.enum(['powershell', 'cmd']).optional(),
    show_window: z.boolean().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const PROCESS_SESSIONS = {
  name: 'process_sessions',
  description: 'List Regency-managed process sessions.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({}),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const PROCESS_READ = {
  name: 'process_read',
  description: 'Read incremental buffered stdout/stderr from a Regency process session.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    offset: z.int().min(0).optional(),
    session_id: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const PROCESS_WRITE = {
  name: 'process_write',
  description: 'Write stdin to a Regency interactive process session.',
  scope: 'execute',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    input: z.string(),
    session_id: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const PROCESS_KILL = {
  name: 'process_kill',
  description: 'Terminate a Regency-managed process session.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    session_id: z.string(),
    signal: z.string().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const PROCESS_CLOSE_STDIN = {
  name: 'process_close_stdin',
  description: 'Close stdin for a Regency-managed process session.',
  scope: 'execute',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    session_id: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const PROCESS_FORGET = {
  name: 'process_forget',
  description: 'Forget a completed Regency process session and release its buffered history.',
  scope: 'execute',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    force: z.boolean().optional(),
    session_id: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const processTools = {
  run_command: RUN_COMMAND,
  exec_command: EXEC_COMMAND,
  process_start: PROCESS_START,
  process_sessions: PROCESS_SESSIONS,
  process_read: PROCESS_READ,
  process_write: PROCESS_WRITE,
  process_kill: PROCESS_KILL,
  process_close_stdin: PROCESS_CLOSE_STDIN,
  process_forget: PROCESS_FORGET,
} as const;
