/**
 * T6 e2e：F1 协议端断线重连 + 重连静默期。
 *
 * 剧本：连接正常 → mock 主动断开（terminate）→ 通道退避重连 → 重连后 quietPeriodMs
 * 静默期内**不立即发送**（发送被延后）→ 静默期过后恢复处理。
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sleep, waitFor, waitForActionCount, withHarness } from './helpers.js';

describe('T6 断线重连（F1）', () => {
  it('协议端断开后自动重连，重连静默期内发送被延后，之后恢复正常处理', async () => {
    const quietPeriodMs = 400;
    await withHarness(
      {
        label: 'f1-reconnect',
        config: { channel: { reconnect: { quietPeriodMs } } },
        llmTurns: [
          () => ({ content: '断线前的回复', toolCalls: [], finishReason: 'stop' }),
          () => ({ content: '重连后的回复', toolCalls: [], finishReason: 'stop' }),
          () => ({ content: '静默期后的回复', toolCalls: [], finishReason: 'stop' }),
        ],
      },
      async (harness) => {
        await harness.mock.waitForConnections(1, 5000);
        assert.equal(harness.channel.status().state, 'connected');

        // 1) 断线前正常回复
        harness.mock.injectMessage({
          kind: 'group',
          chatId: '10001',
          senderId: '20001',
          text: '断线前',
          atSelf: true,
        });
        await waitForActionCount(harness.mock, 'send_group_msg', 1);
        assert.equal(
          harness.logRecords().some((record) => record.msg === '通道断开'),
          false,
          '此时还没断开',
        );

        // 2) 协议端主动断开 → 期待自动重连
        const dropped = harness.mock.dropConnections('terminate');
        assert.equal(dropped >= 1, true);
        await waitFor(
          () => (harness.channel.status().state === 'reconnecting' ? true : undefined),
          3000,
          '进入重连状态',
        );
        await waitFor(
          () =>
            harness.mock.connectionCount >= 2 && harness.channel.status().state === 'connected'
              ? true
              : undefined,
          8000,
          '自动重连成功',
        );
        assert.equal(harness.channel.status().reconnectAttempt, 0, '连上后重连计数归零');

        // 3) 静默期内发消息：send 应被推迟到静默期结束（>= 约 quietPeriodMs - 轮询误差）
        const injectedAt = Date.now();
        harness.mock.injectMessage({
          kind: 'group',
          chatId: '10001',
          senderId: '20001',
          text: '重连后第一条',
          atSelf: true,
        });
        await waitForActionCount(harness.mock, 'send_group_msg', 2);
        const elapsedMs = Date.now() - injectedAt;
        assert.equal(
          elapsedMs >= quietPeriodMs - 150,
          true,
          `静默期内发送应被延后（实际 ${elapsedMs}ms，quietPeriodMs=${quietPeriodMs}）`,
        );
        assert.equal(elapsedMs < 5000, true, `延后不应过长（实际 ${elapsedMs}ms）`);

        // 4) 静默期过后恢复正常处理：再发一条应快速回复
        const afterQuietAt = Date.now();
        harness.mock.injectMessage({
          kind: 'group',
          chatId: '10001',
          senderId: '20001',
          text: '静默期之后',
          atSelf: true,
        });
        const sends = await waitForActionCount(harness.mock, 'send_group_msg', 3);
        const fastElapsedMs = Date.now() - afterQuietAt;
        assert.equal(fastElapsedMs < 2000, true, `静默期后不应再有延迟（实际 ${fastElapsedMs}ms）`);
        assert.equal(sends.length, 3);

        const messages = harness.logMessages();
        assert.equal(messages.includes('通道断开'), true, '应记录断线日志');
        assert.equal(
          messages.some((message) => message === '安排重连' || message === '通道重连成功'),
          true,
          '应记录重连过程日志',
        );

        // 断线缺口不补消息（v1 承诺边界），但 app 不崩、状态正常
        await sleep(50);
        assert.equal(harness.channel.status().state, 'connected');
      },
    );
  });
});
