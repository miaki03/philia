/**
 * 总线信封（契约，T1 冻结）。见 design-v1 §3。
 *
 * 所有跨部件传递都包一层 Envelope：id/topic/sessionKey/seq/ts/traceId/attempt。
 * - sessionKey 决定保序域：同 key 严格串行，不同 key 并发。
 * - traceId 串起一条消息的全链路（日志、死信、回放用）。
 * - attempt 供重试/重放场景计数。
 */

export type Topic =
  | 'inbound.event'
  | 'trigger.decision'
  | 'respond.request'
  | 'respond.result'
  | 'memory.write'
  | 'outbound.request'
  | 'outbound.ack'
  | 'outbound.dead';

export interface Envelope<T> {
  /** 信封 id（ULID），与 payload 内部 id 不必相同 */
  id: string;
  topic: Topic;
  sessionKey: string;
  /** 会话内自增序号（从 1 开始），用于断言保序与排查乱序 */
  seq: number;
  /** 入队时间 epoch ms */
  ts: number;
  traceId: string;
  attempt: number;
  payload: T;
}

/** 发布时由调用方提供的追踪上下文。 */
export interface TraceContext {
  traceId: string;
  sessionKey: string;
  /** 缺省 0 */
  attempt?: number;
}
