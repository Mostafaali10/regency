import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ErrorCode } from '@regency/protocol';
import { ALL_TOOLS, getTool, scopeOf, toMcpTool, unsupportedKeywords } from '../src/index.js';

/**
 * The tools/list response the owner's YourHand account returned, delivered as
 * `tools.json` and kept here unedited. D27 makes it the baseline the catalogue is
 * measured against, so this file is the reference, not a copy of the code.
 */
interface BaselineTool {
  name: string;
  description: string;
  inputSchema: { properties?: Record<string, unknown>; required?: string[] };
  annotations: unknown;
  execution: unknown;
  _meta: unknown;
  securitySchemes: unknown;
  icons: { src: string; mimeType: string; sizes: string[] }[];
}

const baseline = JSON.parse(
  readFileSync(new URL('./fixtures/yourhand-tools.json', import.meta.url), 'utf8'),
) as { tools: BaselineTool[] };

const REGENCY_ICON = 'https://regencyx.me/icon-512.png';

it('defines 96 unique tools with bounded payloads, documented names and known errors', () => {
  const table = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  expect(ALL_TOOLS).toHaveLength(96);
  expect(new Set(ALL_TOOLS.map(t => t.name)).size).toBe(96);
  for (const tool of ALL_TOOLS) {
    expect(table).toContain('| `' + tool.name + '` |');
    if (tool.aliasOf) expect(getTool(tool.aliasOf)?.class).toBe(tool.class);
    expect(tool).not.toHaveProperty('requiresApproval');
    expect(tool.maxPayloadBytes).toBeGreaterThan(0);
    expect(tool.maxPayloadBytes).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(tool.failureModes.length).toBeGreaterThan(0);
    for (const code of tool.failureModes) ErrorCode.parse(code);
  }
});

it('declares device on the tools that route to a device, and only those', () => {
  // D27: the device parameter is part of the definition, not a detail the server strips.
  const named = ALL_TOOLS.filter(t => Object.hasOwn(t.inputSchema['properties'] ?? {}, 'device'));
  const keyed = ALL_TOOLS.filter(t => Object.hasOwn(t.inputSchema['properties'] ?? {}, 'device_id'));
  const neither = ALL_TOOLS.filter(t => {
    const properties = t.inputSchema['properties'] ?? {};
    return !Object.hasOwn(properties, 'device') && !Object.hasOwn(properties, 'device_id');
  });

  expect(named).toHaveLength(85);
  expect(keyed.map(t => t.name)).toEqual(['checkpoint_save']);
  expect(neither.map(t => t.name).sort()).toEqual(['checkpoint_get', 'checkpoint_list', 'fs_delete', 'fs_read', 'fs_write', 'list_devices', 'run_command', 'search_files', 'ui_click', 'ui_type']);

  for (const tool of [...named, ...keyed]) {
    const properties = tool.inputSchema['properties'] as Record<string, unknown>;
    const parameter = Object.hasOwn(properties, 'device') ? 'device' : 'device_id';
    expect(properties).toHaveProperty(parameter);
    // YourHand requires it wherever it declares it, so a call that leaves it out is invalid.
    expect(tool.inputSchema['required'] as string[]).toContain(parameter);
  }
});

it('emits the baseline definitions, with Regency\'s icon and nothing else changed', () => {
  expect(baseline.tools).toHaveLength(89);
  const byName = new Map(baseline.tools.map(tool => [tool.name, tool]));

  const compared: string[] = [];
  for (const tool of ALL_TOOLS) {
    const expected = byName.get(tool.name);
    if (!expected) continue;
    const emitted = toMcpTool(tool);

    // The one deliberate difference: one icon, in YourHand's shape, pointing at our own asset.
    expect(emitted.icons).toHaveLength(1);
    expect(emitted.icons[0]).toMatchObject({ mimeType: 'image/png', sizes: ['512x512'] });
    expect(emitted.icons[0].src).toBe(REGENCY_ICON);

    // The icon is the one deliberate difference, and it is ours in full: the asset is 512px,
    // so the size list differs too. Everything else has to match, in order.
    const restored = { ...emitted, icons: expected.icons };
    // Stringified, so the comparison covers the field order as well as the values.
    expect(JSON.stringify(restored)).toBe(JSON.stringify(expected));
    compared.push(tool.name);
  }

  expect(compared).toHaveLength(89);
  expect(ALL_TOOLS.filter(tool => !byName.has(tool.name)).map(tool => tool.name).sort()).toEqual([
    'fs_delete', 'fs_read', 'fs_write', 'run_command', 'search_files', 'ui_click', 'ui_type',
  ]);
});

it('gives every tool the scope its annotation declares, and nothing else', () => {
  // D30: two scopes, YourHand's, read straight from the annotation a client already sees. The
  // 89 baseline definitions split 41 read / 48 control (plan §0); fs_read and search_files are
  // the two read-only tools YourHand does not serve, so all 96 split 43 / 53.
  for (const tool of ALL_TOOLS) {
    expect({ tool: tool.name, scope: tool.scope }).toEqual({ tool: tool.name, scope: scopeOf(tool) });
  }
  const baselineNames = new Set(baseline.tools.map(tool => tool.name));
  const baselineTools = ALL_TOOLS.filter(tool => baselineNames.has(tool.name));
  expect(baselineTools.filter(tool => tool.scope === 'devices.read')).toHaveLength(41);
  expect(baselineTools.filter(tool => tool.scope === 'devices.control')).toHaveLength(48);
  expect(ALL_TOOLS.filter(tool => tool.scope === 'devices.read')).toHaveLength(43);
  expect(ALL_TOOLS.filter(tool => tool.scope === 'devices.control')).toHaveLength(53);
  // windows_admin is a control tool: the broker is reached with devices.control plus the
  // machine's fs.admin grant, never with a scope of its own.
  expect(getTool('windows_admin')?.scope).toBe('devices.control');
});

it('emits the baseline envelope and no bookkeeping', () => {
  for (const tool of ALL_TOOLS) {
    expect(Object.keys(toMcpTool(tool))).toEqual([
      'name', 'description', 'inputSchema', 'annotations', 'execution', '_meta', 'securitySchemes', 'icons',
    ]);
    // The fields the server needs and a client must never see.
    for (const field of ['scope', 'maxPayloadBytes', 'failureModes', 'class', 'implemented', 'broker', 'cdp', 'aliasOf']) {
      expect(toMcpTool(tool)).not.toHaveProperty(field);
    }
  }
});

it('uses only schema keywords the validator understands', () => {
  for (const tool of ALL_TOOLS) {
    expect({ tool: tool.name, unsupported: unsupportedKeywords(tool.inputSchema) })
      .toEqual({ tool: tool.name, unsupported: [] });
  }
});

it('registers the Phase 3 tools permitted by P7-01 and keeps remote administration unavailable', () => {
  expect(ALL_TOOLS.filter(t => !t.implemented).map(t => t.name)).toEqual(['windows_admin']);
  expect(ALL_TOOLS.filter(t => t.implemented).map(t => t.name).sort()).toEqual([
    'windows_admin_status', 'browser_status', 'browser_start', 'browser_tabs', 'browser_navigate', 'browser_eval', 'browser_text', 'browser_click', 'browser_type', 'browser_wait_selector', 'browser_batch', 'browser_screenshot', 'computer_operation_status', 'computer_observe', 'computer_act', 'computer_semantic_act', 'computer_execute', 'computer_browser_observe', 'computer_browser_act', 'computer_plan', 'computer_background_task', 'computer_cancel', 'computer_release_inputs', 'computer',
    'native_call', 'native_batch', 'desktop_batch', 'click_preview', 'semantic_batch', 'focus_window', 'ui_invoke', 'ui_set_value', 'mouse', 'scroll', 'hotkey', 'type_text', 'clipboard_set', 'launch_app', 'ui_click', 'ui_type',
    'observe_desktop', 'semantic_snapshot', 'screenshot', 'list_windows', 'foreground_window', 'ui_tree', 'ui_find', 'clipboard_get', 'wait_window',
    'exec_command', 'fs_copy', 'fs_delete', 'fs_list', 'fs_mkdir', 'fs_move', 'fs_read', 'fs_read_binary',
    'fs_read_text', 'fs_remove', 'fs_search', 'fs_stat', 'fs_write', 'fs_write_binary', 'fs_write_text',
    'get_system_info', 'process_close_stdin', 'process_forget', 'process_kill', 'process_read',
    'process_sessions', 'process_start', 'process_write', 'run_command', 'search_files',
    'list_devices', 'checkpoint_save', 'checkpoint_get', 'checkpoint_list', 'device_lock_status', 'acquire_device_lock', 'release_device_lock', 'ping_device', 'office_probe', 'session_state', 'computer_doctor', 'list_device_tools', 'call_device_tool', 'start_process', 'interact_with_process', 'read_process_output', 'list_directory', 'read_file', 'read_multiple_files', 'write_file', 'get_config',
  ].sort());
});
