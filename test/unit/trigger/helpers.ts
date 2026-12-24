import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InboundEvent } from '../../../src/contracts/index.js';
import { sessionKeyOf, ulid } from '../../../src/contracts/index.js';
import type { TriggerSection } from '../../../src/config/schema.js';

export function makeEvent(overrides: Partial<InboundEvent> = {}): InboundEvent {
  const kind = overrides.kind ?? 'group';
  const chatId = overrides.chatId ?? '100';
  return {
    id: overrides.id ?? ulid(),
    kind,
    chatId,
    sessionKey: overrides.sessionKey ?? sessionKeyOf(kind, chatId),
    messageId: overrides.messageId ?? ulid(),
    selfId: '999',
    ts: 1000,
    receivedAt: 1000,
    sender: { id: '1', role: 'member' },
    segments: [{ type: 'text', text: 'hi' }],
    plainText: overrides.plainText ?? 'hi',
    atMe: false,
    raw: {},
    ...overrides,
  };
}

/** 测试默认配置：私聊概率 1；群 gate 只开 @/回复我，@ 概率 1（默认不参与旁听）。 */
export function makeTriggerConfig(overrides: Partial<TriggerSection> = {}): TriggerSection {
  return {
    rulesDir: join(process.cwd(), 'no-such-rules-dir-t3'),
    hotReload: false,
    bufferSize: 200,
    dedupe: { windowMs: 300_000, maxEntries: 4096 },
    defaultPrivateProfile: 'private',
    profiles: {
      private: {
        gate: { private: true },
        rules: [],
        context: { windowMessages: 40, windowChars: 12_000, allowOlderLookup: false },
        reply: { probability: { normal: 1 } },
      },
      group: {
        gate: { mention: true, replyMe: true },
        rules: [],
        context: { windowMessages: 20, windowChars: 8000, allowOlderLookup: false },
        reply: { probability: { normal: 0, mention: 1, chimeIn: 1 } },
      },
    },
    groups: { '100': 'group' },
    ...overrides,
  } as TriggerSection;
}

export async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'stella-trigger-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** 在临时目录里写一个规则插件文件。 */
export async function writeRuleFile(dir: string, name: string, source: string): Promise<string> {
  const file = join(dir, `${name}.mjs`);
  await writeFile(file, source, 'utf8');
  return file;
}
