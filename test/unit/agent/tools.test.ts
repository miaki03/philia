import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { defineTool } from '../../../src/contracts/index.js';
import { nullLogger } from '../../../src/log/logger.js';
import { createPolicy } from '../../../src/policy/index.js';
import { ToolRegistry } from '../../../src/agent/tools/registry.js';
import { createBuiltinTools } from '../../../src/agent/tools/builtin.js';
import { FsMemory } from '../../../src/memory/index.js';
import { MemorySectionSchema } from '../../../src/config/schema.js';
import { FakeChannel, makeEvent, makePolicyConfig } from './helpers.js';

const tempDirs: string[] = [];
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function makeRegistry(options: { requesterId?: string; enabledTools?: string[] } = {}) {
  const policy = createPolicy({ config: makePolicyConfig(), logger: nullLogger() });
  return new ToolRegistry({
    policy,
    logger: nullLogger(),
    ...(options.enabledTools !== undefined ? { enabledTools: options.enabledTools } : {}),
  });
}

const echoTool = defineTool({
  name: 'test.echo',
  description: '回显参数',
  domain: 'info',
  risk: 'low',
  parameters: z.object({ text: z.string().describe('要回显的文本') }),
  async handler(args) {
    return { ok: true, content: `echo:${args.text}` };
  },
});

const dangerousTool = defineTool({
  name: 'test.danger',
  description: '高危测试工具',
  domain: 'memory',
  risk: 'high',
  parameters: z.object({}),
  async handler() {
    return { ok: true, content: '不该被执行' };
  },
});

function context() {
  return {
    sessionKey: 'group:100',
    event: makeEvent(),
    requesterId: '2',
    traceId: 'trace-1',
  };
}

describe('ToolRegistry', () => {
  it('注册后转出 LLM 工具描述', () => {
    const registry = makeRegistry().register(echoTool);
    const specs = registry.toLlmToolSpecs();
    assert.equal(specs.length, 1);
    assert.equal(specs[0]?.name, 'test.echo');
    const properties = specs[0]?.parameters['properties'] as Record<string, { description?: string }>;
    assert.equal(properties['text']?.description, '要回显的文本');
  });

  it('按 enabledTools 过滤', () => {
    const registry = makeRegistry({ enabledTools: ['test.echo'] }).register(echoTool, dangerousTool);
    assert.deepEqual(
      registry.toLlmToolSpecs().map((spec) => spec.name),
      ['test.echo'],
    );
    assert.equal(registry.isEnabled('test.danger'), false);
  });

  it('正常执行返回 handler 结果', async () => {
    const registry = makeRegistry({ enabledTools: ['test.echo'] }).register(echoTool);
    const execution = await registry.execute('test.echo', { text: '你好' }, context());
    assert.equal(execution.result.ok, true);
    assert.equal(execution.result.content, 'echo:你好');
  });

  it('参数不合法时返回 invalid-args 并带上原因', async () => {
    const registry = makeRegistry().register(echoTool);
    const execution = await registry.execute('test.echo', { text: 123 }, context());
    assert.equal(execution.result.ok, false);
    assert.equal(execution.result.errorCode, 'invalid-args');
    assert.match(execution.result.content, /text/);
  });

  it('未知工具与未启用工具分别报错', async () => {
    const registry = makeRegistry({ enabledTools: ['test.echo'] }).register(echoTool, dangerousTool);
    const unknown = await registry.execute('nope', {}, context());
    assert.equal(unknown.result.errorCode, 'unknown-tool');

    const disabled = await registry.execute('test.danger', {}, context());
    assert.equal(disabled.result.errorCode, 'tool-disabled');
  });

  it('Policy 拒绝时返回原因且不执行 handler', async () => {
    const registry = makeRegistry().register(echoTool, dangerousTool);
    const execution = await registry.execute('test.danger', {}, context());
    assert.equal(execution.result.ok, false);
    assert.equal(execution.result.errorCode, 'owner-required');
    assert.equal(execution.policy?.allow, false);
    assert.doesNotMatch(execution.result.content, /不该被执行/);
  });

  it('handler 抛错被兜住，不会冒泡', async () => {
    const boom = defineTool({
      name: 'test.boom',
      description: 'boom',
      domain: 'info',
      risk: 'low',
      parameters: z.object({}),
      async handler() {
        throw new Error('炸了');
      },
    });
    const registry = makeRegistry().register(boom);
    const execution = await registry.execute('test.boom', {}, context());
    assert.equal(execution.result.ok, false);
    assert.equal(execution.result.errorCode, 'handler-error');
    assert.match(execution.result.content, /炸了/);
  });
});

describe('内置工具', () => {
  it('info.getGroupInfo 走 channel.call 并返回摘要', async () => {
    const channel = new FakeChannel().onAction('get_group_info', () => ({
      group_id: 100,
      group_name: '测试群',
      member_count: 42,
    }));
    const base = await mkdtemp(join(tmpdir(), 'stella-tools-'));
    tempDirs.push(base);
    const memory = new FsMemory({ config: MemorySectionSchema.parse({}), logger: nullLogger(), baseDir: base });
    const registry = makeRegistry().register(...createBuiltinTools({ channel, memory, logger: nullLogger(), now: () => 100 }));

    const execution = await registry.execute('info.getGroupInfo', {}, context());
    assert.equal(execution.result.ok, true);
    assert.match(execution.result.content, /测试群/);
    assert.match(execution.result.content, /42/);
    assert.deepEqual(channel.calls[0], { action: 'get_group_info', params: { group_id: 100 } });
  });

  it('memory.remember 写入当前用户模型', async () => {
    const base = await mkdtemp(join(tmpdir(), 'stella-tools-'));
    tempDirs.push(base);
    const memory = new FsMemory({ config: MemorySectionSchema.parse({}), logger: nullLogger(), baseDir: base });
    const registry = makeRegistry().register(
      ...createBuiltinTools({ channel: new FakeChannel(), memory, logger: nullLogger(), now: () => 100 }),
    );

    const execution = await registry.execute('memory.remember', { text: '下周三生日' }, context());
    assert.equal(execution.result.ok, true);
    const user = await memory.loadUser('2');
    assert.equal(user.notes.length, 1);
    assert.equal(user.notes[0]?.text, '下周三生日');
  });

  it('memory.forget 对非 owner 拒绝、对 owner 放行', async () => {
    const base = await mkdtemp(join(tmpdir(), 'stella-tools-'));
    tempDirs.push(base);
    const memory = new FsMemory({ config: MemorySectionSchema.parse({}), logger: nullLogger(), baseDir: base });
    for (const qq of ['1', '2']) {
      await memory.saveUser({
        qq,
        aliases: [],
        notes: [{ id: 'n1', text: '旧事', createdAt: 1 }],
        updatedAt: 0,
      });
    }
    const registry = makeRegistry().register(
      ...createBuiltinTools({ channel: new FakeChannel(), memory, logger: nullLogger(), now: () => 100 }),
    );

    const denied = await registry.execute('memory.forget', { noteId: 'n1' }, context());
    assert.equal(denied.result.ok, false);
    assert.equal(denied.result.errorCode, 'owner-required');
    assert.equal((await memory.loadUser('2')).notes.length, 1);

    const allowed = await registry.execute('memory.forget', { noteId: 'n1' }, {
      ...context(),
      requesterId: '1',
    });
    assert.equal(allowed.result.ok, true);
    assert.equal((await memory.loadUser('1')).notes.length, 0);
  });
});
