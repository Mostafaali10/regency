# Regency tool catalogue

Discovery requires an implementation, the device's advertised capability and the caller's scope.
An empty capability list retains the seven original tools. Consent covers writes and commands.
Delete and move also require a local click on every call. Move stays within one allowed root
and never overwrites the destination.

| Tool | Scope | Local approval | Implemented |
|---|---|---|---|
| `fs_read` | read | no | yes |
| `fs_list` | read | no | yes |
| `search_files` | read | no | yes |
| `get_system_info` | read | no | yes |
| `fs_write` | write | no | yes |
| `fs_delete` | write | yes | yes |
| `run_command` | execute | no | yes |
| `ui_click` | execute | yes | no |
| `ui_type` | execute | yes | no |
| `list_devices` | read | no | no |
| `ping_device` | read | no | no |
| `device_lock_status` | read | no | no |
| `acquire_device_lock` | write | no | no |
| `release_device_lock` | write | no | no |
| `checkpoint_save` | write | no | no |
| `checkpoint_get` | read | no | no |
| `checkpoint_list` | read | no | no |
| `session_state` | read | no | no |
| `windows_admin_status` | read | no | no |
| `windows_admin` | privileged | broker | no |
| `office_probe` | read | no | no |
| `fs_stat` | read | no | no |
| `fs_read_text` | read | no | no |
| `fs_read_binary` | read | no | no |
| `fs_write_text` | write | no | no |
| `fs_write_binary` | write | no | no |
| `fs_mkdir` | write | no | no |
| `fs_move` | write | yes | yes |
| `fs_copy` | write | no | no |
| `fs_remove` | write | yes | no |
| `fs_search` | read | no | no |
| `exec_command` | execute | no | no |
| `process_start` | execute | no | no |
| `process_sessions` | read | no | no |
| `process_read` | read | no | no |
| `process_write` | execute | no | no |
| `process_kill` | execute | yes | no |
| `process_close_stdin` | execute | no | no |
| `process_forget` | execute | no | no |
| `list_device_tools` | read | no | no |
| `call_device_tool` | execute | yes | no |
| `start_process` | execute | no | no |
| `interact_with_process` | execute | no | no |
| `read_process_output` | read | no | no |
| `list_directory` | read | no | no |
| `read_file` | read | no | no |
| `read_multiple_files` | read | no | no |
| `write_file` | write | no | no |
| `get_config` | read | no | no |
| `screenshot` | read | no | no |
| `observe_desktop` | read | no | no |
| `click_preview` | execute | yes | no |
| `foreground_window` | read | no | no |
| `list_windows` | read | no | no |
| `focus_window` | execute | no | no |
| `wait_window` | read | no | no |
| `ui_tree` | read | no | no |
| `ui_find` | read | no | no |
| `ui_invoke` | execute | yes | no |
| `ui_set_value` | execute | yes | no |
| `semantic_snapshot` | read | no | no |
| `semantic_batch` | execute | yes | no |
| `mouse` | execute | yes | no |
| `scroll` | execute | yes | no |
| `hotkey` | execute | yes | no |
| `type_text` | execute | yes | no |
| `clipboard_get` | read | no | no |
| `clipboard_set` | write | no | no |
| `launch_app` | execute | no | no |
| `native_call` | execute | yes | no |
| `native_batch` | execute | yes | no |
| `desktop_batch` | execute | yes | no |
| `browser_status` | read | no | no |
| `browser_start` | execute | no | no |
| `browser_tabs` | read | no | no |
| `browser_navigate` | execute | no | no |
| `browser_text` | read | no | no |
| `browser_eval` | execute | yes | no |
| `browser_click` | execute | yes | no |
| `browser_type` | execute | yes | no |
| `browser_wait_selector` | read | no | no |
| `browser_screenshot` | read | no | no |
| `browser_batch` | execute | yes | no |
| `computer` | execute | yes | no |
| `computer_observe` | read | no | no |
| `computer_act` | execute | yes | no |
| `computer_semantic_act` | execute | yes | no |
| `computer_execute` | execute | yes | no |
| `computer_plan` | read | no | no |
| `computer_background_task` | execute | yes | no |
| `computer_doctor` | read | no | no |
| `computer_cancel` | execute | no | no |
| `computer_release_inputs` | execute | no | no |
| `computer_operation_status` | read | no | no |
| `computer_browser_observe` | read | no | no |
| `computer_browser_act` | execute | yes | no |

Payloads are capped at 1 MiB for file reads and 2 MiB for screenshots.
Every tool lists its failure modes in the catalogue. After changing a definition, build
the package and run `pnpm --filter @regency/mcp-tools emit-agent-catalogue`.
