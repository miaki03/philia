import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { zodToJsonSchema } from '../../../src/agent/zod-schema.js';

describe('zodToJsonSchema', () => {
  it('对象：必填/可选/默认值/描述', () => {
    const schema = z.object({
      name: z.string().min(1).max(20).describe('名字'),
      age: z.number().int().min(0).optional(),
      tags: z.array(z.string()).optional(),
      mode: z.enum(['a', 'b']).default('a'),
    });
    const json = zodToJsonSchema(schema) as {
      type: string;
      properties: Record<string, Record<string, unknown>>;
      required: string[];
    };
    assert.equal(json.type, 'object');
    assert.equal(json.properties['name']?.['type'], 'string');
    assert.equal(json.properties['name']?.['minLength'], 1);
    assert.equal(json.properties['name']?.['description'], '名字');
    assert.equal(json.properties['age']?.['type'], 'integer');
    assert.equal(json.properties['tags']?.['type'], 'array');
    assert.equal((json.properties['mode']?.['enum'] as string[] | undefined)?.[0], 'a');
    assert.equal(json.properties['mode']?.['default'], 'a');
    assert.deepEqual(json.required, ['name']);
  });

  it('顶层 optional / 联合 / 记录类型不炸', () => {
    assert.equal((zodToJsonSchema(z.string().optional()) as { type: string }).type, 'string');
    const union = zodToJsonSchema(z.union([z.string(), z.number()])) as { anyOf: unknown[] };
    assert.equal(union.anyOf.length, 2);
    const record = zodToJsonSchema(z.record(z.string(), z.number())) as { additionalProperties: unknown };
    assert.deepEqual(record.additionalProperties, { type: 'number' });
  });

  it('不认识的类型退化成空 schema，而不是抛错', () => {
    const weird = zodToJsonSchema(z.unknown());
    assert.deepEqual(weird, {});
  });
});
