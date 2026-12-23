/**
 * Reasoner（T4）：把触发决策变成一次"LLM ⇄ 工具"的对话，产出要发的文本。
 *
 * 边界（design-v1 §3）：Reasoner 只产出文本 + 动作，不直接发消息；
 * 拆段/频率/延迟/回执归 Egress。工具执行统一走 ToolRegistry（内含 Policy）。
 *
 * 失败策略（F7）：LLM 超时/空回复/工具循环超限 → 静默 + 记录 reason，不阻塞其它会话。
 */

import type {
  ChatMessage,
  InboundEvent,
  Logger,
  LlmPort,
  LlmResponse,
  MemoryPort,
  PersonaDoc,
  RespondRequest,
  RespondResult,
  TranscriptRecord,
  TriggerDecision,
} from '../contracts/index.js';
import type { ToolRegistry } from './tools/registry.js';

export interface ReasonerOptions {
  llm: LlmPort;
  tools: ToolRegistry;
  memory: MemoryPort;
  logger: Logger;
  /** 工具循环上限（config.agent.maxSteps，设计值 6） */
  maxSteps: number;
  temperature?: number;
  timeoutMs?: number;
  /** 可注入时钟（测试用） */
  now?: () => number;
}

interface UsageAccumulator {
  promptTokens: number;
  completionTokens: number;
}

function isTimeoutError(error: unknown): boolean {
  if (error instanceof Error) {
    return error.name === 'LlmTimeoutError' || error.name === 'TimeoutError' || error.name === 'AbortError';
  }
  return false;
}

/** 从最新往回凑字符预算，返回按时间正序的记录。 */
export function trimRecordsByChars(records: TranscriptRecord[], windowChars: number): TranscriptRecord[] {
  const kept: TranscriptRecord[] = [];
  let chars = 0;
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index]!;
    // 防御：坏行/旧格式（text 不是字符串）跳过，不让一条脏数据打断整轮回复
    if (typeof record.text !== 'string') continue;
    const cost = record.text.length + 1;
    if (kept.length > 0 && chars + cost > windowChars) break;
    kept.push(record);
    chars += cost;
  }
  return kept.reverse();
}

export class Reasoner {
  private readonly options: ReasonerOptions;
  private readonly logger: Logger;
  private readonly now: () => number;

  constructor(options: ReasonerOptions) {
    this.options = options;
    this.logger = options.logger.child({ component: 'reasoner' });
    this.now = options.now ?? Date.now;
  }

  async respond(request: RespondRequest, signal?: AbortSignal): Promise<RespondResult> {
    const { event, decision } = request;
    const sessionKey = event.sessionKey;
    const usage: UsageAccumulator = { promptTokens: 0, completionTokens: 0 };

    const persona = await this.options.memory.loadPersona();
    const messages = await this.buildMessages(event, decision, persona);
    const toolSpecs = this.options.tools.toLlmToolSpecs();

    for (let step = 1; step <= this.options.maxSteps; step += 1) {
      let response: LlmResponse;
      try {
        response = await this.options.llm.complete(
          {
            messages,
            ...(toolSpecs.length > 0 ? { tools: toolSpecs } : {}),
            ...(this.options.temperature !== undefined ? { temperature: this.options.temperature } : {}),
            ...(this.options.timeoutMs !== undefined ? { timeoutMs: this.options.timeoutMs } : {}),
          },
          signal !== undefined ? { signal } : {},
        );
      } catch (error) {
        const timedOut = isTimeoutError(error);
        this.logger.warn(timedOut ? 'LLM 超时，静默' : 'LLM 调用失败，静默', {
          sessionKey,
          traceId: event.id,
          step,
          err: error,
        });
        return this.silence(event, timedOut ? 'llm-timeout' : 'llm-error', step, usage);
      }

      if (response.usage !== undefined) {
        usage.promptTokens += response.usage.promptTokens ?? 0;
        usage.completionTokens += response.usage.completionTokens ?? 0;
      }

      if (response.toolCalls.length === 0) {
        const text = response.content.trim();
        if (text === '') {
          this.logger.info('LLM 空回复，静默', { sessionKey, traceId: event.id, steps: step });
          return this.silence(event, 'empty', step, usage);
        }
        return {
          requestEventId: event.id,
          sessionKey,
          text,
          action: 'reply',
          reason: 'llm',
          steps: step,
          ...this.usageOf(usage),
        };
      }

      messages.push({
        role: 'assistant',
        content: response.content,
        toolCalls: response.toolCalls,
      });
      this.logger.debug('LLM 请求工具', {
        sessionKey,
        traceId: event.id,
        step,
        tools: response.toolCalls.map((call) => call.name),
      });

      for (const call of response.toolCalls) {
        const execution = await this.options.tools.execute(call.name, call.arguments, {
          sessionKey,
          event,
          requesterId: event.sender.id,
          traceId: event.id,
          toolCallId: call.id,
          ...(signal !== undefined ? { signal } : {}),
        });
        const content = execution.result.ok
          ? execution.result.content
          : `ERROR(${execution.result.errorCode ?? 'unknown'}): ${execution.result.content}`;
        messages.push({ role: 'tool', content, toolCallId: call.id, toolName: call.name });
      }
    }

    this.logger.warn('工具循环达到上限，静默', {
      sessionKey,
      traceId: event.id,
      maxSteps: this.options.maxSteps,
    });
    return this.silence(event, 'max-steps', this.options.maxSteps, usage);
  }

  private async buildMessages(
    event: InboundEvent,
    decision: TriggerDecision,
    persona: PersonaDoc,
  ): Promise<ChatMessage[]> {
    const recent = await this.options.memory.readRecent(event.sessionKey, decision.context.windowMessages);
    const trimmed = trimRecordsByChars(recent, decision.context.windowChars);
    const messages: ChatMessage[] = [
      { role: 'system', content: this.systemPrompt(persona) },
      ...trimmed.map(
        (record): ChatMessage => ({
          role: record.role === 'assistant' ? 'assistant' : 'user',
          content: record.text,
        }),
      ),
      { role: 'user', content: this.currentUserContent(event) },
    ];
    return messages;
  }

  private systemPrompt(persona: PersonaDoc): string {
    const time = new Date(this.now()).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
    return [
      persona.text.trim(),
      '',
      '你在 QQ 上回复一条消息。规则：',
      '- 只输出要发出去的文本本身，不要"我说："前缀，不要解释、分析或思考过程。',
      '- 像真人聊天：短句、口语化；除非对方明确要求，不要分点列清单。',
      '- 需要事实（群信息/成员信息）时先用工具查，不要编造。',
      '- 只用下面提供的上下文；不要假装记得没提供的信息。',
      `当前时间：${time}`,
    ].join('\n');
  }

  private currentUserContent(event: InboundEvent): string {
    const text = event.plainText.trim();
    if (event.kind === 'group') {
      const name = event.sender.card ?? event.sender.nickname ?? event.sender.id;
      return `[${name}]: ${text}`;
    }
    return text;
  }

  private silence(
    event: InboundEvent,
    reason: string,
    steps: number,
    usage: UsageAccumulator,
  ): RespondResult {
    return {
      requestEventId: event.id,
      sessionKey: event.sessionKey,
      text: '',
      action: 'silence',
      reason,
      steps,
      ...this.usageOf(usage),
    };
  }

  private usageOf(usage: UsageAccumulator): Pick<RespondResult, 'usage'> {
    if (usage.promptTokens === 0 && usage.completionTokens === 0) return {};
    return {
      usage: {
        ...(usage.promptTokens > 0 ? { promptTokens: usage.promptTokens } : {}),
        ...(usage.completionTokens > 0 ? { completionTokens: usage.completionTokens } : {}),
      },
    };
  }
}

export function createReasoner(options: ReasonerOptions): Reasoner {
  return new Reasoner(options);
}
