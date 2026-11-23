/**
 * 规则插件加载与热重载（T3）。见 design-v1 §5.2、D-008。
 *
 * - `rulesDir` 下所有 `.mjs`：默认导出 `TriggerRule[]`；
 * - 按 `profile.rules` 里的 rule.id 过滤启用（内置规则另算，永远启用）；
 * - `fs.watch` + 去抖约 1s 热重载；`reload()` 也可直接调用（测试/doctor 用）；
 * - 动态 import 带 `?v=<ticket>` 破 ESM 缓存，保证改文件后拿到新实现；
 * - 单个文件加载失败：记 error 日志 + 死信，**保留该文件上一版规则**；单条规则非法则跳过该条。
 */

import { watch, type FSWatcher } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Logger, RuleKind, TriggerRule } from '../contracts/index.js';
import { errorInfo, makeDeadLetter, type DeadLetterWriter } from '../reliability/dead-letter.js';

const RULE_KINDS: ReadonlySet<RuleKind> = new Set<RuleKind>(['block', 'score', 'override']);

export interface RuleRegistryOptions {
  /** 相对路径按进程 cwd 解析（配置里写 `rules`） */
  rulesDir: string;
  logger: Logger;
  deadLetters?: DeadLetterWriter;
  now?: () => number;
}

export interface LoadedRule {
  rule: TriggerRule;
  /** 来源文件路径；内置规则不经过 Registry */
  file: string;
}

function isValidRule(value: unknown): value is TriggerRule {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<TriggerRule>;
  return (
    typeof candidate.id === 'string' &&
    candidate.id.length > 0 &&
    typeof candidate.priority === 'number' &&
    Number.isFinite(candidate.priority) &&
    typeof candidate.kind === 'string' &&
    RULE_KINDS.has(candidate.kind as RuleKind) &&
    typeof candidate.evaluate === 'function'
  );
}

export class RuleRegistry {
  private readonly rulesDir: string;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly deadLetters: DeadLetterWriter | undefined;
  private plugins = new Map<string, LoadedRule>();
  private importTicket = 0;
  private reloadChain: Promise<void> = Promise.resolve();
  private watcher: FSWatcher | undefined;
  private debounceTimer: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(options: RuleRegistryOptions) {
    this.rulesDir = resolve(options.rulesDir);
    this.logger = options.logger.child({ component: 'rules' });
    this.now = options.now ?? Date.now;
    this.deadLetters = options.deadLetters;
  }

  /** 已加载的插件规则（id → rule）。 */
  all(): LoadedRule[] {
    return [...this.plugins.values()];
  }

  pluginIds(): string[] {
    return [...this.plugins.keys()];
  }

  /**
   * 按 profile.rules 过滤出要执行的插件规则。
   * 未在 profile 里列出的规则不执行；profile.rules 里列了但没加载到的规则 → 记 warn（配置错）。
   */
  rulesFor(profileRuleIds: readonly string[]): TriggerRule[] {
    const picked: TriggerRule[] = [];
    for (const id of profileRuleIds) {
      const loaded = this.plugins.get(id);
      if (loaded === undefined) {
        this.logger.warn('profile.rules 指定的规则未加载到，已跳过', { ruleId: id, rulesDir: this.rulesDir });
        continue;
      }
      picked.push(loaded.rule);
    }
    return picked;
  }

  /** 串行化的重载（并发调用会排队，不会互相覆盖）。 */
  async reload(): Promise<void> {
    const run = this.reloadChain.then(() => this.doReload());
    this.reloadChain = run.then(
      () => undefined,
      () => undefined,
    );
    await run;
  }

  /**
   * 开热重载：目录内任何变化 → 去抖 debounceMs（约 1s，D-008）后重载。
   * 目录不存在/watch 不可用时只告警，不影响主链路。
   */
  startWatching(debounceMs = 1000, onReload?: () => void): void {
    if (this.watcher !== undefined) return;
    try {
      this.watcher = watch(this.rulesDir, { persistent: false });
    } catch (error) {
      this.logger.warn('规则目录无法 watch，热重载关闭（改规则需重启/reload）', {
        rulesDir: this.rulesDir,
        error: errorInfo(error),
      });
      return;
    }
    const schedule = (): void => this.scheduleReload(debounceMs, onReload);
    this.watcher.on('change', schedule);
    this.watcher.on('rename', schedule);
    this.watcher.on('error', (error: unknown) => {
      this.logger.warn('规则目录 watch 出错', { rulesDir: this.rulesDir, error: errorInfo(error) });
    });
    this.logger.info('规则热重载已开启', { rulesDir: this.rulesDir, debounceMs });
  }

  close(): void {
    this.closed = true;
    if (this.debounceTimer !== undefined) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
    if (this.watcher !== undefined) {
      this.watcher.close();
      this.watcher = undefined;
    }
  }

  private scheduleReload(debounceMs: number, onReload?: () => void): void {
    if (this.closed) return;
    if (this.debounceTimer !== undefined) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      void this.reload()
        .then(() => onReload?.())
        .catch((error: unknown) => this.logger.error('规则热重载失败', { error: errorInfo(error) }));
    }, debounceMs);
    this.debounceTimer.unref?.();
  }

  private async doReload(): Promise<void> {
    const previous = this.plugins;
    let names: string[];
    try {
      names = (await readdir(this.rulesDir)).filter((name) => name.endsWith('.mjs')).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.plugins = new Map();
        this.logger.warn('规则目录不存在，按无插件规则运行', { rulesDir: this.rulesDir });
        return;
      }
      throw error;
    }

    const next = new Map<string, LoadedRule>();
    const failedFiles = new Set<string>();
    let loadedRules = 0;
    for (const name of names) {
      const file = join(this.rulesDir, name);
      try {
        const url = `${pathToFileURL(file).href}?v=${this.now()}-${(this.importTicket += 1)}`;
        const mod = (await import(url)) as { default?: unknown };
        const exported = mod.default;
        if (!Array.isArray(exported)) {
          throw new Error(`规则文件默认导出必须是 TriggerRule[]，实际是 ${typeof exported}`);
        }
        for (const item of exported as unknown[]) {
          if (!isValidRule(item)) {
            this.logger.error('规则定义非法，已跳过', { file, rule: item });
            continue;
          }
          if (next.has(item.id)) {
            this.logger.warn('规则 id 重复，后加载的覆盖先加载的', { ruleId: item.id, file });
          }
          next.set(item.id, { rule: item, file });
          loadedRules += 1;
        }
      } catch (error) {
        failedFiles.add(file);
        this.logger.error('规则文件加载失败，保留上一版', { file, error: errorInfo(error) });
        await this.writeDeadLetter(file, error);
      }
    }

    // 加载失败的文件：保留上一版规则，避免"改坏一个文件导致线上规则全丢"
    for (const loaded of previous.values()) {
      if (failedFiles.has(loaded.file) && !next.has(loaded.rule.id)) {
        next.set(loaded.rule.id, loaded);
      }
    }
    this.plugins = next;
    this.logger.info('规则加载完成', {
      rulesDir: this.rulesDir,
      files: names.length,
      failedFiles: failedFiles.size,
      rules: loadedRules,
    });
  }

  private async writeDeadLetter(file: string, error: unknown): Promise<void> {
    if (this.deadLetters === undefined) return;
    try {
      await this.deadLetters.write(
        makeDeadLetter({ topic: 'rules', reason: 'rule-load', payload: { file }, error: errorInfo(error) }, this.now()),
      );
    } catch (writeError) {
      this.logger.error('死信落盘失败', { error: errorInfo(writeError) });
    }
  }
}
