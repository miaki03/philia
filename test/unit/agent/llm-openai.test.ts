import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nullLogger } from '../../../src/log/logger.js';
import type { LlmRequest } from '../../../src/contracts/index.js';
import { LlmHttpError, LlmTimeoutError, OpenAiCompatibleLlm } from '../../../src/agent/llm/openai.js';

interface Captured {
  url: string;
  init: RequestInit;
}

function makeLlm(fetchImpl: typeof fetch): OpenAiCompatibleLlm {
  return new OpenAiCompatibleLlm({
    baseUrl: 'https://api.example.com/v1/',
    apiKey: 'key-1',
    model: 'm',
    temperature: 0.5,
    maxTokens: 128,
    timeoutMs: 1000,
    logger: nullLogger(),
    fetchImpl,
  });
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('OpenAiCompatibleLlm', () => {
  it('请求形状正确并解析文本/工具调用/用量', async () => {
    let captured: Captured | undefined;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      captured = { url: String(url), init: init ?? {} };
      return jsonResponse({
        model: 'm',
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                { id: 'call-1', type: 'function', function: { name: 'info.selfStatus', arguments: '{"a":1}' } },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      });
    }) as unknown as typeof fetch;

    const llm = makeLlm(fetchImpl);
    const request: LlmRequest = {
      messages: [
        { role: 'system', content: 's' },
        { role: 'user', content: 'u' },
      ],
    };
    const response = await llm.complete(request);

    assert.equal(captured?.url, 'https://api.example.com/v1/chat/completions');
    const headers = captured?.init.headers as Record<string, string>;
    assert.equal(headers['authorization'], 'Bearer key-1');
    const body = JSON.parse(String(captured?.init.body)) as Record<string, unknown>;
    assert.equal(body['model'], 'm');
    assert.equal(body['temperature'], 0.5);
    assert.equal(body['max_tokens'], 128);
    assert.equal(body['stream'], false);

    assert.equal(response.finishReason, 'tool_calls');
    assert.equal(response.toolCalls[0]?.name, 'info.selfStatus');
    assert.deepEqual(response.toolCalls[0]?.arguments, { a: 1 });
    assert.equal(response.usage?.promptTokens, 5);
  });

  it('tools 转 function calling 格式', async () => {
    let captured: Captured | undefined;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      captured = { url: String(url), init: init ?? {} };
      return jsonResponse({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
    }) as unknown as typeof fetch;

    await makeLlm(fetchImpl).complete({
      messages: [{ role: 'user', content: 'u' }],
      tools: [{ name: 'info.selfStatus', description: '查状态', parameters: { type: 'object', properties: {} } }],
    });

    const body = JSON.parse(String(captured?.init.body)) as {
      tools?: Array<{ type: string; function: { name: string } }>;
      tool_choice?: string;
    };
    assert.equal(body.tools?.[0]?.type, 'function');
    assert.equal(body.tools?.[0]?.function.name, 'info.selfStatus');
    assert.equal(body.tool_choice, 'auto');
  });

  it('assistant tool_calls 与 tool 消息按协议回传', async () => {
    let captured: Captured | undefined;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      captured = { url: String(url), init: init ?? {} };
      return jsonResponse({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
    }) as unknown as typeof fetch;

    await makeLlm(fetchImpl).complete({
      messages: [
        { role: 'assistant', content: '', toolCalls: [{ id: 'call-1', name: 'x', arguments: { a: 1 } }] },
        { role: 'tool', content: '结果', toolCallId: 'call-1', toolName: 'x' },
      ],
    });

    const messages = (JSON.parse(String(captured?.init.body)) as { messages: Array<Record<string, unknown>> }).messages;
    assert.equal(messages[0]?.['content'], null);
    const toolCalls = messages[0]?.['tool_calls'] as Array<{ id: string; function: { arguments: string } }>;
    assert.equal(toolCalls[0]?.id, 'call-1');
    assert.equal(toolCalls[0]?.function.arguments, '{"a":1}');
    assert.equal(messages[1]?.['role'], 'tool');
    assert.equal(messages[1]?.['tool_call_id'], 'call-1');
  });

  it('HTTP 失败抛 LlmHttpError 并带状态码', async () => {
    const fetchImpl = (async () => jsonResponse({ error: 'bad key' }, 401)) as unknown as typeof fetch;
    await assert.rejects(
      makeLlm(fetchImpl).complete({ messages: [{ role: 'user', content: 'u' }] }),
      (error: unknown) => error instanceof LlmHttpError && error.status === 401,
    );
  });

  it('超时抛 LlmTimeoutError', async () => {
    const fetchImpl = ((url: string | URL | Request, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      })) as unknown as typeof fetch;

    await assert.rejects(
      makeLlm(fetchImpl).complete({ messages: [{ role: 'user', content: 'u' }], timeoutMs: 10 }),
      LlmTimeoutError,
    );
  });
});
