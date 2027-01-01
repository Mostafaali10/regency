import type { ToolDefinition } from '../definition.js';

/**
 * Definitions in this file are the YourHand baseline, restored verbatim under D27: name,
 * description, inputSchema, annotations, execution and securitySchemes match the owner's
 * tools/list response exactly. Only the icon is Regency's. Do not reword them.
 *
 * The seven tools YourHand does not have keep Regency's own definitions, and their
 * descriptions are the ones that ship.
 */

export const BROWSER_STATUS = {
  name: 'browser_status',
  description: 'Check YourHand isolated Chromium CDP status on a device.',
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
  failureModes: ['E_DEVICE_BUSY'],
  class: 'R',
  implemented: true,
  cdp: true,
} as const satisfies ToolDefinition;

export const BROWSER_START = {
  name: 'browser_start',
  description: 'Start or attach to YourHand isolated Chromium browser with local CDP control. Works without mouse/keyboard.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      url: { type: 'string' },
      timeout_ms: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
    },
    required: ['device'],
  },
  annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_DEVICE_BUSY', 'E_NOT_FOUND', 'E_SPAWN_FAILED', 'E_TIMEOUT', 'E_BAD_ARGS'],
  class: 'M',
  implemented: true,
  cdp: true,
} as const satisfies ToolDefinition;

export const BROWSER_TABS = {
  name: 'browser_tabs',
  description: 'List controllable browser tabs/targets.',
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
  failureModes: ['E_NOT_FOUND', 'E_DEVICE_BUSY', 'E_TIMEOUT'],
  class: 'R',
  implemented: true,
  cdp: true,
} as const satisfies ToolDefinition;

export const BROWSER_NAVIGATE = {
  name: 'browser_navigate',
  description: 'Navigate a CDP-controlled browser tab directly and wait for DOM readiness.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      url: { type: 'string' },
      targetId: { type: 'string' },
      newTab: { type: 'boolean' },
      timeout_ms: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
    },
    required: ['device', 'url'],
  },
  annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_BAD_ARGS', 'E_NOT_FOUND', 'E_TARGET_GONE', 'E_TIMEOUT'],
  class: 'M',
  implemented: true,
  cdp: true,
} as const satisfies ToolDefinition;

export const BROWSER_EVAL = {
  name: 'browser_eval',
  description: 'Evaluate JavaScript in a browser tab through Chrome DevTools Protocol.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      expression: { type: 'string' },
      targetId: { type: 'string' },
      timeout_ms: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
    },
    required: ['device', 'expression'],
  },
  annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_NOT_FOUND', 'E_BAD_ARGS', 'E_TARGET_GONE', 'E_TIMEOUT', 'E_RANGE_TOO_LARGE'],
  class: 'M',
  implemented: true,
  cdp: true,
} as const satisfies ToolDefinition;

export const BROWSER_TEXT = {
  name: 'browser_text',
  description: 'Read visible page text directly from the DOM.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      targetId: { type: 'string' },
    },
    required: ['device'],
  },
  annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.read',
  maxPayloadBytes: 1048576,
  failureModes: ['E_NOT_FOUND', 'E_TARGET_GONE', 'E_RANGE_TOO_LARGE'],
  class: 'R',
  implemented: true,
  cdp: true,
} as const satisfies ToolDefinition;

export const BROWSER_CLICK = {
  name: 'browser_click',
  description: 'Click a DOM element by CSS selector without screenshots or mouse movement.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      selector: { type: 'string' },
      targetId: { type: 'string' },
    },
    required: ['device', 'selector'],
  },
  annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_NOT_FOUND', 'E_ELEMENT_NOT_FOUND', 'E_TARGET_GONE', 'E_BAD_ARGS'],
  class: 'M',
  implemented: true,
  cdp: true,
} as const satisfies ToolDefinition;

export const BROWSER_TYPE = {
  name: 'browser_type',
  description: 'Set an input value by CSS selector and dispatch input/change events directly in the DOM.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      selector: { type: 'string' },
      text: { type: 'string' },
      targetId: { type: 'string' },
    },
    required: ['device', 'selector', 'text'],
  },
  annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_NOT_FOUND', 'E_ELEMENT_NOT_FOUND', 'E_TARGET_GONE', 'E_BAD_ARGS'],
  class: 'M',
  implemented: true,
  cdp: true,
} as const satisfies ToolDefinition;

export const BROWSER_WAIT_SELECTOR = {
  name: 'browser_wait_selector',
  description: 'Wait locally for a CSS selector to appear, avoiding repeated AI polling.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      selector: { type: 'string' },
      targetId: { type: 'string' },
      timeout_ms: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
      poll_ms: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
    },
    required: ['device', 'selector'],
  },
  annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.read',
  maxPayloadBytes: 1048576,
  failureModes: ['E_NOT_FOUND', 'E_TIMEOUT', 'E_BAD_ARGS', 'E_TARGET_GONE'],
  class: 'R',
  implemented: true,
  cdp: true,
} as const satisfies ToolDefinition;

export const BROWSER_BATCH = {
  name: 'browser_batch',
  description: 'Execute multiple browser/CDP actions locally in one round trip for high-speed deterministic workflows.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      steps: {
        minItems: 1,
        maxItems: 100,
        type: 'array',
        items: { type: 'object', propertyNames: { type: 'string' }, additionalProperties: {} },
      },
      continue_on_error: { type: 'boolean' },
      timeout_ms: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
    },
    required: ['device', 'steps'],
  },
  annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: true },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.control'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.control',
  maxPayloadBytes: 1048576,
  failureModes: ['E_BAD_ARGS', 'E_ELEMENT_NOT_FOUND', 'E_TARGET_GONE', 'E_TIMEOUT', 'E_RANGE_TOO_LARGE'],
  class: 'M',
  implemented: true,
  cdp: true,
} as const satisfies ToolDefinition;

export const BROWSER_SCREENSHOT = {
  name: 'browser_screenshot',
  description: 'Capture the browser page directly through CDP, including beyond the visible viewport.',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Connected YourHand device name' },
      targetId: { type: 'string' },
      format: { type: 'string', enum: ['png', 'jpeg'] },
      captureBeyondViewport: { type: 'boolean' },
      timeout_ms: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
    },
    required: ['device'],
  },
  annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false },
  execution: { taskSupport: 'forbidden' },
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }] },
  securitySchemes: [{ type: 'oauth2', scopes: ['devices.read'] }],
  icons: [{ src: 'https://regencyx.me/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scope: 'devices.read',
  maxPayloadBytes: 2097152,
  failureModes: ['E_NOT_FOUND', 'E_TARGET_GONE', 'E_RANGE_TOO_LARGE', 'E_TIMEOUT'],
  class: 'R',
  implemented: true,
  cdp: true,
} as const satisfies ToolDefinition;

export const browserTools = {
  browser_status: BROWSER_STATUS,
  browser_start: BROWSER_START,
  browser_tabs: BROWSER_TABS,
  browser_navigate: BROWSER_NAVIGATE,
  browser_eval: BROWSER_EVAL,
  browser_text: BROWSER_TEXT,
  browser_click: BROWSER_CLICK,
  browser_type: BROWSER_TYPE,
  browser_wait_selector: BROWSER_WAIT_SELECTOR,
  browser_batch: BROWSER_BATCH,
  browser_screenshot: BROWSER_SCREENSHOT,
} as const;
