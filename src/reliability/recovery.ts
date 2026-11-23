/**
 * 崩溃恢复计划（T3）。见 design-v1 §10 F3：重启重放 WAL，已回复的消息不重复回。
 *
 * 只做分类，不发消息、不改盘（副作用交给 T5 装配按计划执行）：
 * - `replay`：WAL 未完成且 outbox 没有任何相关条目 → 说明从没走到发送，安全重放；
 * - `coveredByOutbox`：outbox 有 queued/sending/sent → outbox 侧会处理（queued 重发 /
 *   sending-sent 放弃），**不重放事件**，否则会产生第二条回复；
 * - `alreadyReplied`：outbox 已 acked → 回复早就发出去了，补记 WAL done 即可，绝不重放；
 * - `abandonedEvents`：outbox 只有 failed → 明确失败，重放会再触发一次发送，按死信处理；
 * - `resend` / `abandonedOutbox`：见 FileOutbox.recover。
 */

import type { BusPort, OutboxEntry, WalPort, WalRecord } from '../contracts/index.js';
import type { FileOutbox } from './outbox.js';
import type { FileWal } from './wal.js';

export interface RecoveryPlan {
  replay: WalRecord[];
  coveredByOutbox: WalRecord[];
  alreadyReplied: WalRecord[];
  abandonedEvents: WalRecord[];
  resend: OutboxEntry[];
  abandonedOutbox: OutboxEntry[];
}

export async function planRecovery(wal: WalPort, outbox: FileOutbox): Promise<RecoveryPlan> {
  const pending = await wal.loadPending();
  const unfinished = await outbox.loadUnfinished();
  const resend: OutboxEntry[] = [];
  const abandonedOutbox: OutboxEntry[] = [];
  for (const entry of unfinished) {
    if (entry.status === 'queued') resend.push(entry);
    else abandonedOutbox.push(entry);
  }

  const plan: RecoveryPlan = {
    replay: [],
    coveredByOutbox: [],
    alreadyReplied: [],
    abandonedEvents: [],
    resend,
    abandonedOutbox,
  };

  for (const record of pending) {
    const related = await outbox.entriesForEvent(record.id);
    if (related.length === 0) {
      plan.replay.push(record);
      continue;
    }
    const statuses = new Set(related.map((entry) => entry.status));
    if (statuses.has('acked')) {
      plan.alreadyReplied.push(record);
    } else if (statuses.has('queued') || statuses.has('sending') || statuses.has('sent')) {
      plan.coveredByOutbox.push(record);
    } else {
      // 只剩 failed：回复明确没发成功，但重放会再跑一遍管线/再发一次；交给死信人工看。
      plan.abandonedEvents.push(record);
    }
  }
  return plan;
}

export interface RepublishOptions {
  /** 若提供，重放前把 WAL 记录的 attempt +1（可追、可断言） */
  wal?: FileWal;
}

/**
 * 把待重放事件重新发布到总线 `inbound.event`。
 * - 信封 attempt = WAL 记录的 attempt + 1；
 * - traceId 沿用事件 id（一条消息全链路可追）；
 * - 发布后 drain 等处理完，调用方再按结果标 WAL done/failed。
 *
 * 注意：调用方必须只传 `planRecovery(...).replay`，不要传 covered/alreadyReplied。
 */
export async function republishPending(
  bus: BusPort,
  records: readonly WalRecord[],
  options: RepublishOptions = {},
): Promise<number> {
  for (const record of records) {
    const attempt = options.wal !== undefined ? await options.wal.bumpAttempt(record.id) : record.attempt + 1;
    bus.publish(
      'inbound.event',
      { traceId: record.event.id, sessionKey: record.sessionKey, attempt },
      record.event,
    );
  }
  await bus.drain();
  return records.length;
}
