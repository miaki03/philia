import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { defineTool } from '../../../src/contracts/index.js';
import type { TranscriptRecord } from '../../../src/contracts/index.js';
import { nullLogger } from '../../../src/log/logger.js';
import { createPolicy } from '../../../src/policy/index.js';
import { createReasoner, trimRecordsByChars } from '../../../src/agent/reasoner.js';
import { ToolRegistry } from '../../../src/agent/tools/registry.js';
import { LlmTimeoutError } from '../../../src/agent/llm/openai.js';
import { MockLlm, text, throwTurn, toolCall } from '../../mock/mock-llm.js';
import { makeDecision, makeEvent, makePolicyConfig, stubMemory } from './helpers.js';

function makeTools(overrides: { risk?: 'low' | 'high'; enabledTools?: string[] } = {}) {
  const policy = createPolicy({ config: makePolicyConfig(), logger: nullLogger() });
  const registry = new ToolRegistry({
    policy,
    logger: nullLogger(),
    ...(overrides.enabledTools !== undefined ? { enabledTools: overrides.enabledTools } : {}),
  });
  registry.register(
    defineTool({
      name: 'test.echo',
      description: '回显',
      domain: 'info',
      risk: overrides.risk ?? 'low',
      parameters: z.object({ text: z.string() }),
      async handler(args) {
        return { ok: true, content: `tool-saw:${args.text}` };
      },
    }),
  );
  return registry;
}

function makeReasoner(llm: MockLlm, options: { maxSteps?: number; records?: TranscriptRecord[]; tools?: ToolRegistry } = {}) {
  return createReasoner({
    llm,
    tools: options.tools ?? makeTools(),
    memory: stubMemory(options.records ?? []),
    logger: nullLogger(),
    maxSteps: options.maxSteps ?? 6,
    timeoutMs: 1000,
    now: () => 1_700_000_000_000,
  });
}

function transcripts(): TranscriptRecord[] {
  return [
    { id: 'r1', sessionKey: 'group:100', ts: 1, role: 'user', text: '第一句' },
    { id: 'r2', sessionKey: 'group:100', ts: 2, role: 'assistant', text: '第二句' },
  ];
}

describe('trimRecordsByChars', () => {
  it('从最新往回凑预算，返回正序', () => {
    const records = [
      { id: '1', sessionKey: 's', ts: 1, role: 'user' as const, text: 'aa' },
      { id: '2', sessionKey: 's', ts: 2, role: 'user' as const, text: 'bbbb' },
      { id: '3', sessionKey: 's', ts: 3, role: 'user' as const, text: 'cc' },
    ];
    const kept = trimRecordsByChars(records, 8);
    assert.deepEqual(
      kept.map((record) => record.id),
      ['2', '3'],
    );
  });
});

describe('Reasoner', () => {
  it('一次文本回复：带系统提示/上下文/当前消息', async () => {
    const llm = new MockLlm([text('在的')]);
    const result = await makeReasoner(llm, { records: transcripts() }).respond({
      event: makeEvent(),
      decision: makeDecision(),
    });

    assert.equal(result.action, 'reply');
    assert.equal(result.text, '在的');
    assert.equal(result.steps, 1);
    const request = llm.requests[0]!;
    assert.equal(request.messages[0]?.role, 'system');
    assert.match(request.messages[0]?.content ?? '', /人格正文/);
    assert.deepEqual(
      request.messages.slice(1).map((message) => message.role),
      ['user', 'assistant', 'user'],
    );
    assert.match(request.messages.at(-1)?.content ?? '', /小明.*在吗/);
  });

  it('工具调用闭环：结果回灌给模型，第二轮出文本', async () => {
    const llm = new MockLlm([toolCall('test.echo', { text: '你好' }, 'call-1'), text('收到')]);
    const result = await makeReasoner(llm).respond({ event: makeEvent(), decision: makeDecision() });

    assert.equal(result.action, 'reply');
    assert.equal(result.text, '收到');
    assert.equal(result.steps, 2);

    const second = llm.requests[1]!;
    const toolMessage = second.messages.at(-1)!;
    assert.equal(toolMessage.role, 'tool');
    assert.equal(toolMessage.toolCallId, 'call-1');
    assert.match(toolMessage.content, /tool-saw:你好/);
    const assistantMessage = second.messages.at(-2)!;
    assert.equal(assistantMessage.role, 'assistant');
    assert.equal(assistantMessage.toolCalls?.[0]?.name, 'test.echo');
  });

  it('工具被 Policy 拒绝时把拒绝原因回灌给模型', async () => {
    const llm = new MockLlm([toolCall('test.echo', { text: 'x' }), text('那算了')]);
    const result = await makeReasoner(llm, { tools: makeTools({ risk: 'high' }) }).respond({
      event: makeEvent(),
      decision: makeDecision(),
    });
    const toolMessage = llm.requests[1]!.messages.at(-1)!;
    assert.match(toolMessage.content, /ERROR\(owner-required\)/);
    assert.equal(result.text, '那算了');
  });

  it('达到工具循环上限后静默', async () => {
    const llm = new MockLlm([toolCall('test.echo', { text: '1' }), toolCall('test.echo', { text: '2' }), text('不该到这')]);
    const result = await makeReasoner(llm, { maxSteps: 2 }).respond({ event: makeEvent(), decision: makeDecision() });

    assert.equal(result.action, 'silence');
    assert.equal(result.reason, 'max-steps');
    assert.equal(llm.callCount, 2);
  });

  it('LLM 超时 → 静默 llm-timeout', async () => {
    const llm = new MockLlm([throwTurn(new LlmTimeoutError())]);
    const result = await makeReasoner(llm).respond({ event: makeEvent(), decision: makeDecision() });
    assert.equal(result.action, 'silence');
    assert.equal(result.reason, 'llm-timeout');
  });

  it('空回复 → 静默 empty', async () => {
    const llm = new MockLlm([text('   ')]);
    const result = await makeReasoner(llm).respond({ event: makeEvent(), decision: makeDecision() });
    assert.equal(result.action, 'silence');
    assert.equal(result.reason, 'empty');
  });

  it('聚合 token 用量', async () => {
    const llm = new MockLlm([toolCall('test.echo', { text: 'a' }, 'c1'), text('好', { usage: { promptTokens: 7, completionTokens: 3 } })]);
    const result = await makeReasoner(llm).respond({ event: makeEvent(), decision: makeDecision() });
    assert.deepEqual(result.usage, { promptTokens: 7, completionTokens: 3 });
  });
});
