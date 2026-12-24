/**
 * The grant on the machine is the ceiling.
 *
 * A token says what the client asked for; the grant says what the person allowed on this PC.
 * These are the combinations that decide whether a call is even offered to the machine.
 */
import { describe, expect, it } from 'vitest';
import { effectiveScopes, scopesFromGrant } from '../src/mcp/server.js';
import { Scope } from '../src/policy/scopes.js';

describe('what a caller may actually do', () => {
  it('gives a read grant read and nothing more, whatever the token asked for', () => {
    expect(scopesFromGrant(['fs.read'])).toEqual([Scope.Read]);
    expect(effectiveScopes([Scope.Read, Scope.Write], ['fs.read'])).toEqual([Scope.Read]);
  });

  it('makes a write grant imply read', () => {
    expect(scopesFromGrant(['fs.write'])).toEqual([Scope.Read, Scope.Write]);
    expect(effectiveScopes([Scope.Read, Scope.Write], ['fs.write'])).toEqual([
      Scope.Read,
      Scope.Write,
    ]);
  });

  it('never widens a token: a read token on a write machine stays read', () => {
    expect(effectiveScopes([Scope.Read], ['fs.write'])).toEqual([Scope.Read]);
  });

  it('treats an empty or unknown grant as no permission at all', () => {
    expect(effectiveScopes([Scope.Read, Scope.Write], [])).toEqual([]);
    expect(effectiveScopes([Scope.Read], ['fs.unknown'])).toEqual([]);
  });

  it('carries execute only from an execute grant', () => {
    expect(scopesFromGrant(['fs.execute'])).toEqual([Scope.Read, Scope.Execute]);
    expect(
      effectiveScopes([Scope.Read, Scope.Write, Scope.Execute], ['fs.read', 'fs.write']),
    ).toEqual([Scope.Read, Scope.Write]);
  });
});
