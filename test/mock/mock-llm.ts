/**
 * 可脚本化的 LlmPort mock（T4，测试专用）。
 *
 * 用法：
 *   const llm = new MockLlm([toolCall('info.selfStatus', {}), text('在的')]);
 *   // reasoner 第一次请求会拿到工具调用，第二次拿到文本
 * 记录每次请求（llm.requests），便于断言上下文/工具 schema 是否正确传下去。
 */

import type { LlmPort, LlmRequest, LlmResponse, LlmToolCall } from '../../src/contracts/index.js';

export type ScriptedTurn = (request: LlmRequest, callIndex: number) => LlmResponse | Promise<LlmResponse>;

export class MockLlm implements LlmPort {
  readonly requests: LlmRequest[] = [];
  private readonly turns: ScriptedTurn[];

  constructor(turns: ScriptedTurn[] = []) {
    this.turns = [...turns];
  }

  enqueue(...turns: ScriptedTurn[]): this {
    this.turns.push(...turns);
    return this;
  }

  get callCount(): number {
    return this.requests.length;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    this.requests.push(request);
    const turn = this.turns.shift();
    if (turn === undefined) {
      throw new Error(`mock-llm: 没有更多脚本（第 ${this.requests.length} 次调用）`);
    }
    return turn(request, this.requests.length);
  }
}

/** 一步文本回复。 */
export function text(content: string, extra: Partial<LlmResponse> = {}): ScriptedTurn {
  return () => ({ content, toolCalls: [], finishReason: 'stop', ...extra });
}

/** 一步工具调用。 */
export function toolCall(
  name: string,
  args: Record<string, unknown>,
  id = `call_${Math.random().toString(36).slice(2, 10)}`,
): ScriptedTurn {
  const call: LlmToolCall = { id, name, arguments: args };
  return () => ({ content: '', toolCalls: [call], finishReason: 'tool_calls' });
}

/** 一组工具调用（同一轮多个）。 */
export function toolCalls(calls: Array<{ name: string; args: Record<string, unknown>; id?: string }>): ScriptedTurn {
  const mapped: LlmToolCall[] = calls.map((call, index) => ({
    id: call.id ?? `call_${index}_${Math.random().toString(36).slice(2, 8)}`,
    name: call.name,
    arguments: call.args,
  }));
  return () => ({ content: '', toolCalls: mapped, finishReason: 'tool_calls' });
}

/** 抛错的脚本（模拟超时/网络错误）。 */
export function throwTurn(error: Error): ScriptedTurn {
  return () => {
    throw error;
  };
}
