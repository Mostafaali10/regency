import { z } from 'zod';
import { MiB, type ToolDefinition } from '../definition.js';

export const BROWSER_STATUS = {
  name: 'browser_status',
  description: 'Check Regency isolated Chromium CDP status on a device.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  cdp: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({}),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const BROWSER_START = {
  name: 'browser_start',
  description: 'Start or attach to Regency isolated Chromium browser with local CDP control.',
  scope: 'execute',
  class: 'M',
  requiresApproval: false,
  cdp: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    timeout_ms: z.int().optional(),
    url: z.string().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const BROWSER_TABS = {
  name: 'browser_tabs',
  description: 'List controllable browser tabs/targets.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  cdp: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({}),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const BROWSER_NAVIGATE = {
  name: 'browser_navigate',
  description: 'Navigate a CDP-controlled browser tab and wait for DOM readiness.',
  scope: 'execute',
  class: 'M',
  requiresApproval: false,
  cdp: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    newTab: z.boolean().optional(),
    observe: z.boolean().optional(),
    targetId: z.string().optional(),
    timeout_ms: z.int().optional(),
    url: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const BROWSER_TEXT = {
  name: 'browser_text',
  description: 'Read visible page text from the DOM.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  cdp: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    targetId: z.string().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const BROWSER_EVAL = {
  name: 'browser_eval',
  description: 'Evaluate JavaScript in a browser tab through Chrome DevTools Protocol.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  cdp: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    expression: z.string(),
    targetId: z.string().optional(),
    timeout_ms: z.int().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const BROWSER_CLICK = {
  name: 'browser_click',
  description: 'Click a DOM element by CSS selector without screenshots or mouse movement.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  cdp: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    observe: z.boolean().optional(),
    selector: z.string(),
    targetId: z.string().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const BROWSER_TYPE = {
  name: 'browser_type',
  description: 'Set an input value by CSS selector and dispatch input/change events in the DOM.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  cdp: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    observe: z.boolean().optional(),
    selector: z.string(),
    targetId: z.string().optional(),
    text: z.string(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const BROWSER_WAIT_SELECTOR = {
  name: 'browser_wait_selector',
  description: 'Wait locally for a CSS selector to appear, avoiding repeated AI polling.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  cdp: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    poll_ms: z.int().optional(),
    selector: z.string(),
    targetId: z.string().optional(),
    timeout_ms: z.int().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const BROWSER_SCREENSHOT = {
  name: 'browser_screenshot',
  description: 'Capture the browser page through CDP, including beyond the visible viewport.',
  scope: 'read',
  class: 'R',
  requiresApproval: false,
  cdp: true,
  implemented: false,
  maxPayloadBytes: 2 * MiB,
  input: z.object({
    captureBeyondViewport: z.boolean().optional(),
    format: z.enum(['png', 'jpeg']).optional(),
    targetId: z.string().optional(),
    timeout_ms: z.int().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const BROWSER_BATCH = {
  name: 'browser_batch',
  description: 'Execute multiple browser/CDP actions locally in one round trip for high-speed deterministic workflows.',
  scope: 'execute',
  class: 'M',
  requiresApproval: true,
  cdp: true,
  implemented: false,
  maxPayloadBytes: MiB,
  input: z.object({
    continue_on_error: z.boolean().optional(),
    observe: z.boolean().optional(),
    steps: z.array(z.record(z.string(), z.unknown())),
    timeout_ms: z.int().optional(),
  }),
  failureModes: ['E_NOT_IMPLEMENTED'],
} as const satisfies ToolDefinition;

export const browserTools = {
  browser_status: BROWSER_STATUS,
  browser_start: BROWSER_START,
  browser_tabs: BROWSER_TABS,
  browser_navigate: BROWSER_NAVIGATE,
  browser_text: BROWSER_TEXT,
  browser_eval: BROWSER_EVAL,
  browser_click: BROWSER_CLICK,
  browser_type: BROWSER_TYPE,
  browser_wait_selector: BROWSER_WAIT_SELECTOR,
  browser_screenshot: BROWSER_SCREENSHOT,
  browser_batch: BROWSER_BATCH,
} as const;
