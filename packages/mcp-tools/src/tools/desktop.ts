import { z } from 'zod';
import { KiB, MiB, type ToolDefinition } from '../definition.js';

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
  class: 'M',
  implemented: false,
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
  class: 'M',
  implemented: false,
} as const satisfies ToolDefinition;

export const SCREENSHOT = {
  name: 'screenshot',
  description: 'Capture the full desktop or a specific window and return the actual image (JPEG unless you pass format "png").',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: 2 * MiB,
  input: z.object({
    format: z.enum(['png', 'jpeg', 'jpg']).optional(),
    hwnd: z.number().optional(),
    keep: z.boolean().optional(),
    maxHeight: z.int().min(180).max(4320).optional(),
    maxWidth: z.int().min(240).max(7680).optional(),
    pid: z.int().optional(),
    quality: z.int().min(20).max(95).optional(),
    region: z.object({ x: z.int(), y: z.int(), width: z.int().min(8).max(16000), height: z.int().min(8).max(16000) }).optional(),
    titleContains: z.string().optional(),
    window: z.boolean().optional(),
  }),
  failureModes: ['E_CAPTURE_FAILED', 'E_NO_SESSION', 'E_RANGE_TOO_LARGE', 'E_TOO_LARGE'],
} as const satisfies ToolDefinition;

export const OBSERVE_DESKTOP = {
  name: 'observe_desktop',
  description: 'Detect the current foreground/modal window, return a compact semantic UI snapshot and a lightweight window screenshot in one round trip.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: 2 * MiB,
  input: z.object({
    autoRetarget: z.boolean().optional(),
    hwnd: z.number().optional(),
    maxHeight: z.int().min(180).max(1200).optional(),
    maxWidth: z.int().min(240).max(1920).optional(),
    quality: z.int().min(20).max(95).optional(),
    semantic: z.boolean().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const CLICK_PREVIEW = {
  name: 'click_preview',
  description: 'Click using coordinates from the latest observe_desktop preview image.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    button: z.enum(['left', 'right', 'middle']).optional(),
    count: z.int().min(1).max(5).optional(),
    hwnd: z.number().optional(),
    imageHeight: z.int().min(1),
    imageWidth: z.int().min(1),
    kind: z.enum(['click', 'double', 'move']).optional(),
    observe: z.boolean().optional(),
    x: z.int().min(0),
    y: z.int().min(0),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const FOREGROUND_WINDOW = {
  name: 'foreground_window',
  description: 'Get the current foreground window.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({}),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const LIST_WINDOWS = {
  name: 'list_windows',
  description: 'List top-level windows with HWND, PID, title, process and bounds.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    pid: z.int().optional(),
    visibleOnly: z.boolean().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const FOCUS_WINDOW = {
  name: 'focus_window',
  description: 'Bring a window to the foreground by HWND, PID, exact title or title substring.',
  scope: 'execute',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    hwnd: z.number().optional(),
    observe: z.boolean().optional(),
    pid: z.int().optional(),
    settleMs: z.int().optional(),
    settle_ms: z.int().min(0).max(5000).optional(),
    title: z.string().optional(),
    titleContains: z.string().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const WAIT_WINDOW = {
  name: 'wait_window',
  description: 'Wait locally until a matching window appears, avoiding repeated AI polling.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    pid: z.int().optional(),
    pollMs: z.int().min(20).max(5000).optional(),
    timeoutMs: z.int().min(100).max(180000).optional(),
    title: z.string().optional(),
    titleContains: z.string().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const UI_TREE = {
  name: 'ui_tree',
  description: 'Read the Windows UI Automation tree, without screenshots.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    hwnd: z.number().optional(),
    limit: z.int().min(1).max(3000).optional(),
    pid: z.int().optional(),
    titleContains: z.string().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const UI_FIND = {
  name: 'ui_find',
  description: 'Find UI elements by name, partial name, automation id, control type or class name.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    automationId: z.string().optional(),
    className: z.string().optional(),
    controlType: z.string().optional(),
    hwnd: z.number().optional(),
    limit: z.int().min(1).max(100).optional(),
    name: z.string().optional(),
    nameContains: z.string().optional(),
    pid: z.int().optional(),
    titleContains: z.string().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const UI_INVOKE = {
  name: 'ui_invoke',
  description: 'Invoke a UI Automation element; falls back to a native click on its bounds.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    automationId: z.string().optional(),
    className: z.string().optional(),
    controlType: z.string().optional(),
    hwnd: z.number().optional(),
    name: z.string().optional(),
    nameContains: z.string().optional(),
    observe: z.boolean().optional(),
    pid: z.int().optional(),
    settle_ms: z.int().min(0).max(5000).optional(),
    titleContains: z.string().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const UI_SET_VALUE = {
  name: 'ui_set_value',
  description: 'Set the value of a UI Automation edit field; falls back to focus/select/type.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    automationId: z.string().optional(),
    className: z.string().optional(),
    controlType: z.string().optional(),
    hwnd: z.number().optional(),
    name: z.string().optional(),
    nameContains: z.string().optional(),
    observe: z.boolean().optional(),
    pid: z.int().optional(),
    settle_ms: z.int().min(0).max(5000).optional(),
    titleContains: z.string().optional(),
    value: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const SEMANTIC_SNAPSHOT = {
  name: 'semantic_snapshot',
  description: 'Return a compact Windows UI Automation control snapshot for one window without a screenshot.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: 2 * MiB,
  input: z.object({
    hwnd: z.number().optional(),
    pid: z.int().optional(),
    requireForeground: z.boolean().optional(),
    title: z.string().optional(),
    titleContains: z.string().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const SEMANTIC_BATCH = {
  name: 'semantic_batch',
  description: 'Run 1-20 UIA assert/set/invoke steps locally with exact postconditions and no automatic replay.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    hwnd: z.number().optional(),
    observe: z.boolean().optional(),
    pid: z.int().optional(),
    requireForeground: z.boolean().optional(),
    steps: z.array(z.record(z.string(), z.unknown())),
    title: z.string().optional(),
    titleContains: z.string().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const MOUSE = {
  name: 'mouse',
  description: 'Move or click the native mouse immediately.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    button: z.enum(['left', 'right', 'middle']).optional(),
    coords: z.enum(['image', 'screen']).optional(),
    count: z.int().min(1).max(5).optional(),
    ignore_user_activity: z.boolean().optional(),
    kind: z.enum(['move', 'click', 'double']).optional(),
    observe: z.boolean().optional(),
    settle_ms: z.int().min(0).max(5000).optional(),
    x: z.int(),
    y: z.int(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const SCROLL = {
  name: 'scroll',
  description: 'Send native mouse-wheel input.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    coords: z.enum(['image', 'screen']).optional(),
    delta: z.int().optional(),
    ignore_user_activity: z.boolean().optional(),
    observe: z.boolean().optional(),
    settle_ms: z.int().min(0).max(5000).optional(),
    x: z.int().optional(),
    y: z.int().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const HOTKEY = {
  name: 'hotkey',
  description: 'Send a native keyboard shortcut such as CTRL+S or ALT+F4.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    combo: z.string(),
    ignore_user_activity: z.boolean().optional(),
    observe: z.boolean().optional(),
    settleMs: z.int().optional(),
    settle_ms: z.int().min(0).max(5000).optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const TYPE_TEXT = {
  name: 'type_text',
  description: 'Type Unicode text through native keyboard input.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    delayMs: z.int().min(0).max(1000).optional(),
    ignore_user_activity: z.boolean().optional(),
    observe: z.boolean().optional(),
    settle_ms: z.int().min(0).max(5000).optional(),
    text: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const CLIPBOARD_GET = {
  name: 'clipboard_get',
  description: 'Read text from the Windows clipboard.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({}),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const CLIPBOARD_SET = {
  name: 'clipboard_set',
  description: 'Set text on the Windows clipboard.',
  scope: 'write',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    text: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const LAUNCH_APP = {
  name: 'launch_app',
  description: 'Launch an application or document through Windows.',
  scope: 'execute',
  class: 'M',
  requiresApproval: false,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    arguments: z.string().optional(),
    file: z.string(),
    observe: z.boolean().optional(),
    settle_ms: z.int().min(0).max(5000).optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const NATIVE_CALL = {
  name: 'native_call',
  description: 'Call a fast Regency native desktop action on a connected device.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    action: z.enum(['ping', 'list_windows', 'foreground', 'focus_window', 'close_window', 'mouse', 'scroll', 'hotkey', 'type_text', 'clipboard_get', 'clipboard_set', 'screenshot', 'ui_tree', 'ui_find', 'ui_invoke', 'ui_set_value', 'semantic_snapshot', 'semantic_batch', 'wait_window', 'launch', 'sleep', 'session_state', 'desktop_context']),
    arguments: z.record(z.string(), z.unknown()).optional(),
    observe: z.boolean().optional(),
    timeout_ms: z.int().min(500).max(180000).optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const NATIVE_BATCH = {
  name: 'native_batch',
  description: 'Execute many native desktop actions locally on the device in one round trip.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  aliasOf: 'desktop_batch',
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    continue_on_error: z.boolean().optional(),
    observe: z.boolean().optional(),
    steps: z.array(z.record(z.string(), z.unknown())),
    timeout_ms: z.int().min(500).max(180000).optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const DESKTOP_BATCH = {
  name: 'desktop_batch',
  description: 'Execute many native desktop actions locally in one round trip, then return one final screenshot.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  implemented: false,
  maxPayloadBytes: 2 * MiB,
  input: z.object({
    continue_on_error: z.boolean().optional(),
    coords: z.enum(['image', 'screen']).optional(),
    screenshot: z.record(z.string(), z.unknown()).optional(),
    steps: z.array(z.record(z.string(), z.unknown())),
    timeout_ms: z.int().min(500).max(180000).optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const desktopTools = {
  ui_click: UI_CLICK,
  ui_type: UI_TYPE,
  screenshot: SCREENSHOT,
  observe_desktop: OBSERVE_DESKTOP,
  click_preview: CLICK_PREVIEW,
  foreground_window: FOREGROUND_WINDOW,
  list_windows: LIST_WINDOWS,
  focus_window: FOCUS_WINDOW,
  wait_window: WAIT_WINDOW,
  ui_tree: UI_TREE,
  ui_find: UI_FIND,
  ui_invoke: UI_INVOKE,
  ui_set_value: UI_SET_VALUE,
  semantic_snapshot: SEMANTIC_SNAPSHOT,
  semantic_batch: SEMANTIC_BATCH,
  mouse: MOUSE,
  scroll: SCROLL,
  hotkey: HOTKEY,
  type_text: TYPE_TEXT,
  clipboard_get: CLIPBOARD_GET,
  clipboard_set: CLIPBOARD_SET,
  launch_app: LAUNCH_APP,
  native_call: NATIVE_CALL,
  native_batch: NATIVE_BATCH,
  desktop_batch: DESKTOP_BATCH,
} as const;
