/**
 * Philia 主进程（T5 装配）。
 *
 * 把六个部件接成一条链路，不实现业务：
 *   Channel.onEvent → 总线 inbound.event → WAL → Trigger.decide → 总线 trigger.decision
 *     → (respond) 总线 respond.request → Reasoner(LLM⇄工具) → 总线 respond.result
 *     → Egress(拆段/频率/延迟/outbox) → Channel.send
 *
 * 装配约定（来自 T3 模块的注释）：
 * - `egress.attach(bus)` 必须先订阅 respond.request/respond.result；respond.request 只用于配对。
 * - 同一 sessionKey 由总线保序：WAL accept → decide → respond.request 不会交错。
 *
 * 恢复（F3）：
 * - outbox.recover()：queued 重发；sending/sent 可能已发出 → failed+死信，绝不重发。
 * - WAL：alreadyReplied/coveredByOutbox → 标 done；abandonedEvents → failed+死信；replay → 重放。
 */

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  ChannelPort,
  InboundEvent,
  LlmPort,
  Logger,
  MemoryPort,
  OutboundMessage,
  PolicyPort,
  RespondRequest,
  RespondResult,
} from '../contracts/index.js';
import { ulid } from '../contracts/index.js';
import { configWarnings, loadConfig, type PhiliaConfig } from '../config/index.js';
import { createLogger } from '../log/logger.js';
import { createBus, type TypedBus } from '../bus/index.js';
import {
  FileDeadLetters,
  FileOutbox,
  FileWal,
  planRecovery,
  republishPending,
} from '../reliability/index.js';
import { PipelineTrigger } from '../trigger/index.js';
import { createEgress, type Egress } from '../egress/index.js';
import { createFsMemory } from '../memory/index.js';
import { createPolicy } from '../policy/index.js';
import {
  createOpenAiCompatibleLlm,
  createReasoner,
  createBuiltinTools,
  ToolRegistry,
  type Reasoner,
} from '../agent/index.js';
import { createOneBot11Channel } from '../channel/onebot11/index.js';
import { parseArgs } from './args.js';

export interface AppOverrides {
  /** dev:mock/e2e 注入 mock 协议端 */
  channel?: ChannelPort;
  /** dev:mock/e2e 注入 mock LLM */
  llm?: LlmPort;
}

export interface StartAppOptions {
  configPath: string;
  overrides?: AppOverrides;
  /** 透传给 loadConfig：.env 路径；传 false 不加载（测试隔离用，默认加载 cwd/.env） */
  envFile?: string | false;
  /** 测试/演示用：**替换** stdout sink（不传时 logs 写 stdout + 文件；传了只写该 sink + 文件） */
  logSink?: (line: string) => void;
}

export interface AppHandle {
  config: PhiliaConfig;
  logger: Logger;
  bus: TypedBus;
  channel: ChannelPort;
  memory: MemoryPort;
  policy: PolicyPort;
  registry: ToolRegistry;
  reasoner: Reasoner;
  trigger: PipelineTrigger;
  egress: Egress;
  wal: FileWal;
  outbox: FileOutbox;
  /** 优雅关闭：停订阅、断开通道、排空总线 */
  stop(): Promise<void>;
}

function logFilePath(config: PhiliaConfig): string {
  const date = new Date().toISOString().slice(0, 10);
  return join(config.app.dataDir, 'logs', `philia-${date}.jsonl`);
}

function firstGroupId(config: PhiliaConfig): string | undefined {
  const ids = Object.keys(config.trigger.groups);
  return ids[0];
}

export async function startApp(options: StartAppOptions): Promise<AppHandle> {
  const config = await loadConfig(
    options.configPath,
    options.envFile !== undefined ? { envFile: options.envFile } : {},
  );
  const logger = createLogger({
    level: config.app.logLevel,
    logContent: config.app.logContent,
    base: { app: config.app.name },
    // 同时写 stdout 和 JSONL 文件（tail 回放用）；logSink 会替换 stdout
    sink:
      options.logSink ??
      ((line: string): void => {
        process.stdout.write(line + '\n');
      }),
    filePath: logFilePath(config),
  });

  logger.info('Philia 启动', {
    config: options.configPath,
    node: process.version,
    dataDir: config.app.dataDir,
    profiles: Object.keys(config.trigger.profiles),
    groups: Object.keys(config.trigger.groups).length,
    memoryPlan: config.memory.plan,
  });
  for (const warning of configWarnings(config)) logger.warn(warning);

  const deadLetters = new FileDeadLetters({ dataDir: config.app.dataDir, logger });

  // ---- 基础设施 ----
  const bus = createBus({ logger, deadLetters });
  // WAL 放 data/wal/sessions（与 memory 的 data/sessions 会话流分开，避免混读）
  const wal = new FileWal({ dataDir: join(config.app.dataDir, 'wal'), logger });
  const outbox = new FileOutbox({ dataDir: config.app.dataDir, logger, deadLetters });

  const channel =
    options.overrides?.channel ??
    createOneBot11Channel(config.channel, {
      logger,
      ...(firstGroupId(config) !== undefined ? { probeGroupId: firstGroupId(config)! } : {}),
    });

  // ---- 智能层 ----
  const memory = createFsMemory({ config: config.memory, logger });
  const policy = createPolicy({ config: config.policy, logger });
  const registry = new ToolRegistry({
    policy,
    logger,
    enabledTools: config.agent.enabledTools,
  }).register(
    ...createBuiltinTools({
      channel,
      memory,
      logger,
      userNotesLimit: config.memory.userNotesLimit,
    }),
  );
  const llm =
    options.overrides?.llm ??
    createOpenAiCompatibleLlm({
      baseUrl: config.llm.baseUrl,
      apiKey: config.llm.apiKey,
      model: config.llm.model,
      temperature: config.llm.temperature,
      maxTokens: config.llm.maxTokens,
      timeoutMs: config.llm.timeoutMs,
      logger,
    });
  const reasoner = createReasoner({
    llm,
    tools: registry,
    memory,
    logger,
    maxSteps: config.agent.maxSteps,
    timeoutMs: config.agent.timeoutMs,
  });

  // ---- 触发与出站 ----
  const trigger = new PipelineTrigger({
    config: config.trigger,
    logger,
    policy: { whitelist: config.policy.whitelist, owners: config.policy.owners },
    deadLetters,
  });
  await trigger.init();
  logger.info('触发规则已加载', {
    rulesDir: config.trigger.rulesDir,
    pluginRules: trigger.pluginRuleIds(),
    hotReload: config.trigger.hotReload,
  });

  const egress = createEgress({
    config: config.egress,
    logger,
    channel,
    outbox,
    policy,
    bus,
    deadLetters,
  });
  const detachEgress = egress.attach(bus);

  // ---- 事件链路 ----
  const unsubscribeInbound = bus.subscribe('inbound.event', async (envelope) => {
    const event: InboundEvent = envelope.payload;
    const trace = { traceId: envelope.traceId, sessionKey: event.sessionKey, attempt: envelope.attempt };
    try {
      await wal.accept(event);
      const decision = await trigger.decide(event);
      bus.publish('trigger.decision', trace, decision);

      if (!decision.respond) {
        logger.info('不回复', {
          sessionKey: event.sessionKey,
          traceId: envelope.traceId,
          reason: decision.reason,
          ruleId: decision.ruleId,
          profile: decision.profileName,
        });
        await wal.markDone(event.id);
        return;
      }

      await wal.markProcessing(event.id);
      bus.publish('respond.request', trace, { event, decision });
    } catch (error) {
      logger.error('入站处理失败', { sessionKey: event.sessionKey, traceId: envelope.traceId, err: error });
      await wal.markFailed(event.id, error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  });

  bus.subscribe('trigger.decision', (envelope) => {
    const decision = envelope.payload;
    logger.debug('触发决策', {
      sessionKey: decision.sessionKey,
      traceId: envelope.traceId,
      respond: decision.respond,
      reason: decision.reason,
      silenced: decision.silenced,
      delayMs: decision.delayMs,
    });
  });

  bus.subscribe('respond.request', async (envelope) => {
    const request: RespondRequest = envelope.payload;
    const trace = { traceId: envelope.traceId, sessionKey: request.event.sessionKey, attempt: envelope.attempt };
    let result: RespondResult;
    try {
      result = await reasoner.respond(request);
    } catch (error) {
      logger.error('Reasoner 异常', {
        sessionKey: request.event.sessionKey,
        traceId: envelope.traceId,
        err: error,
      });
      result = {
        requestEventId: request.event.id,
        sessionKey: request.event.sessionKey,
        text: '',
        action: 'silence',
        reason: 'reasoner-error',
        steps: 0,
      };
    }

    // 回合结束后落会话流（用户 + 助手）；走 memory.write 主题，保持可审计
    const userRecord = {
      id: ulid(),
      sessionKey: request.event.sessionKey,
      ts: request.event.receivedAt,
      role: 'user' as const,
      text: request.event.plainText,
      messageId: request.event.messageId,
      senderId: request.event.sender.id,
    };
    bus.publish('memory.write', trace, { kind: 'transcript', record: userRecord });
    if (result.action === 'reply') {
      bus.publish('memory.write', trace, {
        kind: 'transcript',
        record: {
          id: ulid(),
          sessionKey: request.event.sessionKey,
          ts: Date.now(),
          role: 'assistant' as const,
          text: result.text,
        },
      });
    }
    bus.publish('respond.result', trace, result);
  });

  bus.subscribe('respond.result', async (envelope) => {
    const result = envelope.payload;
    try {
      await wal.markDone(result.requestEventId);
    } catch (error) {
      logger.warn('WAL 标记 done 失败（不影响发送）', { eventId: result.requestEventId, err: error });
    }
    logger.info('应答完成', {
      sessionKey: result.sessionKey,
      traceId: envelope.traceId,
      action: result.action,
      reason: result.reason,
      steps: result.steps,
      usage: result.usage,
    });
  });

  bus.subscribe('memory.write', async (envelope) => {
    const request = envelope.payload;
    try {
      if (request.kind === 'transcript') await memory.appendTranscript(request.record);
      else if (request.kind === 'user') await memory.saveUser(request.user);
      else await memory.saveScene(request.sessionKey, request.scene);
    } catch (error) {
      logger.error('记忆写入失败', { kind: request.kind, sessionKey: envelope.sessionKey, err: error });
    }
  });

  // ---- 事件入口 ----
  const unsubscribeChannel = channel.onEvent((event) => {
    try {
      bus.publish('inbound.event', { traceId: event.id, sessionKey: event.sessionKey }, event);
    } catch (error) {
      logger.error('投递入站事件失败', { sessionKey: event.sessionKey, messageId: event.messageId, err: error });
    }
  });

  // ---- 连接协议端（先连通，恢复流程里的 queued 重发才发得出去） ----
  try {
    await channel.connect();
    logger.info('通道已连接', { status: channel.status(), capabilities: channel.capabilities() });
  } catch (error) {
    logger.error('通道连接失败（会自动重连；先继续跑）', { err: error });
  }

  // ---- 启动恢复（链路已接好、通道已连） ----
  await recoverFromDisk({ config, logger, wal, outbox, channel, bus, deadLetters });

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    logger.info('Philia 正在关闭…');
    detachEgress();
    unsubscribeChannel();
    unsubscribeInbound();
    await channel.close().catch((error: unknown) => logger.warn('关闭通道失败', { err: error }));
    await trigger.close().catch((error: unknown) => logger.warn('关闭触发失败', { err: error }));
    await bus.drain().catch(() => undefined);
    await bus.close().catch(() => undefined);
    logger.info('Philia 已退出');
  };

  return {
    config,
    logger,
    bus,
    channel,
    memory,
    policy,
    registry,
    reasoner,
    trigger,
    egress,
    wal,
    outbox,
    stop,
  };
}

interface RecoveryDeps {
  config: PhiliaConfig;
  logger: Logger;
  wal: FileWal;
  outbox: FileOutbox;
  channel: ChannelPort;
  bus: TypedBus;
  deadLetters: FileDeadLetters;
}

/** 启动恢复：outbox 先收尾，再按 WAL 分类处理（见文件头注释）。 */
async function recoverFromDisk(deps: RecoveryDeps): Promise<void> {
  const { logger, wal, outbox, channel, bus, deadLetters } = deps;

  const recovered = await outbox.recover();
  if (recovered.abandoned.length > 0) {
    logger.warn('启动恢复：有 outbox 条目可能已发出，已按不重发处理', {
      count: recovered.abandoned.length,
    });
  }

  const plan = await planRecovery(wal, outbox);
  for (const record of plan.alreadyReplied) {
    await wal.markDone(record.id);
  }
  for (const record of plan.coveredByOutbox) {
    // outbox 侧会负责发送（resend），事件本身不再重放，避免第二条回复
    await wal.markDone(record.id);
  }
  for (const record of plan.abandonedEvents) {
    await wal.markFailed(record.id, new Error('outbox 明确失败，不再重放'));
    await deadLetters.write({
      id: ulid(),
      ts: Date.now(),
      sessionKey: record.sessionKey,
      topic: 'recovery',
      reason: 'wal-abandoned',
      payload: { eventId: record.id, messageId: record.event.messageId },
    });
  }

  // queued 的 outbox 条目：安全重发
  for (const entry of plan.resend) {
    const message: OutboundMessage = {
      echo: entry.echo,
      sessionKey: entry.sessionKey,
      kind: entry.kind,
      chatId: entry.chatId,
      segments: entry.segments,
      ...(entry.replyToMessageId !== undefined ? { replyToMessageId: entry.replyToMessageId } : {}),
      reason: 'recovery',
      ...(entry.causedByEventId !== undefined ? { causedByEventId: entry.causedByEventId } : {}),
      createdAt: Date.now(),
    };
    await outbox.markSending(entry.echo);
    const ack = await channel.send(message);
    if (ack.status === 'ok') {
      await outbox.markAcked(entry.echo, ack);
      logger.info('启动恢复：重发成功', { echo: entry.echo, sessionKey: entry.sessionKey });
    } else {
      await outbox.markFailed(entry.echo, ack.error ?? `recovery-send-${ack.status}`);
      await deadLetters.write({
        id: ulid(),
        ts: Date.now(),
        sessionKey: entry.sessionKey,
        topic: 'recovery',
        reason: `outbox-resend-${ack.status}`,
        payload: { echo: entry.echo, retcode: ack.retcode },
      });
    }
  }

  if (plan.replay.length > 0) {
    const count = await republishPending(bus, plan.replay, { wal });
    logger.info('启动恢复：WAL 重放完成', { count });
  }
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args.flags['help'] === true) {
    console.log(
      [
        '用法: node dist/src/app/main.js [--config <path>]',
        '',
        '  --config <path>   配置文件（默认 config.yaml；可从 config.example.yaml 复制）',
        '  --help            显示帮助',
      ].join('\n'),
    );
    return 0;
  }
  const configPath = args.values['config'] ?? 'config.yaml';

  let handle: AppHandle;
  try {
    handle = await startApp({ configPath });
  } catch (error) {
    console.error(`启动失败: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  await new Promise<void>((resolve) => {
    const shutdown = (signal: NodeJS.Signals): void => {
      handle.logger.info('收到退出信号', { signal });
      void handle.stop().then(resolve, resolve);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    process.on('unhandledRejection', (reason) => {
      handle.logger.error('未处理的 Promise 拒绝', { err: reason });
    });
    process.on('uncaughtException', (error) => {
      handle.logger.error('未捕获异常', { err: error });
    });
  });
  return 0;
}

const isEntry =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntry) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    },
  );
}
