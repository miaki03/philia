import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ChannelPort,
  InboundEvent,
  OutboundMessage,
  PolicyPort,
  RespondRequest,
  RespondResult,
  TriggerDecision,
} from '../../../src/contracts/index.js';
import { sessionKeyOf, ulid } from '../../../src/contracts/index.js';
import type { EgressSection } from '../../../src/config/schema.js';
import type { MockClock } from '../../mock/mock-clock.js';

export type FakeAckStep = 'ok' | 'failed' | 'unknown' | Error;

export interface FakeChannel extends ChannelPort {
  readonly sent: OutboundMessage[];
  readonly sentAt: number[];
}

export interface FakeChannelOptions {
  now?: () => number;
  /** 按顺序消费：第 n 次 send 的行为；超出后默认 ok */
  script?: FakeAckStep[];
}

export function makeFakeChannel(options: FakeChannelOptions = {}): FakeChannel {
  const sent: OutboundMessage[] = [];
  const sentAt: number[] = [];
  const now = options.now ?? Date.now;
  const script = options.script ?? [];
  let index = 0;
  const channel: ChannelPort & { sent: OutboundMessage[]; sentAt: number[] } = {
    sent,
    sentAt,
    async connect(): Promise<void> {},
    async close(): Promise<void> {},
    onEvent(): () => void {
      return () => {};
    },
    async send(message: OutboundMessage) {
      sent.push(message);
      sentAt.push(now());
      const step = script[index];
      index += 1;
      if (step instanceof Error) throw step;
      if (step === 'failed') {
        return { echo: message.echo, status: 'failed' as const, retcode: 100, error: '被风控', ts: now() };
      }
      if (step === 'unknown') {
        return { echo: message.echo, status: 'unknown' as const, ts: now() };
      }
      return {
        echo: message.echo,
        status: 'ok' as const,
        retcode: 0,
        messageId: `mid-${index}`,
        ts: now(),
      };
    },
    async call<T = unknown>() {
      return { status: 'ok' as const, retcode: 0, data: undefined as T | undefined };
    },
    status() {
      return { state: 'connected' as const, selfId: '999', reconnectAttempt: 0 };
    },
    capabilities() {
      return { groupHistory: false, friendHistory: false, messageSeq: false, selfSent: false, notes: [] };
    },
  };
  return channel;
}

export function makeFakePolicy(allow = true, code: 'not-whitelisted' | 'high-risk' = 'not-whitelisted'): PolicyPort {
  return {
    async check() {
      if (allow) return { allow: true, code: 'allowed' as const };
      return { allow: false as const, code, reason: '测试拒绝' };
    },
  };
}

export function makeEvent(overrides: Partial<InboundEvent> = {}): InboundEvent {
  const kind = overrides.kind ?? 'group';
  const chatId = overrides.chatId ?? '100';
  return {
    id: overrides.id ?? ulid(),
    kind,
    chatId,
    sessionKey: overrides.sessionKey ?? sessionKeyOf(kind, chatId),
    messageId: overrides.messageId ?? 'msg-1',
    selfId: '999',
    ts: 1000,
    receivedAt: 1000,
    sender: { id: '1', role: 'member' },
    segments: [{ type: 'text', text: 'hi' }],
    plainText: 'hi',
    atMe: true,
    raw: {},
    ...overrides,
  };
}

export function makeDecision(overrides: Partial<TriggerDecision> = {}): TriggerDecision {
  return {
    eventId: overrides.eventId ?? 'evt-1',
    sessionKey: overrides.sessionKey ?? 'group:100',
    respond: true,
    reason: 'score:test',
    ruleId: 'test',
    score: 1,
    silenced: false,
    delayMs: 0,
    context: { windowMessages: 40, windowChars: 12_000, allowOlderLookup: false },
    profileName: 'private',
    ts: 1000,
    ...overrides,
  };
}

export function makeRequest(overrides: Partial<RespondRequest> = {}): RespondRequest {
  const event = overrides.event ?? makeEvent();
  return {
    event,
    decision: overrides.decision ?? makeDecision({ eventId: event.id, sessionKey: event.sessionKey }),
  };
}

export function makeResult(overrides: Partial<RespondResult> = {}): RespondResult {
  return {
    requestEventId: overrides.requestEventId ?? 'evt-1',
    sessionKey: overrides.sessionKey ?? 'group:100',
    text: overrides.text ?? '在呢。',
    action: overrides.action ?? 'reply',
    reason: overrides.reason ?? 'llm',
    steps: overrides.steps ?? 1,
    ...(overrides.usage !== undefined ? { usage: overrides.usage } : {}),
  };
}

export function makeEgressConfig(overrides: Partial<EgressSection> = {}): EgressSection {
  return {
    maxSegments: 4,
    maxCharsPerSegment: 180,
    segmentDelayMs: { min: 0, max: 0 },
    rate: {},
    replyToFirstSegment: true,
    ...overrides,
  } as EgressSection;
}

export async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'philia-egress-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** 造 n 句、每句约 chars 个字的文本（默认句末用句号）。 */
export function longText(sentences: number, chars: number, end = '。'): string {
  return Array.from({ length: sentences }, (_, index) => `第${index}句${'字'.repeat(Math.max(0, chars - 4))}${end}`).join('');
}

/**
 * 在虚拟时钟下等一个异步流程完成：
 * egress 的流程里既有虚拟定时器（首段/段间延迟），又有真实异步 I/O（outbox fsync），
 * 所以不能简单 `await clock.runAll()`（真实 I/O 没完成时 runAll 会先返回，后面新排的
 * 定时器就没人推进了）。这里循环：让出事件循环 → 若有待触发定时器就推进到它。
 */
export async function runWithClock<T>(clock: MockClock, promise: Promise<T>, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let settled = false;
  let value: T | undefined;
  let failure: unknown;
  const tracked = promise.then(
    (result) => {
      settled = true;
      value = result;
    },
    (error: unknown) => {
      settled = true;
      failure = error;
    },
  );
  while (!settled) {
    if (Date.now() > deadline) throw new Error('runWithClock 超时：异步链可能卡住或需要更多虚拟时间');
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (settled) break;
    const next = clock.nextTimerAt();
    if (next !== undefined) await clock.advance(Math.max(1, next - clock.now()));
  }
  await tracked;
  if (failure !== undefined) throw failure;
  return value as T;
}
