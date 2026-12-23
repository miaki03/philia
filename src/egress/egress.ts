/**
 * 出站 Egress（T3）。见 design-v1 §3 链路末端、§4.3、§5.3。
 *
 * 职责：消费 `respond.result` → Policy(chat.send) → 按句拆段 → 频率闸 → 延迟 →
 * Outbox 落盘 → ChannelPort.send → 按 ack 状态机 markAcked/markFailed → 死信。
 *
 * 关键保证（验收点）：
 * - 段 ≤ `egress.maxCharsPerSegment`、≤ `egress.maxSegments`，超长截断并 log；
 * - `decision.delayMs` 只在首段前、段间延迟随机（0.8–2.4s 默认）；
 * - 频率闸被拦：log + 死信，**不发送**；
 * - `ok` → acked；`failed` → failed + 死信；`unknown` → `sent` 后 failed + 死信，
 *   **永不自动重发**（design §4.3 C4）；
 * - 每段一条 OutboundMessage（echo = ULID），同时发布 outbound.request / outbound.ack / outbound.dead。
 *
 * 与 T5 装配的约定：
 * - `respond.result` 只有 requestEventId，没有 event/decision；egress 通过订阅
 *   `respond.request` 缓存配对（attach），因此装配时 respond.request 必须先于 respond.result 发布。
 * - attach 的 handler 会 await 整个发送流程：延迟只在同一会话内串行，不阻塞其他会话，
 *   同时保证同一会话的消息不会交错发出。
 */

import type {
  ActionRequest,
  BusPort,
  ChannelPort,
  InboundEvent,
  Logger,
  OutboundAck,
  OutboundMessage,
  OutboxPort,
  PolicyPort,
  RespondRequest,
  RespondResult,
  TriggerDecision,
} from '../contracts/index.js';
import { parseSessionKey, ulid } from '../contracts/index.js';
import type { EgressSection } from '../config/schema.js';
import { errorInfo, makeDeadLetter, type DeadLetterWriter } from '../reliability/dead-letter.js';
import { randomInt, systemEgressClock, type EgressClock } from './clock.js';
import { RateLimiter } from './rate-limit.js';
import { splitTextForSegments } from './split.js';

const REQUEST_CACHE_LIMIT = 512;

export interface EgressOptions {
  config: EgressSection;
  logger: Logger;
  channel: ChannelPort;
  outbox: OutboxPort;
  /** 横切授权层；缺省视为放行（mock/T4 未装配时可用） */
  policy?: PolicyPort;
  bus?: BusPort;
  deadLetters?: DeadLetterWriter;
  clock?: EgressClock;
  /** 可播种随机源；缺省 clock.random */
  rng?: () => number;
}

export interface EgressTrace {
  traceId?: string;
  attempt?: number;
}

export class Egress {
  private readonly config: EgressSection;
  private readonly logger: Logger;
  private readonly channel: ChannelPort;
  private readonly outbox: OutboxPort;
  private readonly policy: PolicyPort | undefined;
  private readonly bus: BusPort | undefined;
  private readonly deadLetters: DeadLetterWriter | undefined;
  private readonly clock: EgressClock;
  private readonly rng: () => number;
  private readonly rateLimiter: RateLimiter;
  private readonly requestCache = new Map<string, RespondRequest>();

  constructor(options: EgressOptions) {
    this.config = options.config;
    this.logger = options.logger.child({ component: 'egress' });
    this.channel = options.channel;
    this.outbox = options.outbox;
    this.policy = options.policy;
    this.bus = options.bus;
    this.deadLetters = options.deadLetters;
    this.clock = options.clock ?? systemEgressClock;
    this.rng = options.rng ?? (() => this.clock.random());
    this.rateLimiter = new RateLimiter(options.config.rate, () => this.clock.now());
  }

  /** 订阅 respond.request / respond.result，返回取消订阅函数。 */
  attach(bus: BusPort): () => void {
    const unsubscribeRequest = bus.subscribe('respond.request', (envelope) => {
      this.rememberRequest(envelope.payload);
    });
    const unsubscribeResult = bus.subscribe('respond.result', async (envelope) => {
      const request = this.requestCache.get(envelope.payload.requestEventId);
      await this.handle(envelope.payload, request, { traceId: envelope.traceId, attempt: envelope.attempt });
    });
    return () => {
      unsubscribeRequest();
      unsubscribeResult();
    };
  }

  /**
   * 处理一条应答结果。返回最后一段的 ack（静默/被拦截/无段时不发 → undefined）。
   * 测试可直接调它；生产走 attach。
   */
  async handle(result: RespondResult, request?: RespondRequest, trace: EgressTrace = {}): Promise<OutboundAck | undefined> {
    const traceId = trace.traceId ?? result.requestEventId;
    const traceContext = { traceId, sessionKey: result.sessionKey, attempt: trace.attempt ?? 0 };

    if (result.action === 'silence') {
      this.logger.info('应答为静默，不发送', { sessionKey: result.sessionKey, reason: result.reason });
      return undefined;
    }
    const text = result.text.trim();
    if (text === '') {
      this.logger.warn('应答文本为空，按静默处理', { sessionKey: result.sessionKey, reason: result.reason });
      return undefined;
    }

    let parsed: { kind: 'group' | 'private'; chatId: string };
    try {
      parsed = parseSessionKey(result.sessionKey);
    } catch (error) {
      await this.death('invalid-session-key', result, traceContext, error);
      return undefined;
    }

    const event: InboundEvent | undefined = request?.event;
    const decision: TriggerDecision | undefined = request?.decision;

    // Policy 横切：chat.send
    if (this.policy !== undefined) {
      const action: ActionRequest = {
        name: 'chat.send',
        domain: 'chat',
        risk: 'low',
        args: { sessionKey: result.sessionKey, chars: text.length },
        sessionKey: result.sessionKey,
        requesterId: event?.sender.id ?? '',
      };
      const verdict = await this.policy.check(action);
      if (!verdict.allow) {
        this.logger.warn('Policy 拒绝发送', {
          sessionKey: result.sessionKey,
          code: verdict.code,
          reason: verdict.reason,
        });
        await this.death(`policy-denied:${verdict.code}`, result, traceContext);
        return undefined;
      }
    }

    // 拆段
    const split = splitTextForSegments(text, {
      maxCharsPerSegment: this.config.maxCharsPerSegment,
      maxSegments: this.config.maxSegments,
    });
    if (split.segments.length === 0) return undefined;
    if (split.hardSplit) {
      this.logger.debug('存在超长句，已按字数硬切', {
        sessionKey: result.sessionKey,
        maxCharsPerSegment: this.config.maxCharsPerSegment,
      });
    }
    if (split.truncated) {
      this.logger.warn('回复超过最大段数，尾部已截断', {
        sessionKey: result.sessionKey,
        maxSegments: this.config.maxSegments,
        droppedChars: split.droppedChars,
      });
    }

    // 频率闸：被拦则 log + 死信，不发送（design §5.3）
    const rate = this.rateLimiter.consume({
      ...(event?.sender.id !== undefined ? { userId: event.sender.id } : {}),
      sessionKey: result.sessionKey,
      kind: parsed.kind,
    });
    if (!rate.allowed) {
      this.logger.warn('频率闸拦截，不发送', {
        sessionKey: result.sessionKey,
        limit: rate.limit,
        reason: rate.reason,
      });
      await this.death(`rate-limited:${rate.limit ?? 'unknown'}`, { result, reason: rate.reason }, traceContext);
      return undefined;
    }

    // 首段前延迟（decision.delayMs）
    const delayMs = decision?.delayMs ?? 0;
    if (delayMs > 0) {
      this.logger.debug('首段前延迟', { sessionKey: result.sessionKey, delayMs });
      await this.clock.sleep(delayMs);
    }

    let lastAck: OutboundAck | undefined;
    for (let index = 0; index < split.segments.length; index += 1) {
      if (index > 0) {
        const segmentDelay = randomInt(this.rng, this.config.segmentDelayMs.min, this.config.segmentDelayMs.max);
        if (segmentDelay > 0) await this.clock.sleep(segmentDelay);
      }
      const segmentText = split.segments[index];
      if (segmentText === undefined) break;
      const echo = ulid(this.clock.now());
      const message: OutboundMessage = {
        echo,
        sessionKey: result.sessionKey,
        kind: parsed.kind,
        chatId: parsed.chatId,
        segments: [{ type: 'text', text: segmentText }],
        ...(index === 0 && this.config.replyToFirstSegment && event !== undefined
          ? { replyToMessageId: event.messageId }
          : {}),
        reason: this.reasonOf(decision),
        causedByEventId: result.requestEventId,
        createdAt: this.clock.now(),
      };

      if (this.bus !== undefined) this.bus.publish('outbound.request', traceContext, message);
      await this.outbox.enqueue({
        echo,
        sessionKey: message.sessionKey,
        kind: message.kind,
        chatId: message.chatId,
        segments: message.segments,
        ...(message.replyToMessageId !== undefined ? { replyToMessageId: message.replyToMessageId } : {}),
        ...(message.causedByEventId !== undefined ? { causedByEventId: message.causedByEventId } : {}),
      });
      await this.outbox.markSending(echo);

      let ack: OutboundAck;
      try {
        ack = await this.channel.send(message);
      } catch (error) {
        const messageText = error instanceof Error ? error.message : String(error);
        await this.outbox.markFailed(echo, messageText);
        this.logger.error('通道发送抛错，进死信', { echo, sessionKey: result.sessionKey, error: errorInfo(error) });
        await this.death('send-failed', message, traceContext, error);
        break;
      }
      lastAck = ack;
      if (this.bus !== undefined) this.bus.publish('outbound.ack', traceContext, ack);

      if (ack.status === 'ok') {
        await this.outbox.markAcked(echo, ack);
        continue;
      }
      if (ack.status === 'unknown') {
        // 已写 socket 但没等到回执：可能已发出 → 不重发，进死信（design §4.3 C4）
        await this.outbox.markSent(echo);
        await this.outbox.markFailed(echo, 'unknown-ack：可能已发出，按 design §4.3 不重发');
        this.logger.error('发送回执未知（可能已发出），不重发，进死信', {
          echo,
          sessionKey: result.sessionKey,
        });
        await this.death('unknown-ack', message, traceContext);
        break;
      }
      const failedText = ack.error ?? `retcode=${ack.retcode ?? '?'}`;
      await this.outbox.markFailed(echo, failedText);
      this.logger.error('协议端明确失败，不重试，进死信', {
        echo,
        sessionKey: result.sessionKey,
        retcode: ack.retcode,
        errorText: failedText,
      });
      await this.death('send-failed', { message, ack }, traceContext);
      break;
    }
    return lastAck;
  }

  /** 诊断用：频率闸快照。 */
  rateSnapshot(): { users: number; groups: number; globalPerMin: number; globalPerDay: number } {
    return this.rateLimiter.snapshot();
  }

  private reasonOf(decision: TriggerDecision | undefined): string {
    if (decision === undefined) return 'respond.result';
    return `trigger:${decision.ruleId ?? decision.reason}`;
  }

  private rememberRequest(request: RespondRequest): void {
    this.requestCache.set(request.event.id, request);
    if (this.requestCache.size <= REQUEST_CACHE_LIMIT) return;
    const oldest = this.requestCache.keys().next();
    if (oldest.done !== true) this.requestCache.delete(oldest.value);
  }

  private async death(
    reason: string,
    payload: unknown,
    trace: { traceId: string; sessionKey: string; attempt: number },
    error?: unknown,
  ): Promise<void> {
    const letter = makeDeadLetter(
      {
        topic: 'egress',
        reason,
        payload,
        sessionKey: trace.sessionKey,
        ...(error !== undefined ? { error: errorInfo(error) } : {}),
      },
      this.clock.now(),
    );
    if (this.deadLetters !== undefined) {
      try {
        await this.deadLetters.write(letter);
      } catch (writeError) {
        this.logger.error('死信落盘失败', { error: errorInfo(writeError) });
      }
    }
    if (this.bus !== undefined) {
      try {
        this.bus.publish('outbound.dead', trace, letter);
      } catch (publishError) {
        this.logger.error('死信发布到总线失败', { error: errorInfo(publishError) });
      }
    }
  }
}

export function createEgress(options: EgressOptions): Egress {
  return new Egress(options);
}
