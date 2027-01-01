import { z } from 'zod';
import type { ErrorCode } from '@regency/protocol';

/**
 * The tool catalogue. One entry per tool, defined once, used by the server's policy
 * checks, by the docs and by the tests. See packages/mcp-tools/README.md.
 *
 * Consent grants scopes, and the grant decides every call. Nothing on the device asks a person
 * before a tool runs (D29), so no entry carries an approval field.
 */

export const ToolScope = z.enum(['read', 'write', 'execute', 'privileged']);
export type ToolScope = z.infer<typeof ToolScope>;

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly scope: ToolScope;
  /** Hard cap for one call. Above it the tool returns E_RANGE_TOO_LARGE. */
  readonly maxPayloadBytes: number;
  readonly input: z.ZodType;
  readonly failureModes: readonly ErrorCode[];
  readonly class: 'R' | 'M' | 'P';
  readonly implemented: boolean;
  readonly broker?: boolean;
  readonly cdp?: boolean;
  readonly aliasOf?: string;
}

export const KiB = 1024;
export const MiB = 1024 * KiB;
