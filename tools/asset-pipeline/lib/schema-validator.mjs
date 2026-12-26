import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCHEMA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'schema');
const FORBIDDEN_QTY_KEYS = new Set(['count', 'countText', 'quantity']);
export const NUMERIC_QTY_REGEX = /[0-9０-９]+(?:\s*[–\-~—～至]\s*[0-9０-９]+)?\s*(?:大朵|小朵|[枝支朵片扎束根颗把份个只套盘簇])/;

export function loadSchema(name) {
  const file = name.endsWith('.json') ? name : `${name}.schema.json`;
  const abs = path.join(SCHEMA_DIR, file);
  return JSON.parse(fs.readFileSync(abs, 'utf8'));
}

function matchesType(value, expected) {
  if (Array.isArray(expected)) return expected.some((t) => matchesType(value, t));
  if (expected === 'null') return value === null;
  if (expected === 'array') return Array.isArray(value);
  if (expected === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
  if (expected === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (expected === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === expected;
}

function validateNode(schema, value, pointer, errors) {
  if (!schema || typeof schema !== 'object') return;

  if (schema.type && !matchesType(value, schema.type)) {
    errors.push(`${pointer}: expected type ${JSON.stringify(schema.type)}, got ${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}`);
    return;
  }

  if (Object.hasOwn(schema, 'const') && value !== schema.const) {
    errors.push(`${pointer}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${pointer}: value ${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`);
  }

  if (typeof value === 'string') {
    const len = Array.from(value).length;
    if (typeof schema.minLength === 'number' && len < schema.minLength) {
      errors.push(`${pointer}: length ${len} < minLength ${schema.minLength}`);
    }
    if (typeof schema.maxLength === 'number' && len > schema.maxLength) {
      errors.push(`${pointer}: length ${len} > maxLength ${schema.maxLength}`);
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${pointer}: "${value}" does not match pattern ${schema.pattern}`);
    }
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push(`${pointer}: ${value} < minimum ${schema.minimum}`);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      errors.push(`${pointer}: ${value} > maximum ${schema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      errors.push(`${pointer}: array length ${value.length} < minItems ${schema.minItems}`);
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      errors.push(`${pointer}: array length ${value.length} > maxItems ${schema.maxItems}`);
    }
    if (schema.items) {
      value.forEach((item, idx) => validateNode(schema.items, item, `${pointer}[${idx}]`, errors));
    }
  }

  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.hasOwn(value, reqKey) || value[reqKey] === undefined) {
          errors.push(`${pointer}: missing required property "${reqKey}"`);
        }
      }
    }

    if (schema.not && schema.not.anyOf) {
      for (const branch of schema.not.anyOf) {
        if (Array.isArray(branch.required) && branch.required.every((k) => Object.hasOwn(value, k))) {
          errors.push(`${pointer}: forbidden property present (${branch.required.join(', ')})`);
        }
      }
    }

    const props = schema.properties || {};
    for (const [k, v] of Object.entries(value)) {
      if (Object.hasOwn(props, k)) {
        validateNode(props[k], v, `${pointer}.${k}`, errors);
      } else if (schema.additionalProperties === false) {
        errors.push(`${pointer}.${k}: additional property not allowed`);
      } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        validateNode(schema.additionalProperties, v, `${pointer}.${k}`, errors);
      }
    }
  }
}

export function findForbiddenQuantityKeys(obj, pointer = '$', hits = []) {
  if (!obj || typeof obj !== 'object') return hits;
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => findForbiddenQuantityKeys(item, `${pointer}[${idx}]`, hits));
    return hits;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN_QTY_KEYS.has(k)) {
      hits.push(`${pointer}.${k}`);
    }
    findForbiddenQuantityKeys(v, `${pointer}.${k}`, hits);
  }
  return hits;
}

export function validateAgainstSchema(schemaName, data) {
  const schema = loadSchema(schemaName);
  const errors = [];
  validateNode(schema, data, '$', errors);

  if (schemaName === 'draft' || schemaName === 'draft.schema.json') {
    const qtyKeys = findForbiddenQuantityKeys(data);
    for (const hit of qtyKeys) {
      errors.push(`${hit}: forbidden quantity key (count/countText/quantity banned)`);
    }
    if (data && data.materialType === 'artificial') {
      if (Array.isArray(data.ingredients) && data.ingredients.length > 0) {
        errors.push('$.ingredients: artificial bouquet must have empty ingredients[]');
      }
      if (Array.isArray(data.speciesIds) && data.speciesIds.length > 0) {
        errors.push('$.speciesIds: artificial bouquet must have empty speciesIds[]');
      }
      if (Array.isArray(data.missingSpecies) && data.missingSpecies.length > 0) {
        errors.push('$.missingSpecies: artificial bouquet must have empty missingSpecies[]');
      }
      if (data.petSafe !== false) {
        errors.push('$.petSafe: artificial bouquet must have petSafe=false');
      }
    }
  }

  return { ok: errors.length === 0, errors };
}
