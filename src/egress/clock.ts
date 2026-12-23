/**
 * 出站模块的时钟（T3）。
 *
 * 需要三件事：取当前时间（outbox 落盘时间/频率窗口）、睡眠（首段延迟/段间延迟）、
 * 随机源（段间延迟、频率无关）。测试注入 `test/mock/mock-clock.ts` 即可完全确定化。
 */

export interface EgressClock {
  now(): number;
  sleep(ms: number): Promise<void>;
  random(): number;
}

export const systemEgressClock: EgressClock = {
  now: () => Date.now(),
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  random: () => Math.random(),
};

/** [min, max] 闭区间随机整数；min>max 时返回 min。 */
export function randomInt(rng: () => number, min: number, max: number): number {
  if (max <= min) return min;
  return Math.round(min + rng() * (max - min));
}
