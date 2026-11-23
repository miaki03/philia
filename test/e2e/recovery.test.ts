/**
 * T6 e2e：F3 重启恢复（WAL + outbox 痕迹）与 F10 磁盘写失败。
 *
 * F3 用"预置磁盘痕迹 → 起真 startApp"的方式验证恢复决策（不是 mock 恢复逻辑）：
 *   a) WAL processing + outbox acked        → 不重放、不重发，WAL 补记 done；
 *   b) WAL accepted、outbox 无痕迹          → 重放一次并正常回复；
 *   c) outbox queued                        → 安全重发一次（WAL 标 done，不重放事件）；
 *   d) outbox sent（可能已发出）            → 绝不重发，转 failed + 双死信。
 * F10：WAL 目录被文件占位（写入必然失败）→ app 不崩、错误日志 + 死信持续出现，不静默吞。
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { OutboxEntry, WalRecord } from '../../src/contracts/index.js';
import { sessionKeyOf, ulid } from '../../src/contracts/index.js';
import {
  captureDecisions,
  deadLettersOf,
  injectGroupAt,
  latestWalStatus,
  makeInboundEvent,
  outboxEntriesOf,
  readJsonlFile,
  replyTextOf,
  sleep,
  waitForActionCount,
  waitForAsync,
  waitForDecisions,
  walRecordsOf,
  withHarness,
} from './helpers.js';

const GROUP_KEY = 'group:10001';
const GROUP_ID = '10001';

function walRecord(
  event: ReturnType<typeof makeInboundEvent>,
  status: WalRecord['status'],
  ts: number,
): WalRecord {
  return {
    id: event.id,
    sessionKey: event.sessionKey,
    event,
    status,
    ts,
    updatedAt: ts,
    attempt: 0,
  };
}

function outboxEntry(
  input: Partial<OutboxEntry> & Pick<OutboxEntry, 'echo' | 'status' | 'segments'>,
): OutboxEntry {
  const now = Date.now();
  return {
    sessionKey: GROUP_KEY,
    kind: 'group',
    chatId: GROUP_ID,
    attempts: 1,
    createdAt: now,
    updatedAt: now,
    ...input,
  };
}

async function presetWal(dataDir: string, records: readonly WalRecord[]): Promise<void> {
  const dir = join(dataDir, 'wal', 'sessions');
  await mkdir(dir, { recursive: true });
  const safe = GROUP_KEY.replace(/[^0-9A-Za-z._-]/g, '_');
  await writeFile(join(dir, `${safe}.jsonl`), records.map((record) => JSON.stringify(record)).join('\n') + '\n', 'utf8');
}

async function presetOutbox(dataDir: string, entries: readonly OutboxEntry[]): Promise<void> {
  const dir = join(dataDir, 'state');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'outbox.jsonl'),
    entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n',
    'utf8',
  );
}

describe('T6 重启恢复（F3）', () => {
  it('F3-a WAL processing + outbox acked：不重放、不重发，WAL 补记 done', async () => {
    const event = makeInboundEvent({ messageId: 'f3-a-1', plainText: '重启前已经回过的消息', atMe: true });
    const echo = ulid();
    await withHarness(
      {
        label: 'f3-a-acked',
        // LLM 脚本为空：一旦错误重放就会 llm-error，callCount 可证明没重放
        llmTurns: [],
        prepare: async ({ dataDir }) => {
          const now = Date.now();
          await presetWal(dataDir, [
            walRecord(event, 'accepted', now - 2000),
            walRecord(event, 'processing', now - 1000),
          ]);
          await presetOutbox(dataDir, [
            outboxEntry({ echo, status: 'acked', segments: [{ type: 'text', text: '重启前已发出的回复' }], causedByEventId: event.id }),
          ]);
        },
      },
      async (harness) => {
        await sleep(300);
        assert.equal(harness.llm.callCount, 0, '已有 acked 痕迹的事件不得重放');
        assert.equal(harness.mock.actionsOf('send_group_msg').length, 0, '不得重发已确认的消息');

        await harness.stop();
        const wal = await walRecordsOf(harness.dataDir, GROUP_KEY);
        assert.equal(latestWalStatus(wal, event.id)?.status, 'done', 'WAL 应补记 done');
        const outbox = await outboxEntriesOf(harness.dataDir);
        assert.equal(outbox.length, 1);
        assert.equal(outbox[0]?.status, 'acked');
        assert.equal((await deadLettersOf(harness.dataDir)).length, 0, '正常恢复不应产生死信');
      },
    );
  });

  it('F3-b WAL accepted 且 outbox 无痕迹：重放一次并正常回复，WAL done', async () => {
    const event = makeInboundEvent({ messageId: 'f3-b-1', plainText: '崩溃前没来得及回的消息', atMe: true });
    await withHarness(
      {
        label: 'f3-b-replay',
        llmTurns: [() => ({ content: '重放后补上的回复', toolCalls: [], finishReason: 'stop' })],
        prepare: async ({ dataDir }) => {
          await presetWal(dataDir, [walRecord(event, 'accepted', Date.now() - 1000)]);
        },
      },
      async (harness) => {
        const [send] = await waitForActionCount(harness.mock, 'send_group_msg', 1);
        assert.equal(replyTextOf(send!), '重放后补上的回复');
        assert.equal(harness.llm.callCount, 1);
        await sleep(200);
        assert.equal(harness.mock.actionsOf('send_group_msg').length, 1, '重放只能产生一条回复');

        await harness.stop();
        const wal = await walRecordsOf(harness.dataDir, GROUP_KEY);
        assert.equal(latestWalStatus(wal, event.id)?.status, 'done');
        const attempts = wal.filter((record) => record.id === event.id).map((record) => record.attempt);
        assert.equal(Math.max(...attempts), 1, '重放应把 WAL attempt +1（可追）');
      },
    );
  });

  it('F3-c outbox queued：安全重发一次（不重放事件、不再调 LLM）', async () => {
    const event = makeInboundEvent({ messageId: 'f3-c-1', plainText: '重启前入队但没发出的消息', atMe: true });
    const echo = ulid();
    await withHarness(
      {
        label: 'f3-c-resend',
        llmTurns: [],
        prepare: async ({ dataDir }) => {
          await presetWal(dataDir, [walRecord(event, 'processing', Date.now() - 1000)]);
          await presetOutbox(dataDir, [
            outboxEntry({
              echo,
              status: 'queued',
              attempts: 0,
              segments: [{ type: 'text', text: '补发的消息' }],
              causedByEventId: event.id,
            }),
          ]);
        },
      },
      async (harness) => {
        const [send] = await waitForActionCount(harness.mock, 'send_group_msg', 1);
        assert.equal(replyTextOf(send!), '补发的消息');
        assert.equal(send!.echo, echo, '重发必须沿用原 echo（幂等键）');
        assert.equal(harness.llm.callCount, 0, 'queued 重发不应重放事件/重调 LLM');
        await sleep(200);
        assert.equal(harness.mock.actionsOf('send_group_msg').length, 1, 'queued 只重发一次');

        await harness.stop();
        const outbox = await outboxEntriesOf(harness.dataDir);
        assert.equal(outbox[0]?.status, 'acked');
        const wal = await walRecordsOf(harness.dataDir, GROUP_KEY);
        assert.equal(latestWalStatus(wal, event.id)?.status, 'done', 'coveredByOutbox 事件应标 done');
      },
    );
  });

  it('F3-d outbox sent（可能已发出）：绝不重发，转 failed + 双死信（outbox/recovery）', async () => {
    const event = makeInboundEvent({ messageId: 'f3-d-1', plainText: '崩溃在发送途中', atMe: true });
    const echo = ulid();
    await withHarness(
      {
        label: 'f3-d-abandoned',
        llmTurns: [],
        prepare: async ({ dataDir }) => {
          await presetWal(dataDir, [walRecord(event, 'processing', Date.now() - 1000)]);
          await presetOutbox(dataDir, [
            outboxEntry({
              echo,
              status: 'sent',
              segments: [{ type: 'text', text: '可能已经发出去的消息' }],
              causedByEventId: event.id,
            }),
          ]);
        },
      },
      async (harness) => {
        await sleep(300);
        assert.equal(harness.mock.actionsOf('send_group_msg').length, 0, 'sending/sent 绝不可重发（防刷屏）');
        assert.equal(harness.llm.callCount, 0);

        await harness.stop();
        const outbox = await outboxEntriesOf(harness.dataDir);
        assert.equal(outbox[0]?.status, 'failed');
        assert.match(outbox[0]?.lastError ?? '', /unknown-ack-after-restart/);
        const letters = await deadLettersOf(harness.dataDir);
        const reasons = letters.map((letter) => letter.reason);
        assert.equal(reasons.includes('unknown-ack-after-restart'), true, 'outbox 侧死信');
        assert.equal(reasons.includes('wal-abandoned'), true, 'WAL 侧死信');
        const wal = await walRecordsOf(harness.dataDir, GROUP_KEY);
        assert.equal(latestWalStatus(wal, event.id)?.status, 'failed', '明确失败的事件标 failed，不重放');
      },
    );
  });
});

describe('T6 磁盘写失败（F10）', () => {
  it('F10 WAL 目录不可写：app 不崩，入站处理失败持续告警并写死信，不静默丢', async () => {
    await withHarness(
      { label: 'f10-disk', llmTurns: [() => ({ content: '不该被发送', toolCalls: [], finishReason: 'stop' })] },
      async (harness) => {
        // 破坏 WAL 落盘路径：把保证要创建的 sessions 目录替换成同名普通文件
        const sessionsDir = join(harness.dataDir, 'wal', 'sessions');
        await rm(sessionsDir, { recursive: true, force: true });
        await mkdir(join(harness.dataDir, 'wal'), { recursive: true });
        await writeFile(sessionsDir, '这不是目录，写入必然失败', 'utf8');

        const captured = captureDecisions(harness.app);
        injectGroupAt(harness.mock, '第一条：磁盘坏了');
        await waitForAsync(async () => {
          const count = harness.logRecords().filter((record) => record.msg === '入站处理失败').length;
          return count >= 1 ? count : undefined;
        }, 6000, '第一条应出现"入站处理失败"日志');

        injectGroupAt(harness.mock, '第二条：继续告警');
        await waitForAsync(async () => {
          const count = harness.logRecords().filter((record) => record.msg === '入站处理失败').length;
          return count >= 2 ? count : undefined;
        }, 6000, '第二条应继续出现告警（不静默吞）');

        // 事件没有进入后续管线；app 仍活着
        assert.equal(captured.decisions.length, 0, 'WAL 写失败时不应进入触发决策');
        assert.equal(harness.llm.callCount, 0);
        assert.equal(harness.mock.actionsOf('send_group_msg').length, 0);
        assert.equal(harness.channel.status().state, 'connected', 'app/通道不崩');

        const letters = await waitForAsync(async () => {
          const list = await deadLettersOf(harness.dataDir);
          const matched = list.filter(
            (letter) => letter.topic === 'inbound.event' && letter.reason === 'handler-error',
          );
          return matched.length >= 2 ? matched : undefined;
        }, 6000, '两条失败都应写死信');
        assert.equal(letters.length >= 2, true);

        await harness.stop();
        // WAL 文件没有产生有效记录（路径本身是文件）
        const walFile = await readJsonlFile(join(harness.dataDir, 'wal', 'sessions'));
        assert.equal(walFile.length, 0);
      },
    );
  });
});
