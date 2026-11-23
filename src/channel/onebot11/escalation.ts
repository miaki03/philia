/**
 * EscalationPort 空实现（B7）：视觉/UI 操作是最后手段，v1 只留端口不欠债。
 *
 * `available=false`：Policy 对 `local.*` 的默认拒绝不受影响；
 * 上层调用 escalate() 不抛错（只记 warn），避免因为"没实现"打断主链路。
 */

import type { EscalationPort, Logger } from '../../contracts/index.js';
import { nullLogger } from '../../log/logger.js';

export class NoopEscalation implements EscalationPort {
  readonly available = false;
  private readonly logger: Logger;

  constructor(logger: Logger = nullLogger()) {
    this.logger = logger.child({ component: 'escalation' });
  }

  async escalate(reason: string, context: Record<string, unknown>): Promise<void> {
    this.logger.warn('Escalation 不可用（v1 空实现），已忽略请求', {
      reason,
      contextKeys: Object.keys(context),
    });
  }
}

export function createNoopEscalation(logger?: Logger): NoopEscalation {
  return new NoopEscalation(logger);
}
