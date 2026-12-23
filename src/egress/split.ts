/**
 * 出站拆段（T3）。见 design-v1 §5.3：按句边界、≤180 字、≤4 段。
 *
 * 规则：
 * 1. 先按句末标点（。！？!?… 与换行）切成句单元，标点保留在前一段；
 * 2. 单句超过 maxCharsPerSegment → 按**码点**硬切（不切坏 emoji/代理对），debug 日志由调用方打；
 * 3. 相邻句单元贪心打包到 ≤ maxCharsPerSegment 的段；
 * 4. 超过 maxSegments → 只保留前 maxSegments 段，返回 truncated + droppedChars（调用方 log）。
 *
 * 全部按 Unicode 码点计"字"，不按 UTF-16 码元，避免中文/emoji 计数错。
 */

export interface SplitOptions {
  maxCharsPerSegment: number;
  maxSegments: number;
}

export interface SplitResult {
  segments: string[];
  /** 是否因超过 maxSegments 而丢掉内容 */
  truncated: boolean;
  /** 丢掉的字符数（码点） */
  droppedChars: number;
  /** 是否有单句超长被硬切 */
  hardSplit: boolean;
}

const SENTENCE_END = new Set(['。', '！', '？', '!', '?', '…', '；', ';', '\n', '，', ',']);

/**
 * 切句单元：优先在句末标点后断开；逗号/分号只在单元已经较长时才断（避免把短句切碎）。
 * 这里用码点数组实现，保证不破坏代理对。
 */
function splitIntoUnits(text: string): string[] {
  const chars = Array.from(text);
  const units: string[] = [];
  let current: string[] = [];
  for (const char of chars) {
    current.push(char);
    if (SENTENCE_END.has(char)) {
      // 句末强标点，或当前单元已够长（≥12 字）遇到逗号/分号也断
      const isStrong = char !== '，' && char !== ',' && char !== '；' && char !== ';';
      if (isStrong || current.length >= 12) {
        units.push(current.join(''));
        current = [];
      }
    }
  }
  if (current.length > 0) units.push(current.join(''));
  return units.map((unit) => unit.trim()).filter((unit) => unit.length > 0);
}

export function splitTextForSegments(text: string, options: SplitOptions): SplitResult {
  const maxChars = Math.max(1, options.maxCharsPerSegment);
  const maxSegments = Math.max(1, options.maxSegments);
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (normalized === '') {
    return { segments: [], truncated: false, droppedChars: 0, hardSplit: false };
  }

  let hardSplit = false;
  const chunks: string[] = [];
  for (const unit of splitIntoUnits(normalized)) {
    let rest = Array.from(unit);
    if (rest.length <= maxChars) {
      chunks.push(unit);
      continue;
    }
    hardSplit = true;
    while (rest.length > maxChars) {
      chunks.push(rest.slice(0, maxChars).join(''));
      rest = rest.slice(maxChars);
    }
    if (rest.length > 0) chunks.push(rest.join(''));
  }

  // 贪心打包
  const packed: string[] = [];
  let current = '';
  for (const chunk of chunks) {
    if (current === '') {
      current = chunk;
    } else if (Array.from(current).length + Array.from(chunk).length <= maxChars) {
      current += chunk;
    } else {
      packed.push(current);
      current = chunk;
    }
  }
  if (current !== '') packed.push(current);

  if (packed.length <= maxSegments) {
    return { segments: packed, truncated: false, droppedChars: 0, hardSplit };
  }
  const kept = packed.slice(0, maxSegments);
  const dropped = packed.slice(maxSegments);
  const droppedChars = dropped.reduce((sum, segment) => sum + Array.from(segment).length, 0);
  return { segments: kept, truncated: true, droppedChars, hardSplit };
}
