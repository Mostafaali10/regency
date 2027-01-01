import { getTool } from '@regency/mcp-tools';

/**
 * Scopes a token can carry. The scope check happens on the server, before a request is
 * routed to a device: a call without the scope its tool needs never reaches the machine.
 * See apps/server/README.md ("Policy") and appendix B of the plan.
 */
export const Scope = {
  Read: 'read',
  Write: 'write',
  Execute: 'execute',
  Privileged: 'privileged',
} as const;

export type Scope = (typeof Scope)[keyof typeof Scope];

export const ALL_SCOPES: readonly Scope[] = Object.values(Scope);

/** What each granted scope also permits. A write token may read; nothing implies execute. */
const IMPLIED: Record<Scope, readonly Scope[]> = {
  read: ['read'],
  write: ['read', 'write'],
  execute: ['read', 'execute'],
  privileged: ['read', 'write', 'execute', 'privileged'],
};

/** True when the granted scopes cover the tool's scope. Unknown tools are never allowed. */
export function can(granted: readonly Scope[], tool: string): boolean {
  const definition = getTool(tool);
  if (!definition) {
    return false;
  }
  return granted.some((scope) => IMPLIED[scope]?.includes(definition.scope) ?? false);
}

/** The scopes a token must carry to call a tool, for the error message and the tests. */
export function missingScope(granted: readonly Scope[], tool: string): boolean {
  return !can(granted, tool);
}
