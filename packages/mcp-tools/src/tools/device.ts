import { z } from 'zod';
import { KiB, MiB, type ToolDefinition } from '../definition.js';

export const GET_SYSTEM_INFO = {
  name: 'get_system_info',
  description: 'Basic information about the machine: OS, agent version, runtime version, free disk, uptime.',
  scope: 'read',
  requiresApproval: false,
  maxPayloadBytes: 16 * KiB,
  input: z.object({}),
  failureModes: ['E_INTERNAL'],
  class: 'R',
  implemented: true,
} as const satisfies ToolDefinition;

export const LIST_DEVICES = {
  name: 'list_devices',
  description: 'List Regency devices authorized for this account, including offline devices.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({}),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const PING_DEVICE = {
  name: 'ping_device',
  description: 'Measure connectivity to a Regency device.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({}),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const DEVICE_LOCK_STATUS = {
  name: 'device_lock_status',
  description: 'See whether a shared device is currently reserved for a task by any account.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({}),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const ACQUIRE_DEVICE_LOCK = {
  name: 'acquire_device_lock',
  description: 'Create an advisory coordination marker for a task.',
  scope: 'write',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    task_id: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const RELEASE_DEVICE_LOCK = {
  name: 'release_device_lock',
  description: 'Release your advisory task marker.',
  scope: 'write',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    task_id: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const CHECKPOINT_SAVE = {
  name: 'checkpoint_save',
  description: 'Save the confirmed progress of a local task.',
  scope: 'write',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    expected_revision: z.int().min(0),
    file_path: z.string().optional(),
    last_confirmed_step: z.string(),
    next_safe_step: z.string(),
    notes: z.string().optional(),
    status: z.enum(['running', 'paused', 'completed', 'needs_review']),
    task_id: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const CHECKPOINT_GET = {
  name: 'checkpoint_get',
  description: 'Read the latest persisted checkpoint for a task before attempting to resume it.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    task_id: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const CHECKPOINT_LIST = {
  name: 'checkpoint_list',
  description: 'List task checkpoints on this device.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({}),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const SESSION_STATE = {
  name: 'session_state',
  description: 'Report whether the interactive Windows session is locked/unlocked and whether native input is currently available.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({}),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const WINDOWS_ADMIN_STATUS = {
  name: 'windows_admin_status',
  description: 'Check whether the authenticated Regency privileged Windows service is provisioned and list its approved capabilities.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  broker: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({}),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const WINDOWS_ADMIN = {
  name: 'windows_admin',
  description: 'Run an explicitly authorized privileged Windows operation through the local authenticated SYSTEM broker.',
  scope: 'privileged',
  class: 'P',
  requiresApproval: false,
  broker: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    action: z.enum(['service_query', 'service_control', 'process_start', 'file_read_text', 'file_write_text', 'native_interactive']),
    arguments: z.record(z.string(), z.unknown()).optional(),
    timeout_ms: z.int().min(500).max(180000).optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const OFFICE_PROBE = {
  name: 'office_probe',
  description: 'Inspect Microsoft Office applications (Word, Excel, PowerPoint) availability and versions on the target device via COM automation without GUI intervention.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    application: z.enum(['all', 'word', 'excel', 'powerpoint']).optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const COMPUTER_DOCTOR = {
  name: 'computer_doctor',
  description: 'Check device health without making changes.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({}),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const deviceTools = {
  get_system_info: GET_SYSTEM_INFO,
  list_devices: LIST_DEVICES,
  ping_device: PING_DEVICE,
  device_lock_status: DEVICE_LOCK_STATUS,
  acquire_device_lock: ACQUIRE_DEVICE_LOCK,
  release_device_lock: RELEASE_DEVICE_LOCK,
  checkpoint_save: CHECKPOINT_SAVE,
  checkpoint_get: CHECKPOINT_GET,
  checkpoint_list: CHECKPOINT_LIST,
  session_state: SESSION_STATE,
  windows_admin_status: WINDOWS_ADMIN_STATUS,
  windows_admin: WINDOWS_ADMIN,
  office_probe: OFFICE_PROBE,
  computer_doctor: COMPUTER_DOCTOR,
} as const;
