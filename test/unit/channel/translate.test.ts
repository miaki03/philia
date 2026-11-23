import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isUlid } from '../../../src/contracts/index.js';
import {
  isMessagePostType,
  isSupportedMessageType,
  parseMessageField,
  toInboundEvent,
} from '../../../src/channel/onebot11/translate.js';
import type { OneBot11RawEvent } from '../../../src/channel/onebot11/types.js';

const NOW = 1_700_000_000_123;

function groupEvent(overrides: Record<string, unknown> = {}): OneBot11RawEvent {
  return {
    post_type: 'message',
    message_type: 'group',
    sub_type: 'normal',
    time: 1_700_000_000,
    self_id: 10000,
    message_id: 4242,
    group_id: 123456,
    user_id: 654321,
    message: [{ type: 'text', data: { text: '在吗' } }],
    sender: { user_id: 654321, nickname: '小明', card: '小明明', role: 'admin' },
    ...overrides,
  };
}

describe('toInboundEvent：群消息', () => {
  it('数组格式消息归一化出完整 InboundEvent', () => {
    const raw = groupEvent();
    const event = toInboundEvent(raw, { selfId: '10000', now: NOW });
    assert.equal(event !== undefined, true);
    const ev = event!;
    assert.equal(ev.kind, 'group');
    assert.equal(ev.chatId, '123456');
    assert.equal(ev.sessionKey, 'group:123456');
    assert.equal(ev.messageId, '4242');
    assert.equal(ev.selfId, '10000');
    assert.equal(ev.ts, 1_700_000_000_000);
    assert.equal(ev.receivedAt, NOW);
    assert.equal(isUlid(ev.id), true, '事件 id 必须是 ULID');
    assert.deepEqual(ev.sender, { id: '654321', nickname: '小明', card: '小明明', role: 'admin' });
    assert.deepEqual(ev.segments, [{ type: 'text', text: '在吗' }]);
    assert.equal(ev.plainText, '在吗');
    assert.equal(ev.atMe, false);
    assert.equal(ev.selfSent, undefined);
    assert.equal(ev.raw, raw, 'raw 保留原始事件引用');
  });

  it('CQ 码字符串消息也能解析', () => {
    const event = toInboundEvent(
      groupEvent({ message: '[CQ:at,qq=10000] 早' }),
      { selfId: '10000', now: NOW },
    );
    assert.deepEqual(event?.segments, [
      { type: 'at', qq: '10000' },
      { type: 'text', text: ' 早' },
    ]);
    assert.equal(event?.atMe, true);
    assert.equal(event?.plainText, '@10000 早');
  });

  it('message 缺失时回退 raw_message（CQ 字符串）', () => {
    const raw = groupEvent();
    delete (raw as { message?: unknown }).message;
    raw.raw_message = '回退';
    const event = toInboundEvent(raw, { selfId: '10000', now: NOW });
    assert.equal(event?.plainText, '回退');
  });

  it('@ 机器人 → atMe=true；@全体成员不算 atMe', () => {
    const atMe = toInboundEvent(
      groupEvent({ message: [{ type: 'at', data: { qq: '10000' } }, { type: 'text', data: { text: 'hi' } }] }),
      { selfId: '10000', now: NOW },
    );
    assert.equal(atMe?.atMe, true);
    const atAll = toInboundEvent(
      groupEvent({ message: [{ type: 'at', data: { qq: 'all' } }] }),
      { selfId: '10000', now: NOW },
    );
    assert.equal(atAll?.atMe, false);
  });

  it('回复机器人的消息 → replyTo 且 atMe=true（无需 @ 段）', () => {
    const event = toInboundEvent(
      groupEvent({ message: [{ type: 'reply', data: { id: '777' } }, { type: 'text', data: { text: '记得吗' } }] }),
      { selfId: '10000', now: NOW, selfMessageIds: new Set(['777']) },
    );
    assert.deepEqual(event?.replyTo, { messageId: '777' });
    assert.equal(event?.atMe, true);
  });

  it('回复别人的消息 → replyTo.senderId 从最近消息表补全，不误判 atMe', () => {
    const replySenders = new Map([['555', '999']]);
    const event = toInboundEvent(
      groupEvent({ message: [{ type: 'reply', data: { id: '555' } }] }),
      { selfId: '10000', now: NOW, replySenders },
    );
    assert.deepEqual(event?.replyTo, { messageId: '555', senderId: '999' });
    assert.equal(event?.atMe, false);
  });

  it('sender 角色越界值回落 member，缺 role 也回落 member', () => {
    const weird = toInboundEvent(groupEvent({ sender: { user_id: 1, role: 'superman' } }), { now: NOW });
    assert.equal(weird?.sender.role, 'member');
    const missing = toInboundEvent(groupEvent({ sender: { user_id: 1 } }), { now: NOW });
    assert.equal(missing?.sender.role, 'member');
  });

  it('message_id 缺失时生成 ULID，不让去重键变空', () => {
    const raw = groupEvent();
    delete (raw as { message_id?: unknown }).message_id;
    const event = toInboundEvent(raw, { now: NOW });
    assert.equal(isUlid(event!.messageId), true);
  });

  it('time 缺失 → ts 回退 receivedAt；time 是毫秒时按毫秒处理', () => {
    const noTime = toInboundEvent(groupEvent({ time: undefined }), { now: NOW });
    assert.equal(noTime?.ts, NOW);
    const msTime = toInboundEvent(groupEvent({ time: 1_700_000_000_123 }), { now: NOW });
    assert.equal(msTime?.ts, 1_700_000_000_123);
  });
});

describe('toInboundEvent：私聊与 message_sent', () => {
  it('私聊归一化为 private:<user_id>', () => {
    const raw: OneBot11RawEvent = {
      post_type: 'message',
      message_type: 'private',
      sub_type: 'friend',
      time: 1_700_000_000,
      self_id: 10000,
      message_id: 9,
      user_id: 888,
      message: '私聊消息',
      sender: { user_id: 888, nickname: '好友' },
    };
    const event = toInboundEvent(raw, { selfId: '10000', now: NOW });
    assert.equal(event?.kind, 'private');
    assert.equal(event?.chatId, '888');
    assert.equal(event?.sessionKey, 'private:888');
    assert.equal(event?.sender.role, 'member');
    assert.equal(event?.plainText, '私聊消息');
    assert.equal(event?.atMe, false);
  });

  it('message_sent 标记 selfSent=true', () => {
    const event = toInboundEvent(groupEvent({ post_type: 'message_sent' }), {
      selfId: '10000',
      now: NOW,
    });
    assert.equal(event?.selfSent, true);
  });
});

describe('toInboundEvent：不处理的事件', () => {
  it('非消息 post_type 返回 undefined', () => {
    assert.equal(toInboundEvent({ post_type: 'meta_event', meta_event_type: 'heartbeat' }), undefined);
    assert.equal(toInboundEvent({ post_type: 'notice' }), undefined);
    assert.equal(toInboundEvent({ post_type: 'request' }), undefined);
  });

  it('不支持的消息类型（频道等）返回 undefined', () => {
    assert.equal(toInboundEvent({ post_type: 'message', message_type: 'guild' }), undefined);
    assert.equal(toInboundEvent({ post_type: 'message' }), undefined);
  });

  it('POST_TYPE 判定工具', () => {
    assert.equal(isMessagePostType('message'), true);
    assert.equal(isMessagePostType('message_sent'), true);
    assert.equal(isMessagePostType('notice'), false);
    assert.equal(isSupportedMessageType('group'), true);
    assert.equal(isSupportedMessageType('private'), true);
    assert.equal(isSupportedMessageType('discuss'), false);
  });
});

describe('parseMessageField', () => {
  it('数组 > CQ 字符串 > raw_message 的优先级', () => {
    assert.deepEqual(parseMessageField({ message: [{ type: 'text', data: { text: '数组' } }] }), [
      { type: 'text', text: '数组' },
    ]);
    assert.deepEqual(parseMessageField({ message: 'CQ', raw_message: '不该用' }), [
      { type: 'text', text: 'CQ' },
    ]);
    assert.deepEqual(parseMessageField({ raw_message: '回退' }), [{ type: 'text', text: '回退' }]);
    assert.deepEqual(parseMessageField({}), []);
  });
});
