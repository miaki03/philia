/**
 * 类型化进程内总线（契约，T1 冻结）。见 design-v1 §3。
 *
 * 语义（T3 实现必须满足，T2/T4/T5 依赖这些保证）：
 * 1. 同一 sessionKey 严格串行（入队顺序 = 处理顺序）；不同 sessionKey 可并发。
 * 2. publish 同步入队并返回信封，不等待 handler；handler 抛错记日志 + 死信，不影响后续。
 * 3. drain() 等待所有已入队事件处理完（测试/优雅关闭用）。
 * 4. 同一 topic 可多个订阅者，按订阅顺序调用。
 */

import type { OutboundAck, InboundEvent, OutboundMessage } from './channel.js';
import type { Envelope, TraceContext, Topic } from './envelope.js';
import type { MemoryWriteRequest } from './memory.js';
import type { RespondRequest, RespondResult } from './reasoner.js';
import type { DeadLetter } from './reliability.js';
import type { TriggerDecision } from './trigger.js';

/** topic → 载荷类型。新增 topic 必须同时加在这里。 */
export interface TopicPayloads {
  'inbound.event': InboundEvent;
  'trigger.decision': TriggerDecision;
  'respond.request': RespondRequest;
  'respond.result': RespondResult;
  'memory.write': MemoryWriteRequest;
  'outbound.request': OutboundMessage;
  'outbound.ack': OutboundAck;
  'outbound.dead': DeadLetter;
}

export type TopicPayload<T extends Topic> = TopicPayloads[T];

export type BusHandler<T extends Topic> = (envelope: Envelope<TopicPayload<T>>) => void | Promise<void>;

export interface BusPort {
  /** 同步入队，返回信封（含分配好的 id/seq/ts） */
  publish<T extends Topic>(topic: T, trace: TraceContext, payload: TopicPayload<T>): Envelope<TopicPayload<T>>;
  subscribe<T extends Topic>(topic: T, handler: BusHandler<T>): () => void;
  /** 等待当前所有已入队事件处理完（含跨会话）；不关闭总线 */
  drain(): Promise<void>;
  close(): Promise<void>;
}
