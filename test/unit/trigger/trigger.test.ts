import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createTrigger, BUILTIN_RULE_IDS, UNBOUND_PROFILE } from '../../../src/trigger/index.js';
import { MemoryDeadLetters } from '../../../src/reliability/index.js';
import { nullLogger } from '../../../src/log/logger.js';
import { MockClock } from '../../mock/mock-clock.js';
import { makeEvent, makeTriggerConfig, withTempDir, writeRuleFile } from './helpers.js';

const NOON = new Date(2026, 0, 15, 12, 0, 0).getTime();

function fixedClock(start = NOON): MockClock {
  return new MockClock({ start });
}

describe('触发管线：绑定、回声、去重、缓冲（阶段 0–3）', () => {
  it('群没有绑定 profile == 不处理（no-group-rule），但入历史缓冲（D-006/D9）', async () => {
    const clock = fixedClock();
    const trigger = await createTrigger({ config: makeTriggerConfig(), logger: nullLogger(), clock });
    const event = makeEvent({ chatId: '999', sessionKey: 'group:999', atMe: true });
    const decision = await trigger.decide(event);
    assert.equal(decision.respond, false);
    assert.equal(decision.reason, 'no-group-rule');
    assert.equal(decision.profileName, UNBOUND_PROFILE);
    assert.equal(decision.silenced, false);
    assert.equal(trigger.bufferSize('group:999'), 1, '未绑定群也要入缓冲');
    await trigger.close();
  });

  it('私聊绑定 defaultPrivateProfile；profile 缺失时记 no-profile', async () => {
    const trigger = await createTrigger({
      config: makeTriggerConfig({ profiles: {}, groups: {} }),
      logger: nullLogger(),
      clock: fixedClock(),
    });
    const decision = await trigger.decide(makeEvent({ kind: 'private', chatId: '7', sessionKey: 'private:7' }));
    assert.equal(decision.respond, false);
    assert.equal(decision.reason, 'no-profile');
    await trigger.close();
  });

  it('群绑定的 profile 不存在 == 不处理（no-profile）', async () => {
    const config = makeTriggerConfig({ groups: { '100': 'ghost' } });
    const trigger = await createTrigger({ config, logger: nullLogger(), clock: fixedClock() });
    const decision = await trigger.decide(makeEvent());
    assert.equal(decision.respond, false);
    assert.equal(decision.reason, 'no-profile');
    await trigger.close();
  });

  it('自身回声过滤：selfSent / sender.id === selfId', async () => {
    const trigger = await createTrigger({ config: makeTriggerConfig(), logger: nullLogger(), clock: fixedClock() });
    const fromMessageSent = await trigger.decide(makeEvent({ selfSent: true, messageId: 'a' }));
    assert.equal(fromMessageSent.reason, 'self-echo');
    const fromSelfId = await trigger.decide(
      makeEvent({ messageId: 'b', sender: { id: '999', role: 'member' }, atMe: true }),
    );
    assert.equal(fromSelfId.reason, 'self-echo');
    assert.equal(trigger.bufferSize('group:100'), 0, '自身回声不入缓冲');
    await trigger.close();
  });

  it('去重：同一 message_id 投递 3 次只处理 1 次（F4/F5）', async () => {
    const trigger = await createTrigger({ config: makeTriggerConfig(), logger: nullLogger(), clock: fixedClock() });
    const first = await trigger.decide(makeEvent({ messageId: 'dup-1', atMe: true }));
    assert.equal(first.respond, true);
    const second = await trigger.decide(makeEvent({ messageId: 'dup-1', atMe: true }));
    const third = await trigger.decide(makeEvent({ messageId: 'dup-1', atMe: true }));
    assert.equal(second.reason, 'duplicate');
    assert.equal(third.reason, 'duplicate');
    assert.equal(second.respond, false);
    assert.equal(trigger.bufferSize('group:100'), 1, '重复投递不重复入缓冲');
    await trigger.close();
  });

  it('历史缓冲：容量 trigger.bufferSize，超出丢最旧（200 条默认）', async () => {
    const config = makeTriggerConfig({ bufferSize: 3 });
    const trigger = await createTrigger({ config, logger: nullLogger(), clock: fixedClock() });
    for (let index = 1; index <= 5; index += 1) {
      await trigger.decide(makeEvent({ messageId: `m${index}`, plainText: `第${index}条` }));
    }
    const recent = trigger.recentEvents('group:100');
    assert.equal(recent.length, 3);
    assert.deepEqual(
      recent.map((event) => event.plainText),
      ['第3条', '第4条', '第5条'],
    );
    await trigger.close();
  });

  it('ACL：白名单非空时，非白名单/非 owner 不进入后续判断（仍入缓冲）', async () => {
    const trigger = await createTrigger({
      config: makeTriggerConfig(),
      policy: { whitelist: ['2'], owners: ['3'] },
      logger: nullLogger(),
      clock: fixedClock(),
    });
    const denied = await trigger.decide(makeEvent({ messageId: 'a', atMe: true }));
    assert.equal(denied.respond, false);
    assert.equal(denied.reason, 'not-whitelisted');
    assert.equal(trigger.bufferSize('group:100'), 1, 'ACL 拒绝也入缓冲（D9 全部缓存）');

    const allowed = await trigger.decide(makeEvent({ messageId: 'b', atMe: true, sender: { id: '2', role: 'member' } }));
    assert.equal(allowed.respond, true);
    const owner = await trigger.decide(makeEvent({ messageId: 'c', atMe: true, sender: { id: '3', role: 'owner' } }));
    assert.equal(owner.respond, true);
    await trigger.close();
  });

  it('白名单为空 = 不限制（默认配置下私聊/群能正常触发）', async () => {
    const trigger = await createTrigger({
      config: makeTriggerConfig(),
      policy: { whitelist: [] },
      logger: nullLogger(),
      clock: fixedClock(),
    });
    const decision = await trigger.decide(makeEvent({ atMe: true }));
    assert.equal(decision.respond, true);
    await trigger.close();
  });
});

describe('触发管线：入场门与概率（阶段 5–6）', () => {
  it('群里没 @ 没回复 → gate-closed（默认不参与旁听）', async () => {
    const trigger = await createTrigger({ config: makeTriggerConfig(), logger: nullLogger(), clock: fixedClock() });
    const decision = await trigger.decide(makeEvent());
    assert.equal(decision.respond, false);
    assert.equal(decision.reason, 'gate-closed');
    await trigger.close();
  });

  it('@我 打开入场门，概率规则命中 → respond', async () => {
    const trigger = await createTrigger({
      config: makeTriggerConfig(),
      logger: nullLogger(),
      clock: fixedClock(),
      rng: () => 0.5,
    });
    const decision = await trigger.decide(makeEvent({ atMe: true }));
    assert.equal(decision.respond, true);
    assert.equal(decision.ruleId, BUILTIN_RULE_IDS.probability);
    assert.equal(decision.reason, `score:${BUILTIN_RULE_IDS.probability}`);
    assert.equal(decision.score, 1);
    await trigger.close();
  });

  it('概率没掷中 → no-rule-hit（默认 @ 概率 0.90）', async () => {
    const config = makeTriggerConfig();
    const trigger = await createTrigger({
      config: {
        ...config,
        profiles: {
          ...config.profiles,
          group: {
            ...config.profiles['group']!,
            reply: { probability: { mention: 0.9, normal: 0 } },
          },
        },
      },
      logger: nullLogger(),
      clock: fixedClock(),
      rng: () => 0.95,
    });
    const decision = await trigger.decide(makeEvent({ atMe: true }));
    assert.equal(decision.respond, false);
    assert.equal(decision.reason, 'no-rule-hit');
    await trigger.close();
  });

  it('回复我（replyTo）也能打开入场门', async () => {
    const trigger = await createTrigger({
      config: makeTriggerConfig(),
      logger: nullLogger(),
      clock: fixedClock(),
      rng: () => 0.5,
    });
    const decision = await trigger.decide(makeEvent({ replyTo: { messageId: 'bot-msg' } }));
    assert.equal(decision.respond, true);
    await trigger.close();
  });

  it('旁听门按 profile.gate.eavesdrop 概率放行，概率用 chimeIn', async () => {
    const config = makeTriggerConfig();
    const eavesdropConfig = {
      ...config,
      profiles: {
        ...config.profiles,
        group: {
          ...config.profiles['group']!,
          gate: { mention: true, replyMe: true, eavesdrop: 1 },
        },
      },
    };
    const trigger = await createTrigger({
      config: eavesdropConfig,
      logger: nullLogger(),
      clock: fixedClock(),
      rng: () => 0.5,
    });
    const decision = await trigger.decide(makeEvent());
    assert.equal(decision.respond, true, 'eavesdrop=1 且 chimeIn=1 应放行');
    await trigger.close();
  });

  it('@ 必回（reply.atAlwaysReply=true）走 override，优先级高于概率', async () => {
    const config = makeTriggerConfig();
    const trigger = await createTrigger({
      config: {
        ...config,
        profiles: {
          ...config.profiles,
          group: {
            ...config.profiles['group']!,
            reply: { atAlwaysReply: true, probability: { mention: 0.01 } },
          },
        },
      },
      logger: nullLogger(),
      clock: fixedClock(),
      rng: () => 0.99,
    });
    const decision = await trigger.decide(makeEvent({ atMe: true }));
    assert.equal(decision.respond, true);
    assert.equal(decision.reason, `override:${BUILTIN_RULE_IDS.atAlwaysReply}`);
    await trigger.close();
  });
});

describe('触发管线：silence 与延迟/上下文（阶段 7–8）', () => {
  it('免打扰时段被 @ 也静默（silence 可压过 @，F9）', async () => {
    const clock = fixedClock(new Date(2026, 0, 15, 23, 45, 0).getTime());
    const config = makeTriggerConfig();
    const trigger = await createTrigger({
      config: {
        ...config,
        profiles: {
          ...config.profiles,
          group: {
            ...config.profiles['group']!,
            silence: { start: '23:30', end: '07:30', timezone: 'Asia/Shanghai', exemptMention: false },
          },
        },
      },
      logger: nullLogger(),
      clock,
    });
    const decision = await trigger.decide(makeEvent({ atMe: true }));
    assert.equal(decision.respond, false);
    assert.equal(decision.silenced, true);
    assert.equal(decision.reason, 'silence');
    assert.equal(decision.ruleId, BUILTIN_RULE_IDS.silence);
    await trigger.close();
  });

  it('exemptMention=true 时被 @ 不受静默', async () => {
    const clock = fixedClock(new Date(2026, 0, 15, 23, 45, 0).getTime());
    const config = makeTriggerConfig();
    const trigger = await createTrigger({
      config: {
        ...config,
        profiles: {
          ...config.profiles,
          group: {
            ...config.profiles['group']!,
            silence: { start: '23:30', end: '07:30', timezone: 'Asia/Shanghai', exemptMention: true },
          },
        },
      },
      logger: nullLogger(),
      clock,
      rng: () => 0.5,
    });
    const decision = await trigger.decide(makeEvent({ atMe: true }));
    assert.equal(decision.respond, true);
    assert.equal(decision.silenced, false);
    await trigger.close();
  });

  it('silence 窗口外正常触发', async () => {
    const clock = fixedClock(new Date(2026, 0, 15, 12, 0, 0).getTime());
    const config = makeTriggerConfig();
    const trigger = await createTrigger({
      config: {
        ...config,
        profiles: {
          ...config.profiles,
          group: {
            ...config.profiles['group']!,
            silence: { start: '23:30', end: '07:30', timezone: 'Asia/Shanghai', exemptMention: false },
          },
        },
      },
      logger: nullLogger(),
      clock,
      rng: () => 0.5,
    });
    const decision = await trigger.decide(makeEvent({ atMe: true }));
    assert.equal(decision.respond, true);
    await trigger.close();
  });

  it('delayMs 取 profile.delay 区间（可播种随机）', async () => {
    const config = makeTriggerConfig();
    const trigger = await createTrigger({
      config: {
        ...config,
        profiles: {
          ...config.profiles,
          group: { ...config.profiles['group']!, delay: { minMs: 100, maxMs: 200 } },
        },
      },
      logger: nullLogger(),
      clock: fixedClock(),
      rng: () => 0.5,
    });
    const decision = await trigger.decide(makeEvent({ atMe: true }));
    assert.equal(decision.respond, true);
    assert.equal(decision.delayMs, 150);
    await trigger.close();
  });

  it('不回复时 delayMs=0；context/profileName/ts 来自 profile 与时钟', async () => {
    const clock = fixedClock();
    const trigger = await createTrigger({
      config: makeTriggerConfig(),
      logger: nullLogger(),
      clock,
    });
    const decision = await trigger.decide(makeEvent());
    assert.equal(decision.respond, false);
    assert.equal(decision.delayMs, 0);
    assert.equal(decision.profileName, 'group');
    assert.deepEqual(decision.context, { windowMessages: 20, windowChars: 8000, allowOlderLookup: false });
    assert.equal(decision.ts, clock.now());
    await trigger.close();
  });
});

describe('触发管线：规则插件（动态 import、block/override/score、热重载）', () => {
  it('block 规则命中即拒', async () => {
    await withTempDir(async (dir) => {
      await writeRuleFile(
        dir,
        'blocker',
        `export default [{ id: 'blocker', priority: 1, kind: 'block', evaluate(ctx) { return { hit: true, reason: '命中禁用词' }; } }];`,
      );
      const config = makeTriggerConfig({ rulesDir: dir });
      config.profiles['group']!.rules = ['blocker'];
      const trigger = await createTrigger({ config, logger: nullLogger(), clock: fixedClock() });
      const decision = await trigger.decide(makeEvent({ atMe: true }));
      assert.equal(decision.respond, false);
      assert.equal(decision.reason, 'blocked:blocker');
      await trigger.close();
    });
  });

  it('override respond 强制回复，跳过概率', async () => {
    await withTempDir(async (dir) => {
      await writeRuleFile(
        dir,
        'force',
        `export default [{ id: 'force', priority: 1, kind: 'override', evaluate() { return { hit: true, reason: '老板发话', effect: 'respond' }; } }];`,
      );
      const config = makeTriggerConfig({ rulesDir: dir });
      config.profiles['group']!.rules = ['force'];
      const trigger = await createTrigger({
        config,
        logger: nullLogger(),
        clock: fixedClock(),
        rng: () => 0.99,
      });
      const decision = await trigger.decide(makeEvent({ atMe: true }));
      assert.equal(decision.respond, true);
      assert.equal(decision.reason, 'override:force');
      await trigger.close();
    });
  });

  it('override skip 强制不回', async () => {
    await withTempDir(async (dir) => {
      await writeRuleFile(
        dir,
        'skip',
        `export default [{ id: 'skip', priority: 1, kind: 'override', evaluate() { return { hit: true, reason: '这类不接', effect: 'skip' }; } }];`,
      );
      const config = makeTriggerConfig({ rulesDir: dir });
      config.profiles['group']!.rules = ['skip'];
      const trigger = await createTrigger({ config, logger: nullLogger(), clock: fixedClock() });
      const decision = await trigger.decide(makeEvent({ atMe: true }));
      assert.equal(decision.respond, false);
      assert.equal(decision.reason, 'skip:skip');
      await trigger.close();
    });
  });

  it('profile.rules 过滤：没列出的插件规则不执行', async () => {
    await withTempDir(async (dir) => {
      await writeRuleFile(
        dir,
        'r1',
        `export default [{ id: 'r1', priority: 1, kind: 'score', evaluate() { return { hit: true, reason: 'r1 命中', score: 1 }; } }];`,
      );
      await writeRuleFile(
        dir,
        'r2',
        `export default [{ id: 'r2', priority: 1, kind: 'block', evaluate() { return { hit: true, reason: 'r2 应当被过滤' }; } }];`,
      );
      const config = makeTriggerConfig({ rulesDir: dir });
      config.profiles['group']!.rules = ['r1'];
      const trigger = await createTrigger({ config, logger: nullLogger(), clock: fixedClock() });
      const decision = await trigger.decide(makeEvent({ atMe: true }));
      assert.equal(decision.respond, true);
      assert.equal(decision.reason, 'score:r1');
      assert.deepEqual(trigger.pluginRuleIds().sort(), ['r1', 'r2']);
      await trigger.close();
    });
  });

  it('规则抛错：记死信 + 继续后面的规则（F6）', async () => {
    await withTempDir(async (dir) => {
      await writeRuleFile(
        dir,
        'mixed',
        `export default [
          { id: 'boom', priority: 1, kind: 'score', evaluate() { throw new Error('规则内部炸了'); } },
          { id: 'ok', priority: 2, kind: 'score', evaluate() { return { hit: true, reason: '正常规则', score: 1 }; } },
        ];`,
      );
      const deadLetters = new MemoryDeadLetters();
      const config = makeTriggerConfig({ rulesDir: dir });
      config.profiles['group']!.rules = ['boom', 'ok'];
      const trigger = await createTrigger({
        config,
        logger: nullLogger(),
        clock: fixedClock(),
        deadLetters,
        rng: () => 0.99,
      });
      const decision = await trigger.decide(makeEvent({ atMe: true }));
      assert.equal(decision.respond, true);
      assert.equal(decision.reason, 'score:ok');
      assert.equal(deadLetters.letters.length, 1);
      assert.equal(deadLetters.letters[0]?.reason, 'rule-error');
      assert.equal((deadLetters.letters[0]?.payload as { ruleId: string }).ruleId, 'boom');
      await trigger.close();
    });
  });

  it('规则求值上下文含 recent（旧→新，含当前事件）', async () => {
    await withTempDir(async (dir) => {
      await writeRuleFile(
        dir,
        'inspect',
        `export default [{
          id: 'inspect', priority: 1, kind: 'score',
          evaluate(ctx) {
            const last = ctx.recent[ctx.recent.length - 1];
            throw new Error('recent=' + ctx.recent.length + ',lastIsCurrent=' + (last !== undefined && last.id === ctx.event.id) + ',profile=' + ctx.profileName);
          },
        }];`,
      );
      const deadLetters = new MemoryDeadLetters();
      const config = makeTriggerConfig({ rulesDir: dir });
      config.profiles['group']!.rules = ['inspect'];
      const trigger = await createTrigger({
        config,
        logger: nullLogger(),
        clock: fixedClock(),
        deadLetters,
        rng: () => 0.99,
      });
      // 先来一条不触发但入缓冲的消息，再 @ 我：规则看到的 recent 应为 2 条，最后的是当前事件
      await trigger.decide(makeEvent({ messageId: 'x' }));
      const decision = await trigger.decide(makeEvent({ messageId: 'y', atMe: true }));
      assert.equal(decision.respond, true, '规则抛错不影响内置概率规则继续跑');
      assert.equal(deadLetters.letters.length, 1);
      assert.match(deadLetters.letters[0]?.error?.message ?? '', /recent=2,lastIsCurrent=true,profile=group/);
      await trigger.close();
    });
  });

  it('reload() 直接调用即时生效（改文件后新规则生效）', async () => {
    await withTempDir(async (dir) => {
      const file = join(dir, 'hot.mjs');
      const config = makeTriggerConfig({ rulesDir: dir });
      config.profiles['group']!.rules = ['hot'];
      // 关掉内置概率，避免它的 score 干扰插件规则的分数断言
      config.profiles['group']!.reply = { probability: { normal: 0, mention: 0 } };
      await writeRuleFile(
        dir,
        'hot',
        `export default [{ id: 'hot', priority: 1, kind: 'score', evaluate() { return { hit: true, reason: 'v1', score: 1 }; } }];`,
      );
      const trigger = await createTrigger({ config, logger: nullLogger(), clock: fixedClock() });
      const v1 = await trigger.decide(makeEvent({ messageId: 'one', atMe: true }));
      assert.equal(v1.reason, 'score:hot');
      assert.equal(v1.score, 1);

      await writeRuleFile(
        dir,
        'hot',
        `export default [{ id: 'hot', priority: 1, kind: 'score', evaluate() { return { hit: true, reason: 'v2', score: 0.5 }; } }];`,
      );
      await trigger.reload();
      const v2 = await trigger.decide(makeEvent({ messageId: 'two', atMe: true }));
      assert.equal(v2.score, 0.5, 'reload 后应拿到新实现');
      assert.equal(file.endsWith('hot.mjs'), true);
      await trigger.close();
    });
  });

  it('fs.watch 热重载：改文件约 1s 内自动生效（真实 fs.watch）', async () => {
    await withTempDir(async (dir) => {
      const config = makeTriggerConfig({ rulesDir: dir });
      config.profiles['group']!.rules = ['live'];
      // 关掉内置概率：before 应为 no-rule-hit，重载后由插件规则命中
      config.profiles['group']!.reply = { probability: { normal: 0, mention: 0 } };
      await writeRuleFile(
        dir,
        'live',
        `export default [{ id: 'live', priority: 1, kind: 'score', evaluate() { return { hit: false }; } }];`,
      );
      const trigger = await createTrigger({
        config,
        logger: nullLogger(),
        clock: fixedClock(),
        hotReload: true,
        debounceMs: 300,
        rng: () => 0.99,
      });
      try {
        const before = await trigger.decide(makeEvent({ messageId: 'before', atMe: true }));
        assert.equal(before.reason, 'no-rule-hit');

        await writeRuleFile(
          dir,
          'live',
          `export default [{ id: 'live', priority: 1, kind: 'score', evaluate() { return { hit: true, reason: 'watched', score: 1 }; } }];`,
        );

        const deadline = Date.now() + 8000;
        let reloaded = false;
        let counter = 0;
        while (Date.now() < deadline) {
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
          counter += 1;
          const decision = await trigger.decide(makeEvent({ messageId: `poll-${counter}`, atMe: true }));
          if (decision.reason === 'score:live') {
            reloaded = true;
            break;
          }
        }
        assert.equal(reloaded, true, 'fs.watch + 去抖后应自动重载新规则');
      } finally {
        await trigger.close();
      }
    });
  });

  it('规则目录不存在时按无插件规则运行，不报错', async () => {
    const config = makeTriggerConfig({ rulesDir: join(process.cwd(), 'no-such-rules-dir-t3-2') });
    const trigger = await createTrigger({ config, logger: nullLogger(), clock: fixedClock() });
    assert.deepEqual(trigger.pluginRuleIds(), []);
    const decision = await trigger.decide(makeEvent({ atMe: true }));
    assert.equal(decision.respond, true, '内置概率规则仍生效');
    await trigger.close();
  });
});
