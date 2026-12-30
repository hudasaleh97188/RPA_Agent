import { Ajv } from 'ajv';
import addFormatsModule from 'ajv-formats';

// ajv-formats ships CJS; normalise default-export interop under NodeNext.
const addFormats = addFormatsModule.default;

type JsonSchema = Record<string, unknown>;

const SCHEMA_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const isObj = (v: unknown): v is JsonSchema => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/**
 * Accepts either a JSON Schema or an example JSON value.
 * An example like {"title": "", "price": 0} is turned into a schema.
 */
export function toJsonSchema(input: unknown): JsonSchema {
  if (isObj(input)) {
    const looksLikeSchema =
      '$schema' in input ||
      (typeof input.type === 'string' && SCHEMA_TYPES.has(input.type)) ||
      isObj(input.properties) ||
      Array.isArray(input.anyOf) ||
      Array.isArray(input.oneOf);
    if (looksLikeSchema) return input;
  }
  return inferSchema(input);
}

function inferSchema(value: unknown): JsonSchema {
  if (value === null) return {};
  if (Array.isArray(value)) return { type: 'array', items: value.length ? inferSchema(value[0]) : {} };
  switch (typeof value) {
    case 'string':
      return { type: 'string' };
    case 'number':
      return { type: 'number' };
    case 'boolean':
      return { type: 'boolean' };
    case 'object': {
      const properties: Record<string, JsonSchema> = {};
      for (const [k, v] of Object.entries(value as object)) properties[k] = inferSchema(v);
      return { type: 'object', properties, required: Object.keys(properties) };
    }
    default:
      return {};
  }
}

export function makeValidator(schema: JsonSchema) {
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  const validate = ajv.compile(schema);
  return (data: unknown): string | null => {
    if (validate(data)) return null;
    return ajv.errorsText(validate.errors, { dataVar: 'result', separator: '\n' });
  };
}

/**
 * Models often extract a table as a bare array of rows. When the schema is an object whose only property is an
 * array (`{ rows: [...] }`), such an array fits it as that property. Deterministic, so replays do the same.
 */
export function fitToSchema(data: unknown, schema: JsonSchema): unknown {
  if (!Array.isArray(data) || !isObj(schema) || schema.type !== 'object' || !isObj(schema.properties)) return data;
  const props = Object.entries(schema.properties as Record<string, unknown>);
  if (props.length !== 1) return data;
  const [name, prop] = props[0];
  return isObj(prop) && prop.type === 'array' ? { [name]: data } : data;
}
