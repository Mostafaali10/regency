import { getTool } from '@regency/mcp-tools';

/**
 * The two scopes a token can carry, and YourHand's own names for them (D30).
 *
 * Regency's earlier read/write/execute/privileged split is gone. There is no write-only grant,
 * because YourHand has none: a client granted `devices.control` can write files, run programs and
 * reach the privileged broker, and per-client consent (`authOauthConsent`) is what narrows one
 * connector back to `devices.read`.
 *
 * The check happens on the server, before a request is routed to a device: a call without the
 * scope its tool needs never reaches the machine. See apps/server/README.md ("Policy").
 */
export const Scope = {
  Read: 'devices.read',
  Control: 'devices.control',
} as const;

export type Scope = (typeof Scope)[keyof typeof Scope];

export const ALL_SCOPES: readonly Scope[] = Object.values(Scope);

/**
 * The broker grant. It is not a scope (D30): it can sit in a device grant, the privileged path
 * requires it on top of `devices.control`, and it never appears in a token claim, so a stolen
 * token cannot reach the broker even when it carries control.
 */
export const BROKER_GRANT = 'fs.admin';

/**
 * What each granted scope also permits. Control may read; nothing implies control, and the broker
 * grant implies nothing at all.
 */
const IMPLIED: Record<Scope, readonly Scope[]> = {
  [Scope.Read]: [Scope.Read],
  [Scope.Control]: [Scope.Read, Scope.Control],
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
