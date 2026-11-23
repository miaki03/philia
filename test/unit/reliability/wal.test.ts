import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileWal, makeDeadLetter, FileDeadLetters, localDateString, MemoryDeadLetters } from '../../../src/reliability/index.js';
import { createLogger, nullLogger } from '../../../src/log/logger.js';
import { sessionKeyOf, ulid, type InboundEvent } from '../../../src/contracts/index.js';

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

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'philia-wal-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function readLines(filePath: string): Promise<unknown[]> {
  const text = await readFile(filePath, 'utf8');
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as unknown);
}

describe('FileWal（WAL 落盘与重放）', () => {
  it('accept 先落盘（fsync），状态 accepted', async () => {
    await withTempDir(async (dir) => {
      const wal = new FileWal({ dataDir: dir, logger: nullLogger(), now: () => 5000 });
      const event = makeEvent();
      await wal.accept(event);
      const filePath = join(dir, 'sessions', 'group_100.jsonl');
      const lines = await readLines(filePath);
      assert.equal(lines.length, 1);
      const record = lines[0] as Record<string, unknown>;
      assert.equal(record['id'], event.id);
      assert.equal(record['status'], 'accepted');
      assert.equal(record['ts'], 5000);
      assert.deepEqual((record['event'] as { id: string }).id, event.id);
    });
  });

  it('状态机 accepted→processing→done，每次迁移都追加一行', async () => {
    await withTempDir(async (dir) => {
      const wal = new FileWal({ dataDir: dir, logger: nullLogger() });
      const event = makeEvent();
      await wal.accept(event);
      await wal.markProcessing(event.id);
      await wal.markDone(event.id);
      const lines = await readLines(join(dir, 'sessions', 'group_100.jsonl'));
      assert.deepEqual(
        lines.map((line) => (line as { status: string }).status),
        ['accepted', 'processing', 'done'],
      );
      assert.deepEqual(await wal.loadPending(), [], 'done 不应出现在待重放里');
    });
  });

  it('新实例 loadPending 能解析出 accepted/processing，并带出完整事件', async () => {
    await withTempDir(async (dir) => {
      const first = new FileWal({ dataDir: dir, logger: nullLogger() });
      const accepted = makeEvent({ messageId: 'a' });
      const processing = makeEvent({ messageId: 'b' });
      await first.accept(accepted);
      await first.accept(processing);
      await first.markProcessing(processing.id);

      const second = new FileWal({ dataDir: dir, logger: nullLogger() });
      const pending = await second.loadPending();
      assert.equal(pending.length, 2);
      assert.deepEqual(
        pending.map((record) => record.id).sort(),
        [accepted.id, processing.id].sort(),
      );
      const processingRecord = pending.find((record) => record.id === processing.id);
      assert.equal(processingRecord?.status, 'processing');
      assert.equal(processingRecord?.event.plainText, 'hi');
    });
  });

  it('markFailed 记 error 且不再进入待重放', async () => {
    await withTempDir(async (dir) => {
      const wal = new FileWal({ dataDir: dir, logger: nullLogger() });
      const event = makeEvent();
      await wal.accept(event);
      await wal.markProcessing(event.id);
      await wal.markFailed(event.id, new Error('处理炸了'));
      assert.deepEqual(await wal.loadPending(), []);
      const lines = await readLines(join(dir, 'sessions', 'group_100.jsonl'));
      const last = lines[lines.length - 1] as { status: string; error: { message: string } };
      assert.equal(last.status, 'failed');
      assert.equal(last.error.message, '处理炸了');
    });
  });

  it('容忍最后一行半截（崩溃残留）：保留前面的记录并 warn', async () => {
    await withTempDir(async (dir) => {
      const wal = new FileWal({ dataDir: dir, logger: nullLogger() });
      const event = makeEvent();
      await wal.accept(event);
      // 模拟崩溃：追加半截 JSON
      const filePath = join(dir, 'sessions', 'group_100.jsonl');
      await writeFile(filePath, `${await readFile(filePath, 'utf8')}{"id":"半截`, 'utf8');

      const warnings: string[] = [];
      const logger = createLogger({ level: 'warn', sink: (line) => warnings.push(line) });
      const second = new FileWal({ dataDir: dir, logger });
      const pending = await second.loadPending();
      assert.equal(pending.length, 1);
      assert.equal(pending[0]?.id, event.id);
      assert.equal(warnings.length, 1);
      assert.ok(warnings[0]?.includes('最后一行不完整'));
    });
  });

  it('中间损坏行忽略，不炸整个文件', async () => {
    await withTempDir(async (dir) => {
      const wal = new FileWal({ dataDir: dir, logger: nullLogger() });
      const first = makeEvent({ messageId: 'first' });
      const second = makeEvent({ messageId: 'second' });
      await wal.accept(first);
      const filePath = join(dir, 'sessions', 'group_100.jsonl');
      await writeFile(filePath, `不是 JSON 的一行\n${await readFile(filePath, 'utf8')}`, 'utf8');
      const third = new FileWal({ dataDir: dir, logger: nullLogger() });
      const accepted = makeEvent({ messageId: 'third' });
      await third.accept(accepted);
      await third.accept(second);
      const pending = await third.loadPending();
      assert.equal(pending.length, 3);
    });
  });

  it('不同会话分文件：<sanitized key>.jsonl', async () => {
    await withTempDir(async (dir) => {
      const wal = new FileWal({ dataDir: dir, logger: nullLogger() });
      await wal.accept(makeEvent({ kind: 'group', chatId: '100' }));
      await wal.accept(makeEvent({ kind: 'private', chatId: '777' }));
      const pending = await wal.loadPending();
      assert.equal(pending.length, 2);
      const groupText = await readFile(join(dir, 'sessions', 'group_100.jsonl'), 'utf8');
      const privateText = await readFile(join(dir, 'sessions', 'private_777.jsonl'), 'utf8');
      assert.ok(groupText.length > 0);
      assert.ok(privateText.length > 0);
    });
  });

  it('bumpAttempt 把重放次数落盘', async () => {
    await withTempDir(async (dir) => {
      const wal = new FileWal({ dataDir: dir, logger: nullLogger() });
      const event = makeEvent();
      await wal.accept(event);
      assert.equal(await wal.bumpAttempt(event.id), 1);
      assert.equal(await wal.bumpAttempt(event.id), 2);
      const reopened = new FileWal({ dataDir: dir, logger: nullLogger() });
      const pending = await reopened.loadPending();
      assert.equal(pending[0]?.attempt, 2);
    });
  });
});

describe('死信落盘与告警', () => {
  it('写 data/dead/<本地日期>.jsonl 并 logger.error', async () => {
    await withTempDir(async (dir) => {
      const logs: string[] = [];
      const logger = createLogger({ level: 'debug', sink: (line) => logs.push(line) });
      const store = new FileDeadLetters({ dataDir: dir, logger, now: () => new Date(2026, 0, 2, 12, 0, 0).getTime() });
      const letter = makeDeadLetter(
        { topic: 'egress', reason: 'unknown-ack', payload: { echo: 'x' }, sessionKey: 'group:100' },
        new Date(2026, 0, 2, 12, 0, 0).getTime(),
      );
      await store.write(letter);
      const filePath = join(dir, 'dead', `${localDateString(letter.ts)}.jsonl`);
      const lines = await readLines(filePath);
      assert.equal(lines.length, 1);
      assert.equal((lines[0] as { reason: string }).reason, 'unknown-ack');
      assert.equal((lines[0] as { id: string }).id, letter.id);
      const errorLog = logs.map((line) => JSON.parse(line) as { level: string; msg: string }).find((log) => log.level === 'error');
      assert.ok(errorLog !== undefined);
      assert.equal(errorLog?.msg, '死信落盘');
    });
  });

  it('MemoryDeadLetters 供测试收集', async () => {
    const store = new MemoryDeadLetters();
    await store.write(makeDeadLetter({ topic: 'x', reason: 'y', payload: 1 }));
    assert.equal(store.letters.length, 1);
  });
});
