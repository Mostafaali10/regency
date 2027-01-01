import { z } from 'zod';
import { MiB, type ToolDefinition } from '../definition.js';

export const COMPUTER = {
  name: 'computer',
  description: 'Perform a guarded desktop operation.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    action: z.enum(['status', 'doctor', 'observe', 'list_windows', 'plan', 'operation_status', 'cancel', 'release_inputs', 'click', 'invoke', 'set_value', 'type', 'key', 'scroll', 'drag', 'mouse_down', 'mouse_up', 'batch']),
    arguments: z.record(z.string(), z.unknown()).optional(),
    button: z.enum(['left', 'right', 'middle']).optional(),
    combo: z.string().optional(),
    delay_ms: z.int().min(0).max(1000).optional(),
    delta: z.int().optional(),
    duration_ms: z.int().min(0).max(5000).optional(),
    end_x: z.int().min(0).optional(),
    end_y: z.int().min(0).optional(),
    expect: z.record(z.string(), z.unknown()).optional(),
    idempotency_key: z.string().optional(),
    max_hold_ms: z.int().min(250).max(15000).optional(),
    observation_id: z.string().optional(),
    selector: z.record(z.string(), z.unknown()).optional(),
    settle_ms: z.int().min(0).max(5000).optional(),
    steps: z.array(z.record(z.string(), z.unknown())).optional(),
    text: z.string().optional(),
    value: z.string().optional(),
    verify_title_contains: z.string().optional(),
    x: z.int().min(0).optional(),
    y: z.int().min(0).optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const COMPUTER_OBSERVE = {
  name: 'computer_observe',
  description: 'Observe current foreground window and return preview plus an opaque observationId.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: 2 * MiB,
  input: z.object({
    maxHeight: z.int().min(180).max(1200).optional(),
    maxWidth: z.int().min(240).max(1920).optional(),
    quality: z.int().min(20).max(95).optional(),
    semantic: z.boolean().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const COMPUTER_ACT = {
  name: 'computer_act',
  description: 'Perform one preview click from a recent computer_observe frame.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    idempotency_key: z.string(),
    observation_id: z.string(),
    observe: z.boolean().optional(),
    verify_title_contains: z.string().optional(),
    x: z.int().min(0),
    y: z.int().min(0),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const COMPUTER_SEMANTIC_ACT = {
  name: 'computer_semantic_act',
  description: 'Execute bounded exact Windows UIA assert/set/invoke steps with mandatory postconditions from a fresh computer_observe frame.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    idempotency_key: z.string(),
    observation_id: z.string(),
    observe: z.boolean().optional(),
    steps: z.array(z.record(z.string(), z.unknown())),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const COMPUTER_EXECUTE = {
  name: 'computer_execute',
  description: 'Given a recent computer_observe frame, prefer uniquely evidenced UIA invoke with an exact postcondition.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    allow_pixel_fallback: z.boolean().optional(),
    expect: z.record(z.string(), z.unknown()).optional(),
    idempotency_key: z.string(),
    observation_id: z.string(),
    observe: z.boolean().optional(),
    selector: z.record(z.string(), z.unknown()).optional(),
    x: z.int().min(0).optional(),
    y: z.int().min(0).optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const COMPUTER_PLAN = {
  name: 'computer_plan',
  description: 'Choose a verified execution route for Windows, including locked RDP sessions.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    allow_browser_start: z.boolean().optional(),
    alternate_kind: z.enum(['file_read', 'file_write', 'process_run', 'browser']).optional(),
    kind: z.enum(['file_read', 'file_write', 'process_run', 'browser', 'desktop']),
    requires_admin: z.boolean().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const COMPUTER_BACKGROUND_TASK = {
  name: 'computer_background_task',
  description: 'Execute a bounded authorized task without mouse or keyboard, even when Windows is locked.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    command: z.string().optional(),
    idempotency_key: z.string().optional(),
    kind: z.enum(['file_read', 'process_run']),
    path: z.string().optional(),
    requires_admin: z.boolean().optional(),
    shell: z.enum(['powershell', 'cmd']).optional(),
    timeout_ms: z.int().min(1000).max(120000).optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const COMPUTER_CANCEL = {
  name: 'computer_cancel',
  description: 'Cancel a guarded Computer operation by idempotency key.',
  scope: 'execute',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    idempotency_key: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const COMPUTER_RELEASE_INPUTS = {
  name: 'computer_release_inputs',
  description: 'Release input held by the device agent.',
  scope: 'execute',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({}),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const COMPUTER_OPERATION_STATUS = {
  name: 'computer_operation_status',
  description: 'Read the persistent outcome of a guarded device operation.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    idempotency_key: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const COMPUTER_BROWSER_OBSERVE = {
  name: 'computer_browser_observe',
  description: 'Guarded BACKGROUND browser observation.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  cdp: true,
  implemented: false,
  maxPayloadBytes: 2 * MiB,
  input: z.object({
    selector: z.string(),
    tab_id: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const COMPUTER_BROWSER_ACT = {
  name: 'computer_browser_act',
  description: 'Guarded BACKGROUND CDP click/type on one previously observed unique non-password DOM element.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  cdp: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    expect_text_contains: z.string().optional(),
    expect_url_contains: z.string().optional(),
    idempotency_key: z.string(),
    kind: z.enum(['click', 'type']),
    observation_id: z.string(),
    observe: z.boolean().optional(),
    selector: z.string(),
    text: z.string().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const computerTools = {
  computer: COMPUTER,
  computer_observe: COMPUTER_OBSERVE,
  computer_act: COMPUTER_ACT,
  computer_semantic_act: COMPUTER_SEMANTIC_ACT,
  computer_execute: COMPUTER_EXECUTE,
  computer_plan: COMPUTER_PLAN,
  computer_background_task: COMPUTER_BACKGROUND_TASK,
  computer_cancel: COMPUTER_CANCEL,
  computer_release_inputs: COMPUTER_RELEASE_INPUTS,
  computer_operation_status: COMPUTER_OPERATION_STATUS,
  computer_browser_observe: COMPUTER_BROWSER_OBSERVE,
  computer_browser_act: COMPUTER_BROWSER_ACT,
} as const;
