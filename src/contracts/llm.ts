/**
 * 模型端口（契约，T1 冻结）。见 design-v1 §9（H 组）。
 *
 * v1：DeepSeek / OpenAI 兼容 chat.completions，单一模型，工具循环 6 步上限。
 * 不流式（QQ 不需要），但 request 留 onDelta 口给未来后台面板（H5）。
 */

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatMessage {
  role: ChatRole;
  content: string;
  /** role='assistant' 时：本步发起的工具调用（OpenAI 兼容格式需要回传） */
  toolCalls?: LlmToolCall[];
  /** role='tool' 时必填：对应 tool_call id */
  toolCallId?: string;
  /** role='tool' 时填工具名，便于日志 */
  toolName?: string;
}

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** 发给模型的工具描述（已经是 JSON Schema） */
export interface LlmToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export type FinishReason = 'stop' | 'tool_calls' | 'length' | 'content_filter' | 'error';

export interface LlmResponse {
  content: string;
  toolCalls: LlmToolCall[];
  finishReason: FinishReason;
  usage?: LlmUsage;
  model?: string;
  raw?: unknown;
}

export interface LlmRequest {
  messages: ChatMessage[];
  tools?: LlmToolSpec[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  /** H5 留口：v1 实现可不调用 */
  onDelta?: (delta: string) => void;
}

export interface LlmPort {
  complete(request: LlmRequest, options?: { signal?: AbortSignal }): Promise<LlmResponse>;
}
