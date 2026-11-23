/**
 * OneBot 11 消息段双向转换（数组格式 ↔ CQ 码字符串 ↔ 标准化 MessageSegment）。
 *
 * OneBot 11 的 `message` 字段两种形态都要支持：
 *   - 数组格式：`[{type:'text', data:{text:'早'}}]`（推荐，无转义坑）
 *   - CQ 码字符串：`[CQ:at,qq=123] 早`
 *
 * 约定：
 * - `text` 以外的段在 CQ 码里参数按 CQ 规范转义（`& [ ] ,`）。
 * - 不认识的段降级为 `other`，保留 `originalType` + `data`，上层不炸也不丢信息。
 * - 本文件是纯函数，无副作用，测试可直接断言。
 */

import type { MessageSegment } from '../../contracts/index.js';
import type { OneBot11RawSegment } from './types.js';

/** CQ 码参数/文本转义（顺序敏感：先把 & 换掉）。 */
const CQ_ESCAPE_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/&/g, '&amp;'],
  [/\[/g, '&#91;'],
  [/\]/g, '&#93;'],
  [/,/g, '&#44;'],
];

export function escapeCq(value: string): string {
  let out = value;
  for (const [pattern, replacement] of CQ_ESCAPE_RULES) out = out.replace(pattern, replacement);
  return out;
}

export function unescapeCq(value: string): string {
  return value
    .replace(/&#91;/g, '[')
    .replace(/&#93;/g, ']')
    .replace(/&#44;/g, ',')
    .replace(/&amp;/g, '&');
}

/** CQ 码参数值里不能出现裸 `]`/`,`，统一转成字符串。 */
function cqValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function strOrUndefined(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  return String(value);
}

/** 标准化段 → OneBot 11 数组格式段（发送前用）。 */
export function segmentToRaw(segment: MessageSegment): OneBot11RawSegment {
  switch (segment.type) {
    case 'text':
      return { type: 'text', data: { text: segment.text } };
    case 'at':
      return { type: 'at', data: { qq: segment.qq } };
    case 'face':
      return { type: 'face', data: { id: segment.id } };
    case 'image': {
      const data: Record<string, unknown> = { file: segment.file };
      if (segment.url !== undefined) data['url'] = segment.url;
      if (segment.subType !== undefined) data['sub_type'] = segment.subType;
      return { type: 'image', data };
    }
    case 'reply':
      return { type: 'reply', data: { id: segment.messageId } };
    case 'record': {
      const data: Record<string, unknown> = { file: segment.file };
      if (segment.url !== undefined) data['url'] = segment.url;
      return { type: 'record', data };
    }
    case 'video': {
      const data: Record<string, unknown> = { file: segment.file };
      if (segment.url !== undefined) data['url'] = segment.url;
      return { type: 'video', data };
    }
    case 'file': {
      const data: Record<string, unknown> = { file: segment.file };
      if (segment.name !== undefined) data['name'] = segment.name;
      return { type: 'file', data };
    }
    case 'json':
      return { type: 'json', data: { data: segment.data } };
    case 'xml':
      return { type: 'xml', data: { data: segment.data } };
    case 'forward':
      return { type: 'forward', data: { id: segment.id } };
    case 'other':
      return { type: segment.originalType, data: { ...segment.data } };
  }
}

/** OneBot 11 数组格式段 → 标准化段（未知类型降级 other）。 */
export function segmentFromRaw(raw: OneBot11RawSegment): MessageSegment {
  const type = typeof raw.type === 'string' ? raw.type : '';
  const data: Record<string, unknown> = raw.data ?? {};
  switch (type) {
    case 'text':
      return { type: 'text', text: strOrUndefined(data['text']) ?? '' };
    case 'at':
      return { type: 'at', qq: strOrUndefined(data['qq']) ?? '' };
    case 'face':
      return { type: 'face', id: strOrUndefined(data['id']) ?? '' };
    case 'image': {
      const segment: Extract<MessageSegment, { type: 'image' }> = {
        type: 'image',
        file: strOrUndefined(data['file']) ?? '',
      };
      const url = strOrUndefined(data['url']);
      if (url !== undefined) segment.url = url;
      // 数组格式给 number，CQ 字符串格式给字符串 "1"；两种都归一成 number
      const rawSubType = data['sub_type'];
      const subType =
        typeof rawSubType === 'number'
          ? rawSubType
          : typeof rawSubType === 'string' && rawSubType !== '' && Number.isFinite(Number(rawSubType))
            ? Number(rawSubType)
            : undefined;
      if (subType !== undefined) segment.subType = subType;
      return segment;
    }
    case 'reply':
      return { type: 'reply', messageId: strOrUndefined(data['id']) ?? '' };
    case 'record': {
      const segment: Extract<MessageSegment, { type: 'record' }> = {
        type: 'record',
        file: strOrUndefined(data['file']) ?? '',
      };
      const url = strOrUndefined(data['url']);
      if (url !== undefined) segment.url = url;
      return segment;
    }
    case 'video': {
      const segment: Extract<MessageSegment, { type: 'video' }> = {
        type: 'video',
        file: strOrUndefined(data['file']) ?? '',
      };
      const url = strOrUndefined(data['url']);
      if (url !== undefined) segment.url = url;
      return segment;
    }
    case 'file': {
      const segment: Extract<MessageSegment, { type: 'file' }> = {
        type: 'file',
        file: strOrUndefined(data['file']) ?? '',
      };
      const name = strOrUndefined(data['name']);
      if (name !== undefined) segment.name = name;
      return segment;
    }
    case 'json':
    case 'xml': {
      // data.data 可能是字符串，也可能是对象（部分实现给对象）；统一成字符串
      const payload = data['data'];
      const text = typeof payload === 'string' ? payload : cqValue(payload);
      return type === 'json' ? { type: 'json', data: text } : { type: 'xml', data: text };
    }
    case 'forward':
      return { type: 'forward', id: strOrUndefined(data['id']) ?? '' };
    default:
      return {
        type: 'other',
        originalType: type === '' ? 'unknown' : type,
        data: { ...data },
      };
  }
}

export function arrayToSegments(raw: OneBot11RawSegment[]): MessageSegment[] {
  return raw.map(segmentFromRaw);
}

export function segmentsToArray(segments: MessageSegment[]): OneBot11RawSegment[] {
  return segments.map(segmentToRaw);
}

/** 标准化段 → CQ 码字符串（text 转义，其它段拼 `[CQ:type,key=value]`）。 */
export function segmentsToCq(segments: MessageSegment[]): string {
  let out = '';
  for (const segment of segments) {
    if (segment.type === 'text') {
      out += escapeCq(segment.text);
      continue;
    }
    const raw = segmentToRaw(segment);
    const entries = Object.entries(raw.data).filter(([, value]) => value !== undefined && value !== null);
    const params = entries.map(([key, value]) => `${key}=${escapeCq(cqValue(value))}`).join(',');
    out += params === '' ? `[CQ:${raw.type}]` : `[CQ:${raw.type},${params}]`;
  }
  return out;
}

/** 数组格式段 → CQ 码字符串（mock / 日志用）。 */
export function arrayToCq(raw: OneBot11RawSegment[]): string {
  return segmentsToCq(arrayToSegments(raw));
}

/** 解析单个 CQ 码参数串（不含首尾 `[CQ:`）；非法项丢弃。 */
function parseCqParams(source: string): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  if (source === '') return data;
  for (const pair of source.split(',')) {
    if (pair === '') continue;
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const key = unescapeCq(pair.slice(0, eq));
    const value = unescapeCq(pair.slice(eq + 1));
    if (key !== '') data[key] = value;
  }
  return data;
}

const CQ_CODE_RE = /\[CQ:([A-Za-z0-9_.-]+)((?:,[^[\]]*)?)\]/g;

/**
 * CQ 码字符串 → 标准化段。纯文本原样保留为 text 段；
 * `[CQ:...]` 两侧的文本各自成段（不做合并，保留原始顺序）。
 */
export function parseCqString(input: string): MessageSegment[] {
  const segments: MessageSegment[] = [];
  if (input === '') return segments;
  const regex = new RegExp(CQ_CODE_RE.source, 'g');
  let cursor = 0;
  let match: RegExpExecArray | null = regex.exec(input);
  while (match !== null) {
    if (match.index > cursor) {
      const text = unescapeCq(input.slice(cursor, match.index));
      if (text !== '') segments.push({ type: 'text', text });
    }
    const type = match[1] ?? '';
    const paramsSource = (match[2] ?? '').replace(/^,/, '');
    segments.push(segmentFromRaw({ type, data: parseCqParams(paramsSource) }));
    cursor = regex.lastIndex;
    match = regex.exec(input);
  }
  if (cursor < input.length) {
    const text = unescapeCq(input.slice(cursor));
    if (text !== '') segments.push({ type: 'text', text });
  }
  return segments;
}

/** 占位符：非文本段在 plainText 里保留可读位置，不丢"这里有个东西"的信息。 */
function segmentPlaceholder(segment: MessageSegment): string {
  switch (segment.type) {
    case 'text':
      return segment.text;
    case 'at':
      return segment.qq === 'all' ? '@全体成员' : `@${segment.qq}`;
    case 'face':
      return '[表情]';
    case 'image':
      return '[图片]';
    case 'record':
      return '[语音]';
    case 'video':
      return '[视频]';
    case 'file':
      return segment.name === undefined ? '[文件]' : `[文件:${segment.name}]`;
    case 'json':
    case 'xml':
      return '[卡片]';
    case 'forward':
      return '[合并转发]';
    case 'reply':
      return '';
    case 'other':
      return `[${segment.originalType}]`;
  }
}

/** 由标准化段提取纯文本（规则/日志/LLM 主用）。 */
export function extractPlainText(segments: MessageSegment[]): string {
  let out = '';
  for (const segment of segments) out += segmentPlaceholder(segment);
  return out;
}

/** 找第一个指定类型的段（atMe / replyTo 判定用）。 */
export function findSegment<T extends MessageSegment['type']>(
  segments: MessageSegment[],
  type: T,
): Extract<MessageSegment, { type: T }> | undefined {
  for (const segment of segments) {
    if (segment.type === type) return segment as Extract<MessageSegment, { type: T }>;
  }
  return undefined;
}
