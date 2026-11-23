/**
 * 结构化日志端口（契约，T1 冻结）。
 *
 * v1 只要求"一行一个 JSON"，正文默认记录、可在配置里关（I8）。
 * 实现见 `src/log/logger.ts`（Lead 维护）；其他模块只依赖本端口，方便测试注入。
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** 派生带固定字段的子 logger（如 component / sessionKey / traceId） */
  child(fields: LogFields): Logger;
}
