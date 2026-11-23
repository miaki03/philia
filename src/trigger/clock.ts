/**
 * 触发模块的时钟（T3）。
 *
 * 契约只给了 `ClockView`（规则求值上下文），这里补一个最小 `TriggerClock` 便于测试注入。
 * `ClockView` 的 hour/minute/weekday 按**本地时区**算（design §5.3：v1 只按本机本地时间；
 * 跨时区留 v0.2，configWarnings 已对非 Asia/Shanghai 告警）。
 */

import type { ClockView } from '../contracts/index.js';

export interface TriggerClock {
  now(): number;
}

export const systemTriggerClock: TriggerClock = { now: () => Date.now() };

function pad2(value: number): string {
  return value.toString().padStart(2, '0');
}

export function makeClockView(epochMs: number): ClockView {
  const date = new Date(epochMs);
  return {
    epochMs,
    hour: date.getHours(),
    minute: date.getMinutes(),
    weekday: date.getDay(),
    local: `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(
      date.getMinutes(),
    )}:${pad2(date.getSeconds())}`,
  };
}

/** 'HH:mm' → 当日分钟数；非法输入返回 NaN（配置已由 zod 校验，正常不会出现）。 */
export function toMinutesOfDay(hhmm: string): number {
  const parts = hhmm.split(':');
  if (parts.length !== 2) return Number.NaN;
  const hour = Number(parts[0]);
  const minute = Number(parts[1]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return Number.NaN;
  return hour * 60 + minute;
}
