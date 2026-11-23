/**
 * 工具注册表（T4）：注册、过滤、转 JSON Schema 给模型、执行前校验 + Policy。
 *
 * 执行顺序固定：找工具 → 是否启用 → 参数 zod 校验 → Policy → handler。
 * 任何一步失败都返回 ToolResult{ok:false}（内容会回灌给模型），不抛异常。
 */

import type {
  ActionRequest,
  AnyToolDefinition,
  InboundEvent,
  LlmToolSpec,
  Logger,
  PolicyDecision,
  PolicyPort,
  SessionKey,
  ToolResult,
} from '../../contracts/index.js';
import { zodToJsonSchema } from '../zod-schema.js';

export interface ToolExecuteContext {
  sessionKey: SessionKey;
  event: InboundEvent;
  requesterId: string;
  traceId: string;
  signal?: AbortSignal;
  toolCallId?: string;
}

export interface ToolExecution {
  result: ToolResult;
  /** 非空表示被 Policy 拦下（便于上层统计/日志） */
  policy?: PolicyDecision;
}

export interface ToolRegistryOptions {
  policy: PolicyPort;
  logger: Logger;
  /** 空数组 = 全部启用（config.agent.enabledTools） */
  enabledTools?: string[];
}

export class ToolRegistry {
  private readonly tools = new Map<string, AnyToolDefinition>();
  private readonly policy: PolicyPort;
  private readonly logger: Logger;
  private readonly enabled: string[];

  constructor(options: ToolRegistryOptions) {
    this.policy = options.policy;
    this.logger = options.logger.child({ component: 'tools' });
    this.enabled = options.enabledTools ?? [];
  }

  register(...definitions: AnyToolDefinition[]): this {
    for (const definition of definitions) {
      if (this.tools.has(definition.name)) {
        throw new Error(`工具重复注册: ${definition.name}`);
      }
      this.tools.set(definition.name, definition);
    }
    return this;
  }

  get(name: string): AnyToolDefinition | undefined {
    return this.tools.get(name);
  }

  names(): string[] {
    return [...this.tools.keys()];
  }

  isEnabled(name: string): boolean {
    return this.tools.has(name) && (this.enabled.length === 0 || this.enabled.includes(name));
  }

  enabledTools(): AnyToolDefinition[] {
    return [...this.tools.values()].filter((tool) => this.isEnabled(tool.name));
  }

  toLlmToolSpecs(): LlmToolSpec[] {
    return this.enabledTools().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: zodToJsonSchema(tool.parameters),
    }));
  }

  async execute(name: string, rawArgs: unknown, context: ToolExecuteContext): Promise<ToolExecution> {
    const tool = this.tools.get(name);
    if (tool === undefined) {
      return { result: { ok: false, content: `未知工具: ${name}`, errorCode: 'unknown-tool' } };
    }
    if (!this.isEnabled(name)) {
      return { result: { ok: false, content: `工具未启用: ${name}`, errorCode: 'tool-disabled' } };
    }

    const parsed = tool.parameters.safeParse(rawArgs);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ');
      this.logger.info('工具参数校验失败', { tool: name, traceId: context.traceId, detail });
      return { result: { ok: false, content: `参数不合法: ${detail}`, errorCode: 'invalid-args' } };
    }

    const request: ActionRequest = {
      name: tool.name,
      domain: tool.domain,
      risk: tool.risk,
      args: parsed.data,
      sessionKey: context.sessionKey,
      requesterId: context.requesterId,
      ...(context.toolCallId !== undefined ? { toolCallId: context.toolCallId } : {}),
    };
    const policyDecision = await this.policy.check(request);
    if (!policyDecision.allow) {
      return {
        result: {
          ok: false,
          content: `动作被拒绝（${policyDecision.code}）: ${policyDecision.reason}`,
          errorCode: policyDecision.code,
        },
        policy: policyDecision,
      };
    }

    try {
      const result = await tool.handler(parsed.data, {
        sessionKey: context.sessionKey,
        event: context.event,
        requesterId: context.requesterId,
        traceId: context.traceId,
        ...(context.signal !== undefined ? { signal: context.signal } : {}),
      });
      this.logger.debug('工具执行完成', {
        tool: name,
        traceId: context.traceId,
        ok: result.ok,
        errorCode: result.errorCode,
      });
      return { result };
    } catch (error) {
      this.logger.error('工具执行异常', { tool: name, traceId: context.traceId, err: error });
      return {
        result: {
          ok: false,
          content: `工具执行失败: ${error instanceof Error ? error.message : String(error)}`,
          errorCode: 'handler-error',
        },
      };
    }
  }
}
