// Minimal JSON-schema subset validator + tolerant JSON extraction from LLM text.
export function validate(value, schema, path = '$') {
  const errs = [];
  const t = schema.type;
  const typeOf = v => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
  if (t && typeOf(value) !== t && !(t === 'integer' && Number.isInteger(value))) {
    return [`${path}: expected ${t}, got ${typeOf(value)}`];
  }
  if (schema.enum && !schema.enum.includes(value)) errs.push(`${path}: must be one of ${schema.enum.join('|')}`);
  if (t === 'string') {
    if (schema.maxLength && value.length > schema.maxLength) errs.push(`${path}: longer than ${schema.maxLength} chars`);
    if (schema.minLength && value.length < schema.minLength) errs.push(`${path}: shorter than ${schema.minLength} chars`);
  }
  if (t === 'array') {
    if (schema.maxItems && value.length > schema.maxItems) errs.push(`${path}: more than ${schema.maxItems} items`);
    if (schema.minItems && value.length < schema.minItems) errs.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.items) value.forEach((v, i) => errs.push(...validate(v, schema.items, `${path}[${i}]`)));
  }
  if (t === 'object') {
    for (const r of schema.required || []) if (!(r in value)) errs.push(`${path}.${r}: missing`);
    for (const [k, s] of Object.entries(schema.properties || {})) if (k in value) errs.push(...validate(value[k], s, `${path}.${k}`));
  }
  return errs;
}

export function extractJSON(text) {
  if (text && typeof text === 'object') return text;
  const s = String(text || '').replace(/^[\s\S]*?```(?:json)?\s*([\s\S]*?)```[\s\S]*$/i, '$1');
  try { return JSON.parse(s); } catch { /* fall through */ }
  const a = s.indexOf('{'), z = s.lastIndexOf('}');
  if (a >= 0 && z > a) { try { return JSON.parse(s.slice(a, z + 1)); } catch { /* ignore */ } }
  throw new Error('no parsable JSON in model output');
}

export const CATEGORIES = ['encryption', 'access', 'privacy', 'incident', 'continuity', 'compliance', 'vendor', 'other'];
export const VERDICTS = ['yes', 'no', 'partial', 'not_covered'];

export const PLAN_SCHEMA = {
  type: 'object', required: ['items'],
  properties: { items: { type: 'array', minItems: 1, maxItems: 12, items: {
    type: 'object', required: ['id', 'category', 'queries'],
    properties: {
      id: { type: 'string' }, category: { type: 'string', enum: CATEGORIES },
      queries: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string', maxLength: 120 } },
    } } } },
};
export const ANSWER_SCHEMA = {
  type: 'object', required: ['verdict', 'answer', 'citations'],
  properties: {
    verdict: { type: 'string', enum: VERDICTS },
    answer: { type: 'string', maxLength: 500 },
    citations: { type: 'array', maxItems: 3, items: { type: 'object', required: ['id', 'quote'],
      properties: { id: { type: 'string' }, quote: { type: 'string', maxLength: 300 } } } },
  },
};
export const AUDIT_SCHEMA = {
  type: 'object', required: ['supported', 'issue'],
  properties: { supported: { type: 'boolean' }, issue: { type: 'string', maxLength: 300 } },
};
export const BRIEF_SCHEMA = {
  type: 'object', required: ['summary'],
  properties: { summary: { type: 'string', maxLength: 600 } },
};
