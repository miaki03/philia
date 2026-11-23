/**
 * 工具契约（契约，T1 冻结）。见 design-v1 §6。
 *
 * 工具 = LLM 能"申请"的动作：name/description/domain/risk/zod 参数 + handler。
 * zod schema 同时用于运行时校验和转 JSON Schema 给模型（转法在 agent 层，T4）。
 * 工具的 handler 不是直接执行——执行前必须过 Policy（见 policy.ts）。
 */

import type { z } from 'zod';
import type { InboundEvent } from './channel.js';
import type { ActionDomain, RiskLevel } from './policy.js';
import type { SessionKey } from './session.js';

export interface ToolContext {
  sessionKey: SessionKey;
  /** 触发本次对话的入站事件（工具可能需要 chatId/群信息） */
  event: InboundEvent;
  /** 发起者的 QQ（Policy 判定用） */
  requesterId: string;
  traceId: string;
  signal?: AbortSignal;
}

export interface ToolResult {
  ok: boolean;
  /** 回灌给模型的文本：成功是结果摘要，失败是错误说明 */
  content: string;
  /** 结构化数据（日志/工具间传递用，不回灌模型） */
  data?: unknown;
  errorCode?: string;
}

export interface ToolDefinition<S extends z.ZodTypeAny = z.ZodTypeAny> {
  /** 唯一名：`chat.reply` / `info.getGroupMember` / `memory.forget` */
  name: string;
  description: string;
  domain: ActionDomain;
  risk: RiskLevel;
  /**
   * 参数 schema。注意：用 `z.object({...})` 时所有字段的 `.describe()` 会进 JSON Schema，
   * 模型靠它决定怎么填。
   */
  parameters: S;
  handler(args: z.infer<S>, ctx: ToolContext): Promise<ToolResult>;
}

/** 类型擦除后的工具定义（注册表存放用）。 */
export type AnyToolDefinition = ToolDefinition<z.ZodTypeAny>;

/**
 * 定义工具时用它包一层，保留参数类型推断：
 *   export const replyTool = defineTool({ name: 'chat.reply', parameters: z.object({...}), handler(args, ctx) {...} });
 */
export function defineTool<S extends z.ZodTypeAny>(definition: ToolDefinition<S>): AnyToolDefinition {
  return definition as unknown as AnyToolDefinition;
}
