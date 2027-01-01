/**
 * The grant on the machine is the ceiling.
 *
 * A token says what the client asked for; the grant says what the person allowed on this PC.
 * D30 makes both of them YourHand's two names, and `fs.admin` a grant the broker needs rather
 * than a scope a token can carry. These are the combinations that decide whether a call is even
 * offered to the machine.
 */
import { describe, expect, it } from 'vitest';
import { effectiveScopes } from '../src/mcp/server.js';
import { brokerGranted, scopesFromGrant } from '../src/policy/device-grant.js';
import { Scope } from '../src/policy/scopes.js';

describe('what a caller may actually do', () => {
  it('gives a read grant read and nothing more, whatever the token asked for', () => {
    expect(scopesFromGrant(['devices.read'])).toEqual([Scope.Read]);
    expect(effectiveScopes([Scope.Read, Scope.Control], ['devices.read'])).toEqual([Scope.Read]);
  });

  it('makes a control grant imply read', () => {
    expect(scopesFromGrant(['devices.control'])).toEqual([Scope.Read, Scope.Control]);
    expect(effectiveScopes([Scope.Read, Scope.Control], ['devices.control'])).toEqual([
      Scope.Read,
      Scope.Control,
    ]);
  });

  it('never widens a token: a read token on a control machine stays read', () => {
    expect(effectiveScopes([Scope.Read], ['devices.control'])).toEqual([Scope.Read]);
  });

  it('treats an empty or unknown grant as no permission at all', () => {
    expect(effectiveScopes([Scope.Read, Scope.Control], [])).toEqual([]);
    expect(effectiveScopes([Scope.Read], ['fs.unknown'])).toEqual([]);
  });

  it('keeps the old names out: they are not scopes any more', () => {
    expect(scopesFromGrant(['fs.read', 'fs.write', 'fs.execute'])).toEqual([]);
  });

  it('carries the broker grant separately, and never as a tool scope', () => {
    // D30: `fs.admin` on the machine reaches the broker; it adds no tool scope of its own, and a
    // token that carries control still needs the grant to be present.
    expect(scopesFromGrant(['fs.admin'])).toEqual([]);
    expect(effectiveScopes([Scope.Control], ['fs.admin'])).toEqual([]);
    expect(brokerGranted(['fs.admin'])).toBe(true);
    expect(brokerGranted(['devices.control'])).toBe(false);
    expect(scopesFromGrant(['devices.control', 'fs.admin'])).toEqual([Scope.Read, Scope.Control]);
    expect(brokerGranted(['devices.control', 'fs.admin'])).toBe(true);
  });
});
