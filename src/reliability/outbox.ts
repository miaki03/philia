/**
 * 文件 Outbox（T3）：`<dataDir>/state/outbox.jsonl`。
 *
 * 状态机（design-v1 §4.3 第 3、4 条）：
 *   queued → sending → sent → acked | failed
 * - 每次迁移追加一行完整快照并落盘；`echo` 是幂等/配对键（ULID）。
 * - 只有收到协议端 echo 回执才置 acked。
 * - unknown-ack（写到 socket 但没等到回执）→ `sent` 后再置 failed，并进死信，**不自动重发**。
 *
 * 重启策略（`recover()`，design-v1 §4.3 第 5 条 / F3）：
 * - `queued`：还没发 → 可重发（返回给调用方）；
 * - `sending` / `sent`：可能已经发出 → **不重发**（避免刷屏），转 failed + 死信；
 * - acked/failed：已完成，不在 unfinished 里。
 */

import { join } from 'node:path';
import type { ChatKind, Logger, MessageSegment, OutboxEntry, OutboxPort, OutboundAck } from '../contracts/index.js';
import { JsonlAppender, readJsonLines } from './jsonl.js';
import { errorInfo, makeDeadLetter, type DeadLetterWriter } from './dead-letter.js';

const OUTBOX_SUBDIR = 'state';
const OUTBOX_FILE = 'outbox.jsonl';
const UNFINISHED: ReadonlySet<OutboxEntry['status']> = new Set(['queued', 'sending', 'sent']);

export interface FileOutboxOptions {
  dataDir: string;
  logger: Logger;
  now?: () => number;
  /** 若提供，`recover()` 会把"可能已发出"的条目写进死信 */
  deadLetters?: DeadLetterWriter;
}

export interface EnqueueInput {
  echo: string;
  sessionKey: string;
  kind: ChatKind;
  chatId: string;
  segments: MessageSegment[];
  replyToMessageId?: string;
  causedByEventId?: string;
}

export interface RecoverResult {
  /** queued：可以安全重发 */
  resend: OutboxEntry[];
  /** sending/sent：可能已发出，已置 failed + 死信，不重发 */
  abandoned: OutboxEntry[];
}

export class FileOutbox implements OutboxPort {
  private readonly filePath: string;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly deadLetters: DeadLetterWriter | undefined;
  private readonly appender: JsonlAppender;
  private readonly entries = new Map<string, OutboxEntry>();
  private loadPromise: Promise<void> | undefined;

  constructor(options: FileOutboxOptions) {
    this.filePath = join(options.dataDir, OUTBOX_SUBDIR, OUTBOX_FILE);
    this.logger = options.logger.child({ component: 'outbox' });
    this.now = options.now ?? Date.now;
    this.deadLetters = options.deadLetters;
    this.appender = new JsonlAppender(this.filePath);
  }

  async enqueue(input: EnqueueInput): Promise<OutboxEntry> {
    await this.ensureLoaded();
    const ts = this.now();
    const entry: OutboxEntry = {
      echo: input.echo,
      sessionKey: input.sessionKey,
      kind: input.kind,
      chatId: input.chatId,
      segments: input.segments,
      status: 'queued',
      attempts: 0,
      createdAt: ts,
      updatedAt: ts,
      ...(input.replyToMessageId !== undefined ? { replyToMessageId: input.replyToMessageId } : {}),
      ...(input.causedByEventId !== undefined ? { causedByEventId: input.causedByEventId } : {}),
    };
    await this.persist(entry);
    return entry;
  }

  async markSending(echo: string): Promise<void> {
    await this.transition(echo, (entry) => ({ ...entry, status: 'sending', attempts: entry.attempts + 1 }));
  }

  async markSent(echo: string): Promise<void> {
    await this.transition(echo, (entry) => ({ ...entry, status: 'sent' }));
  }

  async markAcked(echo: string, ack: OutboundAck): Promise<void> {
    await this.transition(echo, (entry) => ({
      ...entry,
      status: 'acked',
      ...(ack.messageId !== undefined ? { ackMessageId: ack.messageId } : {}),
    }));
  }

  async markFailed(echo: string, error: string): Promise<void> {
    await this.transition(echo, (entry) => ({ ...entry, status: 'failed', lastError: error }));
  }

  async loadUnfinished(): Promise<OutboxEntry[]> {
    await this.ensureLoaded();
    return [...this.entries.values()]
      .filter((entry) => UNFINISHED.has(entry.status))
      .sort((a, b) => a.createdAt - b.createdAt || a.echo.localeCompare(b.echo));
  }

  /** 诊断/恢复用：某条入站事件产生的所有 outbox 条目（每 echo 取最新状态）。 */
  async entriesForEvent(eventId: string): Promise<OutboxEntry[]> {
    await this.ensureLoaded();
    return [...this.entries.values()].filter((entry) => entry.causedByEventId === eventId);
  }

  /** 诊断用：全部条目（每 echo 最新状态），按创建时间排序。 */
  async all(): Promise<OutboxEntry[]> {
    await this.ensureLoaded();
    return [...this.entries.values()].sort((a, b) => a.createdAt - b.createdAt || a.echo.localeCompare(b.echo));
  }

  /**
   * 启动恢复：queued 返回去重发；sending/sent 视为"可能已发出"，置 failed 并写死信。
   * 注意：本方法会改盘（这正是重启策略的一部分），而 `loadUnfinished()` 是纯读。
   */
  async recover(): Promise<RecoverResult> {
    const unfinished = await this.loadUnfinished();
    const resend: OutboxEntry[] = [];
    const abandoned: OutboxEntry[] = [];
    for (const entry of unfinished) {
      if (entry.status === 'queued') {
        resend.push(entry);
        continue;
      }
      // sending / sent：写到一半断连/崩溃，可能已经发出去了 → 不重发（否则刷屏）
      await this.markFailed(entry.echo, 'unknown-ack-after-restart：可能已发出，按 design §4.3 不重发');
      abandoned.push(entry);
      this.logger.error('启动恢复：outbox 条目可能已发出，按不重发处理', {
        echo: entry.echo,
        sessionKey: entry.sessionKey,
        status: entry.status,
      });
      if (this.deadLetters !== undefined) {
        const letter = makeDeadLetter(
          {
            topic: 'outbox',
            reason: 'unknown-ack-after-restart',
            payload: entry,
            sessionKey: entry.sessionKey,
          },
          this.now(),
        );
        try {
          await this.deadLetters.write(letter);
        } catch (error) {
          this.logger.error('死信落盘失败', { error: errorInfo(error) });
        }
      }
    }
    return { resend, abandoned };
  }

  private async transition(echo: string, update: (entry: OutboxEntry) => OutboxEntry): Promise<void> {
    await this.ensureLoaded();
    const current = this.entries.get(echo);
    if (current === undefined) {
      this.logger.warn('outbox 状态迁移找不到 echo（入队前先 enqueue）', { echo });
      return;
    }
    const next: OutboxEntry = { ...update(current), updatedAt: this.now() };
    await this.persist(next);
  }

  private async persist(entry: OutboxEntry): Promise<void> {
    this.entries.set(entry.echo, entry);
    await this.appender.append(entry);
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loadPromise === undefined) {
      this.loadPromise = this.doLoad();
    }
    await this.loadPromise;
  }

  private async doLoad(): Promise<void> {
    const records = await readJsonLines<OutboxEntry>(this.filePath, { logger: this.logger, label: this.filePath });
    for (const record of records) {
      if (typeof record?.echo !== 'string') {
        this.logger.warn('outbox 记录缺 echo，已忽略', { file: this.filePath });
        continue;
      }
      // 追加顺序即迁移顺序，后写覆盖先写
      this.entries.set(record.echo, record);
    }
  }
}
