/**
 * test/unit/channel 共用工具：等条件、起一对 mock 协议端 + 通道客户端。
 * 只做测试脚手架，不包含断言（不在 *.test.ts 里，不会被当成测试跑）。
 */

import type { InboundEvent } from '../../../src/contracts/index.js';
import { OneBot11Channel, type OneBot11ChannelOptions } from '../../../src/channel/onebot11/index.js';
import { MockOneBot, type MockOneBotOptions } from '../../mock/mock-onebot.js';

/** 轮询等待某个条件成立；超时抛错（带 label 便于定位）。 */
export async function waitFor<T>(
  check: () => T | undefined | false | null,
  timeoutMs = 3000,
  label = 'waitFor',
): Promise<T> {
  const startedAt = Date.now();
  for (;;) {
    const value = check();
    if (value !== undefined && value !== null && value !== false) return value as T;
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`${label} 超时（${timeoutMs}ms）`);
    }
    await sleep(5);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/** 测试默认参数：短超时/短退避，避免拖慢单测。 */
export const FAST_CHANNEL_OPTIONS: Omit<OneBot11ChannelOptions, 'url'> = {
  accessToken: 'test-token',
  echoTimeoutMs: 300,
  connectTimeoutMs: 2000,
  pingIntervalMs: 0,
  reconnect: { minDelayMs: 10, maxDelayMs: 60, jitter: 0, quietPeriodMs: 0 },
};

export interface PairOptions {
  mock?: MockOneBotOptions;
  /** 覆盖通道参数（url 由 mock 决定） */
  channel?: Partial<OneBot11ChannelOptions>;
  /** 是否自动 connect，默认 true */
  connect?: boolean;
}

export interface ChannelPair {
  mock: MockOneBot;
  channel: OneBot11Channel;
  /** 通道收到的事件（按顺序，测试直接断言这里） */
  events: InboundEvent[];
  close(): Promise<void>;
}

/**
 * 起 mock 协议端 + 通道客户端（已 connect），并订阅事件。
 * 调用方必须 `await pair.close()`（用 withPair 最省事）。
 */
export async function startPair(options: PairOptions = {}): Promise<ChannelPair> {
  const mock = new MockOneBot({ accessToken: 'test-token', selfId: '10000', ...(options.mock ?? {}) });
  await mock.start();
  const channel = new OneBot11Channel({
    ...FAST_CHANNEL_OPTIONS,
    url: mock.url(),
    ...(options.channel ?? {}),
  });
  const events: InboundEvent[] = [];
  channel.onEvent((event) => events.push(event));
  try {
    if (options.connect !== false) await channel.connect();
  } catch (error) {
    await channel.close().catch(() => undefined);
    await mock.stop().catch(() => undefined);
    throw error;
  }
  return {
    mock,
    channel,
    events,
    close: async (): Promise<void> => {
      await channel.close().catch(() => undefined);
      await mock.stop().catch(() => undefined);
    },
  };
}

/** 起一对并保证收尾（异常路径也关闭连接，防止测试互相拖挂）。 */
export async function withPair(
  options: PairOptions,
  run: (pair: ChannelPair) => Promise<void>,
): Promise<void> {
  const pair = await startPair(options);
  try {
    await run(pair);
  } finally {
    await pair.close();
  }
}
