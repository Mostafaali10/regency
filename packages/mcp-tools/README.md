# Regency tool catalogue

Discovery requires an implementation, the device's advertised capability and the caller's scope.
An empty capability list retains the seven original tools. Consent covers writes and commands.
No tool asks for a decision on the machine (D29). Move stays within one allowed root and never
overwrites the destination.

| Tool | Scope | Implemented |
|---|---|---|
| `fs_read` | read | yes |
| `fs_list` | read | yes |
| `search_files` | read | yes |
| `get_system_info` | read | yes |
| `fs_write` | write | yes |
| `fs_delete` | write | yes |
| `run_command` | execute | yes |
| `ui_click` | execute | no |
| `ui_type` | execute | no |
| `list_devices` | read | no |
| `ping_device` | read | no |
| `device_lock_status` | read | no |
| `acquire_device_lock` | write | no |
| `release_device_lock` | write | no |
| `checkpoint_save` | write | no |
| `checkpoint_get` | read | no |
| `checkpoint_list` | read | no |
| `session_state` | read | no |
| `windows_admin_status` | read | no |
| `windows_admin` | privileged | no |
| `office_probe` | read | no |
| `fs_stat` | read | no |
| `fs_read_text` | read | no |
| `fs_read_binary` | read | no |
| `fs_write_text` | write | no |
| `fs_write_binary` | write | no |
| `fs_mkdir` | write | no |
| `fs_move` | write | yes |
| `fs_copy` | write | no |
| `fs_remove` | write | no |
| `fs_search` | read | no |
| `exec_command` | execute | no |
| `process_start` | execute | no |
| `process_sessions` | read | no |
| `process_read` | read | no |
| `process_write` | execute | no |
| `process_kill` | execute | no |
| `process_close_stdin` | execute | no |
| `process_forget` | execute | no |
| `list_device_tools` | read | no |
| `call_device_tool` | execute | no |
| `start_process` | execute | no |
| `interact_with_process` | execute | no |
| `read_process_output` | read | no |
| `list_directory` | read | no |
| `read_file` | read | no |
| `read_multiple_files` | read | no |
| `write_file` | write | no |
| `get_config` | read | no |
| `screenshot` | read | no |
| `observe_desktop` | read | no |
| `click_preview` | execute | no |
| `foreground_window` | read | no |
| `list_windows` | read | no |
| `focus_window` | execute | no |
| `wait_window` | read | no |
| `ui_tree` | read | no |
| `ui_find` | read | no |
| `ui_invoke` | execute | no |
| `ui_set_value` | execute | no |
| `semantic_snapshot` | read | no |
| `semantic_batch` | execute | no |
| `mouse` | execute | no |
| `scroll` | execute | no |
| `hotkey` | execute | no |
| `type_text` | execute | no |
| `clipboard_get` | read | no |
| `clipboard_set` | write | no |
| `launch_app` | execute | no |
| `native_call` | execute | no |
| `native_batch` | execute | no |
| `desktop_batch` | execute | no |
| `browser_status` | read | no |
| `browser_start` | execute | no |
| `browser_tabs` | read | no |
| `browser_navigate` | execute | no |
| `browser_text` | read | no |
| `browser_eval` | execute | no |
| `browser_click` | execute | no |
| `browser_type` | execute | no |
| `browser_wait_selector` | read | no |
| `browser_screenshot` | read | no |
| `browser_batch` | execute | no |
| `computer` | execute | no |
| `computer_observe` | read | no |
| `computer_act` | execute | no |
| `computer_semantic_act` | execute | no |
| `computer_execute` | execute | no |
| `computer_plan` | read | no |
| `computer_background_task` | execute | no |
| `computer_doctor` | read | no |
| `computer_cancel` | execute | no |
| `computer_release_inputs` | execute | no |
| `computer_operation_status` | read | no |
| `computer_browser_observe` | read | no |
| `computer_browser_act` | execute | no |

Payloads are capped at 1 MiB for file reads and 2 MiB for screenshots.
Every tool lists its failure modes in the catalogue. After changing a definition, build
the package and run `pnpm --filter @regency/mcp-tools emit-agent-catalogue`.
