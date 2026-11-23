/**
 * 触发管线（T3 实现 TriggerPort，契约 `src/contracts/trigger.ts`）。见 design-v1 §5。
 *
 * 固定顺序（命中即短路，顺序与 design §5.1 一致，唯一的实现说明见下）：
 *   0 会话规则绑定：群未绑定 profile → 只入缓冲，reason=`no-group-rule`（D-006：群默认不处理）
 *   1 自身回声过滤（selfSent / sender.id === selfId）
 *   2 去重（LRU 300s/4096，键 `${kind}:${chatId}:${messageId}`）
 *   3 历史缓冲：全部缓存（D9「全部缓存，未触发也进」），容量 trigger.bufferSize（默认 200）
 *   4 ACL：policy.whitelist 非空时，非白名单/非 owner 只入缓冲不进入后续判断
 *   5 入场门：私聊 / @我 / 回复我 / 旁听（eavesdrop 概率）
 *   6 规则链：内置规则 + `rules/*.mjs`（按 profile.rules 过滤），priority 小者先
 *   7 silence 否决：内置 silence 规则 priority 10，可压过 @ 与概率
 *   8 决策输出：respond/reason/ruleId/score/silenced/delayMs/context/profileName/ts
 *
 * 实现说明（与 design 文字的两处差异，均不改变可见行为）：
 * - design 把「历史缓冲」列在阶段 4（ACL 之后），但 §5.3 又明确「全部缓存」；为了让
 *   ACL 拒绝/未绑定群的消息也能作为上下文，这里在去重后立即入缓冲（不做二次判断）。
 * - README 里"群未绑定只入缓冲"要求即使没 profile 也缓冲，所以缓冲放在绑定短路之前。
 *
 * 阈值说明：契约的 ProfileConfig 没有 score 阈值字段，默认阈值取 0（score 规则只要
 * 命中就回；概率已在规则内部用 rng 掷过），可用构造参数 scoreThreshold 覆盖。已报 Lead。
 */

import type {
  ClockView,
  ContextPolicy,
  InboundEvent,
  Logger,
  ProfileConfig,
  RuleEffect,
  RuleResult,
  SenderView,
  SessionView,
  TriggerCtx,
  TriggerDecision,
  TriggerPort,
  TriggerRule,
} from '../contracts/index.js';
import type { TriggerSection } from '../config/schema.js';
import { errorInfo, makeDeadLetter, type DeadLetterWriter } from '../reliability/dead-letter.js';
import { LruDedupe } from '../reliability/dedupe.js';
import { createBuiltinRules } from './builtin-rules.js';
import { makeClockView, systemTriggerClock, type TriggerClock } from './clock.js';
import { RuleRegistry } from './rules.js';

/** 未绑定 profile 时决策里的 profileName 占位（不参与 profiles 索引）。 */
export const UNBOUND_PROFILE = '(unbound)';

const DEFAULT_CONTEXT: ContextPolicy = Object.freeze({
  windowMessages: 40,
  windowChars: 12000,
  allowOlderLookup: false,
});

export interface TriggerPolicyOptions {
  whitelist?: readonly string[];
  owners?: readonly string[];
}

export interface TriggerOptions {
  config: TriggerSection;
  logger: Logger;
  policy?: TriggerPolicyOptions;
  deadLetters?: DeadLetterWriter;
  clock?: TriggerClock;
  /** 可播种随机源；缺省 Math.random */
  rng?: () => number;
  /** score 类规则的聚合阈值（默认 0 = 命中即回） */
  scoreThreshold?: number;
  /** fs.watch 去抖，默认 1000ms（D-008「约 1s」） */
  debounceMs?: number;
  /** 覆盖 config.hotReload（测试想强制关/开时用） */
  hotReload?: boolean;
}

interface ProfileResolution {
  profileName: string;
  profile: ProfileConfig | undefined;
  bound: boolean;
  reason?: string;
}

type GatePath = 'private' | 'mention' | 'replyMe' | 'eavesdrop';

type RuleOutcome =
  | { kind: 'block'; ruleId: string; reason: string }
  | { kind: 'override'; ruleId: string; reason: string; effect: RuleEffect; score?: number }
  | { kind: 'score'; ruleId: string; reason: string; score: number }
  | { kind: 'none'; best?: { ruleId: string; reason: string; score: number } };

interface DecisionPartial {
  respond: boolean;
  reason: string;
  ruleId?: string;
  score?: number;
  silenced?: boolean;
}

export class PipelineTrigger implements TriggerPort {
  private readonly config: TriggerSection;
  private readonly logger: Logger;
  private readonly clock: TriggerClock;
  private readonly rng: () => number;
  private readonly scoreThreshold: number;
  private readonly debounceMs: number;
  private readonly hotReload: boolean;
  private readonly policy: TriggerPolicyOptions;
  private readonly deadLetters: DeadLetterWriter | undefined;
  private readonly dedupe: LruDedupe;
  private readonly rules: RuleRegistry;
  private readonly builtinRules: TriggerRule[];
  private readonly buffers = new Map<string, InboundEvent[]>();
  private closed = false;

  constructor(options: TriggerOptions) {
    this.config = options.config;
    this.logger = options.logger.child({ component: 'trigger' });
    this.clock = options.clock ?? systemTriggerClock;
    this.rng = options.rng ?? Math.random;
    this.scoreThreshold = options.scoreThreshold ?? 0;
    this.debounceMs = options.debounceMs ?? 1000;
    this.hotReload = options.hotReload ?? options.config.hotReload;
    this.policy = options.policy ?? {};
    this.deadLetters = options.deadLetters;
    this.dedupe = new LruDedupe({ windowMs: options.config.dedupe.windowMs, maxEntries: options.config.dedupe.maxEntries });
    this.rules = new RuleRegistry({
      rulesDir: options.config.rulesDir,
      logger: this.logger,
      ...(options.deadLetters !== undefined ? { deadLetters: options.deadLetters } : {}),
      now: () => this.clock.now(),
    });
    this.builtinRules = createBuiltinRules();
  }

  /** 加载插件规则并按配置开热重载（用 createTrigger 工厂即可自动调用）。 */
  async init(): Promise<void> {
    await this.rules.reload();
    if (this.hotReload) this.rules.startWatching(this.debounceMs);
  }

  async decide(event: InboundEvent): Promise<TriggerDecision> {
    if (this.closed) throw new Error('触发模块已关闭');
    const now = this.clock.now();
    const resolution = this.resolveProfile(event);

    // 1 自身回声：机器人自己发的（message_sent）或 sender 就是自己
    if (event.selfSent === true || (event.selfId !== '' && event.sender.id === event.selfId)) {
      this.logger.debug('过滤自身回声', { sessionKey: event.sessionKey, messageId: event.messageId });
      return this.buildDecision(event, resolution, now, { respond: false, reason: 'self-echo' });
    }

    // 2 去重：窗口内重复投递只处理一次（D-013 / F4 / F5）
    const dedupeKey = `${event.kind}:${event.chatId}:${event.messageId}`;
    if (!this.dedupe.firstSeen(dedupeKey, now)) {
      this.logger.info('重复投递，已忽略', {
        sessionKey: event.sessionKey,
        messageId: event.messageId,
        dedupeKey,
      });
      return this.buildDecision(event, resolution, now, { respond: false, reason: 'duplicate' });
    }

    // 3 历史缓冲：全部缓存（即使未绑定/不触发），后续规则上下文要用
    this.pushBuffer(event);

    // 0 群默认不处理：没有绑定 profile 的群只入缓冲（D-006）
    if (!resolution.bound || resolution.profile === undefined) {
      return this.buildDecision(event, resolution, now, {
        respond: false,
        reason: resolution.reason ?? 'no-group-rule',
      });
    }
    const profile = resolution.profile;
    const profileName = resolution.profileName;

    // 4 ACL：白名单为空 = 不限制；非空时只有白名单/owner 能触发回复
    const aclReason = this.checkAcl(event);
    if (aclReason !== undefined) {
      this.logger.info('ACL 拒绝触发（仍入缓冲）', { sessionKey: event.sessionKey, senderId: event.sender.id });
      return this.buildDecision(event, resolution, now, { respond: false, reason: aclReason });
    }

    // 5 入场门
    const gate = this.resolveGate(event, profile);
    if (!gate.open) {
      return this.buildDecision(event, resolution, now, { respond: false, reason: 'gate-closed' });
    }

    // 6/7 规则链 + silence 否决
    const outcome = await this.runRules(event, profile, profileName, now);

    // 8 决策
    switch (outcome.kind) {
      case 'block':
        return this.buildDecision(event, resolution, now, {
          respond: false,
          reason: `blocked:${outcome.ruleId}`,
          ruleId: outcome.ruleId,
        });
      case 'override': {
        if (outcome.effect === 'silence') {
          this.logger.info('silence 否决（可压过 @）', {
            sessionKey: event.sessionKey,
            ruleId: outcome.ruleId,
            reason: outcome.reason,
          });
          return this.buildDecision(event, resolution, now, {
            respond: false,
            reason: 'silence',
            ruleId: outcome.ruleId,
            silenced: true,
            ...(outcome.score !== undefined ? { score: outcome.score } : {}),
          });
        }
        if (outcome.effect === 'skip') {
          return this.buildDecision(event, resolution, now, {
            respond: false,
            reason: `skip:${outcome.ruleId}`,
            ruleId: outcome.ruleId,
          });
        }
        return this.buildDecision(event, resolution, now, {
          respond: true,
          reason: `override:${outcome.ruleId}`,
          ruleId: outcome.ruleId,
          ...(outcome.score !== undefined ? { score: outcome.score } : {}),
        });
      }
      case 'score':
        return this.buildDecision(event, resolution, now, {
          respond: true,
          reason: `score:${outcome.ruleId}`,
          ruleId: outcome.ruleId,
          score: outcome.score,
        });
      case 'none':
      default: {
        const best = outcome.best;
        return this.buildDecision(event, resolution, now, {
          respond: false,
          reason: best !== undefined ? 'low-score' : 'no-rule-hit',
          ...(best !== undefined ? { ruleId: best.ruleId, score: best.score } : {}),
        });
      }
    }
  }

  async reload(): Promise<void> {
    await this.rules.reload();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.rules.close();
    this.buffers.clear();
  }

  /** 诊断/测试用：某会话最近缓冲（旧→新）。 */
  recentEvents(sessionKey: string): readonly InboundEvent[] {
    return [...(this.buffers.get(sessionKey) ?? [])];
  }

  bufferSize(sessionKey: string): number {
    return this.buffers.get(sessionKey)?.length ?? 0;
  }

  /** 诊断用：已加载的插件规则 id。 */
  pluginRuleIds(): string[] {
    return this.rules.pluginIds();
  }

  private resolveProfile(event: InboundEvent): ProfileResolution {
    if (event.kind === 'group') {
      const profileName = this.config.groups[event.chatId];
      if (profileName === undefined) {
        return { profileName: UNBOUND_PROFILE, profile: undefined, bound: false, reason: 'no-group-rule' };
      }
      const profile = this.config.profiles[profileName];
      if (profile === undefined) {
        return { profileName, profile: undefined, bound: false, reason: 'no-profile' };
      }
      return { profileName, profile: profile as ProfileConfig, bound: true };
    }
    const profileName = this.config.defaultPrivateProfile;
    const profile = this.config.profiles[profileName];
    if (profile === undefined) {
      return { profileName, profile: undefined, bound: false, reason: 'no-profile' };
    }
    return { profileName, profile: profile as ProfileConfig, bound: true };
  }

  private checkAcl(event: InboundEvent): string | undefined {
    const whitelist = this.policy.whitelist ?? [];
    const owners = this.policy.owners ?? [];
    if (whitelist.length === 0) return undefined;
    const senderId = event.sender.id;
    if (whitelist.includes(senderId) || owners.includes(senderId)) return undefined;
    return 'not-whitelisted';
  }

  private resolveGate(event: InboundEvent, profile: ProfileConfig): { open: boolean; path?: GatePath } {
    const gate = profile.gate;
    if (event.kind === 'private') {
      // design §5.3：私聊默认回；显式 gate.private=false 才关
      return gate.private === false ? { open: false } : { open: true, path: 'private' };
    }
    if (event.atMe && gate.mention === true) return { open: true, path: 'mention' };
    if (event.replyTo !== undefined && gate.replyMe === true) return { open: true, path: 'replyMe' };
    const eavesdrop = gate.eavesdrop ?? 0;
    if (eavesdrop > 0 && this.rng() < eavesdrop) return { open: true, path: 'eavesdrop' };
    return { open: false };
  }

  private async runRules(
    event: InboundEvent,
    profile: ProfileConfig,
    profileName: string,
    now: number,
  ): Promise<RuleOutcome> {
    const pluginRules = this.rules.rulesFor(profile.rules);
    const allRules = [...this.builtinRules, ...pluginRules];
    // priority 小者先；同 priority 保持"内置在前、插件按 profile.rules 顺序"
    const ordered = allRules
      .map((rule, index) => ({ rule, index }))
      .sort((a, b) => a.rule.priority - b.rule.priority || a.index - b.index)
      .map((item) => item.rule);

    const ctx: TriggerCtx = {
      event,
      session: this.sessionView(event, profileName),
      profile,
      profileName,
      recent: this.recentEvents(event.sessionKey),
      sender: this.senderView(event),
      now: makeClockView(now),
      rng: this.rng,
    };

    let best: { ruleId: string; reason: string; score: number } | undefined;
    for (const rule of ordered) {
      let result: RuleResult;
      try {
        result = await rule.evaluate(ctx);
      } catch (error) {
        // F6：单条规则抛错只记死信，管线继续
        await this.reportRuleError(rule.id, event, error);
        continue;
      }
      if (!result.hit) continue;
      if (rule.kind === 'block') {
        return { kind: 'block', ruleId: rule.id, reason: result.reason };
      }
      if (rule.kind === 'override') {
        const effect: RuleEffect = result.effect ?? 'respond';
        return {
          kind: 'override',
          ruleId: rule.id,
          reason: result.reason,
          effect,
          ...(result.score !== undefined ? { score: result.score } : {}),
        };
      }
      const score = result.score ?? 0;
      if (best === undefined || score > best.score) best = { ruleId: rule.id, reason: result.reason, score };
    }
    if (best !== undefined && best.score >= this.scoreThreshold) {
      return { kind: 'score', ruleId: best.ruleId, reason: best.reason, score: best.score };
    }
    return { kind: 'none', ...(best !== undefined ? { best } : {}) };
  }

  private async reportRuleError(ruleId: string, event: InboundEvent, error: unknown): Promise<void> {
    const info = errorInfo(error);
    this.logger.error('触发规则抛错，记死信后继续其他规则', {
      ruleId,
      sessionKey: event.sessionKey,
      messageId: event.messageId,
      error: info,
    });
    if (this.deadLetters === undefined) return;
    try {
      await this.deadLetters.write(
        makeDeadLetter(
          {
            topic: 'trigger',
            reason: 'rule-error',
            payload: { ruleId, eventId: event.id, sessionKey: event.sessionKey },
            sessionKey: event.sessionKey,
            error: info,
          },
          this.clock.now(),
        ),
      );
    } catch (writeError) {
      this.logger.error('死信落盘失败', { error: errorInfo(writeError) });
    }
  }

  private pushBuffer(event: InboundEvent): void {
    const limit = this.config.bufferSize;
    let buffer = this.buffers.get(event.sessionKey);
    if (buffer === undefined) {
      buffer = [];
      this.buffers.set(event.sessionKey, buffer);
    }
    buffer.push(event);
    if (buffer.length > limit) buffer.splice(0, buffer.length - limit);
  }

  private sessionView(event: InboundEvent, profileName: string): SessionView {
    return { key: event.sessionKey, kind: event.kind, chatId: event.chatId, profileName };
  }

  private senderView(event: InboundEvent): SenderView {
    const whitelist = this.policy.whitelist ?? [];
    const owners = this.policy.owners ?? [];
    const id = event.sender.id;
    const isOwner = owners.includes(id);
    const whitelisted = whitelist.length === 0 ? undefined : whitelist.includes(id) || isOwner;
    return {
      id,
      ...(event.sender.nickname !== undefined ? { nickname: event.sender.nickname } : {}),
      ...(event.sender.card !== undefined ? { card: event.sender.card } : {}),
      role: event.sender.role,
      ...(whitelisted !== undefined ? { whitelisted } : {}),
      ...(isOwner ? { owner: true } : {}),
    };
  }

  private randomDelay(profile: ProfileConfig | undefined): number {
    const delay = profile?.delay;
    if (delay === undefined) return 0;
    const span = Math.max(0, delay.maxMs - delay.minMs);
    const value = delay.minMs + this.rng() * span;
    return Math.max(0, Math.round(value));
  }

  private buildDecision(
    event: InboundEvent,
    resolution: ProfileResolution,
    now: number,
    partial: DecisionPartial,
  ): TriggerDecision {
    const profile = resolution.profile;
    const delayMs = partial.respond ? this.randomDelay(profile) : 0;
    return {
      eventId: event.id,
      sessionKey: event.sessionKey,
      respond: partial.respond,
      reason: partial.reason,
      ...(partial.ruleId !== undefined ? { ruleId: partial.ruleId } : {}),
      ...(partial.score !== undefined ? { score: partial.score } : {}),
      silenced: partial.silenced ?? false,
      delayMs,
      context: profile?.context ?? DEFAULT_CONTEXT,
      profileName: resolution.profileName,
      ts: now,
    };
  }
}

/** 工厂：加载规则并按配置开启热重载。T5 装配用这个。 */
export async function createTrigger(options: TriggerOptions): Promise<PipelineTrigger> {
  const trigger = new PipelineTrigger(options);
  await trigger.init();
  return trigger;
}

/** 诊断用：当前 ClockView（doctor 打印）。 */
export function currentClockView(clock: TriggerClock = systemTriggerClock): ClockView {
  return makeClockView(clock.now());
}
