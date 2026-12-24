/**
 * 配置加载（T1）：YAML → 环境变量展开 → zod 校验 → StellaConfig。
 *
 * 相对路径（rulesDir / dataDir）以进程 cwd 为基准；生产从仓库根启动。
 * 校验失败抛 ConfigError，附"哪一行哪个字段错"，不做兜底默认（写错就该早失败）。
 */

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { ZodError } from 'zod';
import { expandEnvDeep, loadDotEnv } from './env.js';
import { StellaConfigSchema, type StellaConfig } from './schema.js';

export class ConfigError extends Error {
  readonly details: string[];

  constructor(message: string, details: string[] = []) {
    super(details.length > 0 ? `${message}\n  - ${details.join('\n  - ')}` : message);
    this.name = 'ConfigError';
    this.details = details;
  }
}

export function formatZodError(error: ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join('.') : '<root>';
    return `${path}: ${issue.message}`;
  });
}

export interface LoadConfigOptions {
  /** .env 路径；传 false 表示不加载（测试用） */
  envFile?: string | false;
}

export async function loadConfig(filePath: string, options: LoadConfigOptions = {}): Promise<StellaConfig> {
  const absolute = resolve(filePath);
  if (options.envFile !== false) {
    await loadDotEnv(options.envFile ?? resolve('.env'));
  }

  let text: string;
  try {
    text = await readFile(absolute, 'utf8');
  } catch (error) {
    throw new ConfigError(`读不到配置文件: ${absolute}`, [error instanceof Error ? error.message : String(error)]);
  }

  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    throw new ConfigError(`YAML 解析失败: ${absolute}`, [error instanceof Error ? error.message : String(error)]);
  }

  let expanded: unknown;
  try {
    expanded = expandEnvDeep(raw);
  } catch (error) {
    throw new ConfigError(`环境变量展开失败: ${absolute}`, [error instanceof Error ? error.message : String(error)]);
  }

  const parsed = StellaConfigSchema.safeParse(expanded);
  if (!parsed.success) {
    throw new ConfigError(`配置校验失败: ${absolute}`, formatZodError(parsed.error));
  }
  return parsed.data;
}

/**
 * 不阻塞启动的配置告警（doctor 打印、启动日志打印）：
 * 合法但很可能不是你想要的配置，这里只提示，不抛错。
 */
export function configWarnings(config: StellaConfig): string[] {
  const warnings: string[] = [];
  const profiles = Object.keys(config.trigger.profiles);

  if (config.channel.accessToken === '') {
    warnings.push('channel.accessToken 为空：协议端若开了鉴权会连不上；本机调试可接受。');
  }
  if (config.llm.apiKey === '') {
    warnings.push('llm.apiKey 为空：真实调用会 401；mock 联调可忽略。');
  }
  if (profiles.length === 0) {
    warnings.push('trigger.profiles 为空：任何会话都不会触发回复（群默认不处理，私聊也缺 profile）。');
  }
  if (!profiles.includes(config.trigger.defaultPrivateProfile)) {
    warnings.push(`trigger.defaultPrivateProfile='${config.trigger.defaultPrivateProfile}' 不在 profiles 中：私聊不会被处理。`);
  }
  for (const [groupId, profileName] of Object.entries(config.trigger.groups)) {
    if (!profiles.includes(profileName)) {
      warnings.push(`trigger.groups['${groupId}'] 指向不存在的 profile '${profileName}'：该群按"不处理"对待。`);
    }
  }
  if (config.memory.plan === 'three-layer') {
    warnings.push('memory.plan=three-layer：v1 只实现甲（persona+窗口），乙档为增量；当前按甲运行。');
  }
  if (config.policy.owners.length === 0) {
    warnings.push('policy.owners 为空：高危动作无人可放行（v1 本来也不注册 local.*）。');
  }
  const tz = config.trigger.profiles[config.trigger.defaultPrivateProfile]?.silence?.timezone;
  if (tz !== undefined && tz !== 'Asia/Shanghai') {
    warnings.push(`silence.timezone='${tz}'：v1 的免打扰按本地时区计算，非 Asia/Shanghai 需要额外处理。`);
  }
  return warnings;
}
