/**
 * JSONL 追加 + fsync 小工具（T3 可靠投递共用）。
 *
 * 为什么不用 writeFile 攒批：WAL / outbox / 死信都要求"写一行就落盘"，
 * 缓冲会让崩溃窗口变大。QQ 消息频率低，每条 `open → write → fsync → close`
 * 的开销可接受（design-v1 §4.3 第 1 条）。
 *
 * 同一文件用 Promise 链串行化 append，避免并发写交错出半行。
 */

import { mkdir, open, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Logger } from '../contracts/index.js';

/** 追加一行并 fsync（目录不存在会创建）。失败时 reject，调用方决定如何兜底。 */
export async function appendLineFsync(filePath: string, line: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const handle = await open(filePath, 'a');
  try {
    await handle.write(`${line}\n`, null, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** 单文件追加器：内部串行化，保证行不交错；`append` 的失败不会污染后续写入链。 */
export class JsonlAppender {
  private readonly filePath: string;
  private chain: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  append(value: unknown): Promise<void> {
    let line: string;
    try {
      line = JSON.stringify(value);
    } catch (error) {
      return Promise.reject(
        new Error(`JSON 序列化失败（${this.filePath}）: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
    const run = this.chain.then(() => appendLineFsync(this.filePath, line));
    // 链只关心"前一条写完"，失败与否由调用方从 run 上看到。
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** 等待已提交的写入全部落盘。 */
  async flush(): Promise<void> {
    await this.chain;
  }
}

export interface ReadJsonLinesOptions {
  logger?: Logger;
  /** 日志里的文件标签（默认用路径） */
  label?: string;
}

/**
 * 读 JSONL，逐行解析。
 * - 文件不存在 → 空数组（首次启动的正常情况）。
 * - 最后一行半截（崩溃残留）→ warn 后忽略。
 * - 中间行损坏 → warn 后忽略，不炸整个文件。
 */
export async function readJsonLines<T>(filePath: string, options: ReadJsonLinesOptions = {}): Promise<T[]> {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const lines = text.split('\n');
  // 文件正常以换行结尾，split 后末尾有个空串
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  const label = options.label ?? filePath;
  const out: T[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? '';
    if (raw.trim() === '') continue;
    try {
      out.push(JSON.parse(raw) as T);
    } catch (error) {
      const isLast = index === lines.length - 1;
      options.logger?.warn(
        isLast ? 'JSONL 最后一行不完整，已忽略（进程崩溃残留）' : 'JSONL 行损坏，已忽略',
        {
          file: label,
          lineNumber: index + 1,
          error: error instanceof Error ? error : new Error(String(error)),
        },
      );
    }
  }
  return out;
}
