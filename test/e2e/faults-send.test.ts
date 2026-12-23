/**
 * T6 e2e：发送侧故障剧本。
 *   F2  send_* 无回执 → unknown（不重发）+ outbox failed + 死信；
 *   F8  协议端 retcode 失败 → failed + 死信，不重试；
 *   F9  免打扰时段被 @ → silence（可压过 @），不发送；
 *   F6  规则插件抛错 → 死信 + 管线继续（正常规则照常回复）。
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  captureDecisions,
  deadLettersOf,
  injectGroupAt,
  outboxEntriesOf,
  replyTextOf,
  sleep,
  waitForActionCount,
  waitForAsync,
  waitForDecisions,
  withHarness,
} from './helpers.js';

/** 生成一个覆盖当前本地时间的免打扰窗口（跨零点也成立）。 */
function silenceWindowAroundNow(padMinutes = 5): { start: string; end: string } {
  const now = new Date();
  const minutes = now.getHours() * 60 + now.getMinutes();
  const fmt = (value: number): string => {
    const wrapped = ((value % 1440) + 1440) % 1440;
    return `${String(Math.floor(wrapped / 60)).padStart(2, '0')}:${String(wrapped % 60).padStart(2, '0')}`;
  };
  return { start: fmt(minutes - padMinutes), end: fmt(minutes + padMinutes) };
}

describe('T6 发送侧故障（F2/F8/F9/F6）', () => {
  it('F2 send 不回 ack：ack=unknown → outbox failed + 死信 unknown-ack，绝不重发', async () => {
    await withHarness(
      {
        label: 'f2-no-ack',
        config: { channel: { echoTimeoutMs: 400 } },
        llmTurns: [() => ({ content: '不会送达的回复', toolCalls: [], finishReason: 'stop' })],
      },
      async (harness) => {
        harness.mock.setNoAckActions(['send_group_msg']);
        injectGroupAt(harness.mock, '发出去别回执');
        const [send] = await waitForActionCount(harness.mock, 'send_group_msg', 1);
        assert.equal(replyTextOf(send!), '不会送达的回复');

        // echo 超时（400ms）后 egress 置 sent→failed 并写死信
        const failed = await waitForAsync(async () => {
          const entries = await outboxEntriesOf(harness.dataDir);
          return entries.find((entry) => entry.status === 'failed');
        }, 6000, 'outbox 应出现 failed');
        assert.equal(failed.echo, send!.echo, 'outbox echo 必须与协议端 echo 配对');
        assert.match(failed.lastError ?? '', /unknown-ack/);

        const letter = await waitForAsync(async () => {
          const letters = await deadLettersOf(harness.dataDir);
          return letters.find((item) => item.reason === 'unknown-ack');
        }, 6000, '死信 unknown-ack');
        assert.equal(letter.topic, 'egress');

        // 明确不重发：等过一个完整的回执超时窗口后再确认只有 1 条 send
        await sleep(900);
        assert.equal(harness.mock.actionsOf('send_group_msg').length, 1, 'unknown-ack 不得重发');
        assert.equal(harness.llm.callCount, 1);
        assert.equal(
          harness.logRecords().some((record) => record.msg === '发送回执未知（可能已发出），不重发，进死信'),
          true,
          '应有 unknown-ack 醒目日志',
        );
      },
    );
  });

  it('F8 协议端返回失败 retcode：outbox failed + 死信 send-failed，不重试', async () => {
    await withHarness(
      {
        label: 'f8-retcode',
        llmTurns: [() => ({ content: '这条会失败', toolCalls: [], finishReason: 'stop' })],
      },
      async (harness) => {
        harness.mock.failNext('send_group_msg', 1200, 'mock 注入：风控拦截');
        injectGroupAt(harness.mock, '发一条会被协议端拒绝的');
        const [send] = await waitForActionCount(harness.mock, 'send_group_msg', 1);

        const failed = await waitForAsync(async () => {
          const entries = await outboxEntriesOf(harness.dataDir);
          return entries.find((entry) => entry.status === 'failed');
        }, 6000, 'outbox failed');
        assert.equal(failed.echo, send!.echo);
        assert.match(failed.lastError ?? '', /风控拦截/);

        const letter = await waitForAsync(async () => {
          const letters = await deadLettersOf(harness.dataDir);
          return letters.find((item) => item.reason === 'send-failed');
        }, 6000, '死信 send-failed');
        assert.equal(letter.topic, 'egress');
        const payload = letter.payload as { ack?: { retcode?: number; status?: string } };
        assert.equal(payload.ack?.status, 'failed');
        assert.equal(payload.ack?.retcode, 1200, '死信里应保留协议端 retcode');

        await sleep(300);
        assert.equal(harness.mock.actionsOf('send_group_msg').length, 1, '明确失败不得重试');
        assert.equal(
          harness.logRecords().some((record) => record.msg === '协议端明确失败，不重试，进死信'),
          true,
        );
      },
    );
  });

  it('F9 免打扰时段被 @：silence 压过 @（silenced=true），不调 LLM、不发送', async () => {
    const window = silenceWindowAroundNow();
    await withHarness(
      {
        label: 'f9-silence',
        config: {
          trigger: {
            profiles: {
              group: {
                silence: { start: window.start, end: window.end, exemptMention: false },
              },
            },
          },
        },
      },
      async (harness) => {
        const captured = captureDecisions(harness.app);
        injectGroupAt(harness.mock, '@你一下，但现在免打扰');
        const [decision] = await waitForDecisions(captured, 1);
        assert.equal(decision?.respond, false);
        assert.equal(decision?.reason, 'silence');
        assert.equal(decision?.silenced, true);
        assert.equal(decision?.ruleId, 'builtin-silence');
        assert.equal(harness.llm.callCount, 0, 'silence 决策不应调 LLM');
        await sleep(150);
        assert.equal(harness.mock.actionsOf('send_group_msg').length, 0, 'silence 不应发送');
        assert.equal(
          harness.logRecords().some((record) => record.msg === 'silence 否决（可压过 @）'),
          true,
        );
      },
    );
  });

  it('F6 规则插件抛错：该规则记死信，管线继续，正常规则照常回复', async () => {
    await withHarness(
      {
        label: 'f6-rule-error',
        rulesFiles: {
          'boom.mjs': [
            'export default [',
            "  { id: 'boom', priority: 1, kind: 'score', evaluate() { throw new Error('rule boom（故意抛错）'); } },",
            '];',
            '',
          ].join('\n'),
          'ok.mjs': [
            'export default [',
            "  { id: 'ok', priority: 200, kind: 'override', evaluate() { return { hit: true, reason: 'always', effect: 'respond' }; } },",
            '];',
            '',
          ].join('\n'),
        },
        config: { trigger: { profiles: { group: { rules: ['boom', 'ok'] } } } },
        llmTurns: [() => ({ content: '规则抛错也照常回', toolCalls: [], finishReason: 'stop' })],
      },
      async (harness) => {
        const captured = captureDecisions(harness.app);
        injectGroupAt(harness.mock, '触发规则链');
        const [decision] = await waitForDecisions(captured, 1);
        assert.equal(decision?.respond, true);
        assert.equal(decision?.reason, 'override:ok');

        const [send] = await waitForActionCount(harness.mock, 'send_group_msg', 1);
        assert.equal(replyTextOf(send!), '规则抛错也照常回');

        const letter = await waitForAsync(async () => {
          const letters = await deadLettersOf(harness.dataDir);
          return letters.find((item) => item.reason === 'rule-error');
        }, 6000, '规则抛错死信');
        assert.equal(letter.topic, 'trigger');
        assert.deepEqual((letter.payload as { ruleId?: string }).ruleId, 'boom');
        assert.equal(
          harness.logRecords().some((record) => record.msg === '触发规则抛错，记死信后继续其他规则'),
          true,
        );
      },
    );
  });
});
