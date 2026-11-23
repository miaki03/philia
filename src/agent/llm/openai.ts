/**
 * OpenAI 兼容的 LLM 客户端（T4）。DeepSeek / OpenAI / 其他兼容网关都走这个形状：
 * POST {baseUrl}/chat/completions，Bearer 鉴权，tools 用 function calling。
 *
 * 不引 SDK：只要 JSON 进 JSON 出，Node 自带 fetch 足够；少一层供应链。
 * 超时用 AbortController；外部 signal（reasoner 取消）会一起中断。
 */

import type {
  ChatMessage,
  FinishReason,
  LlmPort,
  LlmRequest,
  LlmResponse,
  LlmToolCall,
  LlmUsage,
  Logger,
} from '../../contracts/index.js';
import { ulid } from '../../contracts/index.js';

export class LlmHttpError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = 'LlmHttpError';
    this.status = status;
    this.body = body;
  }
}

export class LlmTimeoutError extends Error {
  constructor(message = 'LLM 请求超时') {
    super(message);
    this.name = 'LlmTimeoutError';
  }
}

export interface OpenAiCompatibleOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  logger: Logger;
  /** 测试注入；默认全局 fetch */
  fetchImpl?: typeof fetch;
}

interface ApiToolCall {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface ApiChoice {
  message?: { content?: string | null; tool_calls?: ApiToolCall[] };
  finish_reason?: string;
}

interface ApiResponse {
  choices?: ApiChoice[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  model?: string;
}

function safeJsonObject(text: string | undefined): Record<string, unknown> {
  if (text === undefined || text === '') return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function mapFinishReason(reason: string | undefined): FinishReason {
  switch (reason) {
    case 'stop':
      return 'stop';
    case 'tool_calls':
    case 'function_call':
      return 'tool_calls';
    case 'length':
      return 'length';
    case 'content_filter':
      return 'content_filter';
    default:
      return 'error';
  }
}

function toApiMessages(messages: ChatMessage[]): unknown[] {
  return messages.map((message) => {
    if (message.role === 'assistant' && message.toolCalls !== undefined && message.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: message.content === '' ? null : message.content,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        })),
      };
    }
    if (message.role === 'tool') {
      return { role: 'tool', tool_call_id: message.toolCallId ?? '', content: message.content };
    }
    return { role: message.role, content: message.content };
  });
}

export class OpenAiCompatibleLlm implements LlmPort {
  private readonly options: OpenAiCompatibleOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly logger: Logger;

  constructor(options: OpenAiCompatibleOptions) {
    this.options = options;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.logger = options.logger.child({ component: 'llm' });
  }

  async complete(request: LlmRequest, options: { signal?: AbortSignal } = {}): Promise<LlmResponse> {
    const timeoutMs = request.timeoutMs ?? this.options.timeoutMs ?? 60_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new LlmTimeoutError()), timeoutMs);
    const onExternalAbort = (): void => controller.abort(options.signal?.reason);
    options.signal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      const url = `${this.options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
      const body: Record<string, unknown> = {
        model: this.options.model,
        messages: toApiMessages(request.messages),
        temperature: request.temperature ?? this.options.temperature ?? 1.1,
        max_tokens: request.maxTokens ?? this.options.maxTokens,
        stream: false,
      };
      if (request.tools !== undefined && request.tools.length > 0) {
        body['tools'] = request.tools.map((tool) => ({
          type: 'function',
          function: { name: tool.name, description: tool.description, parameters: tool.parameters },
        }));
        body['tool_choice'] = 'auto';
      }

      this.logger.debug('LLM 请求', {
        model: this.options.model,
        messages: request.messages.length,
        tools: request.tools?.length ?? 0,
      });

      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(this.options.apiKey !== '' ? { authorization: `Bearer ${this.options.apiKey}` } : {}),
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) {
          const reason = controller.signal.reason;
          if (reason instanceof LlmTimeoutError) throw reason;
          throw new Error(`LLM 请求被取消: ${reason instanceof Error ? reason.message : String(reason)}`);
        }
        throw error;
      }

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new LlmHttpError(`LLM 接口返回 ${response.status}`, response.status, text.slice(0, 2000));
      }

      const payload = (await response.json()) as ApiResponse;
      const choice = payload.choices?.[0];
      if (choice === undefined) {
        this.logger.warn('LLM 响应没有 choices', { model: payload.model });
        return { content: '', toolCalls: [], finishReason: 'error' };
      }

      const toolCalls: LlmToolCall[] = (choice.message?.tool_calls ?? []).map((call) => ({
        id: call.id ?? ulid(),
        name: call.function?.name ?? '',
        arguments: safeJsonObject(call.function?.arguments),
      }));
      const usage: LlmUsage | undefined =
        payload.usage !== undefined
          ? {
              promptTokens: payload.usage.prompt_tokens,
              completionTokens: payload.usage.completion_tokens,
              totalTokens: payload.usage.total_tokens,
            }
          : undefined;

      this.logger.info('LLM 响应', {
        finishReason: choice.finish_reason,
        toolCalls: toolCalls.length,
        promptTokens: usage?.promptTokens,
        completionTokens: usage?.completionTokens,
      });

      return {
        content: choice.message?.content ?? '',
        toolCalls,
        finishReason: mapFinishReason(choice.finish_reason),
        ...(usage !== undefined ? { usage } : {}),
        ...(payload.model !== undefined ? { model: payload.model } : {}),
      };
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}

export function createOpenAiCompatibleLlm(options: OpenAiCompatibleOptions): LlmPort {
  return new OpenAiCompatibleLlm(options);
}
