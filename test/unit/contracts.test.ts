import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isUlid, parseSessionKey, sessionKeyOf, ulid, ulidTime } from '../../src/contracts/index.js';

describe('ulid', () => {
  it('生成 26 字符合法 ID', () => {
    const id = ulid();
    assert.equal(id.length, 26);
    assert.equal(isUlid(id), true);
  });

  it('同一毫秒内批量生成不重复', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 5000; i += 1) ids.add(ulid());
    assert.equal(ids.size, 5000);
  });

  it('内嵌时间戳可解出', () => {
    const now = Date.now();
    const id = ulid(now);
    assert.equal(ulidTime(id), now);
  });

  it('非法字符串不被误判', () => {
    assert.equal(isUlid('not-a-ulid'), false);
    assert.equal(isUlid('I'.repeat(26)), false); // Crockford 不含 I
    assert.equal(ulidTime('nope'), undefined);
  });
});

describe('sessionKey', () => {
  it('群聊与私聊可往返解析', () => {
    assert.equal(sessionKeyOf('group', 123456), 'group:123456');
    assert.equal(sessionKeyOf('private', '789'), 'private:789');
    assert.deepEqual(parseSessionKey('group:123456'), { kind: 'group', chatId: '123456' });
    assert.deepEqual(parseSessionKey('private:789'), { kind: 'private', chatId: '789' });
  });

  it('非法 key 抛错', () => {
    assert.throws(() => parseSessionKey('nokey'));
    assert.throws(() => parseSessionKey('room:1'));
  });
});
