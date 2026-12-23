import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { InboundEvent, OutboundMessage } from '../../../src/contracts/index.js';
import { isUlid, sessionKeyOf, ulid } from '../../../src/contracts/index.js';
import { OneBot11Channel } from '../../../src/channel/onebot11/index.js';
import { MockOneBot } from '../../mock/mock-onebot.js';
import { FAST_CHANNEL_OPTIONS, sleep, startPair, waitFor, withPair } from './helpers.js';

function outbound(overrides: Partial<OutboundMessage> = {}): OutboundMessage {
  return {
    echo: ulid(),
    sessionKey: sessionKeyOf('group', '123456'),
    kind: 'group',
    chatId: '123456',
    segments: [{ type: 'text', text: '早' }],
    reason: 'test',
    createdAt: Date.now(),
    ...overrides,
  };
}

describe('OneBot11Channel：连接与鉴权', () => {
  it('连接成功：status connected，探测到 selfId/login，能力 notes 就绪', async () => {
    await withPair({}, async ({ channel }) => {
      assert.equal(channel.status().state, 'connected');
      assert.equal(typeof channel.status().lastConnectedAt, 'number');
      assert.equal(channel.status().online, true);
      await waitFor(() => channel.status().selfId === '10000', 2000, 'selfId 探测');
      const caps = await waitFor(
        () => (channel.capabilities().notes.length > 0 ? channel.capabilities() : undefined),
        2000,
        '能力探测 notes',
      );
      assert.equal(typeof caps.groupHistory, 'boolean');
      assert.equal(caps.notes.some((note) => note.includes('未配置 probeGroupId')), true);
    });
  });

  it('access_token 错误：connect() reject，且不会自动无限重连', async () => {
    const mock = new MockOneBot({ accessToken: 'secret' });
    await mock.start();
    const channel = new OneBot11Channel({
      url: mock.url(),
      accessToken: 'wrong-token',
      connectTimeoutMs: 1000,
      reconnect: { minDelayMs: 5, maxDelayMs: 10, jitter: 0, quietPeriodMs: 0 },
    });
    try {
      await assert.rejects(channel.connect(), /401|Unexpected server response|连接被关闭/);
      assert.equal(channel.status().state, 'idle');
      assert.equal(channel.status().reconnectAttempt, 0);
      await waitFor(() => mock.rejectedAuthCount === 1, 2000, 'mock 记录拒绝');
      await sleep(60);
      assert.equal(mock.rejectedAuthCount, 1, '首连失败不应触发自动重连');
    } finally {
      await channel.close();
      await mock.stop();
    }
  });

  it('缺少 access_token 被拒', async () => {
    const mock = new MockOneBot({ accessToken: 'secret' });
    await mock.start();
    const channel = new OneBot11Channel({ url: mock.url(), connectTimeoutMs: 1000 });
    try {
      await assert.rejects(channel.connect());
    } finally {
      await channel.close();
      await mock.stop();
    }
  });

  it('close() 后状态 closed，可再次 connect', async () => {
    await withPair({}, async ({ channel, mock }) => {
      await channel.close();
      assert.equal(channel.status().state, 'closed');
      await channel.connect();
      await waitFor(() => channel.status().state === 'connected', 2000, '重新连接');
      await waitFor(() => mock.connectionCount >= 2, 2000, 'mock 收到第二次连接');
    });
  });
});

describe('OneBot11Channel：send 与回执配对', () => {
  it('群消息 → send_group_msg，reply 段前插，echo 配对 ok', async () => {
    await withPair({}, async ({ channel, mock }) => {
      const message = outbound({ replyToMessageId: '555', segments: [{ type: 'text', text: '收到' }] });
      const ack = await channel.send(message);
      assert.equal(ack.status, 'ok');
      assert.equal(ack.echo, message.echo);
      assert.equal(typeof ack.messageId, 'string');
      const [record] = mock.actionsOf('send_group_msg');
      assert.equal(record !== undefined, true);
      assert.equal(record?.echo, message.echo);
      assert.equal(record?.params['group_id'], 123456);
      assert.deepEqual(record?.params['message'], [
        { type: 'reply', data: { id: '555' } },
        { type: 'text', data: { text: '收到' } },
      ]);
    });
  });

  it('私聊消息 → send_private_msg，user_id 为数字', async () => {
    await withPair({}, async ({ channel, mock }) => {
      const ack = await channel.send(
        outbound({
          kind: 'private',
          chatId: '888',
          sessionKey: sessionKeyOf('private', '888'),
          segments: [{ type: 'text', text: '私聊回复' }],
        }),
      );
      assert.equal(ack.status, 'ok');
      const [record] = mock.actionsOf('send_private_msg');
      assert.equal(record?.params['user_id'], 888);
      assert.deepEqual(record?.params['message'], [{ type: 'text', data: { text: '私聊回复' } }]);
    });
  });

  it('retcode 失败 → ack status=failed 带 retcode/error', async () => {
    await withPair({}, async ({ channel, mock }) => {
      mock.failNext('send_group_msg', 1200, '风控拦截');
      const ack = await channel.send(outbound());
      assert.equal(ack.status, 'failed');
      assert.equal(ack.retcode, 1200);
      assert.equal(ack.error, '风控拦截');
    });
  });

  it('不回 ack → 超时 ack status=unknown，且不重发', async () => {
    await withPair({ channel: { echoTimeoutMs: 120 } }, async ({ channel, mock }) => {
      mock.setNoAckActions(['send_group_msg']);
      const startedAt = Date.now();
      const ack = await channel.send(outbound());
      assert.equal(ack.status, 'unknown');
      assert.equal(Date.now() - startedAt >= 80, true, '应等到 echo 超时');
      assert.equal(mock.actionsOf('send_group_msg').length, 1, 'unknown 后不应自动重发');
    });
  });

  it('未连接时 send 立即返回 unknown（上层按 outbox 处理）', async () => {
    const channel = new OneBot11Channel({ url: 'ws://127.0.0.1:1', echoTimeoutMs: 100 });
    try {
      const ack = await channel.send(outbound());
      assert.equal(ack.status, 'unknown');
      assert.equal(ack.error, 'not-connected');
    } finally {
      await channel.close();
    }
  });
});

describe('OneBot11Channel：call 与能力探测', () => {
  it('call(get_status) 返回 ok + data', async () => {
    await withPair({}, async ({ channel }) => {
      const response = await channel.call<{ online?: boolean }>('get_status');
      assert.equal(response.status, 'ok');
      assert.equal(response.retcode, 0);
      assert.equal(response.data?.online, true);
    });
  });

  it('call 未知 action → status failed（不抛错）', async () => {
    await withPair({}, async ({ channel }) => {
      const response = await channel.call('no_such_action');
      assert.equal(response.status, 'failed');
      assert.equal(response.retcode, 1404);
    });
  });

  it('未连接时 call 立即 failed，不挂起', async () => {
    const channel = new OneBot11Channel({ url: 'ws://127.0.0.1:1' });
    try {
      const response = await channel.call('get_status');
      assert.equal(response.status, 'failed');
      assert.equal(response.retcode, -1);
    } finally {
      await channel.close();
    }
  });

  it('probeGroupId 能探测出 groupHistory / messageSeq', async () => {
    await withPair({ channel: { probeGroupId: '123456' } }, async ({ channel, mock }) => {
      const caps = await waitFor(
        () => (channel.capabilities().groupHistory ? channel.capabilities() : undefined),
        2000,
        '群历史能力探测',
      );
      assert.equal(caps.messageSeq, true);
      assert.equal(mock.actionsOf('get_group_msg_history').length, 1);
      assert.equal(mock.actionsOf('get_group_msg_history')[0]?.params['group_id'], 123456);
    });
  });
});

describe('OneBot11Channel：入站事件标准化', () => {
  it('注入群消息 → onEvent 收到标准化事件（atMe/plainText/ULID id）', async () => {
    await withPair({}, async ({ channel, mock, events }) => {
      await waitFor(() => channel.status().selfId === '10000', 2000, 'selfId 就绪');
      mock.injectMessage({
        kind: 'group',
        chatId: '123456',
        senderId: '654321',
        nickname: '小明',
        messageId: '9001',
        atSelf: true,
        text: '在吗',
        time: 1_700_000_000,
      });
      const event: InboundEvent = await waitFor(() => events[0], 2000, '收到事件');
      assert.equal(event.kind, 'group');
      assert.equal(event.chatId, '123456');
      assert.equal(event.sessionKey, 'group:123456');
      assert.equal(event.messageId, '9001');
      assert.equal(event.selfId, '10000');
      assert.equal(event.sender.id, '654321');
      assert.equal(event.sender.nickname, '小明');
      assert.equal(event.atMe, true);
      assert.equal(event.ts, 1_700_000_000_000);
      assert.equal(typeof event.receivedAt, 'number');
      assert.equal(isUlid(event.id), true);
      assert.equal(event.plainText.includes('在吗'), true);
      assert.equal(event.plainText.includes('10000'), true);
      assert.deepEqual(event.segments, [
        { type: 'at', qq: '10000' },
        { type: 'text', text: '在吗' },
      ]);
    });
  });

  it('CQ 字符串事件也能标准化', async () => {
    await withPair({}, async ({ mock, events }) => {
      mock.injectMessage({ cq: '[CQ:at,qq=10000] 早', messageId: 'cq-1' });
      const event = await waitFor(() => events[0], 2000, '收到 CQ 事件');
      assert.equal(event.atMe, true);
      assert.deepEqual(event.segments, [
        { type: 'at', qq: '10000' },
        { type: 'text', text: ' 早' },
      ]);
    });
  });

  it('回复机器人自己发的消息 → replyTo + atMe=true', async () => {
    await withPair({}, async ({ channel, mock, events }) => {
      await waitFor(() => channel.status().selfId === '10000', 2000, 'selfId 就绪');
      const ack = await channel.send(outbound());
      assert.equal(ack.status, 'ok');
      assert.equal(typeof ack.messageId, 'string');
      mock.injectMessage({
        senderId: '654321',
        text: '对',
        replyToMessageId: ack.messageId,
        messageId: 'reply-1',
      });
      const event = await waitFor(() => events[0], 2000, '收到回复事件');
      assert.deepEqual(event.replyTo, { messageId: ack.messageId, senderId: '10000' });
      assert.equal(event.atMe, true);
    });
  });

  it('message_sent → selfSent=true，并置 capabilities.selfSent', async () => {
    await withPair({}, async ({ channel, mock, events }) => {
      mock.injectMessage({ selfSent: true, messageId: 'self-1', text: '机器人自己发的' });
      const event = await waitFor(() => events[0], 2000, '收到自身回声');
      assert.equal(event.selfSent, true);
      await waitFor(() => channel.capabilities().selfSent === true, 2000, 'selfSent 能力');
    });
  });

  it('重复投递：通道不去重（由 trigger 的 DedupePort 处理），两次事件 id 不同', async () => {
    await withPair({}, async ({ mock, events }) => {
      mock.injectMessage({ messageId: 'dup-1', text: '重放', times: 2 });
      await waitFor(() => events.length === 2, 2000, '收到两条');
      assert.equal(events[0]?.messageId, 'dup-1');
      assert.equal(events[1]?.messageId, 'dup-1');
      assert.notEqual(events[0]?.id, events[1]?.id);
    });
  });

  it('事件处理器抛错被隔离，不影响后续事件', async () => {
    await withPair({}, async ({ channel, mock, events }) => {
      channel.onEvent(() => {
        throw new Error('boom');
      });
      mock.injectMessage({ messageId: 'e-1', text: '第一条' });
      await waitFor(() => events.length === 1, 2000, '第一条事件');
      mock.injectMessage({ messageId: 'e-2', text: '第二条' });
      await waitFor(() => events.length === 2, 2000, '第二条事件');
      assert.deepEqual(
        events.map((event) => event.messageId),
        ['e-1', 'e-2'],
      );
    });
  });

  it('非消息事件不产生 InboundEvent；心跳更新 online', async () => {
    await withPair({}, async ({ channel, mock, events }) => {
      // 先等后台 get_status/get_login_info 探测跑完，避免它把 online 覆盖回去
      await waitFor(() => channel.status().selfId === '10000', 2000, 'selfId 探测');
      await waitFor(
        () => channel.capabilities().notes.some((note) => note.includes('未配置 probeGroupId')),
        2000,
        '能力探测完成',
      );
      mock.injectRaw({
        post_type: 'meta_event',
        meta_event_type: 'heartbeat',
        self_id: '10000',
        status: { online: false, good: true },
      });
      await waitFor(() => channel.status().online === false, 2000, 'online 更新');
      await sleep(30);
      assert.equal(events.length, 0);
    });
  });

  it('onEvent 返回的取消订阅函数生效', async () => {
    await withPair({}, async ({ channel, mock, events }) => {
      const unsubscribe = channel.onEvent(() => {
        throw new Error('不应被调用');
      });
      unsubscribe();
      mock.injectMessage({ messageId: 'after-unsub' });
      await waitFor(() => events.length === 1, 2000, '录事件仍收到');
    });
  });
});

describe('OneBot11Channel：重连与静默期', () => {
  it('断线后自动重连，状态与时间戳如实反映', async () => {
    await withPair(
      { channel: { reconnect: { minDelayMs: 10, maxDelayMs: 20, jitter: 0, quietPeriodMs: 0 } } },
      async ({ channel, mock }) => {
        await waitFor(() => mock.connectionCount === 1, 2000, '首个连接');
        assert.equal(mock.dropConnections(), 1);
        await waitFor(() => mock.connectionCount >= 2, 3000, '重连成功');
        await waitFor(
          () => channel.status().state === 'connected' && channel.status().reconnectAttempt === 0,
          3000,
          '状态恢复 connected',
        );
        assert.equal(typeof channel.status().lastDisconnectedAt, 'number');
        assert.equal(typeof channel.status().lastConnectedAt, 'number');
      },
    );
  });

  it('重连后静默期 quietPeriodMs 会延后发送', async () => {
    await withPair(
      {
        channel: {
          echoTimeoutMs: 1000,
          reconnect: { minDelayMs: 10, maxDelayMs: 20, jitter: 0, quietPeriodMs: 120 },
        },
      },
      async ({ channel, mock }) => {
        await waitFor(() => mock.connectionCount === 1, 2000, '首个连接');
        mock.clearActions();
        mock.dropConnections();
        await waitFor(() => mock.connectionCount >= 2, 3000, '重连成功');
        await waitFor(() => channel.status().state === 'connected', 3000, '状态恢复');
        const startedAt = Date.now();
        const ack = await channel.send(outbound());
        const elapsed = Date.now() - startedAt;
        assert.equal(ack.status, 'ok');
        assert.equal(elapsed >= 60, true, `静默期内发送应被延后（实际 ${elapsed}ms）`);
      },
    );
  });

  it('断线时挂起的 send 立即 unknown，不等 echo 超时', async () => {
    await withPair({ channel: { echoTimeoutMs: 800 } }, async ({ channel, mock }) => {
      await waitFor(() => mock.connectionCount === 1, 2000, '首个连接');
      mock.setNoAckActions(['send_group_msg']);
      const startedAt = Date.now();
      const sending = channel.send(outbound());
      await sleep(30);
      mock.dropConnections();
      const ack = await sending;
      const elapsed = Date.now() - startedAt;
      assert.equal(ack.status, 'unknown');
      assert.equal(elapsed < 600, true, `断线应立即结算（实际 ${elapsed}ms）`);
    });
  });

  it('心跳超时触发主动断开并重连', async () => {
    const mock = new MockOneBot({ accessToken: 'test-token' });
    await mock.start();
    const channel = new OneBot11Channel({
      ...FAST_CHANNEL_OPTIONS,
      url: mock.url(),
      heartbeatTimeoutMs: 40,
      pingIntervalMs: 0,
      reconnect: { minDelayMs: 5, maxDelayMs: 10, jitter: 0, quietPeriodMs: 0 },
    });
    try {
      await channel.connect();
      await waitFor(() => mock.connectionCount >= 2, 3000, '心跳超时后重连');
    } finally {
      await channel.close();
      await mock.stop();
    }
  });
});
