/**
 * T6 e2e：F7 LLM 超时 / 调用失败 / 空回复 / 工具循环超限 → 静默不发送，且不阻塞下一条。
 *
 * 用 MockLlm 的脚本回合模拟各类 LLM 故障；断言以 respond.result.reason + mock 收到的
 * send_* action 数为准（e2e 只看外部可观察行为，不 mock Reasoner）。
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { text, toolCall, throwTurn } from '../mock/mock-llm.js';
import {
  captureResults,
  injectGroupAt,
  replyTextOf,
  sleep,
  waitForActionCount,
  waitForResults,
  withHarness,
} from './helpers.js';

function errorWithName(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

describe('T6 LLM 故障（F7）', () => {
  it('超时/调用失败/空回复/工具循环超限 → 静默，下一条正常消息仍能回复', async () => {
    await withHarness(
      {
        label: 'f7-llm',
        config: { agent: { maxSteps: 2 } },
        llmTurns: [
          throwTurn(errorWithName('LlmTimeoutError', 'mock: LLM 超时')),
          throwTurn(new Error('mock: 网络中断')),
          text(''), // 空回复
          toolCall('info.selfStatus', {}), // 工具循环超限：maxSteps=2，两步都是工具调用
          toolCall('info.selfStatus', {}),
          text('正常回复：我缓过来了'),
        ],
      },
      async (harness) => {
        const captured = captureResults(harness.app);

        injectGroupAt(harness.mock, '第一句：会超时');
        await waitForResults(captured, 1);
        assert.equal(captured.results[0]?.action, 'silence');
        assert.equal(captured.results[0]?.reason, 'llm-timeout');

        injectGroupAt(harness.mock, '第二句：LLM 调用失败');
        await waitForResults(captured, 2);
        assert.equal(captured.results[1]?.action, 'silence');
        assert.equal(captured.results[1]?.reason, 'llm-error');

        injectGroupAt(harness.mock, '第三句：空回复');
        await waitForResults(captured, 3);
        assert.equal(captured.results[2]?.action, 'silence');
        assert.equal(captured.results[2]?.reason, 'empty');

        injectGroupAt(harness.mock, '第四句：工具循环停不下来');
        await waitForResults(captured, 4);
        assert.equal(captured.results[3]?.action, 'silence');
        assert.equal(captured.results[3]?.reason, 'max-steps');
        assert.equal(captured.results[3]?.steps, 2, 'maxSteps=2 用尽后静默');

        // 前 4 条都静默，不应有任何发送；且下一条不被前面积压的故障卡住
        await sleep(150);
        assert.equal(harness.mock.actionsOf('send_group_msg').length, 0, '静默回合不应发送');

        injectGroupAt(harness.mock, '第五句：正常');
        await waitForResults(captured, 5);
        assert.equal(captured.results[4]?.action, 'reply');
        assert.equal(captured.results[4]?.reason, 'llm');

        const [send] = await waitForActionCount(harness.mock, 'send_group_msg', 1);
        assert.equal(replyTextOf(send!), '正常回复：我缓过来了');
        await sleep(100);
        assert.equal(harness.mock.actionsOf('send_group_msg').length, 1, '只回复正常的那一条');
        assert.equal(harness.llm.callCount, 6, 'LLM 调用次数 = 各回合步数之和');
      },
    );
  });
});
