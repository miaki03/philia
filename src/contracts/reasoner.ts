/**
 * 应答契约（契约，T1 冻结）。
 *
 * 链路：respond.request → Reasoner(LLM⇄工具) → respond.result → Egress 拆段。
 * Reasoner 只产出"文本 + 动作"，不直接发消息；发送/拆段/频率归 Egress。
 */

import type { InboundEvent } from './channel.js';
import type { TriggerDecision } from './trigger.js';

export interface RespondRequest {
  event: InboundEvent;
  decision: TriggerDecision;
}

export interface RespondResult {
  /** 对应 RespondRequest 的入站事件 id */
  requestEventId: string;
  sessionKey: string;
  /** 要回复的文本（action='silence' 时为空） */
  text: string;
  action: 'reply' | 'silence';
  /** 为什么回/不回：`llm` / `silence` / `max-steps` / `llm-timeout` / `llm-error` / `empty` ... */
  reason: string;
  /** 本轮工具循环步数 */
  steps: number;
  /** 成本记录用（H6：v1 只记不闸） */
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
}
