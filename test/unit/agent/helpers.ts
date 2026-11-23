/** T4 测试用的公共夹具（不属于任何测试文件，不会被执行）。 */

import type {
  ChannelPort,
  InboundEvent,
  MemoryPort,
  TranscriptRecord,
  TriggerDecision,
} from '../../../src/contracts/index.js';
import { PolicySectionSchema } from '../../../src/config/schema.js';

export function makeEvent(overrides: Partial<InboundEvent> = {}): InboundEvent {
  return {
    id: 'evt-1',
    kind: 'group',
    chatId: '100',
    sessionKey: 'group:100',
    messageId: 'm-1',
    selfId: '999',
    ts: 1_700_000_000_000,
    receivedAt: 1_700_000_000_100,
    sender: { id: '2', nickname: '小明', role: 'member' },
    segments: [{ type: 'text', text: '在吗' }],
    plainText: '在吗',
    atMe: true,
    raw: {},
    ...overrides,
  };
}

export function makeDecision(overrides: Partial<TriggerDecision> = {}): TriggerDecision {
  return {
    eventId: 'evt-1',
    sessionKey: 'group:100',
    respond: true,
    reason: 'score',
    silenced: false,
    delayMs: 0,
    context: { windowMessages: 40, windowChars: 12_000, allowOlderLookup: false },
    profileName: 'quiet-group',
    ts: 1_700_000_000_000,
    ...overrides,
  };
}

export function makePolicyConfig(overrides: Record<string, unknown> = {}) {
  return PolicySectionSchema.parse({ owners: ['1'], whitelist: ['1'], ...overrides });
}

export function stubMemory(records: TranscriptRecord[] = [], personaText = '人格正文'): MemoryPort {
  return {
    loadPersona: async () => ({ name: 'Philia', text: personaText, updatedAt: 0 }),
    savePersona: async () => undefined,
    loadUser: async (qq) => ({ qq, aliases: [], notes: [], updatedAt: 0 }),
    saveUser: async () => undefined,
    appendTranscript: async () => undefined,
    readRecent: async (_sessionKey, limit) => records.slice(-limit),
    loadScene: async () => ({ updatedAt: 0 }),
    saveScene: async () => undefined,
  };
}

/** 记录调用参数的假通道；返回值可通过 calls 队列定制。 */
export class FakeChannel implements ChannelPort {
  readonly calls: Array<{ action: string; params?: Record<string, unknown> }> = [];
  readonly sent: string[] = [];
  private readonly handler = new Map<string, (params: Record<string, unknown>) => unknown>();

  onAction(action: string, handler: (params: Record<string, unknown>) => unknown): this {
    this.handler.set(action, handler);
    return this;
  }

  async connect(): Promise<void> {}
  async close(): Promise<void> {}
  onEvent(): () => void {
    return () => undefined;
  }
  async send(): Promise<never> {
    throw new Error('FakeChannel 不支持发送');
  }
  async call<T = unknown>(action: string, params: Record<string, unknown> = {}): Promise<import('../../../src/contracts/index.js').ApiResponse<T>> {
    this.calls.push({ action, params });
    const handler = this.handler.get(action);
    if (handler === undefined) {
      return { status: 'failed', retcode: 1404, message: `未配置 ${action}` };
    }
    const result = handler(params);
    return { status: 'ok', retcode: 0, data: result as T };
  }
  status(): import('../../../src/contracts/index.js').ChannelStatus {
    return { state: 'connected', reconnectAttempt: 0 };
  }
  capabilities(): import('../../../src/contracts/index.js').ChannelCapabilities {
    return { groupHistory: false, friendHistory: false, messageSeq: false, selfSent: true, notes: [] };
  }
}
