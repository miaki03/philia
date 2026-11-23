/**
 * 示例规则：按概率决定回不回（score 类）。
 *
 * 规则是纯函数：只读 ctx，不写文件、不发消息、不碰网络。
 * profile.rules 里写 'prob-group' 即启用本文件导出的规则。
 * 热重载：改完约 1s 生效（trigger.hotReload=true）。
 */

/** @type {import('../src/contracts/trigger.js').TriggerRule[]} */
export default [
  {
    id: 'prob-group',
    priority: 100,
    kind: 'score',
    evaluate(ctx) {
      const probability = ctx.profile.reply?.probability?.normal ?? 0.05;
      if (ctx.rng() < probability) {
        return { hit: true, reason: `随机命中 p=${probability}`, score: probability };
      }
      return { hit: false };
    },
  },
];
