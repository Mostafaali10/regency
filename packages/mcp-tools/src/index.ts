import type { ToolDefinition, ToolScope } from './definition.js';
export * from './definition.js';
import { deviceTools } from './tools/device.js';
export * from './tools/device.js';
import { filesTools } from './tools/files.js';
export * from './tools/files.js';
import { processTools } from './tools/process.js';
export * from './tools/process.js';
import { desktopTools } from './tools/desktop.js';
export * from './tools/desktop.js';
import { browserTools } from './tools/browser.js';
export * from './tools/browser.js';
import { computerTools } from './tools/computer.js';
export * from './tools/computer.js';
import { bridgeTools } from './tools/bridge.js';
export * from './tools/bridge.js';

export const TOOLS = {
  ...deviceTools,
  ...filesTools,
  ...processTools,
  ...desktopTools,
  ...browserTools,
  ...computerTools,
  ...bridgeTools,
} as const satisfies Record<string, ToolDefinition>;

export type ToolName = keyof typeof TOOLS;

// Frozen discovery contract for installed agents that send an empty hello.
export const V1_TOOLS: readonly ToolName[] = [
  'fs_read', 'fs_list', 'search_files', 'get_system_info', 'fs_write', 'fs_delete', 'run_command',
];

/** Every tool, in catalogue order. */
export const ALL_TOOLS: readonly ToolDefinition[] = Object.values(TOOLS);

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(TOOLS, name);
}

/** The definition for a tool, or undefined when the name is not in the catalogue. */
export function getTool(name: string): ToolDefinition | undefined {
  return isToolName(name) ? TOOLS[name] : undefined;
}

/** Unknown tools fail closed. */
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
