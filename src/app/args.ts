/**
 * 极简命令行参数解析（T5）。不引 commander：
 * 只需要 `--key value` / `--key=value` / `--flag` 三种形态。
 */

export interface ParsedArgs {
  /** 带值的参数：--config config.yaml → { config: 'config.yaml' } */
  values: Record<string, string>;
  /** 布尔开关：--verbose → flags.verbose = true */
  flags: Record<string, boolean>;
  /** 位置参数（清理过的） */
  positionals: string[];
}

export function parseArgs(argv: string[]): ParsedArgs {
  const values: Record<string, string> = {};
  const flags: Record<string, boolean> = {};
  const positionals: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const body = arg.slice(2);
    const eq = body.indexOf('=');
    if (eq >= 0) {
      values[body.slice(0, eq)] = body.slice(eq + 1);
      continue;
    }
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith('--')) {
      values[body] = next;
      index += 1;
    } else {
      flags[body] = true;
    }
  }
  return { values, flags, positionals };
}

/** 取字符串参数，带默认值。 */
export function argValue(args: ParsedArgs, key: string, fallback?: string): string | undefined {
  return args.values[key] ?? fallback;
}
