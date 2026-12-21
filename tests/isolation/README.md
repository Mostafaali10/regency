# tests/isolation - the release gate

This suite decides whether the beta opens. It is not a normal test folder.

## What it proves
With two complete accounts (A and B), every path from B to A's device must fail:
- REST: devices, usage, pairing, revoke
- WebSocket: connect as B, attempt a request aimed at A's device
- MCP: call a tool as B with A's device id
- OAuth: use B's token against A's resources

## Expected result: 404, never 403
Every one of those paths answers **404** - "no such resource" - whether the resource does not exist or belongs to another account. The same generic error, indistinguishable, for both cases.

A 403 confirms the resource exists, which turns the endpoint into a device-existence oracle: an attacker learns which ids are real and can enumerate accounts before trying anything else. The plan sets 404 for this reason and this suite enforces the plan, not a preference.

For the WebSocket and MCP paths the status code is not the whole answer: the error the client sees must also be the same generic one it would get for an id that never existed. No timing difference, no different error text, no different close code.

No device access in any case, and no row written that links B to A.

## Rules
- If any single attempt succeeds, the build fails and the beta does not open.
- A 403 anywhere in this suite is a failure, not a pass.
- Coverage must include every endpoint added in the same PR.
- Run in CI on every pull request, not only before release.

## Where the suite is

`apps/server/test/isolation.test.ts`. It sits in the server package because it needs that
package's harness: the app, the test database and the WebSocket channel. It runs as part of
`pnpm test`, and the CI `node` job also runs it as its own named step, so a failure reads as a
failed gate rather than one red line in a longer run.

It was proven to fail when it should: deleting the account filter from the revoke handler makes
three of its cases fail. A gate nobody has seen fail is a gate nobody knows works.

## Not covered yet

- MCP: the tools directory is empty, so there is nothing to attempt as B.
- OAuth: the same, that flow is not built.
- Usage and pairing paths other than the ones the suite names.

Each of those belongs here the moment the endpoint exists, per the coverage rule above.
