/**
 * 类型化进程内总线（T3 实现，契约见 `src/contracts/bus.ts`）。见 design-v1 §3。
 *
 * 实现要点：
 * 1. 每个 sessionKey 一条 FIFO 队列 + 一个串行执行器：publish 同步入队（返回信封），
 *    队列按入队顺序被 await 处理；不同会话的执行器互不等待 → 跨会话并发。
 * 2. 同 topic 多订阅者按订阅顺序依次 await（快照订阅列表，handler 内退订不影响本轮）。
 * 3. handler 抛错：记 error 日志 + 构造 DeadLetter 发布到 `outbound.dead` 后继续；
 *    若 `outbound.dead` 自己的 handler 抛错，只记日志不再造新死信（防死信风暴/递归）。
 * 4. drain() 等所有已入队事件（含处理期间新入队的）处理完；close() 拒绝新 publish 并等收尾。
 */

import type {
  BusHandler,
  BusPort,
  DeadLetter,
  Envelope,
  Logger,
  Topic,
  TopicPayload,
  TraceContext,
} from '../contracts/index.js';
import { ulid } from '../contracts/index.js';
import { errorInfo, makeDeadLetter, type DeadLetterWriter } from '../reliability/dead-letter.js';

export interface TypedBusOptions {
  logger: Logger;
  now?: () => number;
  /** 可选：把 handler 错误产生的死信同时落盘（T5 装配时传 FileDeadLetters） */
  deadLetters?: DeadLetterWriter;
}

interface QueuedEnvelope {
  envelope: Envelope<unknown>;
}

type AnyHandler = (envelope: Envelope<unknown>) => void | Promise<void>;

export class TypedBus implements BusPort {
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly deadLetters: DeadLetterWriter | undefined;
  private readonly subscribers = new Map<Topic, AnyHandler[]>();
  private readonly sequence = new Map<string, number>();
  private readonly queues = new Map<string, QueuedEnvelope[]>();
  private readonly running = new Set<string>();
  private pending = 0;
  private closed = false;
  private drainWaiters: Array<() => void> = [];

  constructor(options: TypedBusOptions) {
    this.logger = options.logger.child({ component: 'bus' });
    this.now = options.now ?? Date.now;
    this.deadLetters = options.deadLetters;
  }

  publish<T extends Topic>(topic: T, trace: TraceContext, payload: TopicPayload<T>): Envelope<TopicPayload<T>> {
    if (this.closed) throw new Error('总线已关闭，拒绝 publish');
    if (trace.sessionKey === '') throw new Error('trace.sessionKey 不能为空');
    const ts = this.now();
    const seq = (this.sequence.get(trace.sessionKey) ?? 0) + 1;
    this.sequence.set(trace.sessionKey, seq);
    const envelope: Envelope<TopicPayload<T>> = {
      id: ulid(ts),
      topic,
      sessionKey: trace.sessionKey,
      seq,
      ts,
      traceId: trace.traceId !== '' ? trace.traceId : ulid(ts),
      attempt: trace.attempt ?? 0,
      payload,
    };
    this.pending += 1;
    const queue = this.queues.get(trace.sessionKey);
    if (queue === undefined) {
      this.queues.set(trace.sessionKey, [{ envelope: envelope as Envelope<unknown> }]);
    } else {
      queue.push({ envelope: envelope as Envelope<unknown> });
    }
    this.ensureProcessing(trace.sessionKey);
    return envelope;
  }

  subscribe<T extends Topic>(topic: T, handler: BusHandler<T>): () => void {
    const list = this.subscribers.get(topic) ?? [];
    const wrapped = handler as unknown as AnyHandler;
    list.push(wrapped);
    this.subscribers.set(topic, list);
    return () => {
      const current = this.subscribers.get(topic);
      if (current === undefined) return;
      const index = current.indexOf(wrapped);
      if (index >= 0) current.splice(index, 1);
    };
  }

  async drain(): Promise<void> {
    if (this.pending === 0) return;
    await new Promise<void>((resolve) => {
      this.drainWaiters.push(resolve);
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.drain();
    this.subscribers.clear();
    this.queues.clear();
    this.sequence.clear();
  }

  /** 诊断用：当前未处理完的事件数。 */
  pendingCount(): number {
    return this.pending;
  }

  private ensureProcessing(sessionKey: string): void {
    if (this.running.has(sessionKey)) return;
    this.running.add(sessionKey);
    // microtask 延后启动：保证 publish 先返回信封，再开始跑 handler；
    // 队列本身顺序不变，因此同会话保序不受影响。
    queueMicrotask(() => {
      void this.processSession(sessionKey);
    });
  }

  private async processSession(sessionKey: string): Promise<void> {
    const queue = this.queues.get(sessionKey);
    if (queue === undefined) {
      this.running.delete(sessionKey);
      return;
    }
    try {
      while (queue.length > 0) {
        const job = queue.shift();
        if (job === undefined) break;
        try {
          await this.dispatch(job.envelope);
        } catch (error) {
          // dispatch 自己会兜住 handler 错误；这里只防实现 bug 把整个会话卡死。
          this.logger.error('总线派发发生未预期错误', {
            sessionKey,
            topic: job.envelope.topic,
            envelopeId: job.envelope.id,
            error: errorInfo(error),
          });
        } finally {
          this.onJobDone();
        }
      }
    } finally {
      this.running.delete(sessionKey);
      if (queue.length === 0) this.queues.delete(sessionKey);
    }
  }

  private async dispatch(envelope: Envelope<unknown>): Promise<void> {
    const handlers = this.subscribers.get(envelope.topic);
    if (handlers === undefined || handlers.length === 0) return;
    // 快照：handler 内退订/订阅不影响本轮已确定的订阅顺序
    for (const handler of [...handlers]) {
      try {
        await handler(envelope);
      } catch (error) {
        await this.onHandlerError(envelope, error);
      }
    }
  }

  private async onHandlerError(envelope: Envelope<unknown>, error: unknown): Promise<void> {
    const info = errorInfo(error);
    this.logger.error('总线 handler 抛错，记死信后继续', {
      topic: envelope.topic,
      sessionKey: envelope.sessionKey,
      envelopeId: envelope.id,
      traceId: envelope.traceId,
      error: info,
    });
    const letter: DeadLetter = makeDeadLetter(
      {
        topic: envelope.topic,
        reason: 'handler-error',
        payload: envelope.payload,
        sessionKey: envelope.sessionKey,
        error: info,
      },
      this.now(),
    );
    await this.persistDeadLetter(letter);
    // 死信 topic 自己出问题不能再造死信，否则 handler 每次抛错都翻倍递归。
    if (envelope.topic !== 'outbound.dead') {
      try {
        this.publish(
          'outbound.dead',
          { traceId: envelope.traceId, sessionKey: envelope.sessionKey, attempt: envelope.attempt },
          letter,
        );
      } catch (publishError) {
        this.logger.error('死信发布到总线失败', { error: errorInfo(publishError) });
      }
    }
  }

  private async persistDeadLetter(letter: DeadLetter): Promise<void> {
    if (this.deadLetters === undefined) return;
    try {
      await this.deadLetters.write(letter);
    } catch (error) {
      this.logger.error('死信落盘失败', { error: errorInfo(error) });
    }
  }

  private onJobDone(): void {
    this.pending -= 1;
    if (this.pending > 0) return;
    const waiters = this.drainWaiters;
    this.drainWaiters = [];
    for (const resolve of waiters) resolve();
  }
}

export function createBus(options: TypedBusOptions): TypedBus {
  return new TypedBus(options);
}
