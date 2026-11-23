/**
 * 文件 WAL（T3）：`<dataDir>/sessions/<sanitized sessionKey>.jsonl`。
 *
 * 状态机：accepted → processing → done | failed，每次迁移追加一行完整快照并 fsync
 * （design-v1 §4.3 第 1 条；追加式快照让"最后一行损坏"最多丢一次迁移，不会毁整个文件）。
 *
 * `loadPending()` 是启动重放入口：按 id 折叠出最新状态，只返回 accepted/processing。
 * - 最后一行半截（崩溃）→ warn 后忽略，前面记录照常可用；
 * - 中间行损坏 → warn 后忽略，不炸。
 */

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { InboundEvent, Logger, WalPort, WalRecord } from '../contracts/index.js';
import { JsonlAppender, readJsonLines } from './jsonl.js';

const SESSIONS_SUBDIR = 'sessions';
const PENDING_STATUSES: ReadonlySet<WalRecord['status']> = new Set(['accepted', 'processing']);

/** 会话键 → 合法文件名（`group:123` → `group_123`）。 */
export function sanitizeSessionKey(sessionKey: string): string {
  const safe = sessionKey.replace(/[^0-9A-Za-z._-]/g, '_');
  return safe.length > 0 ? safe : 'unknown';
}

export interface FileWalOptions {
  /** 配置里的 app.dataDir */
  dataDir: string;
  logger: Logger;
  now?: () => number;
}

interface WalSlot {
  record: WalRecord;
  filePath: string;
}

export class FileWal implements WalPort {
  private readonly dir: string;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly appenders = new Map<string, JsonlAppender>();
  private readonly slots = new Map<string, WalSlot>();

  constructor(options: FileWalOptions) {
    this.dir = join(options.dataDir, SESSIONS_SUBDIR);
    this.logger = options.logger.child({ component: 'wal' });
    this.now = options.now ?? Date.now;
  }

  filePathFor(sessionKey: string): string {
    return join(this.dir, `${sanitizeSessionKey(sessionKey)}.jsonl`);
  }

  async accept(event: InboundEvent): Promise<void> {
    const ts = this.now();
    const record: WalRecord = {
      id: event.id,
      sessionKey: event.sessionKey,
      event,
      status: 'accepted',
      ts,
      updatedAt: ts,
      attempt: 0,
    };
    await this.append(record, this.filePathFor(event.sessionKey));
  }

  async markProcessing(id: string): Promise<void> {
    await this.transition(id, 'processing');
  }

  async markDone(id: string): Promise<void> {
    await this.transition(id, 'done');
  }

  async markFailed(id: string, error: Error): Promise<void> {
    await this.transition(id, 'failed', error);
  }

  /**
   * 重放计数 +1（不在 WalPort 契约里，是 T3 给恢复流程用的补充方法）。
   * 重放时信封 attempt = record.attempt，先 bump 再 publish 可保证每次重放都递增、可追。
   */
  async bumpAttempt(id: string): Promise<number> {
    const slot = await this.slotOf(id);
    if (slot === undefined) {
      this.logger.warn('WAL bumpAttempt 找不到记录', { id });
      return 0;
    }
    const attempt = slot.record.attempt + 1;
    const updated: WalRecord = { ...slot.record, attempt, updatedAt: this.now() };
    await this.append(updated, slot.filePath);
    return attempt;
  }

  async loadPending(): Promise<WalRecord[]> {
    await this.loadAll();
    const pending: WalRecord[] = [];
    for (const slot of this.slots.values()) {
      if (PENDING_STATUSES.has(slot.record.status)) pending.push(slot.record);
    }
    pending.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
    return pending;
  }

  /** 诊断用：当前内存里已加载/写入的记录数。 */
  size(): number {
    return this.slots.size;
  }

  private async transition(id: string, status: WalRecord['status'], error?: Error): Promise<void> {
    const slot = await this.slotOf(id);
    if (slot === undefined) {
      this.logger.warn('WAL 状态迁移找不到记录（迁移前需 loadPending）', { id, status });
      return;
    }
    const updated: WalRecord = {
      ...slot.record,
      status,
      updatedAt: this.now(),
      ...(error !== undefined ? { error: { name: error.name, message: error.message } } : {}),
    };
    await this.append(updated, slot.filePath);
  }

  private async slotOf(id: string): Promise<WalSlot | undefined> {
    await this.loadAll();
    return this.slots.get(id);
  }

  private async append(record: WalRecord, filePath: string): Promise<void> {
    this.slots.set(record.id, { record, filePath });
    await this.appenderFor(filePath).append(record);
  }

  private appenderFor(filePath: string): JsonlAppender {
    let appender = this.appenders.get(filePath);
    if (appender === undefined) {
      appender = new JsonlAppender(filePath);
      this.appenders.set(filePath, appender);
    }
    return appender;
  }

  private async loadAll(): Promise<void> {
    for (const appender of this.appenders.values()) await appender.flush();
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const filePath = join(this.dir, name);
      const records = await readJsonLines<WalRecord>(filePath, { logger: this.logger, label: filePath });
      for (const record of records) {
        if (typeof record?.id !== 'string') {
          this.logger.warn('WAL 记录缺 id，已忽略', { file: filePath });
          continue;
        }
        this.slots.set(record.id, { record, filePath });
      }
    }
  }
}
