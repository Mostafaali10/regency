import type { ErrorCode } from '@regency/protocol';

/**
 * The tool catalogue. One entry per tool, defined once, used by the server's policy checks, by
 * the docs and by the tests. See packages/mcp-tools/README.md.
 *
 * D27: the 89 definitions YourHand also serves are copied from its tools/list response, so a
 * client that knows one product can call the other. Name, description, inputSchema, annotations,
 * execution and securitySchemes are the baseline's; only the icon is ours. The fields below the
 * emitted block are Regency's own bookkeeping and never leave the server.
 *
 * Consent grants scopes, and the grant decides every call. Nothing on the device asks a person
 * before a tool runs (D29), so no entry carries an approval field.
 */

/**
 * D30: the scope is YourHand's, and it is the tool's own annotation. `readOnlyHint: true` is
 * `devices.read`; every other tool is `devices.control`, which also permits reading. `fs.admin` is
 * not here on purpose: it is a device-grant value the privileged path requires, never a token
 * scope, so a stolen token cannot reach the broker.
 */
export type ToolScope = 'devices.read' | 'devices.control';

export const TOOL_SCOPES: readonly ToolScope[] = ['devices.read', 'devices.control'];

/** The scope a definition declares, from the annotation a client already sees. */
export function scopeOf(tool: { readonly annotations: ToolAnnotations }): ToolScope {
  return tool.annotations.readOnlyHint ? 'devices.read' : 'devices.control';
}

/** A JSON Schema, draft-07, exactly as it goes out in tools/list. */
export type JsonSchema = { readonly [keyword: string]: unknown };

export interface ToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly openWorldHint: boolean;
  readonly destructiveHint: boolean;
}

export interface SecurityScheme {
  readonly type: 'oauth2';
  readonly scopes: readonly string[];
}

export interface ToolIcon {
  readonly src: string;
  readonly mimeType: string;
  readonly sizes: readonly string[];
}

export interface ToolDefinition {
  // Emitted by tools/list, in this order, exactly as the baseline has it.
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly annotations: ToolAnnotations;
  readonly execution: { readonly taskSupport: 'forbidden' };
  readonly _meta?: { readonly securitySchemes: readonly SecurityScheme[] };
  readonly securitySchemes: readonly SecurityScheme[];
  readonly icons: readonly ToolIcon[];

  // Regency's own bookkeeping: policy, the agent catalogue and the tests read these, and
  // tools/list never emits them.
  readonly scope: ToolScope;
  /** Hard cap for one call. Above it the tool returns E_RANGE_TOO_LARGE. */
  readonly maxPayloadBytes: number;
  readonly failureModes: readonly ErrorCode[];
  readonly class: 'R' | 'M' | 'P';
  readonly implemented: boolean;
  readonly broker?: boolean;
  readonly cdp?: boolean;
  readonly aliasOf?: string;
}

/** One tool as a client sees it. */
export interface McpTool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  annotations: ToolAnnotations;
  execution: { readonly taskSupport: 'forbidden' };
  _meta?: { readonly securitySchemes: readonly SecurityScheme[] };
  securitySchemes: readonly SecurityScheme[];
  icons: readonly ToolIcon[];
}

/**
 * The definition as tools/list emits it: the baseline fields in the baseline order, and none of
 * the bookkeeping. Every field is copied, not filtered, so a bookkeeping field added above can
 * never leak into a client's catalogue by accident.
 */
export function toMcpTool(tool: ToolDefinition): McpTool {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: tool.annotations,
    execution: tool.execution,
    ...(tool._meta ? { _meta: tool._meta } : {}),
    securitySchemes: tool.securitySchemes,
    icons: tool.icons,
  };
}

export const KiB = 1024;
export const MiB = 1024 * KiB;
