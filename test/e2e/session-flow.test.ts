/**
 * T6 e2e：会话流 / outbox / WAL / 日志落盘 + 工具循环 + 出站拆段。
 *
 * 这些断言证明"一条消息从进来到回复出去"的每一段都有可审计的落盘痕迹：
 *   WAL done、outbox acked、会话流 user+assistant、日志 JSONL 可读、LLM 请求含工具结果回灌。
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { text, toolCall } from '../mock/mock-llm.js';
import {
  deadLettersOf,
  injectGroupAt,
  latestWalStatus,
  logFilesOf,
  outboxEntriesOf,
  readJsonlFile,
  replyIdsOf,
  replyTextOf,
  textOfSegments,
  messageSegmentsOf,
  transcriptOf,
  waitForActionCount,
  walRecordsOf,
  withHarness,
  type LogLine,
} from './helpers.js';
describe('T6 会话流与落盘', () => {
  it('完整回合：工具调用→回复→WAL done/outbox acked/会话流/日志 JSONL 全部可审计', async () => {
    await withHarness(
      {
        label: 'session-flow',
        llmTurns: [toolCall('info.selfStatus', {}), text('在的，我刚看了下自己的状态。')],
      },
      async (harness) => {
        const injected = injectGroupAt(harness.mock, 'Philia 在吗？');
        const [send] = await waitForActionCount(harness.mock, 'send_group_msg', 1);
        assert.equal(replyTextOf(send!), '在的，我刚看了下自己的状态。');
        assert.deepEqual(replyIdsOf(send!), [String(injected.message_id)]);

        // LLM 两步：先工具调用，再文本；第二步必须把工具结果回灌进上下文
        assert.equal(harness.llm.callCount, 2);
        const firstRequest = harness.llm.requests[0];
        assert.equal(firstRequest !== undefined, true);
        assert.equal(
          (firstRequest?.tools ?? []).some((tool) => tool.name === 'info.selfStatus'),
          true,
          '第一请求应带工具 schema',
        );
        const secondRequest = harness.llm.requests[1];
        const toolMessages = (secondRequest?.messages ?? []).filter((message) => message.role === 'tool');
        assert.equal(toolMessages.length, 1, '工具结果应以 role=tool 回灌');
        assert.match(toolMessages[0]?.content ?? '', /在线/);

        await harness.stop();

        // WAL：accepted → processing → done
        const wal = await walRecordsOf(harness.dataDir, 'group:10001');
        const statuses = wal.filter((record) => record.id === wal[wal.length - 1]?.id).map((record) => record.status);
        assert.deepEqual(statuses, ['accepted', 'processing', 'done']);
        const lastEventId = wal[0]?.id;
        assert.equal(lastEventId !== undefined, true);
        assert.equal(latestWalStatus(wal, lastEventId!)?.status, 'done');

        // outbox：一条 acked，ack 带回协议端 message_id
        const outbox = await outboxEntriesOf(harness.dataDir);
        assert.equal(outbox.length, 1);
        assert.equal(outbox[0]?.status, 'acked');
        assert.equal(typeof outbox[0]?.ackMessageId, 'string');
        assert.equal(outbox[0]?.echo, send!.echo, 'outbox echo 与协议端 action echo 一致');

        // 会话流：user + assistant 两条，顺序正确
        const transcript = await transcriptOf(harness.dataDir, 'group:10001');
        assert.equal(transcript.length, 2);
        assert.equal(transcript[0]?.['role'], 'user');
        // at 段在 plainText 里是 '@<qq>' 占位，正文仍完整保留
        assert.equal(String(transcript[0]?.['text']).includes('Philia 在吗？'), true);
        assert.equal(transcript[1]?.['role'], 'assistant');
        assert.equal(transcript[1]?.['text'], '在的，我刚看了下自己的状态。');

        // 日志：JSONL 文件存在且每行可解析，含启动/应答完成
        const logFiles = await logFilesOf(harness.dataDir);
        assert.equal(logFiles.length, 1);
        const logRecords = await readJsonlFile<LogLine>(logFiles[0]!);
        assert.equal(logRecords.length > 0, true);
        assert.equal(
          logRecords.some((record) => record.msg === 'Philia 启动'),
          true,
        );
        const completed = logRecords.find((record) => record.msg === '应答完成');
        assert.equal(completed !== undefined, true, '应记录"应答完成"');
        assert.equal(completed?.['action'], 'reply');
        assert.equal(completed?.['reason'], 'llm');
        assert.equal(completed?.['steps'], 2);

        // 正常链路不应有死信
        assert.equal((await deadLettersOf(harness.dataDir)).length, 0);
      },
    );
  });

  it('出站拆段：长回复按句拆成 ≤ maxSegments 段，逐段 acked，只有首段带引用', async () => {
    await withHarness(
      {
        label: 'session-split',
        config: { egress: { maxCharsPerSegment: 8, maxSegments: 2 } },
        llmTurns: [() => ({ content: '第一句在这里。第二句在这里。', toolCalls: [], finishReason: 'stop' })],
      },
      async (harness) => {
        const injected = injectGroupAt(harness.mock, '说两句');
        const sends = await waitForActionCount(harness.mock, 'send_group_msg', 2);
        const texts = sends.map((record) => replyTextOf(record));
        assert.deepEqual(texts, ['第一句在这里。', '第二句在这里。']);

        const firstSegments = messageSegmentsOf(sends[0]!);
        assert.deepEqual(replyIdsOf(sends[0]!), [String(injected.message_id)], '首段应带 reply');
        assert.equal(textOfSegments(firstSegments).length > 0, true);
        assert.equal(replyIdsOf(sends[1]!).length, 0, '第二段不应再带 reply');
        for (const segment of firstSegments) {
          const value = segment['type'] === 'text' ? String((segment['data'] as { text?: string }).text ?? '') : '';
          assert.equal(Array.from(value).length <= 8, true, '每段字数不得超过 maxCharsPerSegment');
        }

        await harness.stop();
        const outbox = await outboxEntriesOf(harness.dataDir);
        assert.equal(outbox.length, 2);
        assert.deepEqual(
          outbox.map((entry) => entry.status),
          ['acked', 'acked'],
        );
        const outboxTexts = outbox.map((entry) =>
          entry.segments.map((segment) => (segment.type === 'text' ? segment.text : '')).join(''),
        );
        assert.deepEqual(outboxTexts, ['第一句在这里。', '第二句在这里。'], 'outbox 落盘的段文本应与发送一致');
      },
    );
  });
});
