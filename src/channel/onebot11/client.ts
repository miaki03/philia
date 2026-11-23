/**
 * OneBot 11 正向 WS 客户端（T2），实现 `contracts/channel.ts` 的 ChannelPort。
 *
 * 职责边界：只负责"连接 + 事件翻译 + action 回执配对 + 重连/心跳/能力探测"。
 * 去重、自身回声过滤、断线静默后的恢复决策都在上层（trigger/egress/WAL），
 * 这里只如实暴露状态，不替上层做决定。
 *
 * 关键行为（对应 design-v1 §4.3 / §8）：
 * - 鉴权：`Authorization: Bearer <access_token>`；空 token 不带该头。
 * - action 回执：请求带 `echo`（ULID 或调用方给的 echo），按 echo 配对；
 *   超时 → send 返回 status='unknown'（不重发）；retcode!=0 → status='failed'。
 * - 重连：指数退避 + 抖动（min→max），重连成功后 `quietPeriodMs` 静默期，
 *   期间发送会等待，给协议端 flush 回执的时间。
 * - 心跳：协议端 meta_event heartbeat 喂看门狗；同时按间隔发 WS ping 兜底。
 * - 事件处理异常一律 catch + log，不中断连接（单条坏事件不能拖垮通道）。
 */

import { WebSocket, type RawData } from 'ws';
import type {
  ApiResponse,
  ChannelCapabilities,
  ChannelPort,
  ChannelState,
  ChannelStatus,
  InboundEvent,
  InboundEventHandler,
  Logger,
  MessageSegment,
  OutboundAck,
  OutboundMessage,
} from '../../contracts/index.js';
import { ulid } from '../../contracts/index.js';
import type { ChannelSection } from '../../config/schema.js';
import { nullLogger } from '../../log/logger.js';
import type { OneBot11ActionResponse, OneBot11RawEvent } from './types.js';
import { segmentsToArray } from './cq.js';
import { isSupportedMessageType, toInboundEvent } from './translate.js';

export interface ReconnectConfig {
  /** 首次重连延迟（指数退避起点） */
  minDelayMs?: number;
  /** 退避上限 */
  maxDelayMs?: number;
  /** 抖动比例 0..1（delay 上下浮动 ±jitter） */
  jitter?: number;
  /** 重连成功后的静默期 ms（发送延后，给协议端 flush 回执） */
  quietPeriodMs?: number;
}

export interface OneBot11ChannelOptions {
  url: string;
  accessToken?: string;
  /** 等 echo 回执的超时；超时按 unknown 处理 */
  echoTimeoutMs?: number;
  reconnect?: ReconnectConfig;
  logger?: Logger;
  /** 首次建连超时 */
  connectTimeoutMs?: number;
  /** WS ping 间隔（0 = 不发 ping） */
  pingIntervalMs?: number;
  /** 心跳看门狗：超过该时长没心跳就主动断开重连（0 = 关闭） */
  heartbeatTimeoutMs?: number;
  /** 能力探测：传一个已加入的群号（只读探测，不影响主链路） */
  probeGroupId?: string;
  /** 能力探测：传一个好友 QQ */
  probeFriendId?: string;
  now?: () => number;
  random?: () => number;
}

type RequestOutcome =
  | { kind: 'response'; response: OneBot11ActionResponse }
  | { kind: 'timeout' }
  | { kind: 'closed'; reason: string };

interface PendingRequest {
  echo: string;
  action: string;
  resolve: (outcome: RequestOutcome) => void;
  timer: NodeJS.Timeout;
}

const DEFAULT_ECHO_TIMEOUT_MS = 10_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_MIN_DELAY_MS = 1_000;
const DEFAULT_MAX_DELAY_MS = 30_000;
const DEFAULT_JITTER = 0.2;
const DEFAULT_QUIET_PERIOD_MS = 4_000;
const DEFAULT_PING_INTERVAL_MS = 30_000;
/** 记录"我发过的消息 id / 最近消息的发送者"的缓存上限（判定 atMe/replyTo 用） */
const ID_CACHE_LIMIT = 500;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function rawToString(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

/** 数字字符串转数字（OneBot API 要 number）；超出安全整数范围保留字符串。 */
export function toApiId(id: string): number | string {
  if (/^-?\d+$/.test(id)) {
    const numeric = Number(id);
    if (Number.isSafeInteger(numeric)) return numeric;
  }
  return id;
}

function extractMessageId(data: unknown): string | undefined {
  if (data === undefined || data === null) return undefined;
  if (typeof data === 'number' || typeof data === 'string') return String(data);
  if (typeof data === 'object') {
    const value = (data as Record<string, unknown>)['message_id'];
    if (value !== undefined && value !== null) return String(value);
  }
  return undefined;
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

export class OneBot11Channel implements ChannelPort {
  private readonly url: string;
  private readonly accessToken: string;
  private readonly echoTimeoutMs: number;
  private readonly minDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly jitterRatio: number;
  private readonly quietPeriodMs: number;
  private readonly connectTimeoutMs: number;
  private readonly pingIntervalMs: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly probeGroupId: string | undefined;
  private readonly probeFriendId: string | undefined;
  private readonly logger: Logger;
  private readonly nowFn: () => number;
  private readonly randomFn: () => number;

  private state: ChannelState = 'idle';
  private ws: WebSocket | null = null;
  /** 主动 close 后不再自动重连 */
  private closed = true;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private lastConnectedAt: number | undefined;
  private lastDisconnectedAt: number | undefined;
  private lastHeartbeatAt = 0;
  private online: boolean | undefined;
  private selfId = '';
  private quietUntil = 0;

  private readonly listeners = new Set<InboundEventHandler>();
  private readonly pending = new Map<string, PendingRequest>();
  /** 最近消息 id → 发送者 QQ（补 replyTo.senderId） */
  private readonly replySenders = new Map<string, string>();
  private readonly replySendersOrder: string[] = [];
  /** 机器人自己发过的消息 id（判 atMe：「回复我」） */
  private readonly selfMessageIds = new Set<string>();
  private readonly selfMessageIdsOrder: string[] = [];
  private caps: ChannelCapabilities = {
    groupHistory: false,
    friendHistory: false,
    messageSeq: false,
    selfSent: false,
    notes: ['未探测（尚未连接）'],
  };

  constructor(options: OneBot11ChannelOptions) {
    this.url = options.url;
    this.accessToken = options.accessToken ?? '';
    this.echoTimeoutMs = options.echoTimeoutMs ?? DEFAULT_ECHO_TIMEOUT_MS;
    this.minDelayMs = options.reconnect?.minDelayMs ?? DEFAULT_MIN_DELAY_MS;
    this.maxDelayMs = options.reconnect?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
    this.jitterRatio = options.reconnect?.jitter ?? DEFAULT_JITTER;
    this.quietPeriodMs = options.reconnect?.quietPeriodMs ?? DEFAULT_QUIET_PERIOD_MS;
    this.logger = options.logger ?? nullLogger();
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 0;
    this.probeGroupId = options.probeGroupId;
    this.probeFriendId = options.probeFriendId;
    this.nowFn = options.now ?? ((): number => Date.now());
    this.randomFn = options.random ?? Math.random;
  }

  // ---------------------------------------------------------------- 连接生命周期

  /**
   * 建立首个连接。失败（被拒/超时）时 reject，由调用方决定重试或退出；
   * 已连上之后再断线才会自动重连（避免把配置错误变成无限重连）。
   */
  async connect(): Promise<void> {
    if (this.state === 'connected') return;
    this.closed = false;
    this.clearReconnectTimer();
    this.state = 'connecting';
    try {
      const ws = await this.openSocket();
      this.attach(ws, this.lastConnectedAt !== undefined);
    } catch (error) {
      this.ws = null;
      this.state = this.closed ? 'closed' : 'idle';
      this.logger.warn('通道首次连接失败', {
        url: this.url,
        error: errorMessage(error),
        hint: '检查协议端地址 / access_token',
      });
      throw error;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.clearReconnectTimer();
    this.stopTimers();
    const ws = this.ws;
    this.ws = null;
    this.state = 'closed';
    this.online = false;
    this.quietUntil = 0;
    this.failPending('channel-closed');
    if (ws !== null) {
      await new Promise<void>((resolve) => {
        let done = false;
        let timer: NodeJS.Timeout | undefined;
        const finish = (): void => {
          if (done) return;
          done = true;
          if (timer !== undefined) clearTimeout(timer);
          resolve();
        };
        timer = setTimeout(() => {
          try {
            ws.terminate();
          } catch {
            /* ignore */
          }
          finish();
        }, 500);
        timer.unref?.();
        ws.once('close', () => finish());
        try {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close(1000, 'client-close');
          } else {
            finish();
          }
        } catch {
          try {
            ws.terminate();
          } catch {
            /* ignore */
          }
          finish();
        }
      });
    }
    this.listeners.clear();
    this.logger.info('通道已关闭');
  }

  private openSocket(): Promise<WebSocket> {
    return new Promise<WebSocket>((resolve, reject) => {
      let settled = false;
      const headers: Record<string, string> = {};
      if (this.accessToken !== '') headers['Authorization'] = `Bearer ${this.accessToken}`;
      let socket: WebSocket;
      try {
        socket = new WebSocket(this.url, { headers, handshakeTimeout: this.connectTimeoutMs });
      } catch (error) {
        reject(error);
        return;
      }
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          socket.terminate();
        } catch {
          /* ignore */
        }
        reject(new Error(`连接 ${this.url} 超时（${this.connectTimeoutMs}ms）`));
      }, this.connectTimeoutMs);
      timer.unref?.();
      const onOpen = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.off('error', onError);
        resolve(socket);
      };
      const onError = (error: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      };
      socket.once('open', onOpen);
      socket.once('error', onError);
      socket.once('close', (code, reason) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`连接被关闭 code=${code} reason=${rawToString(reason)}`));
      });
    });
  }

  private attach(ws: WebSocket, isReconnect: boolean): void {
    this.ws = ws;
    this.state = 'connected';
    this.reconnectAttempt = 0;
    this.lastConnectedAt = this.nowFn();
    this.lastHeartbeatAt = this.lastConnectedAt;
    this.online = true;
    if (isReconnect) {
      this.quietUntil = this.lastConnectedAt + this.quietPeriodMs;
      this.logger.info('通道重连成功，进入静默期', { quietPeriodMs: this.quietPeriodMs });
    } else {
      this.logger.info('通道已连接', { url: this.url });
    }
    ws.on('message', (data) => this.handleRawMessage(data));
    ws.on('close', (code, reason) => this.handleClose(ws, code, rawToString(reason)));
    ws.on('error', (error) => {
      this.logger.warn('WS 连接错误', { error: error.message });
    });
    this.startTimers(ws);
    // 登录信息/能力探测后台进行：失败只影响 doctor 提示，不影响主链路
    void this.refreshInfo();
  }

  private startTimers(ws: WebSocket): void {
    this.stopTimers();
    if (this.pingIntervalMs > 0) {
      this.pingTimer = setInterval(() => {
        if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
        try {
          ws.ping();
        } catch (error) {
          this.logger.warn('WS ping 失败', { error: errorMessage(error) });
        }
      }, this.pingIntervalMs);
      this.pingTimer.unref?.();
    }
    if (this.heartbeatTimeoutMs > 0) {
      const checkInterval = Math.max(10, Math.floor(this.heartbeatTimeoutMs / 3));
      this.heartbeatTimer = setInterval(() => {
        if (this.ws !== ws) return;
        const idle = this.nowFn() - this.lastHeartbeatAt;
        if (idle <= this.heartbeatTimeoutMs) return;
        this.logger.warn('心跳超时，主动断开等待重连', { idleMs: idle, timeoutMs: this.heartbeatTimeoutMs });
        this.stopTimers();
        try {
          ws.terminate();
        } catch {
          /* ignore */
        }
      }, checkInterval);
      this.heartbeatTimer.unref?.();
    }
  }

  private stopTimers(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  /** 退避延迟：min * 2^(attempt-1)，封顶 max，再按 jitter 上下浮动。 */
  private backoffDelay(attempt: number): number {
    const exponent = Math.max(0, attempt - 1);
    const base = Math.min(this.maxDelayMs, this.minDelayMs * 2 ** exponent);
    const factor = 1 + (this.randomFn() * 2 - 1) * this.jitterRatio;
    return Math.max(1, Math.round(base * factor));
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    this.reconnectAttempt += 1;
    const delayMs = this.backoffDelay(this.reconnectAttempt);
    this.state = 'reconnecting';
    this.clearReconnectTimer();
    this.logger.warn('安排重连', { attempt: this.reconnectAttempt, delayMs });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.attemptReconnect();
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private async attemptReconnect(): Promise<void> {
    if (this.closed) return;
    this.state = 'reconnecting';
    try {
      const ws = await this.openSocket();
      if (this.closed) {
        try {
          ws.close(1000, 'client-close');
        } catch {
          /* ignore */
        }
        return;
      }
      this.attach(ws, true);
    } catch (error) {
      this.logger.warn('重连失败，继续退避', {
        attempt: this.reconnectAttempt,
        error: errorMessage(error),
      });
      if (!this.closed) this.scheduleReconnect();
    }
  }

  private handleClose(ws: WebSocket, code: number, reason: string): void {
    if (this.ws !== ws) return;
    this.ws = null;
    this.stopTimers();
    this.online = false;
    this.lastDisconnectedAt = this.nowFn();
    this.quietUntil = 0;
    this.failPending('connection-closed');
    if (this.closed) {
      this.state = 'closed';
      this.logger.info('通道关闭', { code });
      return;
    }
    this.logger.warn('通道断开', { code, reason });
    this.scheduleReconnect();
  }

  // ---------------------------------------------------------------- 事件接收

  private handleRawMessage(data: RawData): void {
    const text = rawToString(data);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      this.logger.warn('收到非法 JSON，已忽略', { error: errorMessage(error), sample: text.slice(0, 200) });
      return;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.logger.warn('收到非对象帧，已忽略');
      return;
    }
    const frame = parsed as OneBot11ActionResponse & OneBot11RawEvent;
    const hasEcho = typeof frame.echo === 'string' || typeof frame.echo === 'number';
    if (hasEcho && typeof frame.post_type !== 'string') {
      this.resolvePending(frame);
      return;
    }
    if (typeof frame.post_type === 'string') {
      this.handleEventFrame(frame);
      return;
    }
    this.logger.debug('忽略未知帧', { sample: text.slice(0, 200) });
  }

  private handleEventFrame(raw: OneBot11RawEvent): void {
    const now = this.nowFn();
    const postType = raw.post_type ?? '';
    try {
      const eventSelfId = raw.self_id === undefined || raw.self_id === null ? undefined : String(raw.self_id);
      if (eventSelfId !== undefined && eventSelfId !== '') this.selfId = eventSelfId;

      if (postType === 'meta_event') {
        if (raw.meta_event_type === 'heartbeat') {
          this.lastHeartbeatAt = now;
          const online = raw.status?.online;
          if (typeof online === 'boolean') this.online = online;
          this.logger.debug('收到心跳', { online: this.online });
        } else {
          this.logger.debug('收到 meta_event', { metaEventType: raw.meta_event_type });
        }
        return;
      }

      if (postType !== 'message' && postType !== 'message_sent') {
        this.logger.debug('忽略非消息事件', { postType });
        return;
      }
      if (!isSupportedMessageType(raw.message_type)) {
        this.logger.debug('忽略不支持的消息类型', { messageType: raw.message_type });
        return;
      }

      const event = toInboundEvent(raw, {
        selfId: this.selfId === '' ? undefined : this.selfId,
        now,
        replySenders: this.replySenders,
        selfMessageIds: this.selfMessageIds,
      });
      if (event === undefined) {
        this.logger.debug('消息事件未标准化，已忽略', { postType });
        return;
      }
      this.rememberEvent(event);
      this.emit(event);
    } catch (error) {
      // 单条坏事件不能拖垮连接：catch + log 后继续收下一条
      this.logger.error('事件处理异常（已隔离）', {
        error: errorMessage(error),
        postType,
        sample: safeJson(raw),
      });
    }
  }

  private emit(event: InboundEvent): void {
    for (const handler of [...this.listeners]) {
      try {
        handler(event);
      } catch (error) {
        this.logger.error('入站事件处理器抛错（已隔离）', {
          error: errorMessage(error),
          eventId: event.id,
        });
      }
    }
  }

  private rememberEvent(event: InboundEvent): void {
    const isSelf = event.selfSent === true || (this.selfId !== '' && event.sender.id === this.selfId);
    if (isSelf) {
      if (!this.selfMessageIds.has(event.messageId)) this.selfMessageIdsOrder.push(event.messageId);
      this.selfMessageIds.add(event.messageId);
    }
    if (!this.replySenders.has(event.messageId)) this.replySendersOrder.push(event.messageId);
    this.replySenders.set(event.messageId, event.sender.id);
    if (event.selfSent === true && !this.caps.selfSent) {
      this.caps.selfSent = true;
      this.logger.debug('观测到 message_sent 事件，selfSent 能力置 true');
    }
    this.trimIdCaches();
  }

  private rememberSelfMessage(messageId: string): void {
    if (!this.selfMessageIds.has(messageId)) this.selfMessageIdsOrder.push(messageId);
    this.selfMessageIds.add(messageId);
    if (!this.replySenders.has(messageId)) this.replySendersOrder.push(messageId);
    this.replySenders.set(messageId, this.selfId);
    this.trimIdCaches();
  }

  private trimIdCaches(): void {
    while (this.selfMessageIdsOrder.length > ID_CACHE_LIMIT) {
      const id = this.selfMessageIdsOrder.shift();
      if (id !== undefined) this.selfMessageIds.delete(id);
    }
    while (this.replySendersOrder.length > ID_CACHE_LIMIT) {
      const id = this.replySendersOrder.shift();
      if (id !== undefined) this.replySenders.delete(id);
    }
  }

  // ---------------------------------------------------------------- action 调用

  private resolvePending(response: OneBot11ActionResponse): void {
    const echo = String(response.echo);
    const pending = this.pending.get(echo);
    if (pending === undefined) {
      this.logger.debug('收到无主 echo 响应', { echo, retcode: response.retcode });
      return;
    }
    this.pending.delete(echo);
    clearTimeout(pending.timer);
    const retcode = response.retcode;
    if (typeof retcode === 'number' && retcode !== 0) {
      this.logger.warn('action 返回失败 retcode', {
        action: pending.action,
        echo,
        retcode,
        message: response.message ?? response.wording,
      });
    } else {
      this.logger.debug('action 收到回执', { action: pending.action, echo });
    }
    pending.resolve({ kind: 'response', response });
  }

  private failPending(reason: string): void {
    if (this.pending.size === 0) return;
    const pendingList = [...this.pending.values()];
    this.pending.clear();
    for (const pending of pendingList) {
      clearTimeout(pending.timer);
      pending.resolve({ kind: 'closed', reason });
    }
  }

  private request(action: string, params: Record<string, unknown>, echo: string): Promise<RequestOutcome> {
    const ws = this.ws;
    if (ws === null || ws.readyState !== WebSocket.OPEN || this.state !== 'connected') {
      return Promise.resolve({ kind: 'closed', reason: 'not-connected' });
    }
    return new Promise<RequestOutcome>((resolve) => {
      if (this.pending.has(echo)) this.logger.warn('echo 重复，覆盖旧请求', { echo, action });
      const timer = setTimeout(() => {
        if (!this.pending.delete(echo)) return;
        this.logger.warn('action 等待回执超时', { action, echo, timeoutMs: this.echoTimeoutMs });
        resolve({ kind: 'timeout' });
      }, this.echoTimeoutMs);
      timer.unref?.();
      this.pending.set(echo, { echo, action, resolve, timer });
      try {
        ws.send(JSON.stringify({ action, params, echo }), (error?: Error | null) => {
          // ws 在成功时回调用 null（不是 undefined），两者都算成功
          if (error === null || error === undefined) return;
          if (!this.pending.delete(echo)) return;
          clearTimeout(timer);
          this.logger.warn('action 写入 socket 失败', { action, echo, error: error.message });
          resolve({ kind: 'closed', reason: error.message });
        });
      } catch (error) {
        this.pending.delete(echo);
        clearTimeout(timer);
        resolve({ kind: 'closed', reason: errorMessage(error) });
      }
    });
  }

  private async waitForQuiet(): Promise<void> {
    const remaining = this.quietUntil - this.nowFn();
    if (remaining <= 0) return;
    this.logger.debug('静默期内，发送延后', { remainingMs: remaining });
    await delay(remaining);
  }

  private async callInternal<T>(
    action: string,
    params: Record<string, unknown>,
    options: { skipQuiet?: boolean } = {},
  ): Promise<ApiResponse<T>> {
    if (this.state !== 'connected') {
      return { status: 'failed', retcode: -1, message: '通道未连接' };
    }
    if (options.skipQuiet !== true) await this.waitForQuiet();
    const echo = ulid(this.nowFn());
    const outcome = await this.request(action, params, echo);
    if (outcome.kind !== 'response') {
      const message =
        outcome.kind === 'timeout'
          ? `action ${action} 等待回执超时（${this.echoTimeoutMs}ms）`
          : `连接已断开：${outcome.reason}`;
      return { status: 'failed', retcode: -1, message };
    }
    const response = outcome.response;
    const retcode =
      typeof response.retcode === 'number' ? response.retcode : response.status === 'ok' ? 0 : -1;
    const ok = retcode === 0 && response.status !== 'failed';
    const result: ApiResponse<T> = { status: ok ? 'ok' : 'failed', retcode };
    if (response.data !== undefined) result.data = response.data as T;
    const message = response.message ?? response.wording;
    if (message !== undefined) result.message = message;
    return result;
  }

  // ---------------------------------------------------------------- ChannelPort API

  onEvent(handler: InboundEventHandler): () => void {
    this.listeners.add(handler);
    return (): void => {
      this.listeners.delete(handler);
    };
  }

  async send(message: OutboundMessage): Promise<OutboundAck> {
    const segments: MessageSegment[] =
      message.replyToMessageId === undefined
        ? [...message.segments]
        : [{ type: 'reply', messageId: message.replyToMessageId }, ...message.segments];
    const action = message.kind === 'group' ? 'send_group_msg' : 'send_private_msg';
    const params: Record<string, unknown> =
      message.kind === 'group'
        ? { group_id: toApiId(message.chatId), message: segmentsToArray(segments) }
        : { user_id: toApiId(message.chatId), message: segmentsToArray(segments) };

    const notConnected = (error: string): OutboundAck => ({
      echo: message.echo,
      status: 'unknown',
      error,
      ts: this.nowFn(),
    });

    if (this.state !== 'connected') {
      this.logger.warn('通道未连接，发送记为 unknown（上层不重发）', {
        echo: message.echo,
        sessionKey: message.sessionKey,
      });
      return notConnected('not-connected');
    }
    await this.waitForQuiet();
    if (this.state !== 'connected') return notConnected('disconnected-during-quiet');

    const outcome = await this.request(action, params, message.echo);
    if (outcome.kind === 'timeout') {
      return notConnected(`${action} 等待回执超时（${this.echoTimeoutMs}ms）`);
    }
    if (outcome.kind === 'closed') {
      return notConnected(`连接已断开：${outcome.reason}`);
    }
    const response = outcome.response;
    const retcode =
      typeof response.retcode === 'number' ? response.retcode : response.status === 'ok' ? 0 : -1;
    const ok = retcode === 0 && response.status !== 'failed';
    const ts = this.nowFn();
    if (!ok) {
      const ack: OutboundAck = { echo: message.echo, status: 'failed', retcode, ts };
      const errorText = response.message ?? response.wording;
      if (errorText !== undefined) ack.error = errorText;
      this.logger.warn('发送失败', { echo: message.echo, retcode, error: errorText });
      return ack;
    }
    const messageId = extractMessageId(response.data);
    const ack: OutboundAck = { echo: message.echo, status: 'ok', retcode, ts };
    if (messageId !== undefined) {
      ack.messageId = messageId;
      this.rememberSelfMessage(messageId);
    }
    this.logger.debug('发送成功', { echo: message.echo, messageId });
    return ack;
  }

  call<T = unknown>(action: string, params: Record<string, unknown> = {}): Promise<ApiResponse<T>> {
    return this.callInternal<T>(action, params);
  }

  status(): ChannelStatus {
    const status: ChannelStatus = { state: this.state, reconnectAttempt: this.reconnectAttempt };
    if (this.selfId !== '') status.selfId = this.selfId;
    if (this.online !== undefined) status.online = this.online;
    if (this.lastConnectedAt !== undefined) status.lastConnectedAt = this.lastConnectedAt;
    if (this.lastDisconnectedAt !== undefined) status.lastDisconnectedAt = this.lastDisconnectedAt;
    return status;
  }

  capabilities(): ChannelCapabilities {
    return { ...this.caps, notes: [...this.caps.notes] };
  }

  // ---------------------------------------------------------------- 登录信息 / 能力探测

  private async refreshInfo(): Promise<void> {
    const notes: string[] = [];
    try {
      const res = await this.callInternal<{ online?: boolean; good?: boolean }>(
        'get_status',
        {},
        { skipQuiet: true },
      );
      if (res.status === 'ok') {
        if (typeof res.data?.online === 'boolean') this.online = res.data.online;
      } else {
        notes.push(`get_status 失败（retcode=${res.retcode}）`);
      }
    } catch (error) {
      notes.push(`get_status 异常：${errorMessage(error)}`);
    }

    try {
      const res = await this.callInternal<{ user_id?: number | string; nickname?: string }>(
        'get_login_info',
        {},
        { skipQuiet: true },
      );
      if (res.status === 'ok' && res.data?.user_id !== undefined && res.data.user_id !== null) {
        this.selfId = String(res.data.user_id);
        this.logger.debug('登录信息就绪', { selfId: this.selfId });
      } else if (res.status !== 'ok') {
        notes.push(`get_login_info 失败（retcode=${res.retcode}）`);
      }
    } catch (error) {
      notes.push(`get_login_info 异常：${errorMessage(error)}`);
    }

    const caps: ChannelCapabilities = {
      groupHistory: false,
      friendHistory: false,
      messageSeq: false,
      selfSent: this.caps.selfSent,
      notes,
    };

    if (this.probeGroupId !== undefined && this.probeGroupId !== '') {
      try {
        const res = await this.callInternal<{ messages?: Array<Record<string, unknown>> }>(
          'get_group_msg_history',
          { group_id: toApiId(this.probeGroupId), count: 1 },
          { skipQuiet: true },
        );
        if (res.status === 'ok') {
          caps.groupHistory = true;
          const first = res.data?.messages?.[0];
          caps.messageSeq = first !== undefined && first['message_seq'] !== undefined;
          notes.push(caps.messageSeq ? '群历史可用（含 message_seq）' : '群历史可用（无 message_seq）');
        } else {
          notes.push(`get_group_msg_history 失败（retcode=${res.retcode}）`);
        }
      } catch (error) {
        notes.push(`群历史探测异常：${errorMessage(error)}`);
      }
    } else {
      notes.push('未配置 probeGroupId，未探测群历史');
    }

    if (this.probeFriendId !== undefined && this.probeFriendId !== '') {
      try {
        const res = await this.callInternal<{ messages?: unknown[] }>(
          'get_friend_msg_history',
          { user_id: toApiId(this.probeFriendId), count: 1 },
          { skipQuiet: true },
        );
        if (res.status === 'ok') {
          caps.friendHistory = true;
          notes.push('好友历史可用');
        } else {
          notes.push(`get_friend_msg_history 失败（retcode=${res.retcode}）`);
        }
      } catch (error) {
        notes.push(`好友历史探测异常：${errorMessage(error)}`);
      }
    } else {
      notes.push('未配置 probeFriendId，未探测好友历史');
    }

    // 事件处理期间可能已观测到 message_sent，别被后台探测结果覆盖
    caps.selfSent = caps.selfSent || this.caps.selfSent;
    notes.push(caps.selfSent ? '已观测到 message_sent（selfSent 可用）' : '尚未观测到 message_sent（selfSent 未知）');
    caps.notes = notes;
    this.caps = caps;
    this.logger.debug('能力探测完成', { capabilities: caps });
  }
}

/** 从配置 section 建通道（T5 装配用）；日志与探测参数由调用方注入。 */
export interface CreateOneBot11ChannelDeps {
  logger?: Logger;
  probeGroupId?: string;
  probeFriendId?: string;
  connectTimeoutMs?: number;
  pingIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  now?: () => number;
  random?: () => number;
}

export function createOneBot11Channel(
  config: ChannelSection,
  deps: CreateOneBot11ChannelDeps = {},
): OneBot11Channel {
  return new OneBot11Channel({
    url: config.url,
    accessToken: config.accessToken,
    echoTimeoutMs: config.echoTimeoutMs,
    reconnect: {
      minDelayMs: config.reconnect.minDelayMs,
      maxDelayMs: config.reconnect.maxDelayMs,
      jitter: config.reconnect.jitter,
      quietPeriodMs: config.reconnect.quietPeriodMs,
    },
    logger: deps.logger,
    probeGroupId: deps.probeGroupId,
    probeFriendId: deps.probeFriendId,
    connectTimeoutMs: deps.connectTimeoutMs,
    pingIntervalMs: deps.pingIntervalMs,
    heartbeatTimeoutMs: deps.heartbeatTimeoutMs,
    now: deps.now,
    random: deps.random,
  });
}

/** 供调试日志用：把原始事件安全截断（避免大对象/循环引用）。 */
function safeJson(value: unknown): unknown {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return undefined;
    return text.length > 400 ? `${text.slice(0, 400)}…` : text;
  } catch {
    return '[unserializable]';
  }
}
