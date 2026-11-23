/**
 * 入站去重（T3）：LRU，窗口 300s / 4096 条（D-013）。
 *
 * 语义（design-v1 §4.3 第 2 条）：
 * - 键由调用方给定，约定 `${kind}:${chatId}:${messageId}`（同 message_id 跨群不互斥）；
 * - **首次见到起算**，窗口内重复返回 false，且重复命中不刷新时间（不续命）；
 * - 超过 maxEntries 先清过期项，再按"首见顺序"淘汰最老的。
 *
 * 只依赖注入的 now，测试可直接推进时间，不需要真实等待。
 */

import type { DedupePort } from '../contracts/index.js';

export interface LruDedupeOptions {
  windowMs: number;
  maxEntries: number;
}

export class LruDedupe implements DedupePort {
  private readonly windowMs: number;
  private readonly maxEntries: number;
  /** key → 首次见到的时间；Map 插入顺序即首见顺序（重复命中不移动）。 */
  private readonly seen = new Map<string, number>();

  constructor(options: LruDedupeOptions) {
    this.windowMs = options.windowMs;
    this.maxEntries = options.maxEntries;
  }

  firstSeen(key: string, now: number): boolean {
    const first = this.seen.get(key);
    if (first !== undefined) {
      const age = now - first;
      // 窗口内（含同毫秒）重复：直接命中，不续命
      if (age >= 0 && age < this.windowMs) return false;
      // 过期或时钟回拨：按新键处理
      this.seen.delete(key);
    }
    if (this.seen.size >= this.maxEntries) this.makeRoom(now);
    this.seen.set(key, now);
    return true;
  }

  size(): number {
    return this.seen.size;
  }

  private makeRoom(now: number): void {
    for (const [key, first] of this.seen) {
      if (now - first >= this.windowMs) this.seen.delete(key);
    }
    while (this.seen.size >= this.maxEntries) {
      const oldest = this.seen.keys().next();
      if (oldest.done === true) break;
      this.seen.delete(oldest.value);
    }
  }
}
