import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nullLogger } from '../../../src/log/logger.js';
import type { TranscriptRecord } from '../../../src/contracts/index.js';
import { DEFAULT_PERSONA, FsMemory, sanitizeKey } from '../../../src/memory/index.js';
import { MemorySectionSchema } from '../../../src/config/schema.js';

const tempDirs: string[] = [];

async function makeMemory(): Promise<{ base: string; memory: FsMemory }> {
  const base = await mkdtemp(join(tmpdir(), 'philia-memory-'));
  tempDirs.push(base);
  const memory = new FsMemory({
    config: MemorySectionSchema.parse({}),
    logger: nullLogger(),
    baseDir: base,
  });
  return { base, memory };
}

function record(id: string, text: string, ts = 1): TranscriptRecord {
  return { id, sessionKey: 'group:100', ts, role: 'user', text };
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('sanitizeKey', () => {
  it('把 sessionKey 转成文件安全名', () => {
    assert.equal(sanitizeKey('group:123'), 'group_123');
    assert.equal(sanitizeKey('private:45'), 'private_45');
    assert.equal(sanitizeKey('a/b:c'), 'a_b_c');
  });
});

describe('FsMemory persona', () => {
  it('没有文件时返回默认人格', async () => {
    const { memory } = await makeMemory();
    const persona = await memory.loadPersona();
    assert.equal(persona.text, DEFAULT_PERSONA);
    assert.equal(persona.name, 'Philia');
  });

  it('保存后可从 Markdown 标题读出名字', async () => {
    const { base, memory } = await makeMemory();
    await memory.savePersona({ name: '小菲', text: '# 小菲\n你是一个安静的伙伴。', updatedAt: 0 });
    const persona = await memory.loadPersona();
    assert.equal(persona.name, '小菲');
    assert.match(persona.text, /安静的伙伴/);
    const raw = await readFile(join(base, 'data', 'identity', 'persona.md'), 'utf8');
    assert.match(raw, /小菲/);
  });
});

describe('FsMemory 会话流', () => {
  it('追加后 readRecent 返回最近的 N 条且保持正序', async () => {
    const { memory } = await makeMemory();
    await memory.appendTranscript(record('1', '一'));
    await memory.appendTranscript(record('2', '二'));
    await memory.appendTranscript(record('3', '三'));

    const recent = await memory.readRecent('group:100', 2);
    assert.deepEqual(
      recent.map((item) => item.id),
      ['2', '3'],
    );
    assert.deepEqual(await memory.readRecent('group:100', 0), []);
    assert.deepEqual(await memory.readRecent('group:999', 5), []);
  });

  it('坏行被跳过而不是整体崩掉', async () => {
    const { base, memory } = await makeMemory();
    await memory.appendTranscript(record('1', '好行'));
    const file = join(base, 'data', 'sessions', 'group_100.jsonl');
    await writeFile(file, (await readFile(file, 'utf8')) + '{"broken": \n', 'utf8');

    const recent = await memory.readRecent('group:100', 10);
    assert.deepEqual(
      recent.map((item) => item.id),
      ['1'],
    );
  });
});

describe('FsMemory 用户模型与场景', () => {
  it('默认用户模型为空，保存后可重读', async () => {
    const { memory } = await makeMemory();
    const empty = await memory.loadUser('42');
    assert.equal(empty.qq, '42');
    assert.deepEqual(empty.notes, []);

    await memory.saveUser({
      qq: '42',
      aliases: ['小明'],
      notes: [{ id: 'n1', text: '下周三生日', createdAt: 1 }],
      updatedAt: 0,
    });
    const loaded = await memory.loadUser('42');
    assert.deepEqual(loaded.aliases, ['小明']);
    assert.equal(loaded.notes[0]?.text, '下周三生日');
  });

  it('损坏的用户 JSON 按空模型处理', async () => {
    const { base, memory } = await makeMemory();
    await memory.saveUser({ qq: '42', aliases: [], notes: [], updatedAt: 0 });
    await writeFile(join(base, 'data', 'users', '42.json'), '{oops', 'utf8');
    const loaded = await memory.loadUser('42');
    assert.deepEqual(loaded.notes, []);
  });

  it('场景状态可保存重读', async () => {
    const { memory } = await makeMemory();
    const empty = await memory.loadScene('group:100');
    assert.equal(empty.updatedAt, 0);

    await memory.saveScene('group:100', { mood: '平静', energy: 70, present: true, updatedAt: 0 });
    const scene = await memory.loadScene('group:100');
    assert.equal(scene.mood, '平静');
    assert.equal(scene.energy, 70);
    assert.equal(scene.present, true);
  });
});
