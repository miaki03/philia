/**
 * OneBot 11 原始事件 → 标准化 InboundEvent（`contracts/channel.ts`）。
 *
 * 只处理消息类事件（`post_type=message` / `message_sent`）；其它事件由客户端
 * 自己打 debug 日志后丢弃。本文件保持纯函数：时间/id 全部从上下文注入，方便测试。
 */

import type { ChatKind, InboundEvent, InboundSender, MessageSegment, ReplyRef } from '../../contracts/index.js';
import { sessionKeyOf, ulid } from '../../contracts/index.js';
import type { OneBot11MessageField, OneBot11RawEvent, OneBot11RawSegment } from './types.js';
import { arrayToSegments, extractPlainText, findSegment, parseCqString } from './cq.js';

export interface TranslateContext {
  /** 协议端登录的机器人 QQ（缺失时从事件 self_id 兜底） */
  selfId?: string;
  /** 本进程接收时间 epoch ms（缺省 Date.now()） */
  now?: number;
  /** 最近消息 id → 发送者 QQ（补 replyTo.senderId） */
  replySenders?: ReadonlyMap<string, string>;
  /** 机器人自己发出过的消息 id（用于"回复我"和 atMe 判定） */
  selfMessageIds?: ReadonlySet<string>;
  /** 事件 id 生成器（测试可注入确定值） */
  makeId?: () => string;
}

/** 支持的群/私聊消息事件判定。 */
export function isMessagePostType(postType: string | undefined): boolean {
  return postType === 'message' || postType === 'message_sent';
}

/** 消息类型是否 v1 支持（群聊/私聊；频道/临时会话等暂不处理）。 */
export function isSupportedMessageType(messageType: string | undefined): boolean {
  return messageType === 'group' || messageType === 'private';
}

function asString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  return String(value);
}

/** 解析 message 字段：数组格式优先，否则按 CQ 码字符串；两者都没有则回退 raw_message。 */
export function parseMessageField(raw: OneBot11RawEvent): MessageSegment[] {
  const message: OneBot11MessageField | undefined = raw.message;
  if (Array.isArray(message)) return arrayToSegments(message as OneBot11RawSegment[]);
  if (typeof message === 'string') return parseCqString(message);
  if (typeof raw.raw_message === 'string') return parseCqString(raw.raw_message);
  return [];
}

function toSender(raw: OneBot11RawEvent, kind: ChatKind): InboundSender {
  const senderRaw = raw.sender ?? {};
  const id = asString(senderRaw.user_id) ?? asString(raw.user_id) ?? '0';
  const sender: InboundSender = {
    id,
    // 私聊事件通常没有群角色；群聊按协议端给的 role，缺省 member
    role: kind === 'group' ? normalizeRole(senderRaw.role) : 'member',
  };
  if (senderRaw.nickname !== undefined) sender.nickname = senderRaw.nickname;
  if (senderRaw.card !== undefined) sender.card = senderRaw.card;
  return sender;
}

function normalizeRole(role: string | undefined): InboundSender['role'] {
  return role === 'owner' || role === 'admin' ? role : 'member';
}

function chatIdOf(raw: OneBot11RawEvent, kind: ChatKind): string {
  const id = kind === 'group' ? asString(raw.group_id) : asString(raw.user_id);
  return id ?? '0';
}

function tsOf(raw: OneBot11RawEvent, now: number): number {
  // OneBot 11 的 time 是秒（10 位）；个别实现给毫秒，按数量级容错
  const time = raw.time;
  if (typeof time !== 'number' || !Number.isFinite(time) || time <= 0) return now;
  return time >= 1e12 ? Math.floor(time) : Math.floor(time * 1000);
}

/** 从 reply 段提取 replyTo；发送者能查到就补，查不到不猜。 */
function replyToOf(
  segments: MessageSegment[],
  ctx: TranslateContext,
): ReplyRef | undefined {
  const reply = findSegment(segments, 'reply');
  if (reply === undefined || reply.messageId === '') return undefined;
  const senderId = ctx.replySenders?.get(reply.messageId);
  const ref: ReplyRef = { messageId: reply.messageId };
  if (senderId !== undefined) ref.senderId = senderId;
  return ref;
}

function isAtMe(segments: MessageSegment[], selfId: string): boolean {
  if (selfId === '') return false;
  for (const segment of segments) {
    if (segment.type === 'at' && segment.qq === selfId) return true;
  }
  return false;
}

/**
 * 原始事件 → 标准化入站事件。
 * 非消息事件、或 message_type 不受支持时返回 undefined（调用方只记 debug）。
 *
 * 注意：这里不做"自身回声过滤"（那是 trigger 的职责），只如实标注 `selfSent`。
 */
export function toInboundEvent(raw: OneBot11RawEvent, ctx: TranslateContext = {}): InboundEvent | undefined {
  const postType = raw.post_type;
  if (!isMessagePostType(postType)) return undefined;
  if (!isSupportedMessageType(raw.message_type)) return undefined;

  const kind: ChatKind = raw.message_type === 'group' ? 'group' : 'private';
  const now = ctx.now ?? Date.now();
  const receivedAt = now;
  const chatId = chatIdOf(raw, kind);
  const selfId = ctx.selfId ?? asString(raw.self_id) ?? '';
  const messageIdRaw = asString(raw.message_id);
  const messageId = messageIdRaw ?? ulid(now);
  const segments = parseMessageField(raw);

  const replyTo = replyToOf(segments, ctx);
  let atMe = isAtMe(segments, selfId);
  // 回复的是机器人自己发的消息 → 视为"回复我"（群里很常见，@ 段可能没有）
  if (!atMe && replyTo !== undefined && selfId !== '') {
    const selfMessageIds = ctx.selfMessageIds;
    if (replyTo.senderId === selfId || selfMessageIds?.has(replyTo.messageId) === true) atMe = true;
  }

  const event: InboundEvent = {
    id: ctx.makeId !== undefined ? ctx.makeId() : ulid(now),
    kind,
    chatId,
    sessionKey: sessionKeyOf(kind, chatId),
    messageId,
    selfId,
    ts: tsOf(raw, now),
    receivedAt,
    sender: toSender(raw, kind),
    segments,
    plainText: extractPlainText(segments),
    atMe,
    raw,
  };
  if (replyTo !== undefined) event.replyTo = replyTo;
  if (postType === 'message_sent') event.selfSent = true;
  return event;
}
