/**
 * `pnpm doctor`（T5）：离线自检。不改状态、不调 LLM、默认不连协议端。
 *
 * 打印：配置摘要（token 脱敏）、profiles/groups、规则文件、数据目录事实、配置告警。
 * 加 `--probe` 才真正连一次协议端，打印 status/capabilities 后断开。
 */

import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { configWarnings, loadConfig } from '../config/index.js';
import { createLogger } from '../log/logger.js';
import { createOneBot11Channel } from '../channel/onebot11/index.js';
import { parseArgs } from './args.js';

function maskSecret(value: string): string {
  if (value === '') return '（空）';
  return `已配置（${value.length} 字符）`;
}

async function listDirFiles(dir: string): Promise<string[]> {
  try {
    const files = await readdir(dir);
    return files.sort();
  } catch {
    return [];
  }
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args.flags['help'] === true) {
    console.log('用法: node dist/src/app/doctor.js [--config <path>] [--probe]');
    return 0;
  }
  const configPath = args.values['config'] ?? 'config.yaml';
  if (!existsSync(configPath)) {
    console.error(`找不到配置文件 ${configPath}。先复制 config.example.yaml 为 config.yaml。`);
    return 1;
  }

  const config = await loadConfig(configPath);
  const lines: string[] = [];
  const add = (text = ''): void => {
    lines.push(text);
  };

  add('=== Philia 自检 ===');
  add(`配置文件: ${configPath}`);
  add(`app: name=${config.app.name} dataDir=${config.app.dataDir} logLevel=${config.app.logLevel} logContent=${config.app.logContent}`);
  add(
    `channel: ${config.channel.type} url=${config.channel.url} token=${maskSecret(config.channel.accessToken)} echoTimeoutMs=${config.channel.echoTimeoutMs}`,
  );
  add(
    `        重连 ${config.channel.reconnect.minDelayMs}→${config.channel.reconnect.maxDelayMs}ms jitter=${config.channel.reconnect.jitter} 重连静默=${config.channel.reconnect.quietPeriodMs}ms`,
  );

  add();
  add('--- 触发 ---');
  add(`rulesDir: ${config.trigger.rulesDir} hotReload=${config.trigger.hotReload} buffer=${config.trigger.bufferSize}`);
  const ruleFiles = await listDirFiles(config.trigger.rulesDir);
  add(`规则文件: ${ruleFiles.length === 0 ? '（空）' : ruleFiles.join(', ')}`);
  for (const [name, profile] of Object.entries(config.trigger.profiles)) {
    add(
      `profile ${name}: gate=${JSON.stringify(profile.gate)} rules=[${profile.rules.join(',')}] context=${profile.context.windowMessages}条/${profile.context.windowChars}字 silence=${profile.silence === undefined ? '无' : `${profile.silence.start}-${profile.silence.end}`}`,
    );
  }
  const groups = Object.entries(config.trigger.groups);
  add(
    groups.length === 0
      ? '群绑定: （无；按 D-006 所有群默认不处理，只缓冲）'
      : `群绑定: ${groups.map(([id, profile]) => `${id}→${profile}`).join(', ')}`,
  );
  add(`私聊默认 profile: ${config.trigger.defaultPrivateProfile}`);

  add();
  add('--- 智能层 ---');
  add(`agent: maxSteps=${config.agent.maxSteps} timeoutMs=${config.agent.timeoutMs} enabledTools=${config.agent.enabledTools.length === 0 ? '全部' : config.agent.enabledTools.join(',')}`);
  add(
    `llm: ${config.llm.provider} baseUrl=${config.llm.baseUrl} model=${config.llm.model} apiKey=${maskSecret(config.llm.apiKey)} temperature=${config.llm.temperature}`,
  );
  add(`memory: plan=${config.memory.plan} dir=${config.memory.dir} personaFile=${config.memory.personaFile}`);
  const personaPath = join(config.memory.dir, 'identity', config.memory.personaFile);
  add(`persona 文件: ${existsSync(personaPath) ? `存在（${personaPath}）` : `不存在（用默认人格；${personaPath}）`}`);
  add(
    `policy: whitelist=${config.policy.whitelist.length}人 owners=${config.policy.owners.length}人 localEnabled=${config.policy.localEnabled} requireOwnerForHighRisk=${config.policy.requireOwnerForHighRisk}`,
  );

  add();
  add('--- 出站 ---');
  add(
    `egress: maxSegments=${config.egress.maxSegments} maxCharsPerSegment=${config.egress.maxCharsPerSegment} 段间延迟=${config.egress.segmentDelayMs.min}–${config.egress.segmentDelayMs.max}ms`,
  );
  add(`频率闸: ${JSON.stringify(config.egress.rate)}`);

  add();
  add('--- 数据目录 ---');
  const dataDir = config.app.dataDir;
  const sessions = await listDirFiles(join(dataDir, 'sessions'));
  const dead = await listDirFiles(join(dataDir, 'dead'));
  const logs = await listDirFiles(join(dataDir, 'logs'));
  const users = await listDirFiles(join(dataDir, 'users'));
  add(`dataDir: ${dataDir}${existsSync(dataDir) ? '' : '（尚未创建，首次运行会自动建）'}`);
  add(`sessions/*.jsonl: ${sessions.length} 个；users/*.json: ${users.length} 个；dead/*.jsonl: ${dead.length} 个；logs/*.jsonl: ${logs.length} 个`);

  add();
  add('--- 配置告警 ---');
  const warnings = configWarnings(config);
  if (warnings.length === 0) add('（无）');
  else for (const warning of warnings) add(`! ${warning}`);

  // 可选：真实连一次协议端
  if (args.flags['probe'] === true) {
    add();
    add('--- 协议端探测（--probe） ---');
    const logger = createLogger({ level: 'warn' });
    const firstGroup = Object.keys(config.trigger.groups)[0];
    const channel = createOneBot11Channel(config.channel, {
      logger,
      ...(firstGroup !== undefined ? { probeGroupId: firstGroup } : {}),
      connectTimeoutMs: 4000,
    });
    try {
      await channel.connect();
      await new Promise((resolve) => setTimeout(resolve, 500));
      add(`状态: ${JSON.stringify(channel.status())}`);
      add(`能力: ${JSON.stringify(channel.capabilities())}`);
    } catch (error) {
      add(`连接失败: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await channel.close().catch(() => undefined);
    }
  }

  console.log(lines.join('\n'));
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
