/**
 * 出站频率闸（T3）。见 design-v1 §4.3 / §5.3：20/min·人、60/min·群、300/min、500/日。
 *
 * 滑动窗口：分钟窗口 = 最近 60s；日窗口 = 最近 24h（滚动，不按自然日，避免边界突刺）。
 * `consume()` 先检查再记账：被拦截的请求不占额度，后续不会被自己的拒绝拖死。
 * 时间全部来自注入的 now，测试用 mock-clock 可精确验证窗口过期。
 */

import type { ChatKind, RateLimits } from '../contracts/index.js';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export interface RateLimitInput {
  /** 消息发送者（触发的人） */
  userId?: string;
  sessionKey: string;
  kind: ChatKind;
}

export type RateLimitDimension = keyof RateLimits;

export interface RateLimitResult {
  allowed: boolean;
  limit?: RateLimitDimension;
  reason?: string;
}

export class RateLimiter {
  private readonly limits: RateLimits;
  private readonly now: () => number;
  private readonly userHits = new Map<string, number[]>();
  private readonly groupHits = new Map<string, number[]>();
  private globalMinuteHits: number[] = [];
  private globalDayHits: number[] = [];

  constructor(limits: RateLimits, now: () => number) {
    this.limits = limits;
    this.now = now;
  }

  /** 只检查，不记账。 */
  check(input: RateLimitInput): RateLimitResult {
    const now = this.now();
    this.prune(now);
    const { perUserPerMin, perGroupPerMin, globalPerMin, globalPerDay } = this.limits;
    if (perUserPerMin !== undefined && input.userId !== undefined) {
      if ((this.userHits.get(input.userId)?.length ?? 0) >= perUserPerMin) {
        return { allowed: false, limit: 'perUserPerMin', reason: `同一用户 ${perUserPerMin}/min 已满` };
      }
    }
    if (perGroupPerMin !== undefined && input.kind === 'group') {
      if ((this.groupHits.get(input.sessionKey)?.length ?? 0) >= perGroupPerMin) {
        return { allowed: false, limit: 'perGroupPerMin', reason: `同一群 ${perGroupPerMin}/min 已满` };
      }
    }
    if (globalPerMin !== undefined && this.globalMinuteHits.length >= globalPerMin) {
      return { allowed: false, limit: 'globalPerMin', reason: `全局 ${globalPerMin}/min 已满` };
    }
    if (globalPerDay !== undefined && this.globalDayHits.length >= globalPerDay) {
      return { allowed: false, limit: 'globalPerDay', reason: `全局 ${globalPerDay}/日 已满` };
    }
    return { allowed: true };
  }

  /** 检查并记账；只有放行的请求计入窗口。 */
  consume(input: RateLimitInput): RateLimitResult {
    const result = this.check(input);
    if (!result.allowed) return result;
    const now = this.now();
    if (input.userId !== undefined) this.push(this.userHits, input.userId, now);
    if (input.kind === 'group') this.push(this.groupHits, input.sessionKey, now);
    this.globalMinuteHits.push(now);
    this.globalDayHits.push(now);
    return result;
  }

  /** 诊断用。 */
  snapshot(): { users: number; groups: number; globalPerMin: number; globalPerDay: number } {
    return {
      users: this.userHits.size,
      groups: this.groupHits.size,
      globalPerMin: this.globalMinuteHits.length,
      globalPerDay: this.globalDayHits.length,
    };
  }

  private push(map: Map<string, number[]>, key: string, now: number): void {
    const list = map.get(key);
    if (list === undefined) map.set(key, [now]);
    else list.push(now);
  }

  private prune(now: number): void {
    const minuteFloor = now - MINUTE_MS;
    const dayFloor = now - DAY_MS;
    for (const [key, list] of this.userHits) {
      const kept = list.filter((ts) => ts > minuteFloor);
      if (kept.length === 0) this.userHits.delete(key);
      else this.userHits.set(key, kept);
    }
    for (const [key, list] of this.groupHits) {
      const kept = list.filter((ts) => ts > minuteFloor);
      if (kept.length === 0) this.groupHits.delete(key);
      else this.groupHits.set(key, kept);
    }
    this.globalMinuteHits = this.globalMinuteHits.filter((ts) => ts > minuteFloor);
    this.globalDayHits = this.globalDayHits.filter((ts) => ts > dayFloor);
  }
}
