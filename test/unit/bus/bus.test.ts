import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createBus } from '../../../src/bus/index.js';
import { isUlid, sessionKeyOf, type DeadLetter, type Envelope, type InboundEvent } from '../../../src/contracts/index.js';
import { createLogger, nullLogger } from '../../../src/log/logger.js';

function makeEvent(overrides: Partial<InboundEvent> = {}): InboundEvent {
  const kind = overrides.kind ?? 'group';
  const chatId = overrides.chatId ?? '100';
  return {
    id: overrides.id ?? `event-${Math.random().toString(36).slice(2)}`,
    kind,
    chatId,
    sessionKey: overrides.sessionKey ?? sessionKeyOf(kind, chatId),
    messageId: overrides.messageId ?? 'm1',
    selfId: '999',
    ts: 1000,
    receivedAt: 1000,
    sender: { id: '1', role: 'member' },
    segments: [{ type: 'text', text: 'hi' }],
    plainText: overrides.plainText ?? 'hi',
    atMe: false,
    raw: {},
    ...overrides,
  };
}

const flush = async (rounds = 5): Promise<void> => {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

const trace = (kind: 'group' | 'private', chatId: string) => ({
  traceId: `trace-${kind}-${chatId}`,
  sessionKey: sessionKeyOf(kind, chatId),
});

describe('TypedBus（类型化总线）', () => {
  it('publish 同步返回信封：ULID id、会话内 seq 从 1 自增、ts/traceId/attempt', async () => {
    const bus = createBus({ logger: nullLogger(), now: () => 42 });
    const traceA = trace('group', '100');
    const envelopeA1 = bus.publish('inbound.event', traceA, makeEvent({ chatId: '100' }));
    const envelopeA2 = bus.publish('inbound.event', traceA, makeEvent({ chatId: '100' }));
    const envelopeB1 = bus.publish('inbound.event', trace('group', '200'), makeEvent({ chatId: '200' }));

    assert.equal(isUlid(envelopeA1.id), true);
    assert.equal(envelopeA1.topic, 'inbound.event');
    assert.equal(envelopeA1.sessionKey, 'group:100');
    assert.equal(envelopeA1.seq, 1);
    assert.equal(envelopeA2.seq, 2);
    assert.equal(envelopeB1.seq, 1, '不同会话 seq 各自从 1 开始');
    assert.equal(envelopeA1.ts, 42);
    assert.equal(envelopeA1.traceId, 'trace-group-100');
    assert.equal(envelopeA1.attempt, 0);

    const withAttempt = bus.publish(
      'inbound.event',
      { ...trace('private', '7'), attempt: 3 },
      makeEvent({ kind: 'private', chatId: '7' }),
    );
    assert.equal(withAttempt.attempt, 3);
    await bus.close();
  });

  it('空 sessionKey 拒绝 publish；traceId 为空时自动补 ULID', async () => {
    const bus = createBus({ logger: nullLogger() });
    assert.throws(() => bus.publish('inbound.event', { traceId: 't', sessionKey: '' }, makeEvent()), /sessionKey/);
    const envelope = bus.publish('inbound.event', { traceId: '', sessionKey: 'group:1' }, makeEvent({ chatId: '1' }));
    assert.equal(isUlid(envelope.traceId), true);
    await bus.close();
  });

  it('同会话严格串行：前一个 handler 完成前不会开始下一个', async () => {
    const bus = createBus({ logger: nullLogger() });
    const order: string[] = [];
    const gates = new Map<string, () => void>();
    bus.subscribe('inbound.event', async (envelope) => {
      const text = envelope.payload.plainText;
      order.push(`start:${text}`);
      await new Promise<void>((resolve) => gates.set(text, resolve));
      order.push(`end:${text}`);
    });

    bus.publish('inbound.event', trace('group', '100'), makeEvent({ plainText: 'a' }));
    bus.publish('inbound.event', trace('group', '100'), makeEvent({ plainText: 'b' }));
    bus.publish('inbound.event', trace('group', '100'), makeEvent({ plainText: 'c' }));
    await flush();
    assert.deepEqual(order, ['start:a'], '第一个没完成，后两个不能开始');

    gates.get('a')?.();
    await flush();
    assert.deepEqual(order, ['start:a', 'end:a', 'start:b']);

    gates.get('b')?.();
    gates.get('c')?.();
    await flush();
    assert.deepEqual(order, ['start:a', 'end:a', 'start:b', 'end:b', 'start:c']);
  });

  it('跨会话并发：一个会话慢不阻塞另一个会话', async () => {
    const bus = createBus({ logger: nullLogger() });
    let active = 0;
    let maxActive = 0;
    const done: string[] = [];
    bus.subscribe('inbound.event', async (envelope) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      done.push(envelope.sessionKey);
      active -= 1;
    });

    bus.publish('inbound.event', trace('group', '100'), makeEvent({ chatId: '100' }));
    bus.publish('inbound.event', trace('group', '200'), makeEvent({ chatId: '200' }));
    await bus.drain();
    assert.equal(done.length, 2);
    assert.equal(maxActive, 2, '两个会话应并行处理');
  });

  it('同 topic 多订阅者按订阅顺序调用', async () => {
    const bus = createBus({ logger: nullLogger() });
    const calls: string[] = [];
    bus.subscribe('inbound.event', () => {
      calls.push('first');
    });
    bus.subscribe('inbound.event', async () => {
      calls.push('second');
    });
    bus.subscribe('inbound.event', () => {
      calls.push('third');
    });
    bus.publish('inbound.event', trace('group', '100'), makeEvent());
    await bus.drain();
    assert.deepEqual(calls, ['first', 'second', 'third']);
  });

  it('handler 抛错 → 记日志 + 发 outbound.dead（DeadLetter），后续 handler 与事件继续', async () => {
    const logs: string[] = [];
    const logger = createLogger({ level: 'error', sink: (line) => logs.push(line) });
    const bus = createBus({ logger });
    const deadLetters: DeadLetter[] = [];
    const handled: string[] = [];
    bus.subscribe('outbound.dead', (envelope) => {
      deadLetters.push(envelope.payload);
    });
    bus.subscribe('inbound.event', () => {
      throw new Error('handler 炸了');
    });
    bus.subscribe('inbound.event', (envelope) => {
      handled.push(envelope.payload.plainText);
    });

    bus.publish('inbound.event', trace('group', '100'), makeEvent({ plainText: 'a' }));
    bus.publish('inbound.event', trace('group', '100'), makeEvent({ plainText: 'b' }));
    await bus.drain();

    assert.deepEqual(handled, ['a', 'b'], '抛错不影响后续 handler/事件');
    assert.equal(deadLetters.length, 2);
    assert.equal(deadLetters[0]?.reason, 'handler-error');
    assert.equal(deadLetters[0]?.topic, 'inbound.event');
    assert.equal(deadLetters[0]?.error?.message, 'handler 炸了');
    assert.equal(deadLetters[0]?.sessionKey, 'group:100');
    assert.ok(logs.length >= 1);
    assert.equal((JSON.parse(logs[0]!) as { level: string }).level, 'error');
    await bus.close();
  });

  it('outbound.dead 的 handler 抛错不会再造死信（防递归）', async () => {
    const bus = createBus({ logger: nullLogger() });
    let deadHandled = 0;
    bus.subscribe('inbound.event', () => {
      throw new Error('坏 handler');
    });
    bus.subscribe('outbound.dead', () => {
      deadHandled += 1;
      throw new Error('死信 handler 也坏了');
    });
    bus.publish('inbound.event', trace('group', '100'), makeEvent());
    bus.publish('inbound.event', trace('group', '100'), makeEvent());
    await bus.drain();
    assert.equal(deadHandled, 2, '原始死信投递了 2 次，且没有无限递归');
    await bus.close();
  });

  it('drain() 等所有已入队事件处理完（含处理期间新入队的）', async () => {
    const bus = createBus({ logger: nullLogger() });
    const processed: number[] = [];
    bus.subscribe('inbound.event', async (envelope) => {
      processed.push(envelope.seq);
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
      if (envelope.seq === 1) {
        // handler 内再入队一条：drain 必须也等它
        bus.publish('inbound.event', trace('group', '100'), makeEvent({ plainText: 'nested' }));
      }
    });
    bus.publish('inbound.event', trace('group', '100'), makeEvent());
    await bus.drain();
    assert.deepEqual(processed, [1, 2]);
  });

  it('close() 拒绝新 publish 并等待收尾', async () => {
    const bus = createBus({ logger: nullLogger() });
    let finished = false;
    bus.subscribe('inbound.event', async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      finished = true;
    });
    bus.publish('inbound.event', trace('group', '100'), makeEvent());
    await bus.close();
    assert.equal(finished, true, 'close 应等处理完');
    assert.throws(() => bus.publish('inbound.event', trace('group', '100'), makeEvent()), /关闭/);
  });

  it('退订后不再收到事件', async () => {
    const bus = createBus({ logger: nullLogger() });
    const received: string[] = [];
    const unsubscribe = bus.subscribe('inbound.event', (envelope) => {
      received.push(envelope.payload.plainText);
    });
    bus.publish('inbound.event', trace('group', '100'), makeEvent({ plainText: 'a' }));
    await bus.drain();
    unsubscribe();
    bus.publish('inbound.event', trace('group', '100'), makeEvent({ plainText: 'b' }));
    await bus.drain();
    assert.deepEqual(received, ['a']);
    await bus.close();
  });

  it('handler 内退订其它 handler：本轮仍按快照顺序执行', async () => {
    const bus = createBus({ logger: nullLogger() });
    const calls: string[] = [];
    let unsubscribeSecond = (): void => {};
    bus.subscribe('inbound.event', () => {
      calls.push('first');
      unsubscribeSecond();
    });
    unsubscribeSecond = bus.subscribe('inbound.event', (envelope: Envelope<InboundEvent>) => {
      calls.push(`second:${envelope.seq}`);
    });
    bus.publish('inbound.event', trace('group', '100'), makeEvent());
    await bus.drain();
    assert.deepEqual(calls, ['first', 'second:1']);
  });
});
