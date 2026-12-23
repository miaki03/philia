/**
 * Policy 实现（T4）：LLM 只能申请动作，是否放行由这里决定（design-v1 §6）。
 *
 * 判定顺序：分域 → 风险级 → 白名单/owner → 跨会话。
 * 默认拒绝：local.* v1 不注册恒拒；高危动作只有 owner 能放行（且要求 config 开关）。
 * 拒绝一律写 warn 日志，原因回灌模型（模型可以换一种方式解释，但不能绕过）。
 */

import type {
  ActionRequest,
  PolicyDecision,
  PolicyPort,
  RiskLevel,
} from '../contracts/index.js';
import type { Logger } from '../contracts/index.js';
import { parseSessionKey } from '../contracts/index.js';
import type { PolicySection } from '../config/schema.js';

export interface PolicyOptions {
  config: PolicySection;
  logger: Logger;
}

const CHAT_ID_KEYS = ['chatId', 'chat_id', 'group_id', 'groupId'] as const;
const USER_ID_KEYS = ['user_id', 'userId', 'qq'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 从 args 里找跨会话的 id（找得到就算，找不到返回 undefined）。 */
function foreignSessionId(args: unknown, sessionKey: string): string | undefined {
  if (!isRecord(args)) return undefined;
  const { kind, chatId } = parseSessionKey(sessionKey);

  for (const key of CHAT_ID_KEYS) {
    const value = args[key];
    if (typeof value === 'string' || typeof value === 'number') {
      if (String(value) !== chatId) return String(value);
      return undefined;
    }
  }
  if (kind === 'private') {
    for (const key of USER_ID_KEYS) {
      const value = args[key];
      if (typeof value === 'string' || typeof value === 'number') {
        // 私聊里 user_id 必须是被聊对象本人
        if (String(value) !== chatId) return String(value);
        return undefined;
      }
    }
  }
  return undefined;
}

export class Policy implements PolicyPort {
  private readonly owners: Set<string>;
  private readonly whitelist: Set<string>;
  private readonly config: PolicySection;
  private readonly logger: Logger;

  constructor(options: PolicyOptions) {
    this.config = options.config;
    this.logger = options.logger.child({ component: 'policy' });
    this.owners = new Set(this.config.owners);
    this.whitelist = new Set(this.config.whitelist);
  }

  async check(request: ActionRequest): Promise<PolicyDecision> {
    const decision = this.decide(request);
    if (!decision.allow) {
      this.logger.warn('动作被拒绝', {
        action: request.name,
        domain: request.domain,
        risk: request.risk,
        requesterId: request.requesterId,
        sessionKey: request.sessionKey,
        code: decision.code,
        reason: decision.reason,
      });
    }
    return decision;
  }

  private decide(request: ActionRequest): PolicyDecision {
    const isOwner = this.owners.has(request.requesterId);
    const isWhitelisted = this.whitelist.has(request.requesterId);
    const trusted = isOwner || isWhitelisted;
    const risk: RiskLevel = request.risk;

    // 1) 分域：local.* v1 不注册，注册后默认拒绝
    if (request.domain === 'local') {
      if (!this.config.localEnabled) {
        return {
          allow: false,
          code: 'domain-disabled',
          reason: '本机动作（local.*）在 v1 不开放；需要 owner 显式开启并注册工具。',
        };
      }
      if (!isOwner || this.config.requireOwnerForHighRisk) {
        return {
          allow: false,
          code: 'high-risk',
          reason: '本机动作属于高危动作，默认拒绝；只有 owner 显式放行才可执行。',
        };
      }
    }

    // 2) 风险级：高危只有 owner 能放行
    if (risk === 'high' && !isOwner) {
      return {
        allow: false,
        code: 'owner-required',
        reason: '高危动作默认拒绝（需要 owner 身份）。',
      };
    }

    // 3) 中危：需要白名单或 owner
    if (risk === 'medium' && !trusted) {
      return {
        allow: false,
        code: 'not-whitelisted',
        reason: '该动作需要白名单授权；未授权用户无法执行。',
      };
    }

    // 4) 跨会话：不允许借当前会话操作别的会话
    const foreign = foreignSessionId(request.args, request.sessionKey);
    if (foreign !== undefined) {
      return {
        allow: false,
        code: 'cross-session',
        reason: `跨会话动作被拒绝：目标 ${foreign} 不是当前会话。`,
      };
    }

    // 5) memory.* 只能操作当前说话人自己的模型
    if (request.domain === 'memory' && isRecord(request.args)) {
      for (const key of USER_ID_KEYS) {
        const value = request.args[key];
        if (typeof value === 'string' || typeof value === 'number') {
          if (String(value) !== request.requesterId) {
            return {
              allow: false,
              code: 'cross-session',
              reason: '记忆动作只能作用于当前说话人。',
            };
          }
          break;
        }
      }
    }

    return { allow: true, code: 'allowed' };
  }
}

export function createPolicy(options: PolicyOptions): PolicyPort {
  return new Policy(options);
}
