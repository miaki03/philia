import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Egress, RateLimiter } from '../../../src/egress/index.js';
import { FileOutbox, MemoryDeadLetters } from '../../../src/reliability/index.js';
import { createBus } from '../../../src/bus/index.js';
import { createLogger, nullLogger } from '../../../src/log/logger.js';
import type { OutboundAck, OutboundMessage } from '../../../src/contracts/index.js';
import { MockClock } from '../../mock/mock-clock.js';
import {
  longText,
  makeDecision,
  makeEgressConfig,
  makeEvent,
  makeFakeChannel,
  makeFakePolicy,
  makeRequest,
  makeResult,
  runWithClock,
  withTempDir,
} from './helpers.js';

describe('RateLimiter（滑动窗口频率闸）', () => {
  it('perUserPerMin：超限拦截，窗口过后恢复', () => {
    let now = 0;
    const limiter = new RateLimiter({ perUserPerMin: 2 }, () => now);
    const input = { userId: 'u1', sessionKey: 'group:100', kind: 'group' as const };
    assert.equal(limiter.consume(input).allowed, true);
    assert.equal(limiter.consume(input).allowed, true);
    const blocked = limiter.consume(input);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.limit, 'perUserPerMin');
    now = 61_000;
    assert.equal(limiter.consume(input).allowed, true, '61s 后窗口滑出');
  });

  it('不同用户额度独立；perGroup 只作用于群', () => {
    let now = 0;
    const limiter = new RateLimiter({ perUserPerMin: 1, perGroupPerMin: 1 }, () => now);
    assert.equal(limiter.consume({ userId: 'u1', sessionKey: 'group:100', kind: 'group' }).allowed, true);
    // 同群第二人：perUser 没超，但 perGroup 超
    const byGroup = limiter.consume({ userId: 'u2', sessionKey: 'group:100', kind: 'group' });
    assert.equal(byGroup.allowed, false);
    assert.equal(byGroup.limit, 'perGroupPerMin');
    // 别的群不受影响
    assert.equal(limiter.consume({ userId: 'u2', sessionKey: 'group:200', kind: 'group' }).allowed, true);
    // 私聊不占 perGroup
    now = 0;
    const privateLimiter = new RateLimiter({ perGroupPerMin: 1 }, () => now);
    assert.equal(privateLimiter.consume({ userId: 'u1', sessionKey: 'private:1', kind: 'private' }).allowed, true);
    assert.equal(privateLimiter.consume({ userId: 'u1', sessionKey: 'private:1', kind: 'private' }).allowed, true);
  });

  it('globalPerMin / globalPerDay 生效且滚动过期', () => {
    let now = 0;
    const limiter = new RateLimiter({ globalPerMin: 2, globalPerDay: 3 }, () => now);
    const input = { userId: 'u1', sessionKey: 'group:100', kind: 'group' as const };
    assert.equal(limiter.consume(input).allowed, true);
    assert.equal(limiter.consume(input).allowed, true);
    const minuteBlocked = limiter.consume(input);
    assert.equal(minuteBlocked.allowed, false);
    assert.equal(minuteBlocked.limit, 'globalPerMin');
    now = 61_000;
    assert.equal(limiter.consume(input).allowed, true, '日额度还剩 1');
    const dayBlocked = limiter.consume(input);
    assert.equal(dayBlocked.allowed, false);
    assert.equal(dayBlocked.limit, 'globalPerDay');
    now = 61_000 + 24 * 60 * 60 * 1000;
    assert.equal(limiter.consume(input).allowed, true, '日窗口滚动后恢复');
  });
});

describe('Egress（拆段/延迟/频率/outbox 状态机）', () => {
  it('正常回复：按句拆段、逐段发送、outbox 全部 acked、发布 outbound.request/ack', async () => {
    await withTempDir(async (dir) => {
      const clock = new MockClock();
      const channel = makeFakeChannel({ now: () => clock.now() });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => clock.now() });
      const bus = createBus({ logger: nullLogger(), now: () => clock.now() });
      const requestMessages: OutboundMessage[] = [];
      const acks: OutboundAck[] = [];
      bus.subscribe('outbound.request', (envelope) => {
        requestMessages.push(envelope.payload);
      });
      bus.subscribe('outbound.ack', (envelope) => {
        acks.push(envelope.payload);
      });

      const egress = new Egress({
        config: makeEgressConfig(),
        logger: nullLogger(),
        channel,
        outbox,
        bus,
        clock,
        rng: () => clock.random(),
      });
      const request = makeRequest();
      const text = longText(3, 100);
      const promise = egress.handle(makeResult({ text, requestEventId: request.event.id }), request);
      const ack = await runWithClock(clock, promise);

      assert.equal(ack?.status, 'ok');
      assert.equal(channel.sent.length, 3, '三段应分三条消息发');
      for (const message of channel.sent) {
        assert.equal(message.kind, 'group');
        assert.equal(message.chatId, '100');
        assert.equal(message.segments.length, 1);
        assert.equal(message.segments[0]?.type, 'text');
        if (message.segments[0]?.type === 'text') assert.ok(Array.from(message.segments[0].text).length <= 180);
        assert.equal(message.causedByEventId, request.event.id);
        assert.equal(message.reason, 'trigger:test');
      }
      assert.equal(requestMessages.length, 3);
      assert.equal(acks.length, 3);
      const all = await outbox.all();
      assert.equal(all.length, 3);
      assert.deepEqual(
        all.map((entry) => entry.status),
        ['acked', 'acked', 'acked'],
      );
      assert.deepEqual(await outbox.loadUnfinished(), []);
      await bus.close();
    });
  });

  it('decision.delayMs 在首段前；段间延迟随机（虚拟时钟验证）', async () => {
    await withTempDir(async (dir) => {
      const clock = new MockClock();
      const channel = makeFakeChannel({ now: () => clock.now() });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => clock.now() });
      const egress = new Egress({
        config: makeEgressConfig({ segmentDelayMs: { min: 100, max: 100 } }),
        logger: nullLogger(),
        channel,
        outbox,
        clock,
        rng: () => clock.random(),
      });
      const request = makeRequest({ decision: makeDecision({ delayMs: 500 }) });
      const start = clock.now();
      const promise = egress.handle(makeResult({ text: longText(2, 100) }), request);
      await runWithClock(clock, promise);
      assert.equal(channel.sent.length, 2);
      assert.equal(channel.sentAt[0]! - start, 500, '首段前应等 decision.delayMs');
      assert.equal((channel.sentAt[1] ?? 0) - (channel.sentAt[0] ?? 0), 100, '两段之间等 segmentDelayMs');
    });
  });

  it('首段带引用回复（replyToFirstSegment），后续段不带', async () => {
    await withTempDir(async (dir) => {
      const clock = new MockClock();
      const channel = makeFakeChannel({ now: () => clock.now() });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => clock.now() });
      const egress = new Egress({
        config: makeEgressConfig(),
        logger: nullLogger(),
        channel,
        outbox,
        clock,
      });
      const event = makeEvent({ messageId: 'inbound-msg-9' });
      const request = makeRequest({ event });
      const promise = egress.handle(makeResult({ text: longText(2, 100) }), request);
      await runWithClock(clock, promise);
      assert.equal(channel.sent[0]?.replyToMessageId, 'inbound-msg-9');
      assert.equal(channel.sent[1]?.replyToMessageId, undefined);
    });
  });

  it('replyToFirstSegment=false 时不带引用', async () => {
    await withTempDir(async (dir) => {
      const clock = new MockClock();
      const channel = makeFakeChannel({ now: () => clock.now() });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => clock.now() });
      const egress = new Egress({
        config: makeEgressConfig({ replyToFirstSegment: false }),
        logger: nullLogger(),
        channel,
        outbox,
        clock,
      });
      const request = makeRequest();
      const promise = egress.handle(makeResult({ text: '在呢。' }), request);
      await runWithClock(clock, promise);
      assert.equal(channel.sent[0]?.replyToMessageId, undefined);
    });
  });

  it('silence / 空文本 → 不发送、不入 outbox', async () => {
    await withTempDir(async (dir) => {
      const clock = new MockClock();
      const channel = makeFakeChannel({ now: () => clock.now() });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => clock.now() });
      const egress = new Egress({ config: makeEgressConfig(), logger: nullLogger(), channel, outbox, clock });
      assert.equal(await egress.handle(makeResult({ action: 'silence', text: '' })), undefined);
      assert.equal(await egress.handle(makeResult({ text: '   ' })), undefined);
      assert.equal(channel.sent.length, 0);
      assert.deepEqual(await outbox.loadUnfinished(), []);
    });
  });

  it('Policy 拒绝 → 不发送 + 死信 policy-denied', async () => {
    await withTempDir(async (dir) => {
      const clock = new MockClock();
      const channel = makeFakeChannel({ now: () => clock.now() });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => clock.now() });
      const deadLetters = new MemoryDeadLetters();
      const egress = new Egress({
        config: makeEgressConfig(),
        logger: nullLogger(),
        channel,
        outbox,
        policy: makeFakePolicy(false),
        clock,
        deadLetters,
      });
      const promise = egress.handle(makeResult({ text: '这条不许发' }), makeRequest());
      assert.equal(await runWithClock(clock, promise), undefined);
      assert.equal(channel.sent.length, 0);
      assert.equal(deadLetters.letters.length, 1);
      assert.equal(deadLetters.letters[0]?.reason, 'policy-denied:not-whitelisted');
    });
  });

  it('频率闸被拦 → 不发送 + 死信 rate-limited；窗口过后恢复', async () => {
    await withTempDir(async (dir) => {
      const clock = new MockClock();
      const channel = makeFakeChannel({ now: () => clock.now() });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => clock.now() });
      const deadLetters = new MemoryDeadLetters();
      const egress = new Egress({
        config: makeEgressConfig({ rate: { perUserPerMin: 1 } }),
        logger: nullLogger(),
        channel,
        outbox,
        clock,
        deadLetters,
      });
      const request = makeRequest({ event: makeEvent({ messageId: 'a' }) });
      const first = egress.handle(makeResult({ requestEventId: request.event.id, text: '第一条' }), request);
      await runWithClock(clock, first);
      const secondPromise = egress.handle(makeResult({ text: '第二条' }), makeRequest());
      assert.equal(await runWithClock(clock, secondPromise), undefined);
      assert.equal(channel.sent.length, 1);
      assert.equal(deadLetters.letters[0]?.reason, 'rate-limited:perUserPerMin');

      await clock.advance(61_000);
      const thirdPromise = egress.handle(makeResult({ text: '第三条' }), makeRequest());
      await runWithClock(clock, thirdPromise);
      assert.equal(channel.sent.length, 2, '窗口过后应恢复发送');
    });
  });

  it('unknown-ack：不重发、置 failed、进死信（F2/C4）', async () => {
    await withTempDir(async (dir) => {
      const clock = new MockClock();
      const channel = makeFakeChannel({ now: () => clock.now(), script: ['unknown'] });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => clock.now() });
      const deadLetters = new MemoryDeadLetters();
      const egress = new Egress({
        config: makeEgressConfig({ segmentDelayMs: { min: 0, max: 0 } }),
        logger: nullLogger(),
        channel,
        outbox,
        clock,
        deadLetters,
      });
      const promise = egress.handle(makeResult({ text: longText(3, 100) }), makeRequest());
      const ack = await runWithClock(clock, promise);
      assert.equal(ack?.status, 'unknown');
      assert.equal(channel.sent.length, 1, 'unknown-ack 后不再发后续段，也不重试');
      assert.equal(deadLetters.letters.length, 1);
      assert.equal(deadLetters.letters[0]?.reason, 'unknown-ack');
      const all = await outbox.all();
      assert.equal(all.length, 1);
      assert.equal(all[0]?.status, 'failed');
      assert.match(all[0]?.lastError ?? '', /unknown-ack/);
      assert.deepEqual(await outbox.loadUnfinished(), [], 'failed 不应留在未完成集合');
    });
  });

  it('协议端明确失败（retcode）：不重试、进死信、停发后续段', async () => {
    await withTempDir(async (dir) => {
      const clock = new MockClock();
      const channel = makeFakeChannel({ now: () => clock.now(), script: ['failed'] });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => clock.now() });
      const deadLetters = new MemoryDeadLetters();
      const egress = new Egress({ config: makeEgressConfig(), logger: nullLogger(), channel, outbox, clock, deadLetters });
      const promise = egress.handle(makeResult({ text: longText(2, 100) }), makeRequest());
      const ack = await runWithClock(clock, promise);
      assert.equal(ack?.status, 'failed');
      assert.equal(channel.sent.length, 1);
      assert.equal(deadLetters.letters[0]?.reason, 'send-failed');
      assert.equal((await outbox.all())[0]?.status, 'failed');
    });
  });

  it('channel.send 抛错：outbox failed + 死信 send-failed', async () => {
    await withTempDir(async (dir) => {
      const clock = new MockClock();
      const channel = makeFakeChannel({ now: () => clock.now(), script: [new Error('socket 断了')] });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => clock.now() });
      const deadLetters = new MemoryDeadLetters();
      const egress = new Egress({ config: makeEgressConfig(), logger: nullLogger(), channel, outbox, clock, deadLetters });
      const promise = egress.handle(makeResult({ text: '在吗' }), makeRequest());
      assert.equal(await runWithClock(clock, promise), undefined);
      assert.equal(deadLetters.letters[0]?.reason, 'send-failed');
      assert.match(deadLetters.letters[0]?.error?.message ?? '', /socket 断了/);
      assert.equal((await outbox.all())[0]?.status, 'failed');
    });
  });

  it('超过 maxSegments 截断并 warn 日志', async () => {
    await withTempDir(async (dir) => {
      const clock = new MockClock();
      const logs: string[] = [];
      const logger = createLogger({ level: 'debug', sink: (line) => logs.push(line) });
      const channel = makeFakeChannel({ now: () => clock.now() });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => clock.now() });
      const egress = new Egress({ config: makeEgressConfig({ maxSegments: 2 }), logger, channel, outbox, clock });
      const promise = egress.handle(makeResult({ text: longText(6, 100) }), makeRequest());
      await runWithClock(clock, promise);
      assert.equal(channel.sent.length, 2);
      const warn = logs
        .map((line) => JSON.parse(line) as { level: string; msg: string; droppedChars?: number })
        .find((entry) => entry.level === 'warn' && entry.msg === '回复超过最大段数，尾部已截断');
      assert.ok(warn !== undefined);
      assert.ok((warn?.droppedChars ?? 0) > 0);
    });
  });

  it('非群会话（私聊）也能发送，kind/chatId 从 sessionKey 解析', async () => {
    await withTempDir(async (dir) => {
      const clock = new MockClock();
      const channel = makeFakeChannel({ now: () => clock.now() });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => clock.now() });
      const egress = new Egress({ config: makeEgressConfig(), logger: nullLogger(), channel, outbox, clock });
      const event = makeEvent({ kind: 'private', chatId: '7', sessionKey: 'private:7' });
      const request = makeRequest({ event });
      const promise = egress.handle(makeResult({ sessionKey: 'private:7', text: '私聊回复' }), request);
      await runWithClock(clock, promise);
      assert.equal(channel.sent.length, 1);
      assert.equal(channel.sent[0]?.kind, 'private');
      assert.equal(channel.sent[0]?.chatId, '7');
    });
  });

  it('非法 sessionKey → 死信 invalid-session-key，不发送', async () => {
    await withTempDir(async (dir) => {
      const clock = new MockClock();
      const channel = makeFakeChannel({ now: () => clock.now() });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => clock.now() });
      const deadLetters = new MemoryDeadLetters();
      const egress = new Egress({ config: makeEgressConfig(), logger: nullLogger(), channel, outbox, clock, deadLetters });
      const promise = egress.handle(makeResult({ sessionKey: 'bad-key', text: 'x' }));
      assert.equal(await runWithClock(clock, promise), undefined);
      assert.equal(channel.sent.length, 0);
      assert.equal(deadLetters.letters[0]?.reason, 'invalid-session-key');
    });
  });

  it('attach(bus)：respond.request 缓存配对 + respond.result 触发发送，发布 outbound.request/ack', async () => {
    await withTempDir(async (dir) => {
      const clock = new MockClock();
      const channel = makeFakeChannel({ now: () => clock.now() });
      const outbox = new FileOutbox({ dataDir: dir, logger: nullLogger(), now: () => clock.now() });
      const bus = createBus({ logger: nullLogger(), now: () => clock.now() });
      const egress = new Egress({ config: makeEgressConfig(), logger: nullLogger(), channel, outbox, bus, clock });
      const unsubscribe = egress.attach(bus);
      const requested: OutboundMessage[] = [];
      const acked: OutboundAck[] = [];
      bus.subscribe('outbound.request', (envelope) => {
        requested.push(envelope.payload);
      });
      bus.subscribe('outbound.ack', (envelope) => {
        acked.push(envelope.payload);
      });

      const request = makeRequest({ event: makeEvent({ messageId: 'via-bus' }) });
      bus.publish('respond.request', { traceId: 'trace-1', sessionKey: 'group:100' }, request);
      bus.publish(
        'respond.result',
        { traceId: 'trace-1', sessionKey: 'group:100' },
        makeResult({ requestEventId: request.event.id, text: '从总线来的回复' }),
      );
      const drained = bus.drain();
      await runWithClock(clock, drained);

      assert.equal(channel.sent.length, 1);
      assert.equal(channel.sent[0]?.replyToMessageId, 'via-bus');
      assert.equal(requested.length, 1);
      assert.equal(acked.length, 1);
      assert.equal(acked[0]?.status, 'ok');
      unsubscribe();
      await bus.close();
    });
  });
});
