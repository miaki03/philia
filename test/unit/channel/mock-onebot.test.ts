import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { MockOneBot, type MockOneBotOptions } from '../../mock/mock-onebot.js';
import { sleep, waitFor } from './helpers.js';

/** 用裸 ws 客户端验证 mock 的"协议端行为"，不依赖适配器。 */
function connectRaw(url: string, accessToken?: string): Promise<WebSocket> {
  return new Promise<WebSocket>((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (accessToken !== undefined) headers['Authorization'] = `Bearer ${accessToken}`;
    const ws = new WebSocket(url, { headers });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('raw ws 连接超时'));
    }, 2000);
    timer.unref?.();
    ws.once('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

class FrameReader {
  readonly frames: Array<Record<string, unknown>> = [];

  constructor(ws: WebSocket) {
    ws.on('message', (data) => {
      try {
        const parsed: unknown = JSON.parse(String(data));
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          this.frames.push(parsed as Record<string, unknown>);
        }
      } catch {
        /* 注入坏帧时忽略 */
      }
    });
  }

  async waitFor(
    predicate: (frame: Record<string, unknown>) => boolean,
    timeoutMs = 2000,
  ): Promise<Record<string, unknown>> {
    return waitFor(() => this.frames.find(predicate), timeoutMs, '等待 WS 帧');
  }
}

function sendAction(ws: WebSocket, action: string, params: Record<string, unknown>, echo?: string): void {
  ws.send(JSON.stringify({ action, params, echo }));
}

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closers.splice(0, closers.length)) await close();
});

async function startMock(options: MockOneBotOptions = {}): Promise<{ mock: MockOneBot; reader: FrameReader; ws: WebSocket }> {
  const mock = new MockOneBot(options);
  await mock.start();
  const ws = await connectRaw(mock.url(), options.accessToken);
  const reader = new FrameReader(ws);
  closers.push(async () => {
    ws.terminate();
    await mock.stop();
  });
  return { mock, reader, ws };
}

describe('mock-onebot：连接与鉴权', () => {
  it('随机端口 + url()/started/connectionCount', async () => {
    const mock = new MockOneBot();
    assert.equal(mock.started, false);
    assert.throws(() => mock.url(), /尚未 start/);
    await mock.start();
    closers.push(() => mock.stop());
    const url = mock.url();
    assert.match(url, /^ws:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(mock.started, true);
    const ws = await connectRaw(url);
    ws.terminate();
    await waitFor(() => mock.connectionCount === 1, 2000, '连接计数');
  });

  it('校验 Bearer token：正确的能连，缺/错的被 401 拒绝', async () => {
    const mock = new MockOneBot({ accessToken: 'secret' });
    await mock.start();
    closers.push(() => mock.stop());
    await assert.rejects(connectRaw(mock.url(), undefined), /401|Unexpected server response/);
    await assert.rejects(connectRaw(mock.url(), 'wrong'), /401|Unexpected server response/);
    await waitFor(() => mock.rejectedAuthCount === 2, 2000, '拒绝计数');
    const ws = await connectRaw(mock.url(), 'secret');
    ws.terminate();
    await waitFor(() => mock.connectionCount === 1, 2000, '正确 token 连接');
    const headers = mock.requestHeaders();
    assert.equal(headers.at(-1)?.['authorization'], 'Bearer secret');
  });

  it('stop() 后可重新 start()', async () => {
    const mock = new MockOneBot();
    await mock.start();
    await mock.stop();
    assert.equal(mock.started, false);
    assert.throws(() => mock.url(), /尚未 start/);
    await mock.start();
    closers.push(() => mock.stop());
    assert.equal(mock.started, true);
    assert.match(mock.url(), /^ws:\/\/127\.0\.0\.1:\d+$/);
  });
});

describe('mock-onebot：action 处理', () => {
  it('回 echo + 标准响应，并捕获 action/params', async () => {
    const { mock, reader, ws } = await startMock();
    sendAction(ws, 'get_status', {}, 'echo-1');
    const response = await reader.waitFor((frame) => frame['echo'] === 'echo-1');
    assert.equal(response['status'], 'ok');
    assert.equal(response['retcode'], 0);
    assert.deepEqual(response['data'], { online: true, good: true });
    const actions = mock.actions();
    assert.equal(actions.length, 1);
    assert.equal(actions[0]?.action, 'get_status');
    assert.deepEqual(actions[0]?.params, {});
    assert.equal(actions[0]?.echo, 'echo-1');
  });

  it('send_group_msg 返回 message_id；get_login_info 返回 selfId', async () => {
    const { reader, ws } = await startMock({ selfId: '12345' });
    sendAction(ws, 'send_group_msg', { group_id: 1, message: [] }, 'e1');
    const sent = await reader.waitFor((frame) => frame['echo'] === 'e1');
    assert.equal(typeof (sent['data'] as Record<string, unknown>)['message_id'], 'number');
    sendAction(ws, 'get_login_info', {}, 'e2');
    const login = await reader.waitFor((frame) => frame['echo'] === 'e2');
    assert.deepEqual(login['data'], { user_id: 12345, nickname: 'mock-bot' });
  });

  it('未实现的 action → failed retcode=1404', async () => {
    const { reader, ws } = await startMock();
    sendAction(ws, 'no_such_action', {}, 'e1');
    const response = await reader.waitFor((frame) => frame['echo'] === 'e1');
    assert.equal(response['status'], 'failed');
    assert.equal(response['retcode'], 1404);
  });

  it('failNext 注入 retcode 失败，只生效指定次数', async () => {
    const { mock, reader, ws } = await startMock();
    mock.failNext('send_private_msg', 100, '坏参数', 2);
    sendAction(ws, 'send_private_msg', { user_id: 1, message: [] }, 'e1');
    sendAction(ws, 'send_private_msg', { user_id: 1, message: [] }, 'e2');
    sendAction(ws, 'send_private_msg', { user_id: 1, message: [] }, 'e3');
    const bad1 = await reader.waitFor((frame) => frame['echo'] === 'e1');
    const bad2 = await reader.waitFor((frame) => frame['echo'] === 'e2');
    const ok = await reader.waitFor((frame) => frame['echo'] === 'e3');
    assert.equal(bad1['retcode'], 100);
    assert.equal(bad2['retcode'], 100);
    assert.equal(ok['status'], 'ok');
  });

  it('setNoAckActions 模拟不回 ack，clear 后恢复', async () => {
    const { mock, reader, ws } = await startMock();
    mock.setNoAckActions(['get_status']);
    sendAction(ws, 'get_status', {}, 'drop');
    await sleep(60);
    assert.equal(
      reader.frames.some((frame) => frame['echo'] === 'drop'),
      false,
      '不应收到 ack',
    );
    mock.clearNoAckActions();
    sendAction(ws, 'get_status', {}, 'ok-after');
    const response = await reader.waitFor((frame) => frame['echo'] === 'ok-after');
    assert.equal(response['status'], 'ok');
  });

  it('setAckDelay 延迟回 ack', async () => {
    const { mock, reader, ws } = await startMock();
    mock.setAckDelay(40);
    const startedAt = Date.now();
    sendAction(ws, 'get_status', {}, 'delayed');
    await reader.waitFor((frame) => frame['echo'] === 'delayed');
    assert.equal(Date.now() - startedAt >= 25, true, 'ack 应被延迟');
  });
});

describe('mock-onebot：事件注入与连接控制', () => {
  it('injectMessage 推送到客户端，字段可指定', async () => {
    const { mock, reader } = await startMock();
    mock.injectMessage({
      kind: 'group',
      chatId: '123456',
      senderId: '654321',
      messageId: '888',
      text: '在吗',
      atSelf: true,
      time: 1_700_000_000,
    });
    const event = await reader.waitFor((frame) => frame['message_id'] === '888');
    assert.equal(event['post_type'], 'message');
    assert.equal(event['message_type'], 'group');
    assert.equal(String(event['group_id']), '123456');
    assert.equal(String(event['self_id']), '10000');
    const segments = event['message'] as Array<Record<string, unknown>>;
    assert.equal(segments.length, 2);
    assert.deepEqual(segments[0], { type: 'at', data: { qq: '10000' } });
    assert.deepEqual(segments[1], { type: 'text', data: { text: '在吗' } });
  });

  it('times>1 同帧重复投递（模拟协议端重放）', async () => {
    const { mock, reader } = await startMock();
    mock.injectMessage({ messageId: '777', text: '重放', times: 3 });
    await reader.waitFor(() => reader.frames.filter((frame) => frame['message_id'] === '777').length === 3);
    assert.equal(mock.injectedEvents().filter((event) => String(event.message_id) === '777').length, 3);
  });

  it('CQ 字符串模式注入', async () => {
    const { mock, reader } = await startMock();
    mock.injectMessage({ cq: '[CQ:at,qq=10000] 早', messageId: 'cq-1' });
    const event = await reader.waitFor((frame) => frame['message_id'] === 'cq-1');
    assert.equal(event['message'], '[CQ:at,qq=10000] 早');
    assert.equal(event['raw_message'], '[CQ:at,qq=10000] 早');
  });

  it('message_sent 注入：post_type 为 message_sent', async () => {
    const { mock, reader } = await startMock();
    mock.injectMessage({ selfSent: true, messageId: 'self-1', text: '机器人说的' });
    const event = await reader.waitFor((frame) => frame['message_id'] === 'self-1');
    assert.equal(event['post_type'], 'message_sent');
  });

  it('setHeartbeatInterval 推心跳', async () => {
    const { mock, reader } = await startMock();
    mock.setHeartbeatInterval(20);
    const heartbeat = await reader.waitFor((frame) => frame['post_type'] === 'meta_event');
    assert.equal(heartbeat['meta_event_type'], 'heartbeat');
    assert.deepEqual(heartbeat['status'], { online: true, good: true });
  });

  it('dropConnections 断开连接，客户端收到 close', async () => {
    const { mock, ws } = await startMock();
    const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));
    assert.equal(mock.dropConnections(), 1);
    await closed;
    await waitFor(() => mock.connectionCount === 1, 2000, '连接计数不变');
  });

  it('get_group_msg_history 返回带 message_seq 的假历史（能力探测用）', async () => {
    const { reader, ws } = await startMock();
    sendAction(ws, 'get_group_msg_history', { group_id: 1, count: 1 }, 'e1');
    const response = await reader.waitFor((frame) => frame['echo'] === 'e1');
    const data = response['data'] as { messages: Array<Record<string, unknown>> };
    assert.equal(Array.isArray(data.messages), true);
    assert.equal(data.messages[0]?.['message_seq'], 1);
  });
});

describe('waitForAction 等待期间的其他 action（回归）', () => {
  it('中间先来别的 action，waiter 不会丢，目标 action 仍能等到', async () => {
    const { mock, ws } = await startMock();
    const waiting = mock.waitForAction('send_group_msg', 2000);
    sendAction(ws, 'get_status', {}, 'e-status');
    sendAction(ws, 'send_group_msg', { group_id: 1, message: 'hi' }, 'e-send');
    const action = await waiting;
    assert.equal(action.action, 'send_group_msg');
    assert.equal(action.echo, 'e-send');
  });
});
