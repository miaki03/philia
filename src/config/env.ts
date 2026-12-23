/**
 * 环境变量工具（T1）：
 * - `.env` 极简解析（KEY=VALUE，不覆盖已有 process.env）
 * - `${ENV}` / `${ENV:-default}` 展开（递归作用于 YAML 解析后的字符串）
 *
 * 不用 dotenv 依赖：v1 只需要最基本的形态，少一个包少一处供应链。
 */

import { readFile } from 'node:fs/promises';

/** 解析 .env 文本（不支持多行/引号转义之外的语法；够用）。 */
export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (key !== '') out[key] = value;
  }
  return out;
}

/** 读 .env 并写入 process.env（已存在的变量不覆盖）。文件不存在时静默跳过。 */
export async function loadDotEnv(filePath: string): Promise<void> {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch {
    return;
  }
  for (const [key, value] of Object.entries(parseDotEnv(text))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

const ENV_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/** 展开单个字符串；未定义且无默认值 → 抛错（配置写错要早失败）。 */
export function expandEnvString(input: string, env: NodeJS.ProcessEnv = process.env): string {
  return input.replace(ENV_RE, (_match, name: string, fallback: string | undefined) => {
    const value = env[name];
    if (value !== undefined) return value;
    if (fallback !== undefined) return fallback;
    throw new Error(`配置引用了未定义的环境变量: ${name}（可写成 \${${name}:-默认值}）`);
  });
}

/** 递归展开对象/数组里的所有字符串。非字符串原样返回。 */
export function expandEnvDeep<T>(value: T, env: NodeJS.ProcessEnv = process.env): T {
  if (typeof value === 'string') return expandEnvString(value, env) as unknown as T;
  if (Array.isArray(value)) return value.map((item) => expandEnvDeep(item, env)) as unknown as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = expandEnvDeep(item, env);
    }
    return out as unknown as T;
  }
  return value;
}
