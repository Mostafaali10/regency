# packages/mcp-tools - the tool catalogue

The MCP tools Regency exposes, defined once and reused by the server, the docs and the tests.

| Tool | Scope | Approval | Returns |
|---|---|---|---|
| `fs_read` | read | no | file text, capped at 1 MB |
| `fs_list` | read | no | entries with size and mtime |
| `search_files` | read | no | matches with paths |
| `get_system_info` | read | no | OS, host, memory, disk |
| `fs_write` | write | no | bytes written, new size |
| `fs_delete` | write | yes | soft delete into a quarantine folder |
| `run_command` | execute | no | exit code, stdout/stderr, capped |
| `screenshot` | read | no | image inline, capped at 2 MB (post-beta) |
| `ui_click` / `ui_type` | execute | yes | result (post-beta) |

## Rules
- Consent covers writes and commands. Each delete also requires a local click.
- Payload caps: 1 MB per file read, 2 MB per screenshot; larger requests return `E_RANGE_TOO_LARGE` and ask for a narrower range.
- Every tool lists its failure modes; an undocumented error code is a bug.
