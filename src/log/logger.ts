/**
 * 结构化 JSONL 日志实现（T1，Lead 维护）。
 *
 * 输出一行一个 JSON：`{ts, level, msg, ...base, ...fields}`。
 * 默认写 stdout；传 filePath 同时落文件（`philia tail` 回放用）。
 * 日志失败绝不影响主流程（sink 抛错被吞掉并转 stderr 一次）。
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Logger, LogFields, LogLevel } from '../contracts/logger.js';

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** I8：这些字段被视作"正文"，logContent=false 时脱敏 */
const CONTENT_KEYS = new Set(['content', 'text', 'plainText']);

export interface LoggerOptions {
  level?: LogLevel;
  /** 固定附加字段（component / sessionKey 等） */
  base?: LogFields;
  /** 自定义输出（测试捕获）；缺省写 stdout */
  sink?: (line: string) => void;
  /** 同时落 JSONL 文件（目录自动创建） */
  filePath?: string;
  /** false = 正文脱敏；缺省 true */
  logContent?: boolean;
}

function serializeError(value: unknown): unknown {
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  return value;
}

export function createFileSink(filePath: string): (line: string) => void {
  mkdirSync(dirname(filePath), { recursive: true });
  return (line: string): void => {
    appendFileSync(filePath, line + '\n', 'utf8');
  };
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const level = options.level ?? 'info';
  const logContent = options.logContent ?? true;
  const sinks: Array<(line: string) => void> = [];
  if (options.sink !== undefined) sinks.push(options.sink);
  if (options.filePath !== undefined) sinks.push(createFileSink(options.filePath));
  if (sinks.length === 0) {
    sinks.push((line: string): void => {
      process.stdout.write(line + '\n');
    });
  }

  function emit(lvl: LogLevel, baseFields: LogFields, message: string, fields?: LogFields): void {
    if (LEVEL_ORDER[lvl] < LEVEL_ORDER[level]) return;
    const record: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level: lvl,
      msg: message,
      ...baseFields,
      ...fields,
    };
    for (const [key, value] of Object.entries(record)) {
      if (value instanceof Error) record[key] = serializeError(value);
      else if (!logContent && CONTENT_KEYS.has(key)) record[key] = '[redacted]';
    }
    let line: string;
    try {
      line = JSON.stringify(record);
    } catch {
      line = JSON.stringify({ ts: record['ts'], level: lvl, msg: message, logSerializeError: true });
    }
    for (const sink of sinks) {
      try {
        sink(line);
      } catch (error) {
        process.stderr.write(`[logger] sink 写入失败: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
  }

  function make(baseFields: LogFields): Logger {
    return {
      debug: (message, fields) => emit('debug', baseFields, message, fields),
      info: (message, fields) => emit('info', baseFields, message, fields),
      warn: (message, fields) => emit('warn', baseFields, message, fields),
      error: (message, fields) => emit('error', baseFields, message, fields),
      child: (fields) => make({ ...baseFields, ...fields }),
    };
  }

  return make(options.base ?? {});
}

/** 测试/静默模式用：什么都不写。 */
export function nullLogger(): Logger {
  const noop = (): void => {};
  const logger: Logger = {
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    child: () => logger,
  };
  return logger;
}
