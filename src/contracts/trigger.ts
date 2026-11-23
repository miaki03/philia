/**
 * 触发模块契约（契约，T1 冻结）。见 design-v1 §5。
 *
 * 触发是独立可插拔模块：内置规则 + `rules/*.mjs` + 配置，热重载约 1s。
 * 群聊没有绑定 profile == 不处理（D-006）：只入缓冲，记 `no-group-rule`。
 * 上下文策略（窗口大小、是否翻旧账）归这里，随决策交给应答部件（D-007）。
 */

import type { InboundEvent } from './channel.js';
import type { SenderView, SessionView } from './session.js';

export type ProfileName = string;

/** 入场门：哪些情况允许进入规则链。 */
export interface GateConfig {
  /** 私聊直接放行 */
  private?: boolean;
  /** @我 放行 */
  mention?: boolean;
  /** 回复我 放行 */
  replyMe?: boolean;
  /** 旁听概率 0..1（0/缺省 = 关闭；按群开启） */
  eavesdrop?: number;
}

/** 四维概率（仅当对应门打开才生效）。 */
export interface Probabilities {
  normal?: number;
  mention?: number;
  chimeIn?: number;
  interject?: number;
}

/** 上下文策略：看最近多少条/多少字、是否允许翻旧账（v1 关）。 */
export interface ContextPolicy {
  windowMessages: number;
  windowChars: number;
  allowOlderLookup: boolean;
}

export interface SilenceWindow {
  /** 'HH:mm'，本地时区 */
  start: string;
  end: string;
  timezone?: string;
  /** true = 被 @ 时**不受**静默（豁免）；false/缺省 = @ 也静默（silence 可压过 @，F9） */
  exemptMention?: boolean;
}

export interface RateLimits {
  perUserPerMin?: number;
  perGroupPerMin?: number;
  globalPerMin?: number;
  globalPerDay?: number;
}

export interface ReplyConfig {
  /** @ 必回（默认 false；silence 仍可覆盖） */
  atAlwaysReply?: boolean;
  probability?: Probabilities;
  /** 多人同时说话的合并窗口 */
  mergeWindowMs?: number;
  /** 单条入站回复上限（次/60min），防自问自答 */
  maxRepliesPerHour?: number;
}

export interface DelayConfig {
  minMs: number;
  maxMs: number;
}

/** 场景（profile）配置：抓发规则、概率、频率、延迟、上下文都在这里。 */
export interface ProfileConfig {
  gate: GateConfig;
  /** 规则 id 列表（对应 `rules/*.mjs` 里导出的 rule.id） */
  rules: string[];
  context: ContextPolicy;
  reply?: ReplyConfig;
  silence?: SilenceWindow;
  delay?: DelayConfig;
  rate?: RateLimits;
}

export type RuleKind = 'block' | 'score' | 'override';

/** override 命中时的效果；缺省视为 silence=false 的强制回复。 */
export type RuleEffect = 'silence' | 'respond' | 'skip';

export type RuleResult =
  | { hit: false }
  | {
      hit: true;
      reason: string;
      /** score 0..1；score 类规则用 */
      score?: number;
      /** override 类规则用：silence=静默否决，respond=强制回，skip=强制不回 */
      effect?: RuleEffect;
    };

export interface ClockView {
  epochMs: number;
  hour: number;
  minute: number;
  /** 0=周日 */
  weekday: number;
  /** 本地格式化时间，日志用 */
  local: string;
}

/** 规则求值上下文：规则只读，不许直接改事件或发消息。 */
export interface TriggerCtx {
  event: InboundEvent;
  session: SessionView;
  profile: ProfileConfig;
  profileName: ProfileName;
  /** 该会话的最近缓冲（旧→新，含当前事件） */
  recent: readonly InboundEvent[];
  sender: SenderView;
  now: ClockView;
  /** 可播种随机源；测试里可固定，生产用 Math.random */
  rng: () => number;
}

/**
 * 触发规则（插件即规则）。
 * `rules/*.mjs` 默认导出 `TriggerRule[]`；内置规则也实现这个接口。
 */
export interface TriggerRule {
  id: string;
  /** 小者先执行 */
  priority: number;
  kind: RuleKind;
  evaluate(ctx: TriggerCtx): RuleResult | Promise<RuleResult>;
}

/**
 * 触发决策：管线 0–8 的输出。
 * respond=false 也返回（便于日志、统计与"为什么没回"的排查）。
 */
export interface TriggerDecision {
  eventId: string;
  sessionKey: string;
  respond: boolean;
  /** 简短原因：`no-group-rule` / `self-echo` / `duplicate` / `blocked:<ruleId>` / `score:<ruleId>` / `silence` ... */
  reason: string;
  ruleId?: string;
  score?: number;
  /** silence 否决（可压过 @） */
  silenced: boolean;
  /** 回复前延迟（毫秒） */
  delayMs: number;
  /** 交给应答部件的上下文策略 */
  context: ContextPolicy;
  profileName: ProfileName;
  ts: number;
}

export interface TriggerPort {
  /** 跑完整管线（含去重/缓冲/ACL），返回决策 */
  decide(event: InboundEvent): Promise<TriggerDecision>;
  /** 规则/配置热重载 */
  reload(): Promise<void>;
  close(): Promise<void>;
}
