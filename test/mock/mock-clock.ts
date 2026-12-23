/**
 * 可注入的虚拟时钟（T3，供 bus/reliability/trigger/egress 单测；T2 的重连测试也可复用）。
 *
 * 设计目标：**确定性 + 不真实等待**。
 * - `now()` 返回虚拟时间（默认从 2023-11-14T22:13:20Z 附近起步，避免 0 值特判）；
 * - `setTimeout/clearTimeout` 只入队，不碰真实定时器；`sleep(ms)` 返回在虚拟时间到达时 resolve 的 Promise；
 * - `advance(ms)` 推进虚拟时间并触发到期回调（可 await 内部异步链）；
 * - `runAll()` 反复推进到"没有待触发定时器"为止（egress 多段延迟测试主要用它）；
 * - `random()` 是固定种子的 mulberry32，同 seed 可复现。
 *
 * 用法（egress 例）：
 *   const clock = new MockClock();
 *   const promise = egress.handle(result, request);
 *   await clock.runAll();
 *   await promise;
 */

export interface MockClockOptions {
  /** 起始虚拟毫秒时间戳 */
  start?: number;
  /** 随机种子（默认 1） */
  seed?: number;
}

interface MockTimer {
  id: number;
  at: number;
  fn: () => void;
}

const DEFAULT_START = Date.UTC(2023, 10, 14, 22, 13, 20);

export class MockClock {
  private current: number;
  private seed: number;
  private nextTimerId = 1;
  private readonly timers = new Map<number, MockTimer>();

  constructor(options: MockClockOptions = {}) {
    this.current = options.start ?? DEFAULT_START;
    this.seed = (options.seed ?? 1) >>> 0;
  }

  now(): number {
    return this.current;
  }

  /** 定种子伪随机（mulberry32），[0,1)。 */
  random(): number {
    this.seed = (this.seed + 0x6d2b79f5) >>> 0;
    let t = this.seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  }

  setTimeout(fn: () => void, ms: number): number {
    const id = this.nextTimerId;
    this.nextTimerId += 1;
    this.timers.set(id, { id, at: this.current + Math.max(0, Math.floor(ms)), fn });
    return id;
  }

  clearTimeout(handle: number | undefined): void {
    if (handle === undefined) return;
    this.timers.delete(handle);
  }

  sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.setTimeout(resolve, ms);
    });
  }

  pendingTimers(): number {
    return this.timers.size;
  }

  /** 最近一个到期时间；没有定时器返回 undefined。 */
  nextTimerAt(): number | undefined {
    return this.earliest()?.at;
  }

  /** 推进虚拟时间 ms；期间到期回调按时间/id 顺序触发，并 flush 由回调派生的异步任务。 */
  async advance(ms: number): Promise<void> {
    const target = this.current + Math.max(0, ms);
    for (let guard = 0; guard < 100_000; guard += 1) {
      await this.flushMicrotasks();
      const next = this.earliest();
      if (next === undefined || next.at > target) {
        this.current = Math.max(this.current, target);
        await this.flushMicrotasks();
        return;
      }
      this.timers.delete(next.id);
      this.current = Math.max(this.current, next.at);
      next.fn();
    }
    throw new Error('MockClock.advance 触发次数超过上限（疑似定时器自循环）');
  }

  /**
   * 推进到"没有未触发定时器"为止。maxMs 限制最大推进量，防止死循环静默。
   */
  async runAll(options: { maxMs?: number; maxSteps?: number } = {}): Promise<void> {
    const maxMs = options.maxMs ?? 120_000;
    const limit = this.current + maxMs;
    const maxSteps = options.maxSteps ?? 10_000;
    for (let step = 0; step < maxSteps; step += 1) {
      await this.flushMicrotasks();
      const next = this.earliest();
      if (next === undefined) return;
      if (next.at > limit) {
        throw new Error(`MockClock.runAll 需要推进超过 ${maxMs}ms（当前虚拟时间 ${this.current}）`);
      }
      this.timers.delete(next.id);
      this.current = Math.max(this.current, next.at);
      next.fn();
    }
    throw new Error('MockClock.runAll 步数超过上限（疑似定时器自循环）');
  }

  /** 让出若干轮事件循环，排空 Promise 微任务/nextTick 链。 */
  async flushMicrotasks(rounds = 4): Promise<void> {
    for (let index = 0; index < rounds; index += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  private earliest(): MockTimer | undefined {
    let best: MockTimer | undefined;
    for (const timer of this.timers.values()) {
      if (best === undefined || timer.at < best.at || (timer.at === best.at && timer.id < best.id)) best = timer;
    }
    return best;
  }
}
