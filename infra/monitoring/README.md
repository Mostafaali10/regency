# Monitoring

Uptime Kuma on the same box, with three checks that answer three different questions:

| Check | Target | What a failure means |
|---|---|---|
| Site | `GET https://<host>/` | The website or TLS is down |
| API | `GET https://<host>/api/health` | Fastify is down or cannot start |
| MCP handshake | `POST https://<host>/mcp` with a minimal `initialize` | The endpoint clients use is broken, even when the site is fine |

The third check only becomes meaningful once the MCP transport exists. Until then it is expected
to fail with 501, which is the honest signal that the endpoint is a stub.

## Rules

- Alerts go to the operator, not to users.
- A single VPS is a known concentration risk. The runbook says what to do when it dies; monitoring
  only tells you that it did.
- No check may send user content anywhere. The handshake check sends an empty initialise request
  and nothing else.
