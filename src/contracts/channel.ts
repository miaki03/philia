/**
 * 通道契约（契约，T1 冻结）。见 design-v1 §3、§8。
 *
 * 分层：`src/channel/onebot11/**` 把 OneBot 11 的原始事件/动作翻译成本文件里的类型；
 * 上层（ingress/trigger/agent/egress）只认这里的标准化类型，不认 OneBot 字段名。
 * 这样换协议端（LLBot/NapCat）只改 channel 实现 + 配置。
 */

import type { ChatKind } from './session.js';

/**
 * 标准化消息段。
 * 不认识的类型降级为 `other`，保留 originalType/data——不丢信息，也不让上层炸。
 */
export type MessageSegment =
  | { type: 'text'; text: string }
  | { type: 'at'; qq: string } // qq === 'all' 表示 @全体成员
  | { type: 'face'; id: string }
  | { type: 'image'; file: string; url?: string; subType?: number }
  | { type: 'reply'; messageId: string }
  | { type: 'record'; file: string; url?: string }
  | { type: 'video'; file: string; url?: string }
  | { type: 'file'; file: string; name?: string }
  | { type: 'json'; data: string }
  | { type: 'xml'; data: string }
  | { type: 'forward'; id: string }
  | { type: 'other'; originalType: string; data: Record<string, unknown> };

export interface ReplyRef {
  messageId: string;
  /** 被引用消息的发送者（协议端有就填，没有则不猜） */
  senderId?: string;
}

export interface InboundSender {
  id: string;
  nickname?: string;
  card?: string;
  role: 'owner' | 'admin' | 'member';
}

/**
 * 标准化入站事件。所有上游模块只依赖这个结构。
 */
export interface InboundEvent {
  /** 本进程分配的事件 id（ULID）；WAL/日志/去重/追踪都用它 */
  id: string;
  kind: ChatKind;
  chatId: string;
  /** sessionKeyOf(kind, chatId) 的结果 */
  sessionKey: string;
  /** 协议端的 message_id（字符串化） */
  messageId: string;
  /** 协议端登录的机器人 QQ */
  selfId: string;
  /** 消息发送时间 epoch ms（协议端 time*1000；缺失时退化用 receivedAt） */
  ts: number;
  /** 本进程接收时间 epoch ms（去重/延迟计算用它更稳） */
  receivedAt: number;
  sender: InboundSender;
  segments: MessageSegment[];
  /** 由 segments 提取的纯文本（规则/日志/LLM 主用；图片等留占位符） */
  plainText: string;
  /** 是否 @ 了我（私聊视为 true 由触发层处理，这里只反映真实 @） */
  atMe: boolean;
  /** 是否回复了我的消息 */
  replyTo?: ReplyRef;
  /** OneBot `message_sent` 扩展：这条是机器人自己发出的回声，触发层要过滤 */
  selfSent?: boolean;
  /** 原始事件（审计/回放用，不参与逻辑，可大） */
  raw: unknown;
}

export interface OutboundMessage {
  /** 回执配对键 + 幂等键（ULID）；outbox 用它跟 ack 对上 */
  echo: string;
  sessionKey: string;
  kind: ChatKind;
  chatId: string;
  segments: MessageSegment[];
  /** 引用回复的目标 message_id */
  replyToMessageId?: string;
  /** 生成原因：`trigger:<ruleId>` / `command` / `manual`，日志与审计用 */
  reason: string;
  /** 触发它的入站事件 id，便于链路追溯 */
  causedByEventId?: string;
  createdAt: number;
}

export type AckStatus = 'ok' | 'failed' | 'unknown';

export interface OutboundAck {
  echo: string;
  /** ok=协议端确认；failed=协议端明确失败；unknown=写到 socket 但没等到回执 */
  status: AckStatus;
  retcode?: number;
  messageId?: string;
  error?: string;
  ts: number;
}

export type ChannelState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed';

export interface ChannelStatus {
  state: ChannelState;
  selfId?: string;
  online?: boolean;
  lastConnectedAt?: number;
  lastDisconnectedAt?: number;
  /** 当前重连尝试次数（0 = 未在重连） */
  reconnectAttempt: number;
}

/**
 * 协议端能力探测结果（B8：只影响告警/降级提示，不改变主链路）。
 */
export interface ChannelCapabilities {
  groupHistory: boolean;
  friendHistory: boolean;
  messageSeq: boolean;
  selfSent: boolean;
  /** 探测失败原因/补充说明（doctor 打印） */
  notes: string[];
}

export interface ApiResponse<T = unknown> {
  status: 'ok' | 'failed';
  retcode: number;
  data?: T;
  message?: string;
}

export type InboundEventHandler = (event: InboundEvent) => void;

/**
 * 通道端口。OneBot 11 适配器实现它；`test/mock/mock-onebot.ts` 的 mock 协议端
 * 实现同一形状，保证测试跑的就是真实链路。
 */
export interface ChannelPort {
  connect(): Promise<void>;
  close(): Promise<void>;
  /** 订阅标准化入站事件；返回取消订阅函数 */
  onEvent(handler: InboundEventHandler): () => void;
  /** 发送一条消息；等到回执、失败或超时（超时返回 status='unknown'） */
  send(message: OutboundMessage): Promise<OutboundAck>;
  /** 低频原始 action（get_status / get_group_info 等）；mock 也要实现 */
  call<T = unknown>(action: string, params?: Record<string, unknown>): Promise<ApiResponse<T>>;
  status(): ChannelStatus;
  capabilities(): ChannelCapabilities;
}

/**
 * 视觉/UI 操作是最后手段（B7）：v1 只留空实现，不欠债。
 * 未来 `src/channel/escalation/**` 实现它，Policy 对 `local.*` 默认拒绝不受影响。
 */
export interface EscalationPort {
  readonly available: boolean;
  escalate(reason: string, context: Record<string, unknown>): Promise<void>;
}
