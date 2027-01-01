import type { JsonSchema } from './definition.js';

/**
 * Argument validation against the schema the client was shown.
 *
 * D27 makes the advertised inputSchema the contract, so the server checks a call against that
 * exact schema instead of a second description of the same tool. The keyword set below is the
 * whole of what the catalogue uses; `unsupportedKeywords` reports anything a definition adds
 * later, and the package test fails on it rather than letting a keyword quietly do nothing.
 */

export interface ArgumentError {
  /** Where the value went wrong, dot-separated. Empty when the arguments themselves are wrong. */
  readonly path: string;
  readonly message: string;
}

export type ArgumentValidation =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly errors: readonly ArgumentError[] };

/** Keywords this validator understands. Anything else in a schema is reported, not ignored silently. */
export const SUPPORTED_KEYWORDS: readonly string[] = [
  '$schema', 'type', 'properties', 'required', 'additionalProperties', 'propertyNames',
  'items', 'minItems', 'maxItems', 'enum', 'minLength', 'maxLength', 'minimum', 'maximum', 'pattern',
  // Annotations: they describe a value to a reader, they do not constrain it.
  'title', 'description', 'default', 'examples',
];

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case 'object': return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'array': return Array.isArray(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'string': return typeof value === 'string';
    case 'boolean': return typeof value === 'boolean';
    case 'null': return value === null;
    // A type this build does not understand is a schema defect, not a value to wave through.
    default: return false;
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => sameValue(left[key], right[key]));
}

function check(schema: JsonSchema, value: unknown, path: string, errors: ArgumentError[]): void {
  const at = path || 'arguments';

  const type = schema['type'];
  if (typeof type === 'string' && !matchesType(value, type)) {
    errors.push({ path, message: `${at} must be a ${type}, not ${typeOf(value)}` });
    return;
  }
  if (Array.isArray(type) && !type.some((candidate) => typeof candidate === 'string' && matchesType(value, candidate))) {
    errors.push({ path, message: `${at} must be one of ${type.join('/')}` });
    return;
  }

  const values = schema['enum'];
  if (Array.isArray(values) && !values.some((candidate) => sameValue(candidate, value))) {
    errors.push({ path, message: `${at} must be one of ${values.map(String).join(', ')}` });
    return;
  }

  if (typeof value === 'number') {
    const minimum = schema['minimum'];
    if (typeof minimum === 'number' && value < minimum) {
      errors.push({ path, message: `${at} must be at least ${minimum}` });
    }
    const maximum = schema['maximum'];
    if (typeof maximum === 'number' && value > maximum) {
      errors.push({ path, message: `${at} must be at most ${maximum}` });
    }
  }

  if (typeof value === 'string') {
    const length = [...value].length;
    const minLength = schema['minLength'];
    if (typeof minLength === 'number' && length < minLength) {
      errors.push({ path, message: `${at} must be at least ${minLength} characters` });
    }
    const maxLength = schema['maxLength'];
    if (typeof maxLength === 'number' && length > maxLength) {
      errors.push({ path, message: `${at} must be at most ${maxLength} characters` });
    }
    const pattern = schema['pattern'];
    if (typeof pattern === 'string') {
      let matches: boolean;
      try {
        matches = new RegExp(pattern, 'u').test(value);
      } catch {
        // A pattern the engine cannot compile is a catalogue defect. A catalogue test refuses one,
        // and until it is fixed this call is refused too: failing open here would silently accept
        // any value for a field the catalogue meant to constrain.
        matches = false;
      }
      if (!matches) errors.push({ path, message: `${at} must match ${pattern}` });
    }
  }

  if (Array.isArray(value)) {
    const minItems = schema['minItems'];
    if (typeof minItems === 'number' && value.length < minItems) {
      errors.push({ path, message: `${at} must hold at least ${minItems} items` });
    }
    const maxItems = schema['maxItems'];
    if (typeof maxItems === 'number' && value.length > maxItems) {
      errors.push({ path, message: `${at} must hold at most ${maxItems} items` });
    }
    const items = schema['items'];
    if (items && typeof items === 'object' && !Array.isArray(items)) {
      value.forEach((item, index) => check(items as JsonSchema, item, path ? `${path}.${index}` : String(index), errors));
    }
  }

  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const properties = (schema['properties'] ?? {}) as Record<string, JsonSchema>;
    const required = schema['required'];
    if (Array.isArray(required)) {
      for (const name of required) {
        if (typeof name === 'string' && !Object.hasOwn(record, name)) {
          errors.push({ path: path ? `${path}.${name}` : name, message: `${path ? `${path}.${name}` : name} is required` });
        }
      }
    }
    const names = schema['propertyNames'];
    if (names && typeof names === 'object' && !Array.isArray(names)) {
      for (const key of Object.keys(record)) {
        check(names as JsonSchema, key, path ? `${path}.${key}` : key, errors);
      }
    }
    const additional = schema['additionalProperties'];
    for (const [key, item] of Object.entries(record)) {
      const child = properties[key];
      if (child && typeof child === 'object' && !Array.isArray(child)) {
        check(child, item, path ? `${path}.${key}` : key, errors);
        continue;
      }
      if (additional === false) {
        errors.push({ path: path ? `${path}.${key}` : key, message: `${path ? `${path}.${key}` : key} is not a parameter of this tool` });
        continue;
      }
      if (additional && typeof additional === 'object' && !Array.isArray(additional)) {
        check(additional as JsonSchema, item, path ? `${path}.${key}` : key, errors);
      }
    }
  }
}

/** Check arguments against the schema a client was shown. Extra keys are allowed, as the schemas allow them. */
function withDefaults(schema: JsonSchema, value: Record<string, unknown>): Record<string, unknown> {
  const properties = (schema['properties'] ?? {}) as Record<string, JsonSchema>;
  const out: Record<string, unknown> = { ...value };
  for (const [key, child] of Object.entries(properties)) {
    if (out[key] === undefined && child && Object.hasOwn(child, 'default')) out[key] = child['default'];
  }
  return out;
}

export function validateArguments(schema: JsonSchema, value: unknown): ArgumentValidation {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, errors: [{ path: '', message: 'arguments must be an object' }] };
  }
  const errors: ArgumentError[] = [];
  const filled = withDefaults(schema, value as Record<string, unknown>);
  check(schema, filled, '', errors);
  return errors.length === 0
    ? { ok: true, value: filled }
    : { ok: false, errors };
}

/** Every keyword a schema uses, at any depth. The package test compares this to SUPPORTED_KEYWORDS. */
export function schemaKeywords(schema: JsonSchema, into: Set<string> = new Set()): Set<string> {
  for (const [key, value] of Object.entries(schema)) {
    into.add(key);
    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      for (const child of Object.values(value as Record<string, JsonSchema>)) schemaKeywords(child, into);
      continue;
    }
    if ((key === 'items' || key === 'additionalProperties' || key === 'propertyNames') && value && typeof value === 'object' && !Array.isArray(value)) {
      schemaKeywords(value as JsonSchema, into);
    }
  }
  return into;
}

export function unsupportedKeywords(schema: JsonSchema): string[] {
  return [...schemaKeywords(schema)].filter((keyword) => !SUPPORTED_KEYWORDS.includes(keyword)).sort();
}
