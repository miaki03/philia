/**
 * 授权与动作契约（契约，T1 冻结）。见 design-v1 §6。
 *
 * 动作分域：chat / info / memory / local。`local.*` v1 不注册，注册后默认拒绝。
 * LLM 只能"申请"动作，Policy 同步判定；拒绝原因回灌给模型，但不能绕过。
 */

import type { SessionKey } from './session.js';

export type ActionDomain = 'chat' | 'info' | 'memory' | 'local';

export type RiskLevel = 'low' | 'medium' | 'high';

export interface ActionRequest {
  /** 动作名：`chat.reply` / `info.getGroupMember` / `memory.forget` ... */
  name: string;
  domain: ActionDomain;
  risk: RiskLevel;
  args: unknown;
  sessionKey: SessionKey;
  /** 发起者 QQ（群成员或私聊对象） */
  requesterId: string;
  /** 关联的 LLM tool_call id，日志串链用 */
  toolCallId?: string;
}

export type PolicyCode =
  | 'allowed'
  | 'not-whitelisted'
  | 'high-risk'
  | 'domain-disabled'
  | 'cross-session'
  | 'owner-required'
  | 'invalid-args';

export type PolicyDecision =
  | { allow: true; code: 'allowed' }
  | { allow: false; code: Exclude<PolicyCode, 'allowed'>; reason: string };

export interface PolicyPort {
  check(request: ActionRequest): Promise<PolicyDecision>;
}
