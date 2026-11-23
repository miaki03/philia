/**
 * T6 e2e：触发矩阵（群未绑定 / 已绑定 @ / 私聊 / 未 @ / 重复投递 / 自身回声）。
 *
 * 全部走真实装配：mock 协议端 → 真 WS 通道 → startApp（WAL/触发/Reasoner/Egress）→ send。
 * 断言点以"外部可观察行为"为准：mock 收到的 action、trigger.decision、WAL/会话流落盘。
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  captureDecisions,
  injectGroupAt,
  injectPrivate,
  latestWalStatus,
  replyIdsOf,
  replyTextOf,
  sleep,
  transcriptOf,
  waitForActionCount,
  waitForAsync,
  waitForDecisions,
  walRecordsOf,
  withHarness,
} from './helpers.js';

describe('T6 触发矩阵', () => {
  it('群未绑定 profile：decision=no-group-rule，不调 LLM、不发送，WAL 记 done（D-006）', async () => {
    await withHarness(
      {
        label: 'matrix-unbound',
        // 默认只绑定 10001；这里往 77777 发，验证"绑定表里没有的群默认不处理"
        config: { trigger: { groups: { '10001': 'group' } } },
      },
      async (harness) => {
        const captured = captureDecisions(harness.app);
        const injected = injectGroupAt(harness.mock, '在吗？', { chatId: '77777' });
        const [decision] = await waitForDecisions(captured, 1);
        assert.equal(decision?.respond, false);
        assert.equal(decision?.reason, 'no-group-rule');
        assert.equal(decision?.profileName, '(unbound)');
        assert.equal(harness.llm.callCount, 0, '未绑定群不应调 LLM');
        assert.equal(harness.app.trigger.bufferSize('group:77777'), 1, '未绑定群也要入历史缓冲（D9）');
        await sleep(100);
        assert.equal(harness.mock.actionsOf('send_group_msg').length, 0, '未绑定群不应发送');

        const wal = await waitForAsync(async () => {
          const records = await walRecordsOf(harness.dataDir, 'group:77777');
          const latest = records[records.length - 1];
          return latest?.event.messageId === String(injected.message_id) && latest.status === 'done'
            ? records
            : undefined;
        }, 5000, '未绑定群的 WAL 应走完 accepted→done');
        assert.equal(latestWalStatus(wal, wal[wal.length - 1]!.id)?.status, 'done');
      },
    );
  });

  it('已绑定群 @ 我：回复（send_group_msg，首段带 reply 引用），WAL done、会话流落盘', async () => {
    await withHarness({ label: 'matrix-group-at', llmTurns: [() => ({ content: '在的，怎么啦？', toolCalls: [], finishReason: 'stop' })] }, async (harness) => {
      const captured = captureDecisions(harness.app);
      const injected = injectGroupAt(harness.mock, 'Philia 在吗？');
      const [decision] = await waitForDecisions(captured, 1);
      assert.equal(decision?.respond, true);
      assert.equal(decision?.reason, 'score:builtin-probability');
      assert.equal(decision?.profileName, 'group');

      const [send] = await waitForActionCount(harness.mock, 'send_group_msg', 1);
      assert.equal(send?.params['group_id'], 10001);
      assert.equal(replyTextOf(send!), '在的，怎么啦？');
      assert.deepEqual(replyIdsOf(send!), [String(injected.message_id)], '首段应引用原消息');
      assert.equal(harness.llm.callCount, 1);

      // 落盘：WAL done + 会话流 user/assistant
      await waitForAsync(async () => {
        const records = await walRecordsOf(harness.dataDir, 'group:10001');
        const latest = records[records.length - 1];
        return latest?.event.messageId === String(injected.message_id) && latest.status === 'done'
          ? records
          : undefined;
      }, 5000, 'WAL done');
      const transcript = await transcriptOf(harness.dataDir, 'group:10001');
      const roles = transcript.map((record) => record['role']);
      assert.deepEqual(roles.slice(-2), ['user', 'assistant']);
      assert.equal(transcript[transcript.length - 1]?.['text'], '在的，怎么啦？');
    });
  });

  it('私聊默认 profile：回复 send_private_msg，会话键 private:<qq>', async () => {
    await withHarness(
      { label: 'matrix-private', llmTurns: [() => ({ content: '嗯，在呢。', toolCalls: [], finishReason: 'stop' })] },
      async (harness) => {
        const captured = captureDecisions(harness.app);
        injectPrivate(harness.mock, '你好');
        const [decision] = await waitForDecisions(captured, 1);
        assert.equal(decision?.respond, true);
        assert.equal(decision?.profileName, 'private');

        const [send] = await waitForActionCount(harness.mock, 'send_private_msg', 1);
        assert.equal(send?.params['user_id'], 20002);
        assert.equal(replyTextOf(send!), '嗯，在呢。');
        const transcript = await transcriptOf(harness.dataDir, 'private:20002');
        assert.equal(transcript.length >= 2, true);
        assert.equal(transcript[0]?.['sessionKey'], 'private:20002');
      },
    );
  });

  it('已绑定群但没 @ 我：入场门关闭（gate-closed），不调 LLM、不发送', async () => {
    await withHarness({ label: 'matrix-gate-closed' }, async (harness) => {
      const captured = captureDecisions(harness.app);
      harness.mock.injectMessage({
        kind: 'group',
        chatId: '10001',
        senderId: '20001',
        text: '群友自说自话',
      });
      const [decision] = await waitForDecisions(captured, 1);
      assert.equal(decision?.respond, false);
      assert.equal(decision?.reason, 'gate-closed');
      assert.equal(harness.llm.callCount, 0);
      await sleep(100);
      assert.equal(harness.mock.actionsOf('send_group_msg').length, 0);
    });
  });

  it('同一 message_id 重放 3 次：只处理 1 次、只回 1 条，日志标"重复投递"（F4/F5）', async () => {
    await withHarness(
      { label: 'matrix-duplicate', llmTurns: [() => ({ content: '只回一次', toolCalls: [], finishReason: 'stop' })] },
      async (harness) => {
        const captured = captureDecisions(harness.app);
        harness.mock.injectMessage({
          kind: 'group',
          chatId: '10001',
          senderId: '20001',
          text: '同一条消息重放 3 次',
          atSelf: true,
          messageId: 'dup-10086',
          times: 3,
        });
        const decisions = await waitForDecisions(captured, 3);
        assert.equal(decisions[0]?.respond, true);
        assert.equal(decisions[1]?.reason, 'duplicate');
        assert.equal(decisions[2]?.reason, 'duplicate');
        await waitForActionCount(harness.mock, 'send_group_msg', 1);
        await sleep(150);
        assert.equal(harness.mock.actionsOf('send_group_msg').length, 1, '重复投递只发一条');
        assert.equal(harness.llm.callCount, 1, '重复投递只调一次 LLM');
        const duplicateLogs = harness
          .logRecords()
          .filter((record) => record.msg === '重复投递，已忽略');
        assert.equal(duplicateLogs.length, 2, '两条重复各记一次日志');
        assert.equal(duplicateLogs[0]?.['messageId'], 'dup-10086');
      },
    );
  });

  it('自身回声（message_sent）：self-echo 过滤，不调 LLM、不发送', async () => {
    await withHarness({ label: 'matrix-self-echo' }, async (harness) => {
      const captured = captureDecisions(harness.app);
      harness.mock.injectMessage({
        kind: 'group',
        chatId: '10001',
        senderId: '10000',
        text: '机器人自己发的',
        atSelf: true,
        selfSent: true,
      });
      const [decision] = await waitForDecisions(captured, 1);
      assert.equal(decision?.respond, false);
      assert.equal(decision?.reason, 'self-echo');
      assert.equal(harness.llm.callCount, 0);
      await sleep(100);
      assert.equal(harness.mock.actionsOf('send_group_msg').length, 0);
    });
  });
});
