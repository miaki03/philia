import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LruDedupe } from '../../../src/reliability/index.js';

describe('LruDedupe（入站去重，D-013）', () => {
  it('首见 true，窗口内重复 false', () => {
    const dedupe = new LruDedupe({ windowMs: 300_000, maxEntries: 4096 });
    assert.equal(dedupe.firstSeen('group:1:m1', 1000), true);
    assert.equal(dedupe.firstSeen('group:1:m1', 1001), false);
    assert.equal(dedupe.firstSeen('group:1:m1', 300_999), false);
    assert.equal(dedupe.size(), 1);
  });

  it('窗口按首见起算，重复命中不续命', () => {
    const dedupe = new LruDedupe({ windowMs: 300_000, maxEntries: 4096 });
    assert.equal(dedupe.firstSeen('k', 0), true);
    // 250s 重复：不续命，首见仍是 0
    assert.equal(dedupe.firstSeen('k', 250_000), false);
    // 300s 整：窗口已过，重新算首次
    assert.equal(dedupe.firstSeen('k', 300_000), true);
    // 新一轮的首见是 300s
    assert.equal(dedupe.firstSeen('k', 599_999), false);
  });

  it('不同键互不影响（组合键含 chatId）', () => {
    const dedupe = new LruDedupe({ windowMs: 300_000, maxEntries: 4096 });
    assert.equal(dedupe.firstSeen('group:1:m1', 0), true);
    assert.equal(dedupe.firstSeen('group:2:m1', 0), true);
    assert.equal(dedupe.firstSeen('private:1:m1', 0), true);
  });

  it('超过 maxEntries 淘汰最老的首见项', () => {
    const dedupe = new LruDedupe({ windowMs: 300_000, maxEntries: 3 });
    assert.equal(dedupe.firstSeen('a', 0), true);
    assert.equal(dedupe.firstSeen('b', 1), true);
    assert.equal(dedupe.firstSeen('c', 2), true);
    assert.equal(dedupe.size(), 3);
    // 第 4 个进来前先淘汰最老的 a
    assert.equal(dedupe.firstSeen('d', 3), true);
    assert.equal(dedupe.size(), 3);
    assert.equal(dedupe.firstSeen('a', 4), true, 'a 被淘汰后重新算首次（本次再淘汰 b）');
    assert.equal(dedupe.firstSeen('c', 4), false, 'c 还在窗口内');
    assert.equal(dedupe.firstSeen('d', 4), false, 'd 还在窗口内');
    assert.equal(dedupe.firstSeen('e', 5), true, '再入新键会挤掉 c');
    assert.equal(dedupe.firstSeen('c', 5), true, 'c 已被挤出，重新算首次');
  });

  it('过期项不占容量：过窗口后可重新加入', () => {
    const dedupe = new LruDedupe({ windowMs: 1000, maxEntries: 2 });
    assert.equal(dedupe.firstSeen('a', 0), true);
    assert.equal(dedupe.firstSeen('b', 0), true);
    assert.equal(dedupe.firstSeen('c', 5000), true, 'a/b 都过期，c 可入');
    assert.equal(dedupe.size(), 1);
  });
});
