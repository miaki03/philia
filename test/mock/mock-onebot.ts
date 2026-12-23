/**
 * Mock OneBot 11 协议端（服务端，测试专用）。
 *
 * 目的：让 T5 `dev:mock` 与 T6 e2e 跑"真实链路"（真 WS 客户端 + 真 mock 服务端），
 * 而不是手写 Transport stub。默认行为尽量贴近协议端：
 *   - 校验 `Authorization: Bearer <accessToken>`（token 空 = 不校验）
 *   - 收到 `{action, params, echo}` 后回 `{status:'ok'|'failed', retcode, data, echo}`
 *   - 记录所有 action 供测试断言（含 params）
 *
 * 故障注入（都能在运行期改）：
 *   - 断连：dropConnections()
 *   - 延迟回 ack：setAckDelay(ms) / 构造参数 ackDelayMs
 *   - 不回 ack（模拟超时）：setNoAckActions(['send_group_msg']) 或 '*'
 *   - retcode 失败：failNext(action, retcode, message?)
 *   - 重复投递：injectMessage({..., times: 3})
 *   - 心跳：构造参数 heartbeatIntervalMs / setHeartbeatInterval(ms)
 *
 * 用法：
 *   const mock = new MockOneBot({ accessToken: 'secret', heartbeatIntervalMs: 1000 });
 *   await mock.start();
 *   const channel = new OneBot11Channel({ url: mock.url(), accessToken: 'secret' });
 *   await channel.connect();
 *   mock.injectMessage({ kind: 'group', chatId: '123', senderId: '456', text: '在吗', atSelf: true });
 */

import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import type { Logger, MessageSegment } from '../../src/contracts/index.js';
import { nullLogger } from '../../src/log/logger.js';
import { arrayToCq, segmentToRaw } from '../../src/channel/onebot11/cq.js';
import type { OneBot11RawEvent, OneBot11RawSegment } from '../../src/channel/onebot11/types.js';

/** 记录到 mock 的 action 请求（测试断言用）。 */
export interface MockActionRecord {
  action: string;
  params: Record<string, unknown>;
  echo?: string | number;
  ts: number;
  /** 原始请求对象（含不在上面字段里的东西） */
  raw: Record<string, unknown>;
}

/** retcode 失败注入。 */
export interface MockFailure {
  /** action 名；'*' = 任意 action */
  action: string;
  retcode: number;
  message?: string;
  /** 生效次数，默认 1（用完移出队列） */
  times?: number;
}

export interface MockOneBotOptions {
  /** 设置后校验 `Authorization: Bearer <token>`；空串 = 不校验 */
  accessToken?: string;
  /** 机器人 QQ（get_login_info / 事件 self_id / @ 注入都用它） */
  selfId?: string | number;
  /** 监听端口，默认 0（随机） */
  port?: number;
  host?: string;
  /** 每连接心跳间隔（0 = 不推心跳） */
  heartbeatIntervalMs?: number;
  /** 所有 action 的 ack 延迟 ms（模拟弱网/慢协议端） */
  ackDelayMs?: number;
  /** 这些 action 永不回 ack；'*' = 全部 */
  noAckActions?: string[] | '*';
  /** 启动时的 retcode 失败队列 */
  failures?: MockFailure[];
  /** get_group_msg_history 返回的假历史（默认一条带 message_seq 的消息） */
  historyMessages?: Array<Record<string, unknown>>;
  logger?: Logger;
}

/** 注入一条消息事件所需的字段。 */
export interface MockMessageInput {
  /** 群聊/私聊，默认 group */
  kind?: 'group' | 'private';
  /** 群号（group）/ 对方 QQ（private）；私聊缺省同 senderId */
  chatId?: string | number;
  senderId?: string | number;
  nickname?: string;
  card?: string;
  role?: 'owner' | 'admin' | 'member';
  /** 原始数组格式消息段（在 at/reply 之前） */
  segments?: OneBot11RawSegment[];
  /** 追加一个 text 段 */
  text?: string;
  /** 直接把 message 设为 CQ 码字符串（优先于数组格式） */
  cq?: string;
  /** 让 message 用 CQ 字符串（由 segments 生成）而不是数组 */
  asCqString?: boolean;
  messageId?: string | number;
  /** 事件时间（秒）；缺省当前时间 */
  time?: number;
  /** 覆盖事件 self_id（默认 mock 的 selfId） */
  selfId?: string | number;
  /** 注入 @机器人 的 at 段 */
  atSelf?: boolean;
  /** 注入 reply 段（引用回复） */
  replyToMessageId?: string | number;
  /** post_type 用 message_sent（机器人自身回声） */
  selfSent?: boolean;
  /** 重复投递次数（默认 1，同一 message_id 同帧重发） */
  times?: number;
  /** 合并到事件顶层的额外字段 */
  extra?: Record<string, unknown>;
}

interface NormalizedFailure {
  action: string;
  retcode: number;
  message: string | undefined;
  times: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rawToString(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

export class MockOneBot {
  private readonly options: MockOneBotOptions;
  private readonly logger: Logger;

  private httpServer: Server | null = null;
  private wss: WebSocketServer | null = null;
  private port = 0;

  private readonly actionLog: MockActionRecord[] = [];
  private readonly injected: OneBot11RawEvent[] = [];
  private readonly clients = new Set<WebSocket>();
  private readonly heartbeatTimers = new Map<WebSocket, NodeJS.Timeout>();
  private connectionWaiters: Array<() => void> = [];
  private actionWaiters: Array<() => void> = [];

  private connectionsCount = 0;
  private rejectedCount = 0;
  private readonly requestHeaderLog: Array<IncomingMessage['headers']> = [];
  private nextId = 1;
  private failures: NormalizedFailure[];
  private noAck: Set<string> | 'all';
  private ackDelayMs: number;
  private heartbeatIntervalMs: number;
  private readonly selfIdValue: string;

  constructor(options: MockOneBotOptions = {}) {
    this.options = options;
    this.logger = (options.logger ?? nullLogger()).child({ component: 'mock-onebot' });
    this.selfIdValue = String(options.selfId ?? '10000');
    this.failures = (options.failures ?? []).map((failure) => ({
      action: failure.action,
      retcode: failure.retcode,
      message: failure.message,
      times: failure.times ?? 1,
    }));
    this.noAck =
      options.noAckActions === '*' ? 'all' : new Set(options.noAckActions ?? []);
    this.ackDelayMs = options.ackDelayMs ?? 0;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 0;
  }

  // ---------------------------------------------------------------- 生命周期

  async start(): Promise<void> {
    if (this.httpServer !== null) return;
    this.port = 0;
    this.actionLog.length = 0;
    this.injected.length = 0;
    this.connectionsCount = 0;
    this.rejectedCount = 0;
    this.requestHeaderLog.length = 0;

    const server = createServer((_req, res) => {
      res.statusCode = 404;
      res.end('mock-onebot: 只支持 WebSocket');
    });
    const wss = new WebSocketServer({ noServer: true });
    this.httpServer = server;
    this.wss = wss;

    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      this.requestHeaderLog.push(req.headers);
      if (!this.checkAuth(req)) {
        this.rejectedCount += 1;
        this.logger.warn('mock-onebot: 拒绝未授权连接', { url: req.url });
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    });
    wss.on('connection', (ws: WebSocket) => this.handleConnection(ws));

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = (): void => {
        server.off('error', onError);
        const address = server.address();
        if (address !== null && typeof address === 'object') this.port = address.port;
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(this.options.port ?? 0, this.options.host ?? '127.0.0.1');
    });
    this.logger.info('mock-onebot: 已启动', { url: this.url() });
  }

  async stop(): Promise<void> {
    for (const timer of this.heartbeatTimers.values()) clearInterval(timer);
    this.heartbeatTimers.clear();
    for (const ws of [...this.clients]) {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
    }
    this.clients.clear();
    const wss = this.wss;
    this.wss = null;
    if (wss !== null) {
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    }
    const server = this.httpServer;
    this.httpServer = null;
    if (server !== null) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
    this.connectionWaiters = [];
    this.actionWaiters = [];
    this.port = 0;
    this.logger.info('mock-onebot: 已停止');
  }

  /** 已启动后返回实际 WS 地址（随机端口）。 */
  url(): string {
    if (this.port === 0) throw new Error('mock-onebot: 尚未 start()，没有端口');
    return `ws://127.0.0.1:${this.port}`;
  }

  get started(): boolean {
    return this.port !== 0;
  }

  get selfId(): string {
    return this.selfIdValue;
  }

  get connectionCount(): number {
    return this.connectionsCount;
  }

  get rejectedAuthCount(): number {
    return this.rejectedCount;
  }

  // ---------------------------------------------------------------- 断言用快照

  /** 所有收到的 action（按到达顺序）。 */
  actions(): MockActionRecord[] {
    return this.actionLog.map((record) => ({ ...record, params: { ...record.params } }));
  }

  /** 某个 action 的全部记录。 */
  actionsOf(action: string): MockActionRecord[] {
    return this.actions().filter((record) => record.action === action);
  }

  clearActions(): void {
    this.actionLog.length = 0;
  }

  /** 已注入的消息事件（重复投递会重复记录）。 */
  injectedEvents(): OneBot11RawEvent[] {
    return [...this.injected];
  }

  /** 连接请求携带的 header 快照（鉴权测试用）。 */
  requestHeaders(): Array<IncomingMessage['headers']> {
    return [...this.requestHeaderLog];
  }

  // ---------------------------------------------------------------- 等待工具

  waitForConnections(count = 1, timeoutMs = 3000): Promise<void> {
    return this.waitUntil(
      () => (this.connectionsCount >= count ? true : undefined),
      timeoutMs,
      (callback) => this.connectionWaiters.push(callback),
      `mock 连接数 >= ${count}（当前 ${this.connectionsCount}）`,
    ).then(() => undefined);
  }

  waitForActions(count = 1, timeoutMs = 3000): Promise<MockActionRecord[]> {
    return this.waitUntil(
      () => (this.actionLog.length >= count ? this.actions() : undefined),
      timeoutMs,
      (callback) => this.actionWaiters.push(callback),
      `mock 收到 action >= ${count}（当前 ${this.actionLog.length}）`,
    );
  }

  waitForAction(action: string, timeoutMs = 3000): Promise<MockActionRecord> {
    return this.waitUntil(
      () => this.actions().find((record) => record.action === action),
      timeoutMs,
      (callback) => this.actionWaiters.push(callback),
      `mock 收到 action ${action}`,
    );
  }

  private waitUntil<T>(
    check: () => T | undefined,
    timeoutMs: number,
    register: (callback: () => void) => void,
    describe: string,
  ): Promise<T> {
    const immediate = check();
    if (immediate !== undefined) return Promise.resolve(immediate);
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        reject(new Error(`mock-onebot: 等待超时 —— ${describe}`));
      }, timeoutMs);
      timer.unref?.();
      // 注意：notifyWaiters 会把当前 waiter 一次性取走。若这次通知时条件还没满足，
      // 必须把自己重新挂回去；否则会出现"中间来了别的 action，真正的目标 action 到达后没人接"。
      const fire = (): void => {
        if (done) return;
        const value = check();
        if (value === undefined) {
          register(fire);
          return;
        }
        done = true;
        clearTimeout(timer);
        resolve(value);
      };
      register(fire);
    });
  }

  private notifyWaiters(waiters: Array<() => void>): void {
    const pending = waiters.splice(0, waiters.length);
    for (const waiter of pending) waiter();
  }

  // ---------------------------------------------------------------- 故障注入运行期控制

  /** 设置所有 action 的回执延迟（0 = 立即）。 */
  setAckDelay(ms: number): void {
    this.ackDelayMs = Math.max(0, ms);
  }

  /** 指定 action 不回 ack（模拟回执超时）；传 '*' 表示全部。 */
  setNoAckActions(actions: string[] | '*'): void {
    this.noAck = actions === '*' ? 'all' : new Set(actions);
  }

  clearNoAckActions(): void {
    this.noAck = new Set();
  }

  /** 让接下来 times 次该 action 返回 retcode 失败。 */
  failNext(action: string, retcode = 100, message?: string, times = 1): void {
    this.failures.push({ action, retcode, message, times });
  }

  clearFailures(): void {
    this.failures = [];
  }

  /** 调整心跳间隔（0 = 关闭），对现有连接立即生效。 */
  setHeartbeatInterval(ms: number): void {
    this.heartbeatIntervalMs = Math.max(0, ms);
    for (const ws of [...this.clients]) {
      this.stopHeartbeat(ws);
      if (this.heartbeatIntervalMs > 0) this.startHeartbeat(ws);
    }
  }

  /** 主动断开所有连接（模拟协议端重启/网络闪断）。返回断开的连接数。 */
  dropConnections(mode: 'terminate' | 'close' = 'terminate'): number {
    let count = 0;
    for (const ws of [...this.clients]) {
      count += 1;
      try {
        if (mode === 'close') ws.close(4000, 'mock-onebot: drop');
        else ws.terminate();
      } catch {
        /* ignore */
      }
    }
    this.logger.warn('mock-onebot: 主动断开连接', { count, mode });
    return count;
  }

  // ---------------------------------------------------------------- 消息注入

  /**
   * 注入一条消息事件（默认群聊）；返回注入的原始事件。
   * `times > 1` 时同帧重复推送（模拟协议端重放）。
   */
  injectMessage(input: MockMessageInput = {}): OneBot11RawEvent {
    const event = this.buildMessageEvent(input);
    const times = Math.max(1, input.times ?? 1);
    for (let i = 0; i < times; i += 1) {
      this.injected.push(event);
      this.broadcast(event);
    }
    return event;
  }

  /** 注入任意原始事件帧（notice/meta_event/自定义测试用）。 */
  injectRaw(event: Record<string, unknown>): OneBot11RawEvent {
    const raw = event as OneBot11RawEvent;
    this.injected.push(raw);
    this.broadcast(raw);
    return raw;
  }

  private buildMessageEvent(input: MockMessageInput): OneBot11RawEvent {
    const kind = input.kind ?? 'group';
    const selfId = String(input.selfId ?? this.selfIdValue);
    const senderId = String(input.senderId ?? (kind === 'private' ? '20002' : '30003'));
    const chatId = String(input.chatId ?? (kind === 'private' ? senderId : '10001'));
    const segments: OneBot11RawSegment[] = [...(input.segments ?? [])];
    if (input.replyToMessageId !== undefined) {
      segments.unshift({ type: 'reply', data: { id: String(input.replyToMessageId) } });
    }
    if (input.atSelf === true) segments.unshift({ type: 'at', data: { qq: selfId } });
    if (input.text !== undefined) segments.push({ type: 'text', data: { text: input.text } });

    const messageField =
      input.cq !== undefined ? input.cq : input.asCqString === true ? arrayToCq(segments) : segments;
    const rawMessage = input.cq ?? arrayToCq(segments);
    const messageId = input.messageId ?? this.nextMessageId();
    const event: OneBot11RawEvent = {
      post_type: input.selfSent === true ? 'message_sent' : 'message',
      message_type: kind,
      sub_type: kind === 'group' ? 'normal' : 'friend',
      message_id: messageId,
      user_id: senderId,
      self_id: selfId,
      time: input.time ?? Math.floor(Date.now() / 1000),
      raw_message: rawMessage,
      message: messageField,
      sender: {
        user_id: senderId,
        nickname: input.nickname ?? (kind === 'private' ? '好友' : '群友'),
        card: input.card ?? '',
        role: input.role ?? 'member',
      },
      ...(kind === 'group' ? { group_id: chatId } : {}),
      ...(input.extra ?? {}),
    };
    return event;
  }

  /** MessageSegment（标准化类型）→ 注入一条消息的快捷方式。 */
  injectSegments(
    segments: MessageSegment[],
    input: Omit<MockMessageInput, 'segments'> = {},
  ): OneBot11RawEvent {
    return this.injectMessage({ ...input, segments: segments.map(segmentToRaw) });
  }

  private broadcast(event: OneBot11RawEvent): void {
    const text = JSON.stringify(event);
    let delivered = 0;
    for (const ws of this.clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      try {
        ws.send(text);
        delivered += 1;
      } catch (error) {
        this.logger.warn('mock-onebot: 推送事件失败', { error: error instanceof Error ? error.message : String(error) });
      }
    }
    this.logger.debug('mock-onebot: 注入事件', {
      postType: event.post_type,
      messageId: event.message_id,
      delivered,
    });
  }

  // ---------------------------------------------------------------- 连接/action 处理

  private checkAuth(req: IncomingMessage): boolean {
    if ((this.options.accessToken ?? '') === '') return true;
    const header = req.headers['authorization'];
    const value = Array.isArray(header) ? header[0] : header;
    return value === `Bearer ${this.options.accessToken ?? ''}`;
  }

  private handleConnection(ws: WebSocket): void {
    this.clients.add(ws);
    this.connectionsCount += 1;
    this.logger.info('mock-onebot: 客户端已连接', { connectionCount: this.connectionsCount });
    this.notifyWaiters(this.connectionWaiters);
    if (this.heartbeatIntervalMs > 0) this.startHeartbeat(ws);
    ws.on('message', (data: RawData) => this.handleClientMessage(ws, data));
    ws.on('close', () => {
      this.clients.delete(ws);
      this.stopHeartbeat(ws);
      this.logger.info('mock-onebot: 客户端已断开', { connectionCount: this.connectionsCount });
    });
    ws.on('error', (error) => {
      this.logger.warn('mock-onebot: 连接错误', { error: error.message });
    });
  }

  private handleClientMessage(ws: WebSocket, data: RawData): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawToString(data));
    } catch {
      this.logger.warn('mock-onebot: 收到非法 JSON，忽略');
      return;
    }
    if (!isRecord(parsed) || typeof parsed['action'] !== 'string') {
      this.logger.warn('mock-onebot: 收到非 action 帧，忽略');
      return;
    }
    const action = parsed['action'];
    const paramsRaw = parsed['params'];
    const params = isRecord(paramsRaw) ? paramsRaw : {};
    const echoRaw = parsed['echo'];
    const record: MockActionRecord = {
      action,
      params,
      ts: Date.now(),
      raw: parsed,
    };
    if (typeof echoRaw === 'string' || typeof echoRaw === 'number') record.echo = echoRaw;
    this.actionLog.push(record);
    this.notifyWaiters(this.actionWaiters);
    this.respondToAction(ws, record);
  }

  private respondToAction(ws: WebSocket, record: MockActionRecord): void {
    const respond = (): void => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (record.echo === undefined) {
        this.logger.debug('mock-onebot: action 无 echo，按规范不回应', { action: record.action });
        return;
      }
      if (this.shouldDropAck(record.action)) {
        this.logger.warn('mock-onebot: 故意不回 ack（模拟回执超时）', {
          action: record.action,
          echo: record.echo,
        });
        return;
      }
      const failure = this.takeFailure(record.action);
      if (failure !== null) {
        this.sendJson(ws, {
          status: 'failed',
          retcode: failure.retcode,
          message: failure.message ?? `mock-onebot: 注入失败 ${record.action}`,
          echo: record.echo,
        });
        return;
      }
      const built = this.buildActionData(record.action, record.params);
      if (!built.known) {
        this.sendJson(ws, {
          status: 'failed',
          retcode: 1404,
          message: `mock-onebot: 未实现的 action: ${record.action}`,
          echo: record.echo,
        });
        return;
      }
      const response: Record<string, unknown> = { status: 'ok', retcode: 0, echo: record.echo };
      if (built.data !== undefined) response['data'] = built.data;
      this.sendJson(ws, response);
    };
    if (this.ackDelayMs > 0) {
      const timer = setTimeout(respond, this.ackDelayMs);
      timer.unref?.();
    } else {
      respond();
    }
  }

  private shouldDropAck(action: string): boolean {
    return this.noAck === 'all' || this.noAck.has(action);
  }

  private takeFailure(action: string): NormalizedFailure | null {
    const index = this.failures.findIndex((failure) => failure.action === action || failure.action === '*');
    if (index < 0) return null;
    const failure = this.failures[index];
    if (failure === undefined) return null;
    if (failure.times <= 1) this.failures.splice(index, 1);
    else this.failures[index] = { ...failure, times: failure.times - 1 };
    return failure;
  }

  private buildActionData(
    action: string,
    params: Record<string, unknown>,
  ): { known: boolean; data?: unknown } {
    switch (action) {
      case 'send_group_msg':
      case 'send_private_msg':
        return { known: true, data: { message_id: this.nextMessageId() } };
      case 'get_status':
        return { known: true, data: { online: true, good: true } };
      case 'get_login_info':
        return {
          known: true,
          data: { user_id: Number.isSafeInteger(Number(this.selfIdValue)) ? Number(this.selfIdValue) : this.selfIdValue, nickname: 'mock-bot' },
        };
      case 'get_version_info':
        return {
          known: true,
          data: { app_name: 'mock-onebot', app_version: '0.1.0', protocol_version: 'v11' },
        };
      case 'get_group_msg_history':
      case 'get_friend_msg_history':
        return {
          known: true,
          data: {
            messages:
              this.options.historyMessages ??
              [
                {
                  message_id: 900001,
                  message_seq: 1,
                  time: Math.floor(Date.now() / 1000),
                  sender: { user_id: 30003, nickname: '历史群友' },
                  message: [{ type: 'text', data: { text: '历史消息（mock）' } }],
                },
              ],
          },
        };
      case 'get_group_info':
        return {
          known: true,
          data: {
            group_id: params['group_id'],
            group_name: 'mock-group',
            member_count: 1,
            max_member_count: 200,
          },
        };
      case 'get_group_member_info':
        return {
          known: true,
          data: {
            user_id: params['user_id'],
            nickname: 'mock-member',
            card: '',
            role: 'member',
          },
        };
      case 'get_group_list':
        return {
          known: true,
          data: [{ group_id: 10001, group_name: 'mock-group', member_count: 1 }],
        };
      case 'get_msg':
        return { known: true, data: { message_id: params['message_id'], message: [] } };
      case 'can_send_image':
      case 'can_send_record':
        return { known: true, data: { yes: true } };
      case 'delete_msg':
      case 'set_group_ban':
      case 'set_group_whole_ban':
        return { known: true };
      default:
        return { known: false };
    }
  }

  private nextMessageId(): number {
    const id = this.nextId;
    this.nextId += 1;
    return id;
  }

  private sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch (error) {
      this.logger.warn('mock-onebot: 发送响应失败', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private buildHeartbeat(): Record<string, unknown> {
    return {
      post_type: 'meta_event',
      meta_event_type: 'heartbeat',
      time: Math.floor(Date.now() / 1000),
      self_id: this.selfIdValue,
      status: { online: true, good: true },
      interval: this.heartbeatIntervalMs,
    };
  }

  private startHeartbeat(ws: WebSocket): void {
    const timer = setInterval(() => this.sendJson(ws, this.buildHeartbeat()), this.heartbeatIntervalMs);
    timer.unref?.();
    this.heartbeatTimers.set(ws, timer);
  }

  private stopHeartbeat(ws: WebSocket): void {
    const timer = this.heartbeatTimers.get(ws);
    if (timer === undefined) return;
    clearInterval(timer);
    this.heartbeatTimers.delete(ws);
  }
}
