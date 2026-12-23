import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileOutbox, MemoryDeadLetters } from '../../../src/reliability/index.js';
import { nullLogger } from '../../../src/log/logger.js';
import type { OutboundAck } from '../../../src/contracts/index.js';

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'philia-outbox-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function readLines(filePath: string): Promise<Array<Record<string, unknown>>> {
  const text = await readFile(filePath, 'utf8');
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

const okAck = (echo: string): OutboundAck => ({ echo, status: 'ok', retcode: 0, messageId: 'm1', ts: 1 });

function enqueueInput(echo: string, causedByEventId?: string) {
  return {
    echo,
    sessionKey: 'group:100',
    kind: 'group' as const,
    chatId: '100',
    segments: [{ type: 'text' as const, text: '早' }],
    ...(causedByEventId !== undefined ? { causedByEventId } : {}),
  };
}

describe('FileOutbox（出站状态机）', () => {
  it('enqueue 落盘为 queued，新实例 loadUnfinished 能恢复', async () => {
    await withTempDir(async (dir) => {
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => 1000 });
      const entry = await outbox.enqueue(enqueueInput('echo-1', 'evt-1'));
      assert.equal(entry.status, 'queued');
      assert.equal(entry.attempts, 0);

      const reopened = new FileOutbox({ dataDir: dir, logger: nullLogger() });
      const unfinished = await reopened.loadUnfinished();
      assert.equal(unfinished.length, 1);
      assert.equal(unfinished[0]?.echo, 'echo-1');
      assert.equal(unfinished[0]?.causedByEventId, 'evt-1');
    });
  });

  it('queued→sending→sent→acked 每次迁移都追加一行，最终 loadUnfinished 为空', async () => {
    await withTempDir(async (dir) => {
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => 1000 });
      await outbox.enqueue(enqueueInput('e1'));
      await outbox.markSending('e1');
      await outbox.markSent('e1');
      await outbox.markAcked('e1', okAck('e1'));
      const lines = await readLines(join(dir, 'state', 'outbox.jsonl'));
      assert.deepEqual(
        lines.map((line) => line['status']),
        ['queued', 'sending', 'sent', 'acked'],
      );
      assert.equal(lines[1]?.['attempts'], 1, 'markSending 应 attempts+1');
      assert.equal(lines[3]?.['ackMessageId'], 'm1');
      assert.deepEqual(await outbox.loadUnfinished(), []);
    });
  });

  it('markFailed 落盘并移出未完成集合', async () => {
    await withTempDir(async (dir) => {
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger() });
      await outbox.enqueue(enqueueInput('e1'));
      await outbox.markSending('e1');
      await outbox.markFailed('e1', 'retcode=100');
      const lines = await readLines(join(dir, 'state', 'outbox.jsonl'));
      assert.equal(lines[lines.length - 1]?.['status'], 'failed');
      assert.equal(lines[lines.length - 1]?.['lastError'], 'retcode=100');
      assert.deepEqual(await outbox.loadUnfinished(), []);
    });
  });

  it('重启恢复：queued 可重发；sending/sent 视作可能已发出→failed+死信，不重发', async () => {
    await withTempDir(async (dir) => {
      const deadLetters = new MemoryDeadLetters();
      const first = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => 1000 });
      await first.enqueue(enqueueInput('queued-1'));
      await first.enqueue(enqueueInput('sending-1'));
      await first.markSending('sending-1');
      await first.enqueue(enqueueInput('sent-1'));
      await first.markSending('sent-1');
      await first.markSent('sent-1');
      await first.enqueue(enqueueInput('acked-1'));
      await first.markAcked('acked-1', okAck('acked-1'));

      const reopened = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => 2000, deadLetters });
      const result = await reopened.recover();
      assert.deepEqual(
        result.resend.map((entry) => entry.echo),
        ['queued-1'],
      );
      assert.deepEqual(
        result.abandoned.map((entry) => entry.echo).sort(),
        ['sending-1', 'sent-1'],
      );
      assert.equal(deadLetters.letters.length, 2);
      assert.equal(deadLetters.letters[0]?.reason, 'unknown-ack-after-restart');
      // 只剩 queued 是未完成；sending/sent 已转 failed
      const unfinished = await reopened.loadUnfinished();
      assert.deepEqual(
        unfinished.map((entry) => entry.echo),
        ['queued-1'],
      );
    });
  });

  it('entriesForEvent 能按入站事件追溯所有 outbox 条目', async () => {
    await withTempDir(async (dir) => {
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger() });
      await outbox.enqueue(enqueueInput('seg-1', 'evt-A'));
      await outbox.enqueue(enqueueInput('seg-2', 'evt-A'));
      await outbox.enqueue(enqueueInput('seg-3', 'evt-B'));
      const relatedA = await outbox.entriesForEvent('evt-A');
      assert.equal(relatedA.length, 2);
      assert.deepEqual(await outbox.entriesForEvent('evt-unknown'), []);
    });
  });

  it('损坏尾行不炸：可恢复出此前条目', async () => {
    await withTempDir(async (dir) => {
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger() });
      await outbox.enqueue(enqueueInput('e1'));
      const filePath = join(dir, 'state', 'outbox.jsonl');
      const fs = await import('node:fs/promises');
      await fs.writeFile(filePath, `${await fs.readFile(filePath, 'utf8')}{"echo":`, 'utf8');
      const reopened = new FileOutbox({ dataDir: dir, logger: nullLogger() });
      const unfinished = await reopened.loadUnfinished();
      assert.equal(unfinished.length, 1);
      assert.equal(unfinished[0]?.echo, 'e1');
    });
  });
});
