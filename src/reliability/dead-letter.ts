/**
 * 死信（DeadLetter）落盘与告警（T3）。见 design-v1 §4.3 第 6 条。
 *
 * 落盘位置：`<dataDir>/dead/<YYYY-MM-DD>.jsonl`（按本地日期分文件，方便人看）。
 * 同时 `logger.error` 一条醒目日志；v1 不发 QQ 告警（单账号自告警不可靠）。
 */

import { join } from 'node:path';
import type { DeadLetter, Logger } from '../contracts/index.js';
import { ulid } from '../contracts/index.js';
import { JsonlAppender } from './jsonl.js';

function pad2(value: number): string {
  return value.toString().padStart(2, '0');
}

/** 本地日期 YYYY-MM-DD（死信文件名）。 */
export function localDateString(ts: number): string {
  const date = new Date(ts);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export interface DeadLetterInit {
  /** 出问题的 topic 或组件名 */
  topic: string;
  /** `unknown-ack` / `wal-replay-failed` / `rule-error` / `send-failed` ... */
  reason: string;
  payload: unknown;
  sessionKey?: string;
  error?: { name: string; message: string; stack?: string };
}

/** 统一的死信构造函数（id 用 ULID，时间取传入 now）。 */
export function makeDeadLetter(init: DeadLetterInit, now: number = Date.now()): DeadLetter {
  return {
    id: ulid(now),
    ts: now,
    topic: init.topic,
    reason: init.reason,
    payload: init.payload,
    ...(init.sessionKey !== undefined ? { sessionKey: init.sessionKey } : {}),
    ...(init.error !== undefined ? { error: init.error } : {}),
  };
}

export function errorInfo(error: unknown): { name: string; message: string; stack?: string } {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      ...(error.stack !== undefined ? { stack: error.stack } : {}),
    };
  }
  return { name: 'Error', message: String(error) };
}

/** 死信消费者：T5 装配时把同一个实例交给 bus/trigger/egress/outbox。 */
export interface DeadLetterWriter {
  write(letter: DeadLetter): Promise<void>;
}

export interface FileDeadLettersOptions {
  dataDir: string;
  logger: Logger;
  now?: () => number;
}

export class FileDeadLetters implements DeadLetterWriter {
  private readonly dir: string;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly appenders = new Map<string, JsonlAppender>();

  constructor(options: FileDeadLettersOptions) {
    this.dir = join(options.dataDir, 'dead');
    this.logger = options.logger.child({ component: 'dead-letter' });
    this.now = options.now ?? Date.now;
  }

  async write(letter: DeadLetter): Promise<void> {
    const ts = letter.ts > 0 ? letter.ts : this.now();
    const date = localDateString(ts);
    const filePath = join(this.dir, `${date}.jsonl`);
    let appender = this.appenders.get(date);
    if (appender === undefined) {
      appender = new JsonlAppender(filePath);
      this.appenders.set(date, appender);
    }
    await appender.append(letter);
    this.logger.error('死信落盘', {
      deadId: letter.id,
      topic: letter.topic,
      reason: letter.reason,
      ...(letter.sessionKey !== undefined ? { sessionKey: letter.sessionKey } : {}),
      file: filePath,
      error: letter.error,
    });
  }
}

/** 测试/诊断用：只记在内存里。 */
export class MemoryDeadLetters implements DeadLetterWriter {
  readonly letters: DeadLetter[] = [];

  async write(letter: DeadLetter): Promise<void> {
    this.letters.push(letter);
  }
}
