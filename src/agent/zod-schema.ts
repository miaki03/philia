/**
 * zod → JSON Schema（T4）。只覆盖本项目工具实际用到的子集：
 * object / string / number / boolean / array / enum / literal / union / optional / default / nullable / record。
 *
 * 不引 zod-to-json-schema 依赖：少一个包，且失败行为可预期（不认识的类型退化成 {}，
 * 至少不会让工具注册炸掉）。
 */

import { z } from 'zod';

export type JsonSchema = Record<string, unknown>;

interface ZodDefLike {
  typeName?: string;
  innerType?: z.ZodTypeAny;
  schema?: z.ZodTypeAny;
  type?: z.ZodTypeAny;
  options?: z.ZodTypeAny[];
  values?: string[];
  value?: unknown;
  checks?: Array<{ kind: string; value?: number; regex?: RegExp }>;
  shape?: () => Record<string, z.ZodTypeAny>;
  unknownKeys?: string;
  keyType?: z.ZodTypeAny;
  valueType?: z.ZodTypeAny;
  description?: string;
  defaultValue?: () => unknown;
}

function defOf(schema: z.ZodTypeAny): ZodDefLike {
  return (schema as unknown as { _def: ZodDefLike })._def;
}

function withDescription(schema: z.ZodTypeAny, out: JsonSchema): JsonSchema {
  const description = schema.description ?? defOf(schema).description;
  return description !== undefined && description !== '' ? { ...out, description } : out;
}

function unwrapOptional(schema: z.ZodTypeAny): { inner: z.ZodTypeAny; optional: boolean; defaultValue?: unknown } {
  if (schema instanceof z.ZodOptional) return { inner: schema.unwrap(), optional: true };
  if (schema instanceof z.ZodDefault) {
    const def = defOf(schema);
    return {
      inner: def.innerType ?? schema,
      optional: true,
      ...(typeof def.defaultValue === 'function' ? { defaultValue: def.defaultValue() } : {}),
    };
  }
  return { inner: schema, optional: false };
}

export function zodToJsonSchema(schema: z.ZodTypeAny): JsonSchema {
  return convert(schema);
}

function convert(schema: z.ZodTypeAny): JsonSchema {
  const def = defOf(schema);

  if (schema instanceof z.ZodOptional) return convert(schema.unwrap());
  if (schema instanceof z.ZodNullable) {
    return { ...convert(schema.unwrap()), nullable: true };
  }
  if (schema instanceof z.ZodDefault) {
    const out = convert(def.innerType ?? schema);
    if (typeof def.defaultValue === 'function') return { ...out, default: def.defaultValue() };
    return out;
  }
  if (schema instanceof z.ZodEffects) {
    return convert(def.schema ?? schema);
  }
  if (schema instanceof z.ZodBranded) {
    return convert(def.type ?? schema);
  }
  if (schema instanceof z.ZodCatch) {
    return convert(def.innerType ?? schema);
  }

  if (schema instanceof z.ZodString) {
    const out: JsonSchema = { type: 'string' };
    let minLength: number | undefined;
    let maxLength: number | undefined;
    for (const check of def.checks ?? []) {
      if (check.kind === 'min' && typeof check.value === 'number') minLength = check.value;
      if (check.kind === 'max' && typeof check.value === 'number') maxLength = check.value;
      if (check.kind === 'length' && typeof check.value === 'number') {
        minLength = check.value;
        maxLength = check.value;
      }
      if (check.kind === 'email') out['format'] = 'email';
      if (check.kind === 'url') out['format'] = 'uri';
      if (check.kind === 'uuid') out['format'] = 'uuid';
    }
    if (minLength !== undefined) out['minLength'] = minLength;
    if (maxLength !== undefined) out['maxLength'] = maxLength;
    return withDescription(schema, out);
  }

  if (schema instanceof z.ZodNumber) {
    const out: JsonSchema = { type: 'number' };
    for (const check of def.checks ?? []) {
      if (check.kind === 'int') out['type'] = 'integer';
      if (check.kind === 'min' && typeof check.value === 'number') out['minimum'] = check.value;
      if (check.kind === 'max' && typeof check.value === 'number') out['maximum'] = check.value;
    }
    return withDescription(schema, out);
  }

  if (schema instanceof z.ZodBoolean) return withDescription(schema, { type: 'boolean' });

  if (schema instanceof z.ZodLiteral) {
    const value = def.value;
    return withDescription(schema, { const: value, type: typeof value === 'number' ? 'number' : typeof value });
  }

  if (schema instanceof z.ZodEnum) {
    return withDescription(schema, { type: 'string', enum: [...(def.values ?? [])] });
  }

  if (schema instanceof z.ZodArray) {
    const itemType = def.type;
    const out: JsonSchema = {
      type: 'array',
      ...(itemType !== undefined ? { items: convert(itemType) } : {}),
    };
    for (const check of def.checks ?? []) {
      if (check.kind === 'min' && typeof check.value === 'number') out['minItems'] = check.value;
      if (check.kind === 'max' && typeof check.value === 'number') out['maxItems'] = check.value;
    }
    return withDescription(schema, out);
  }

  if (schema instanceof z.ZodUnion) {
    return withDescription(schema, { anyOf: (def.options ?? []).map((option) => convert(option)) });
  }

  if (schema instanceof z.ZodObject) {
    const shape = def.shape?.() ?? {};
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const [key, childSchema] of Object.entries(shape)) {
      const { inner } = unwrapOptional(childSchema);
      const converted = convert(inner);
      const withDefault = childSchema instanceof z.ZodDefault ? (defOf(childSchema).defaultValue?.() as unknown) : undefined;
      properties[key] = withDefault !== undefined ? { ...converted, default: withDefault } : converted;
      if (!(childSchema instanceof z.ZodOptional) && !(childSchema instanceof z.ZodDefault)) {
        required.push(key);
      }
    }
    const out: JsonSchema = { type: 'object', properties };
    if (required.length > 0) out['required'] = required;
    if (def.unknownKeys === 'strict') out['additionalProperties'] = false;
    return withDescription(schema, out);
  }

  if (schema instanceof z.ZodRecord) {
    return withDescription(schema, {
      type: 'object',
      additionalProperties: def.valueType !== undefined ? convert(def.valueType) : true,
    });
  }

  if (schema instanceof z.ZodNull) return { type: 'null' };
  if (schema instanceof z.ZodDate) return { type: 'string', format: 'date-time' };

  // 不认识：允许任何值（工具参数尽量用上面这些类型）
  return withDescription(schema, {});
}
