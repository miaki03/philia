import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileWal, FileOutbox, planRecovery, republishPending } from '../../../src/reliability/index.js';
import { createBus } from '../../../src/bus/index.js';
import { nullLogger } from '../../../src/log/logger.js';
import { sessionKeyOf, ulid, type InboundEvent } from '../../../src/contracts/index.js';

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'philia-recovery-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

function makeEvent(overrides: Partial<InboundEvent> = {}): InboundEvent {
  const kind = overrides.kind ?? 'group';
  const chatId = overrides.chatId ?? '100';
  return {
    id: overrides.id ?? ulid(),
    kind,
    chatId,
    sessionKey: overrides.sessionKey ?? sessionKeyOf(kind, chatId),
    messageId: overrides.messageId ?? 'm1',
    selfId: '999',
    ts: 1000,
    receivedAt: 1000,
    sender: { id: '1', role: 'member' },
    segments: [{ type: 'text', text: 'hi' }],
    plainText: 'hi',
    atMe: false,
    raw: {},
    ...overrides,
  };
}

const outboxInput = (echo: string, eventId: string) => ({
  echo,
  sessionKey: 'group:100',
  kind: 'group' as const,
  chatId: '100',
  segments: [{ type: 'text' as const, text: '早' }],
  causedByEventId: eventId,
});

describe('planRecovery（重启恢复分类，F3）', () => {
  it('未走到发送的事件才重放；已 acked 的只补记 done；outbox 未完成的交给 outbox 侧', async () => {
    await withTempDir(async (dir) => {
      const wal = new FileWal({ dataDir: dir, logger: nullLogger() });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger() });

      // evt1：有 queued outbox（还没发）→ 不重放事件，outbox 会重发
      const evt1 = makeEvent({ messageId: 'queued' });
      await wal.accept(evt1);
      await outbox.enqueue(outboxInput('echo-queued', evt1.id));

      // evt2：没有任何 outbox 记录（从没走到发送）→ 安全重放
      const evt2 = makeEvent({ messageId: 'never-sent' });
      await wal.accept(evt2);

      // evt3：outbox 已 acked（回复已发出）→ 绝不重放，只补记 WAL done
      const evt3 = makeEvent({ messageId: 'already-replied' });
      await wal.accept(evt3);
      await outbox.enqueue(outboxInput('echo-acked', evt3.id));
      await outbox.markSending('echo-acked');
      await outbox.markAcked('echo-acked', { echo: 'echo-acked', status: 'ok', retcode: 0, messageId: 'm', ts: 1 });

      // evt4：outbox 明确 failed → 重放会再发一次，按死信处理，不重放
      const evt4 = makeEvent({ messageId: 'failed' });
      await wal.accept(evt4);
      await outbox.enqueue(outboxInput('echo-failed', evt4.id));
      await outbox.markSending('echo-failed');
      await outbox.markFailed('echo-failed', 'retcode=100');

      const plan = await planRecovery(wal, outbox);
      assert.deepEqual(
        plan.replay.map((record) => record.event.messageId),
        ['never-sent'],
      );
      assert.deepEqual(
        plan.coveredByOutbox.map((record) => record.event.messageId),
        ['queued'],
      );
      assert.deepEqual(
        plan.alreadyReplied.map((record) => record.event.messageId),
        ['already-replied'],
      );
      assert.deepEqual(
        plan.abandonedEvents.map((record) => record.event.messageId),
        ['failed'],
      );
      assert.deepEqual(
        plan.resend.map((entry) => entry.echo),
        ['echo-queued'],
      );
    });
  });

  it('崩溃在"入队前"：WAL pending 且 outbox 为空 → replay 且不重复回复', async () => {
    await withTempDir(async (dir) => {
      const wal = new FileWal({ dataDir: dir, logger: nullLogger() });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger() });
      const event = makeEvent();
      await wal.accept(event);
      const plan = await planRecovery(wal, outbox);
      assert.equal(plan.replay.length, 1);
      assert.equal(plan.replay[0]?.id, event.id);
      assert.equal(plan.alreadyReplied.length, 0);
    });
  });

  it('崩溃在"入队后、发送前"：outbox queued → 重发 outbox，不重放事件（不产生第二条回复）', async () => {
    await withTempDir(async (dir) => {
      const wal = new FileWal({ dataDir: dir, logger: nullLogger() });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger() });
      const event = makeEvent();
      await wal.accept(event);
      await outbox.enqueue(outboxInput('echo-queued', event.id));
      const plan = await planRecovery(wal, outbox);
      assert.equal(plan.replay.length, 0, '有 outbox 痕迹就不该重放事件');
      assert.equal(plan.coveredByOutbox.length, 1);
      assert.equal(plan.resend.length, 1);
    });
  });
});

describe('republishPending（WAL 重放发布）', () => {
  it('重放事件进总线，attempt 递增、会话内 seq 继续、事件体一致', async () => {
    await withTempDir(async (dir) => {
      const wal = new FileWal({ dataDir: dir, logger: nullLogger() });
      const event = makeEvent();
      await wal.accept(event);
      const pending = await wal.loadPending();

      const bus = createBus({ logger: nullLogger() });
      const received: Array<{ attempt: number; seq: number; eventId: string }> = [];
      bus.subscribe('inbound.event', (envelope) => {
        received.push({ attempt: envelope.attempt, seq: envelope.seq, eventId: envelope.payload.id });
      });
      const count = await republishPending(bus, pending, { wal });
      assert.equal(count, 1);
      assert.deepEqual(received, [{ attempt: 1, seq: 1, eventId: event.id }]);

      // 再次重放：attempt 递增到 2，seq 继续（不重信任）
      const bus2Received: Array<{ attempt: number; seq: number }> = [];
      bus.subscribe('inbound.event', (envelope) => {
        bus2Received.push({ attempt: envelope.attempt, seq: envelope.seq });
      });
      await republishPending(bus, pending, { wal });
      assert.deepEqual(bus2Received, [{ attempt: 2, seq: 2 }]);
      const reopened = new FileWal({ dataDir: dir, logger: nullLogger() });
      const stillPending = await reopened.loadPending();
      assert.equal(stillPending[0]?.attempt, 2);
      await bus.close();
    });
  });
});
