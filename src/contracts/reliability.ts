/**
 * 可靠投递契约（契约，T1 冻结）。见 design-v1 §4。
 *
 * WAL：事件 accepted → processing → done/failed，每条 append+fsync。
 * Outbox：queued → sending → sent → acked | failed；只有 echo 回执才置 acked。
 * 死信：unknown-ack 不重发，进 data/dead/。
 */

import type { InboundEvent, MessageSegment, OutboundAck } from './channel.js';
import type { ChatKind } from './session.js';

export type WalStatus = 'accepted' | 'processing' | 'done' | 'failed';

export interface WalRecord {
  /** = InboundEvent.id */
  id: string;
  sessionKey: string;
  event: InboundEvent;
  status: WalStatus;
  ts: number;
  updatedAt: number;
  attempt: number;
  error?: { name: string; message: string };
}

export type OutboxStatus = 'queued' | 'sending' | 'sent' | 'acked' | 'failed';

export interface OutboxEntry {
  /** = OutboundMessage.echo */
  echo: string;
  sessionKey: string;
  kind: ChatKind;
  chatId: string;
  segments: MessageSegment[];
  replyToMessageId?: string;
  causedByEventId?: string;
  status: OutboxStatus;
  attempts: number;
  createdAt: number;
  updatedAt: number;
  /** 协议端返回的 message_id（成功时） */
  ackMessageId?: string;
  lastError?: string;
}

export interface DeadLetter {
  id: string;
  ts: number;
  sessionKey?: string;
  /** 出问题的 topic 或组件名 */
  topic: string;
  /** `unknown-ack` / `wal-replay-failed` / `rule-error` / `send-failed` ... */
  reason: string;
  payload: unknown;
  error?: { name: string; message: string; stack?: string };
}

/** WAL 端口：T3 实现；其他模块（app/doctor）只用这些方法。 */
export interface WalPort {
  /** 写 accepted 记录（fsync） */
  accept(event: InboundEvent): Promise<void>;
  markProcessing(id: string): Promise<void>;
  markDone(id: string): Promise<void>;
  markFailed(id: string, error: Error): Promise<void>;
  /** 启动时取未完成（accepted/processing）的记录用于重放 */
  loadPending(): Promise<WalRecord[]>;
}

/** Outbox 端口：T3 实现。 */
export interface OutboxPort {
  /** 入队（queued），落盘 */
  enqueue(entry: {
    echo: string;
    sessionKey: string;
    kind: ChatKind;
    chatId: string;
    segments: MessageSegment[];
    replyToMessageId?: string;
    causedByEventId?: string;
  }): Promise<OutboxEntry>;
  markSending(echo: string): Promise<void>;
  markSent(echo: string): Promise<void>;
  markAcked(echo: string, ack: OutboundAck): Promise<void>;
  markFailed(echo: string, error: string): Promise<void>;
  /** 启动时取未完成（queued/sending/sent）的条目 */
  loadUnfinished(): Promise<OutboxEntry[]>;
}

/** 去重端口：T3 实现（LRU 300s/4096，首见起算，重投不续命）。 */
export interface DedupePort {
  /** 首次见到返回 true；窗口内重复返回 false */
  firstSeen(key: string, now: number): boolean;
  /** 仅测试/诊断用 */
  size(): number;
}
