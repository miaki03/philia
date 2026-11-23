/**
 * OneBot 11 协议原始类型（只在本目录内部使用）。
 *
 * 上层模块只认 `src/contracts/channel.ts` 的标准化类型；这些 `OneBot11*`
 * 类型是"线上协议"的形状，换协议端（LLBot/NapCat）时优先只改本目录。
 *
 * 参考：OneBot 11 标准 + NapCat/LLBot 常见扩展字段（都按可选处理，缺省即忽略）。
 */

/** OneBot 11 数组格式消息段：`{type, data}`；未知类型也原样保留。 */
export interface OneBot11RawSegment {
  type: string;
  data: Record<string, unknown>;
}

/** `message` 字段：字符串（CQ 码）或数组格式消息段。 */
export type OneBot11MessageField = string | OneBot11RawSegment[];

export interface OneBot11Sender {
  user_id?: number | string;
  nickname?: string;
  card?: string;
  role?: string;
}

/** 心跳/生命周期事件里的状态对象（OneBot 11 heartbeat）。 */
export interface OneBot11Status {
  online?: boolean;
  good?: boolean;
  /** LLBot 等实现会带 */
  [key: string]: unknown;
}

/**
 * 事件（协议端 → 客户端）。字段全部可选：不同实现/不同事件类型只出现子集，
 * 解析代码必须按 `post_type` 分支并容忍缺字段。
 */
export interface OneBot11RawEvent {
  post_type?: string;
  /** message / message_sent 时的消息类型 */
  message_type?: string;
  sub_type?: string;
  /** meta_event 的二级类型：heartbeat / lifecycle */
  meta_event_type?: string;
  message?: OneBot11MessageField;
  raw_message?: string;
  message_id?: number | string;
  user_id?: number | string;
  group_id?: number | string;
  self_id?: number | string;
  time?: number;
  sender?: OneBot11Sender;
  status?: OneBot11Status;
  /** 心跳间隔（ms） */
  interval?: number;
  [key: string]: unknown;
}

/** 客户端 → 协议端 action 请求。 */
export interface OneBot11ActionRequest {
  action: string;
  params?: Record<string, unknown>;
  echo?: string;
}

/** 协议端 → 客户端 action 响应（echo 与请求配对）。 */
export interface OneBot11ActionResponse {
  status?: string;
  retcode?: number;
  data?: unknown;
  message?: string;
  /** 部分实现用 wording 代替 message */
  wording?: string;
  echo?: string | number;
  [key: string]: unknown;
}
