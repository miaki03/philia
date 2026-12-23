/**
 * 内置触发规则（T3）。见 design-v1 §5.1 阶段 6/7、§5.3 默认值。
 *
 * 内置规则与 `rules/*.mjs` 走同一个 `TriggerRule` 接口，一起按 priority 排序执行；
 * 区别只是内置规则永远启用，插件规则要出现在 `profile.rules` 里才启用。
 *
 * 规则链组合语义（design §5.2）：
 * - `block` 命中即拒；
 * - `override` 命中即定（含 silence / skip / respond），**按 priority 先到先得**；
 * - `score` 取最高，≥ 阈值则回。
 *
 * 因此本文件的 priority 设计：
 *   silence(10) < atAlwaysReply(20) < probability(100)
 * 保证"免打扰可压过 @"、"@ 必回"高于普通概率。
 */

import type { ClockView, RuleEffect, RuleResult, SilenceWindow, TriggerRule } from '../contracts/index.js';
import { toMinutesOfDay } from './clock.js';

export const BUILTIN_RULE_IDS = {
  silence: 'builtin-silence',
  atAlwaysReply: 'builtin-at-always-reply',
  probability: 'builtin-probability',
} as const;

/**
 * 是否落在免打扰窗口内（支持跨零点，如 23:30–07:30）。
 *
 * `exemptMention` 语义（**以 `rules/quiet-hours.mjs` 样例 + config.example.yaml 为准**）：
 * true = 被 @ 时**不受**静默；false/缺省 = @ 也静默（D-013 / F9：silence 可压过 @）。
 * 注：`src/contracts/trigger.ts` 里该字段注释写反了，已在交付简报里报给 Lead。
 */
export function inSilenceWindow(now: ClockView, window: SilenceWindow, atMe: boolean): boolean {
  const nowMinutes = now.hour * 60 + now.minute;
  const start = toMinutesOfDay(window.start);
  const end = toMinutesOfDay(window.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  const inWindow = start <= end ? nowMinutes >= start && nowMinutes < end : nowMinutes >= start || nowMinutes < end;
  if (!inWindow) return false;
  if (atMe && window.exemptMention === true) return false;
  return true;
}

const silenceRule: TriggerRule = {
  id: BUILTIN_RULE_IDS.silence,
  priority: 10,
  kind: 'override',
  evaluate(ctx): RuleResult {
    const window = ctx.profile.silence;
    if (window === undefined) return { hit: false };
    if (!inSilenceWindow(ctx.now, window, ctx.event.atMe)) return { hit: false };
    return {
      hit: true,
      reason: `免打扰时段 ${window.start}-${window.end}`,
      effect: 'silence' satisfies RuleEffect,
    };
  },
};

const atAlwaysReplyRule: TriggerRule = {
  id: BUILTIN_RULE_IDS.atAlwaysReply,
  priority: 20,
  kind: 'override',
  evaluate(ctx): RuleResult {
    if (ctx.event.atMe && ctx.profile.reply?.atAlwaysReply === true) {
      return { hit: true, reason: '@ 必回（reply.atAlwaysReply=true）', effect: 'respond' };
    }
    return { hit: false };
  },
};

const probabilityRule: TriggerRule = {
  id: BUILTIN_RULE_IDS.probability,
  priority: 100,
  kind: 'score',
  evaluate(ctx): RuleResult {
    const { probability, dimension } = probabilityFor(ctx.profile.reply?.probability, {
      kind: ctx.event.kind,
      atMe: ctx.event.atMe,
      replyToMe: ctx.event.replyTo !== undefined,
    });
    if (!(probability > 0)) return { hit: false };
    if (ctx.rng() < probability) {
      return { hit: true, reason: `概率命中 ${dimension}=${probability}`, score: probability };
    }
    return { hit: false };
  },
};

/**
 * 四维概率到"本次路径"的映射：
 * - 私聊 → normal（缺省 1：design §5.3「私聊默认回」，配置可覆盖）；
 * - @我 → mention（缺省 0.90）；
 * - 回复我 → 视为直接对话，用 mention（缺省 0.90）；
 * - 其余（进入规则链只可能是旁听门放行）→ chimeIn（缺省 0.15）。
 *
 * `interject` 在 v1 没有独立触发路径，保留配置兼容（design §5.3 四维之一）。
 */
export function probabilityFor(
  probabilities:
    | { normal?: number; mention?: number; chimeIn?: number; interject?: number }
    | undefined,
  path: { kind: 'group' | 'private'; atMe: boolean; replyToMe: boolean },
): { probability: number; dimension: 'normal' | 'mention' | 'chimeIn' } {
  if (path.kind === 'private') {
    return { probability: probabilities?.normal ?? 1, dimension: 'normal' };
  }
  if (path.atMe) {
    return { probability: probabilities?.mention ?? 0.9, dimension: 'mention' };
  }
  if (path.replyToMe) {
    return { probability: probabilities?.mention ?? 0.9, dimension: 'mention' };
  }
  return { probability: probabilities?.chimeIn ?? 0.15, dimension: 'chimeIn' };
}

/** 内置规则实例（触发模块构造时创建一次，规则无状态）。 */
export function createBuiltinRules(): TriggerRule[] {
  return [silenceRule, atAlwaysReplyRule, probabilityRule];
}
