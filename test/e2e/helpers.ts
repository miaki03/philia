/**
 * test/e2e 共用脚手架（T6）：用**真实装配**跑故障剧本。
 *
 * 一条 e2e 用例 = 一个隔离的运行环境：
 *   临时目录（仓库 .tmp/e2e-*，gitignore）+ 自己写的临时 config.yaml
 *   + test/mock/mock-onebot.ts 起真协议端（随机端口）
 *   + createOneBot11Channel 真 WS 客户端
 *   + startApp({ configPath, overrides: { channel, llm } }) 真链路（不 stub 任何上层模块）
 *
 * 约定：
 * - 全离线、零网络：LLM 用 MockLlm，协议端用 MockOneBot，只走 127.0.0.1 随机端口。
 * - 用轮询等待（waitFor / mock.waitFor*），不用长固定 sleep；超时给足 8–10s。
 * - 用例结束必须 `await harness.cleanup()`：先 app.stop()/mock.stop() 再删临时目录。
 * - 临时目录放仓库 `.tmp/` 而不是 os.tmpdir()：`FsMemory` 把 `memory.dir` 按
 *   **进程 cwd** 解析（`src/memory/memory-fs.ts` 的 baseDir ?? process.cwd()），
 *   而 os.tmpdir() 在 C:、仓库在 E:，跨盘绝对路径经 path.join 会拼坏。
 *   因此 config 里 dataDir / memory.dir 写「相对 cwd 的 .tmp/...」，
 *   等价于生产 `app.dataDir=data / memory.dir=data` 的布局（见 config.mock.yaml），
 *   且绝不写仓库 `data/`。这是 T6 简报里的一个文档/实现不一致发现。
 *
 * 调试：设置环境变量 E2E_KEEP=1 时保留临时目录不删（用例失败时方便翻文件）。
 */

import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  DeadLetter,
  InboundEvent,
  MessageSegment,
  OutboxEntry,
  RespondResult,
  TriggerDecision,
  WalRecord,
} from '../../src/contracts/index.js';
import { sessionKeyOf, ulid } from '../../src/contracts/index.js';
import type { PhiliaConfig } from '../../src/config/index.js';
import { loadConfig } from '../../src/config/index.js';
import { createOneBot11Channel, type OneBot11Channel } from '../../src/channel/onebot11/index.js';
import { createLogger } from '../../src/log/logger.js';
import { startApp, type AppHandle } from '../../src/app/main.js';
import { MockOneBot, type MockActionRecord, type MockOneBotOptions } from '../mock/mock-onebot.js';
import { MockLlm, type ScriptedTurn } from '../mock/mock-llm.js';

/** 仓库根（dist/test/e2e → dist/test → dist → 仓库根）。 */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const REPO_RULES_DIR = join(REPO_ROOT, 'rules');

// ---------------------------------------------------------------- 基础工具

export function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolvePromise) => {
    const timer = setTimeout(resolvePromise, ms);
    timer.unref?.();
  });
}

/** 轮询等待条件成立；超时抛错（带 label）。 */
export async function waitFor<T>(
  check: () => T | undefined | null | false,
  timeoutMs = 8000,
  label = 'waitFor',
): Promise<T> {
  const startedAt = Date.now();
  for (;;) {
    const value = check();
    if (value !== undefined && value !== null && value !== false) return value;
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`${label} 超时（${timeoutMs}ms）`);
    }
    await sleep(10);
  }
}

/** 轮询等待异步条件成立；超时抛错（带 label）。 */
export async function waitForAsync<T>(
  check: () => Promise<T | undefined | null | false>,
  timeoutMs = 8000,
  label = 'waitForAsync',
): Promise<T> {
  const startedAt = Date.now();
  for (;;) {
    const value = await check();
    if (value !== undefined && value !== null && value !== false) return value;
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`${label} 超时（${timeoutMs}ms）`);
    }
    await sleep(10);
  }
}

/** Windows 路径 → 正斜杠（写进配置，跨平台解析都认）。 */
function posixPath(path: string): string {
  return path.replace(/\\/g, '/');
}

type JsonObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 深合并：对象递归合并，数组/标量整体替换（生成 config 用）。 */
export function deepMerge(base: JsonObject, override: JsonObject): JsonObject {
  const merged: JsonObject = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const current = merged[key];
    merged[key] = isPlainObject(current) && isPlainObject(value) ? deepMerge(current, value) : value;
  }
  return merged;
}

// ---------------------------------------------------------------- 配置

export interface HarnessConfigOptions {
  /** 协议端等回执超时（F2 用短值） */
  echoTimeoutMs?: number;
  /** 重连后静默期（F1） */
  quietPeriodMs?: number;
  reconnectMinDelayMs?: number;
  maxSteps?: number;
  maxSegments?: number;
  maxCharsPerSegment?: number;
  dedupeWindowMs?: number;
}

/** 生成 e2e 默认配置（严格对齐 src/config/schema.ts 的 strict 字段）。 */
export function buildConfig(
  paths: { dataDirRel: string; memoryDirRel: string; rulesDir: string },
  options: HarnessConfigOptions = {},
): JsonObject {
  const context = { windowMessages: 20, windowChars: 4000, allowOlderLookup: false };
  const profile = (
    gate: JsonObject,
    probability: JsonObject,
    extra: JsonObject = {},
  ): JsonObject => ({
    gate,
    rules: [],
    context,
    reply: { probability, mergeWindowMs: 0, maxRepliesPerHour: 100 },
    delay: { minMs: 0, maxMs: 0 },
    ...extra,
  });
  return {
    app: { name: 'philia-e2e', dataDir: paths.dataDirRel, logLevel: 'debug', logContent: true },
    channel: {
      type: 'onebot11',
      // 占位地址：e2e 用 overrides.channel 注入指向 mock 真端口的实例
      url: 'ws://127.0.0.1:3901',
      accessToken: '',
      echoTimeoutMs: options.echoTimeoutMs ?? 2000,
      reconnect: {
        minDelayMs: options.reconnectMinDelayMs ?? 50,
        maxDelayMs: 150,
        jitter: 0,
        quietPeriodMs: options.quietPeriodMs ?? 0,
      },
    },
    trigger: {
      rulesDir: paths.rulesDir,
      hotReload: false,
      bufferSize: 50,
      dedupe: { windowMs: options.dedupeWindowMs ?? 300_000, maxEntries: 1024 },
      defaultPrivateProfile: 'private',
      profiles: {
        private: profile({ private: true }, { normal: 1 }),
        group: profile({ mention: true, replyMe: true }, { normal: 1, mention: 1, chimeIn: 1 }),
      },
      groups: { '10001': 'group' },
    },
    agent: { maxSteps: options.maxSteps ?? 4, timeoutMs: 10_000, enabledTools: [] },
    llm: {
      provider: 'openai-compatible',
      baseUrl: 'https://example.invalid/v1',
      apiKey: '',
      model: 'mock-model',
      temperature: 1.1,
      maxTokens: 512,
      timeoutMs: 3000,
    },
    egress: {
      maxSegments: options.maxSegments ?? 4,
      maxCharsPerSegment: options.maxCharsPerSegment ?? 180,
      segmentDelayMs: { min: 0, max: 0 },
      rate: {
        perUserPerMin: 1000,
        perGroupPerMin: 1000,
        globalPerMin: 1000,
        globalPerDay: 5000,
      },
      replyToFirstSegment: true,
    },
    memory: {
      plan: 'persona-window',
      dir: paths.memoryDirRel,
      personaFile: 'persona.md',
      retainDays: 90,
      userNotesLimit: 50,
    },
    policy: { whitelist: [], owners: [], localEnabled: false, requireOwnerForHighRisk: true },
  };
}

// ---------------------------------------------------------------- 运行环境

export interface HarnessPaths {
  root: string;
  /** 绝对路径（断言读文件用） */
  dataDir: string;
  memoryDir: string;
  rulesDir: string;
  configPath: string;
}

export interface HarnessOptions {
  /** 临时目录/用例标识 */
  label?: string;
  /** MockLlm 脚本（二选一，默认 llmTurns） */
  llm?: MockLlm;
  llmTurns?: ScriptedTurn[];
  /** mock 协议端参数（selfId/accessToken/heartbeat 等） */
  mock?: MockOneBotOptions;
  /** 覆盖默认配置（深合并，见 buildConfig） */
  config?: JsonObject;
  /** 自定义规则目录里的 .mjs 文件（F6 用）：文件名 → 源码 */
  rulesFiles?: Record<string, string>;
  /** startApp 之前预置数据（F3/F10 用：WAL/outbox/坏目录） */
  prepare?: (paths: HarnessPaths) => Promise<void>;
}

export interface LogLine {
  ts?: string;
  level?: string;
  msg?: string;
  [key: string]: unknown;
}

export interface Harness {
  root: string;
  configPath: string;
  dataDir: string;
  memoryDir: string;
  rulesDir: string;
  config: PhiliaConfig;
  mock: MockOneBot;
  llm: MockLlm;
  channel: OneBot11Channel;
  app: AppHandle;
  /** app + channel 的日志行（JSON 字符串） */
  logs: string[];
  logRecords(): LogLine[];
  logMessages(): string[];
  /** 关 app/mock（幂等） */
  stop(): Promise<void>;
  /** stop + 删临时目录（幂等） */
  cleanup(): Promise<void>;
}

/**
 * 起一个完整 e2e 环境（mock 协议端 + 真 WS 通道 + 真 startApp 装配）。
 * 调用方必须 finally { await harness.cleanup() }。
 */
export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const label = (options.label ?? 'case').replace(/[^A-Za-z0-9_-]/g, '-');
  const tmpBase = join(REPO_ROOT, '.tmp');
  await mkdir(tmpBase, { recursive: true });
  const root = await mkdtemp(join(tmpBase, `e2e-${label}-`));

  const relRoot = relative(process.cwd(), root);
  if (isAbsolute(relRoot)) {
    // 跨盘时 path.relative 会退回绝对路径；config 里的相对路径就拼不回来了。
    await rm(root, { recursive: true, force: true });
    throw new Error(
      `e2e 需从仓库根目录（或同盘目录）运行：临时目录 ${root} 与 cwd ${process.cwd()} 不在同一盘。`,
    );
  }
  const dataDir = join(root, 'data');
  const memoryDir = dataDir; // 与生产 config.mock.yaml 一致：memory.dir == app.dataDir
  const rulesDir = options.rulesFiles !== undefined ? join(root, 'rules') : REPO_RULES_DIR;
  const configPath = join(root, 'config.yaml');

  const baseConfig = buildConfig({
    dataDirRel: posixPath(join(relRoot, 'data')),
    memoryDirRel: posixPath(join(relRoot, 'data')),
    rulesDir: posixPath(rulesDir),
  });
  const fullConfig = options.config !== undefined ? deepMerge(baseConfig, options.config) : baseConfig;
  const configText = JSON.stringify(fullConfig, null, 2);

  const mock = new MockOneBot({ selfId: '10000', accessToken: '', ...(options.mock ?? {}) });
  let app: AppHandle | undefined;
  let channel: OneBot11Channel | undefined;
  let stopped = false;

  const cleanupRoot = async (): Promise<void> => {
    if (process.env['E2E_KEEP'] === '1') return;
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  };

  try {
    // 规则文件（F6）：写进临时 rulesDir
    if (options.rulesFiles !== undefined) {
      await mkdir(rulesDir, { recursive: true });
      for (const [name, source] of Object.entries(options.rulesFiles)) {
        await writeFile(join(rulesDir, name), source, 'utf8');
      }
    }
    await writeFile(configPath, configText, 'utf8');
    await mkdir(dataDir, { recursive: true });
    if (options.prepare !== undefined) {
      await options.prepare({ root, dataDir, memoryDir, rulesDir, configPath });
    }

    await mock.start();
    const config = await loadConfig(configPath, { envFile: false });
    const logs: string[] = [];
    const channelLogger = createLogger({
      level: config.app.logLevel,
      logContent: config.app.logContent,
      base: { component: 'channel' },
      sink: (line: string): void => {
        logs.push(line);
      },
    });
    channel = createOneBot11Channel(
      { ...config.channel, url: mock.url() },
      { logger: channelLogger },
    );
    const llm = options.llm ?? new MockLlm(options.llmTurns ?? []);
    app = await startApp({
      configPath,
      envFile: false,
      overrides: { channel, llm },
      logSink: (line: string): void => {
        logs.push(line);
      },
    });

    const handle: Harness = {
      root,
      configPath,
      dataDir,
      memoryDir,
      rulesDir,
      config,
      mock,
      llm,
      channel,
      app,
      logs,
      logRecords(): LogLine[] {
        const records: LogLine[] = [];
        for (const line of logs) {
          try {
            const parsed = JSON.parse(line) as LogLine;
            if (typeof parsed === 'object' && parsed !== null) records.push(parsed);
          } catch {
            /* 忽略非 JSON 行 */
          }
        }
        return records;
      },
      logMessages(): string[] {
        return handle.logRecords().map((record) => (typeof record.msg === 'string' ? record.msg : ''));
      },
      async stop(): Promise<void> {
        if (stopped) return;
        stopped = true;
        await app?.stop().catch(() => undefined);
        await mock.stop().catch(() => undefined);
      },
      async cleanup(): Promise<void> {
        await handle.stop();
        await cleanupRoot();
      },
    };
    return handle;
  } catch (error) {
    await app?.stop().catch(() => undefined);
    await mock.stop().catch(() => undefined);
    await cleanupRoot();
    throw error;
  }
}

/** 起一个环境跑回调，保证收尾（异常路径也关闭 app/mock 并删临时目录）。 */
export async function withHarness(
  options: HarnessOptions,
  run: (harness: Harness) => Promise<void>,
): Promise<void> {
  const harness = await startHarness(options);
  try {
    await run(harness);
  } finally {
    await harness.cleanup();
  }
}

// ---------------------------------------------------------------- 消息注入

/** 群里 @ 机器人一条消息（返回注入的原始事件）。 */
export function injectGroupAt(
  mock: MockOneBot,
  text: string,
  extra: Record<string, unknown> = {},
): ReturnType<MockOneBot['injectMessage']> {
  return mock.injectMessage({
    kind: 'group',
    chatId: '10001',
    senderId: '20001',
    nickname: '测试用户',
    card: '测试用户',
    text,
    atSelf: true,
    ...extra,
  });
}

/** 私聊发一条消息。 */
export function injectPrivate(
  mock: MockOneBot,
  text: string,
  extra: Record<string, unknown> = {},
): ReturnType<MockOneBot['injectMessage']> {
  return mock.injectMessage({
    kind: 'private',
    chatId: '20002',
    senderId: '20002',
    nickname: '好友',
    text,
    ...extra,
  });
}

/** 构造一个可写进 WAL / 重放用的标准化事件（F3 预置数据用）。 */
export function makeInboundEvent(overrides: Partial<InboundEvent> = {}): InboundEvent {
  const kind = overrides.kind ?? 'group';
  const chatId = overrides.chatId ?? '10001';
  const plainText = overrides.plainText ?? '在吗';
  const segments: MessageSegment[] = overrides.segments ?? [{ type: 'text', text: plainText }];
  return {
    id: overrides.id ?? ulid(),
    kind,
    chatId,
    sessionKey: overrides.sessionKey ?? sessionKeyOf(kind, chatId),
    messageId: overrides.messageId ?? '9001',
    selfId: overrides.selfId ?? '10000',
    ts: overrides.ts ?? Date.now(),
    receivedAt: overrides.receivedAt ?? Date.now(),
    sender: overrides.sender ?? { id: '20001', nickname: '测试用户', card: '测试用户', role: 'member' },
    segments,
    plainText,
    atMe: overrides.atMe ?? true,
    ...(overrides.selfSent !== undefined ? { selfSent: overrides.selfSent } : {}),
    ...(overrides.replyTo !== undefined ? { replyTo: overrides.replyTo } : {}),
    raw: overrides.raw ?? {},
  };
}

// ---------------------------------------------------------------- 断言读取工具

/** 读一个 JSONL 文件（不存在返回空数组；坏行跳过）。 */
export async function readJsonlFile<T>(filePath: string): Promise<T[]> {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const out: T[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      /* 坏行跳过 */
    }
  }
  return out;
}

async function listFiles(dir: string): Promise<string[]> {
  try {
    const names = await readdir(dir);
    return names.map((name) => join(dir, name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** 目录下所有 jsonl 文件的全部记录（死信/日志断言用）。 */
export async function readAllJsonl<T>(dir: string): Promise<T[]> {
  const out: T[] = [];
  for (const file of await listFiles(dir)) {
    if (!file.endsWith('.jsonl')) continue;
    out.push(...(await readJsonlFile<T>(file)));
  }
  return out;
}

/** WAL 记录（按追加顺序，含所有状态迁移）。 */
export async function walRecordsOf(dataDir: string, sessionKey: string): Promise<WalRecord[]> {
  const safe = sessionKey.replace(/[^0-9A-Za-z._-]/g, '_');
  return readJsonlFile<WalRecord>(join(dataDir, 'wal', 'sessions', `${safe}.jsonl`));
}

/** WAL 里某事件的最新状态。 */
export function latestWalStatus(records: readonly WalRecord[], eventId: string): WalRecord | undefined {
  const matched = records.filter((record) => record.id === eventId);
  return matched.length > 0 ? matched[matched.length - 1] : undefined;
}

/** outbox 折叠（每 echo 取最后一条）后的全部条目。 */
export async function outboxEntriesOf(dataDir: string): Promise<OutboxEntry[]> {
  const records = await readJsonlFile<OutboxEntry>(join(dataDir, 'state', 'outbox.jsonl'));
  const folded = new Map<string, OutboxEntry>();
  for (const record of records) folded.set(record.echo, record);
  return [...folded.values()];
}

/** 死信记录（data/dead/<date>.jsonl）。 */
export async function deadLettersOf(dataDir: string): Promise<DeadLetter[]> {
  return readAllJsonl<DeadLetter>(join(dataDir, 'dead'));
}

/** 会话流（data/sessions/<key>.jsonl）。 */
export async function transcriptOf(
  dataDir: string,
  sessionKey: string,
): Promise<Array<Record<string, unknown>>> {
  const safe = sessionKey.replace(/[^A-Za-z0-9._-]/g, '_');
  return readJsonlFile(join(dataDir, 'sessions', `${safe}.jsonl`));
}

/** 日志 JSONL 文件（data/logs/philia-<date>.jsonl）。 */
export async function logFilesOf(dataDir: string): Promise<string[]> {
  return (await listFiles(join(dataDir, 'logs'))).filter((file) => file.endsWith('.jsonl'));
}

// ---------------------------------------------------------------- mock action 断言工具

/** 等到某个 action 至少出现 count 次。 */
export function waitForActionCount(
  mock: MockOneBot,
  action: string,
  count = 1,
  timeoutMs = 8000,
): Promise<MockActionRecord[]> {
  return waitFor(
    () => {
      const list = mock.actionsOf(action);
      return list.length >= count ? list : undefined;
    },
    timeoutMs,
    `等待 action ${action} × ${count}（当前 ${mock.actionsOf(action).length}）`,
  );
}

/** 等到满足条件的 action 出现。 */
export function waitForAction(
  mock: MockOneBot,
  predicate: (record: MockActionRecord) => boolean,
  timeoutMs = 8000,
  label = '等待 action',
): Promise<MockActionRecord> {
  return waitFor(
    () => mock.actions().find((record) => predicate(record)),
    timeoutMs,
    label,
  );
}

/** action 的 params.message（OneBot 数组段）。 */
export function messageSegmentsOf(record: MockActionRecord): Array<Record<string, unknown>> {
  const message = record.params['message'];
  if (!Array.isArray(message)) return [];
  return message.filter(
    (item): item is Record<string, unknown> => typeof item === 'object' && item !== null,
  );
}

/** 从 OneBot 数组段里拼出纯文本。 */
export function textOfSegments(segments: readonly Record<string, unknown>[]): string {
  return segments
    .map((segment) =>
      segment['type'] === 'text'
        ? String((segment['data'] as Record<string, unknown> | undefined)?.['text'] ?? '')
        : '',
    )
    .join('');
}

/** 某条 send_* action 的回复纯文本。 */
export function replyTextOf(record: MockActionRecord): string {
  return textOfSegments(messageSegmentsOf(record)).trim();
}

/** 某条 send_* action 的 reply 段引用的 message_id 列表。 */
export function replyIdsOf(record: MockActionRecord): string[] {
  return messageSegmentsOf(record)
    .filter((segment) => segment['type'] === 'reply')
    .map((segment) => String((segment['data'] as Record<string, unknown> | undefined)?.['id'] ?? ''));
}

// ---------------------------------------------------------------- 事件总线断言工具

/** 订阅 trigger.decision，返回已捕获决策数组与取消订阅函数。 */
export function captureDecisions(app: AppHandle): {
  decisions: TriggerDecision[];
  unsubscribe: () => void;
} {
  const decisions: TriggerDecision[] = [];
  const unsubscribe = app.bus.subscribe('trigger.decision', (envelope) => {
    decisions.push(envelope.payload);
  });
  return { decisions, unsubscribe };
}

/** 订阅 respond.result，返回已捕获结果数组与取消订阅函数。 */
export function captureResults(app: AppHandle): {
  results: RespondResult[];
  unsubscribe: () => void;
} {
  const results: RespondResult[] = [];
  const unsubscribe = app.bus.subscribe('respond.result', (envelope) => {
    results.push(envelope.payload);
  });
  return { results, unsubscribe };
}

/** 等到决策数量达到 count。 */
export function waitForDecisions(
  captured: { decisions: TriggerDecision[] },
  count = 1,
  timeoutMs = 8000,
): Promise<TriggerDecision[]> {
  return waitFor(
    () => (captured.decisions.length >= count ? captured.decisions : undefined),
    timeoutMs,
    `等待 trigger.decision × ${count}`,
  );
}

/** 等到应答结果数量达到 count。 */
export function waitForResults(
  captured: { results: RespondResult[] },
  count = 1,
  timeoutMs = 8000,
): Promise<RespondResult[]> {
  return waitFor(
    () => (captured.results.length >= count ? captured.results : undefined),
    timeoutMs,
    `等待 respond.result × ${count}`,
  );
}

/** 日志里包含某段文本的行数（排查用）。 */
export function countLogMessages(logs: readonly string[], needle: string): number {
  let count = 0;
  for (const line of logs) {
    if (line.includes(needle)) count += 1;
  }
  return count;
}
