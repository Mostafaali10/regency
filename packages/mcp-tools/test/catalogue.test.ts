import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { ErrorCode } from '@regency/protocol';
import { ALL_TOOLS, getTool } from '../src/index.js';

it('defines 96 unique tools with bounded payloads, documented names and known errors', () => {
  const table = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  expect(ALL_TOOLS).toHaveLength(96);
  expect(new Set(ALL_TOOLS.map(t => t.name)).size).toBe(96);
  for (const tool of ALL_TOOLS) {
    expect(table).toContain('| `' + tool.name + '` |');
    if (tool.aliasOf) expect(getTool(tool.aliasOf)?.class).toBe(tool.class);
    const schema = z.toJSONSchema(tool.input, { io: 'input' });
    expect(schema.properties).not.toHaveProperty('device');
    expect(schema.properties).not.toHaveProperty('device_id');
    expect(tool).not.toHaveProperty('requiresApproval');
    expect(tool.maxPayloadBytes).toBeGreaterThan(0);
    expect(tool.maxPayloadBytes).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(tool.failureModes.length).toBeGreaterThan(0);
    for (const code of tool.failureModes) ErrorCode.parse(code);
  }
});

it('implements the seven original tools and move', () => {
  expect(ALL_TOOLS.filter(t => t.implemented).map(t => t.name).sort()).toEqual([
    'fs_delete', 'fs_list', 'fs_move', 'fs_read', 'fs_write', 'get_system_info', 'run_command', 'search_files',
  ]);
});
