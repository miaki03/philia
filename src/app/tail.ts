/**
 * `philia tail`（T5）：回放结构化日志（JSONL）。
 *
 * 用法：
 *   node dist/src/app/tail.js                          # 最近的日志文件，最近 200 条
 *   node dist/src/app/tail.js --file data/logs/x.jsonl
 *   node dist/src/app/tail.js --session group:100 --level warn --grep 超时 --limit 50
 *
 * v1 只回放，不 follow（真机联调时再上 follow）。
 */

import { existsSync, readdirSync } from 'node:fs';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from './args.js';

interface LogRecord {
  ts?: string;
  level?: string;
  msg?: string;
  [key: string]: unknown;
}

const LEVEL_ORDER: Record<string, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function latestLogFile(dir: string): string | undefined {
  if (!existsSync(dir)) return undefined;
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.jsonl'))
    .sort();
  const last = files.at(-1);
  return last === undefined ? undefined : join(dir, last);
}

function formatRecord(record: LogRecord): string {
  const time = typeof record.ts === 'string' ? record.ts.slice(11, 19) : '--:--:--';
  const level = (record.level ?? 'info').toUpperCase().padEnd(5);
  const message = typeof record.msg === 'string' ? record.msg : '';
  const extras: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (key === 'ts' || key === 'level' || key === 'msg') continue;
    extras.push(`${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`);
  }
  return `${time} ${level} ${message}${extras.length > 0 ? '  ' + extras.join(' ') : ''}`;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args.flags['help'] === true) {
    console.log('用法: tail [--file <path>] [--session <key>] [--level <debug|info|warn|error>] [--grep <text>] [--limit <n>]');
    return 0;
  }

  const dataDir = args.values['data-dir'] ?? 'data';
  const file = args.values['file'] ?? latestLogFile(join(dataDir, 'logs'));
  if (file === undefined) {
    console.error(`没有找到日志文件（${join(dataDir, 'logs')}/*.jsonl）。先启动一次 philia 或用 --file 指定。`);
    return 1;
  }

  const session = args.values['session'];
  const minLevel = LEVEL_ORDER[args.values['level'] ?? 'debug'] ?? 0;
  const grep = args.values['grep'];
  const limit = Number(args.values['limit'] ?? 200);

  const matched: LogRecord[] = [];
  const reader = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const line of reader) {
    if (line.trim() === '') continue;
    let record: LogRecord;
    try {
      record = JSON.parse(line) as LogRecord;
    } catch {
      continue;
    }
    const level = record.level ?? 'info';
    if ((LEVEL_ORDER[level] ?? 0) < minLevel) continue;
    if (session !== undefined && String(record['sessionKey'] ?? '') !== session) continue;
    if (grep !== undefined && !line.includes(grep)) continue;
    matched.push(record);
    if (matched.length > limit) matched.shift();
  }

  for (const record of matched) console.log(formatRecord(record));
  console.error(`\n[tail] 文件 ${file}，匹配 ${matched.length} 条（最多显示 ${limit} 条）`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
