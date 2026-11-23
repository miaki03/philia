/**
 * 示例规则：免打扰时段（override 类，命中即静默）。
 *
 * silence 可压过 @（design-v1 §5.3：@ 必回=否，silence 可覆盖）。
 * 时区 v1 只按本机本地时间算；跨时区需求等 v0.2。
 */

function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** @type {import('../src/contracts/trigger.js').TriggerRule[]} */
export default [
  {
    id: 'quiet-hours',
    priority: 10,
    kind: 'override',
    evaluate(ctx) {
      const window = ctx.profile.silence;
      if (window === undefined) return { hit: false };

      const nowMinutes = ctx.now.hour * 60 + ctx.now.minute;
      const start = toMinutes(window.start);
      const end = toMinutes(window.end);
      const inWindow = start <= end
        ? nowMinutes >= start && nowMinutes < end
        : nowMinutes >= start || nowMinutes < end;
      if (!inWindow) return { hit: false };

      // exemptMention=true 表示"被 @ 时不静默"；默认 false = @ 也静默
      if (ctx.event.atMe && window.exemptMention === true) {
        return { hit: false };
      }
      return { hit: true, reason: `免打扰时段 ${window.start}-${window.end}`, effect: 'silence' };
    },
  },
];
