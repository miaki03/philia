/**
 * `pnpm dev:mock`（T5）：全离线演示。进程内起 mock 协议端 + mock LLM，
 * 跑真实链路：注入群消息 → 触发 → Reasoner(工具循环) → 拆段 → 发送 → echo 回执 → 落盘。
 *
 * 不需要真实 QQ / 协议端 / LLM key。用于验证装配是否接对，也作为 T6 e2e 的装配参考。
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MockOneBot } from '../../test/mock/mock-onebot.js';
import { MockLlm, text, toolCall } from '../../test/mock/mock-llm.js';
import { loadConfig } from '../config/index.js';
import { createOneBot11Channel } from '../channel/onebot11/index.js';
import { parseArgs } from './args.js';
import { startApp } from './main.js';

function extractText(params: Record<string, unknown>): string {
  const message = params['message'];
  if (typeof message === 'string') return message;
  if (Array.isArray(message)) {
    return message
      .map((segment) => {
        if (segment === null || typeof segment !== 'object') return '';
        const record = segment as { type?: string; data?: { text?: string } };
        return record.type === 'text' ? (record.data?.text ?? '') : `[${record.type ?? '?'}]`;
      })
      .join('');
  }
  return '';
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const configPath = args.values['config'] ?? 'config.mock.yaml';
  const config = await loadConfig(configPath);

  const mock = new MockOneBot({
    selfId: '10000',
    accessToken: config.channel.accessToken,
  });
  await mock.start();

  const channel = createOneBot11Channel({ ...config.channel, url: mock.url() });

  // 第一条消息：模型先调一次工具（info.selfStatus），再出文本；后续消息直接回文本
  const llm = new MockLlm([
    toolCall('info.selfStatus', {}),
    text('在的，怎么啦？'),
    ...Array.from({ length: 10 }, () => text('嗯，我在听。')),
  ]);

  const app = await startApp({ configPath, overrides: { channel, llm } });

  try {
    await mock.waitForConnections(1, 5000);
    app.logger.info('dev:mock 已就绪，注入群消息…');

    const event = mock.injectMessage({
      kind: 'group',
      chatId: '10001',
      senderId: '20001',
      nickname: '测试用户',
      card: '测试用户',
      text: 'Philia 在吗？',
      atSelf: true,
    });
    app.logger.info('已注入消息', { messageId: event.message_id, chatId: '10001' });

    // 轮询比 waitForAction 更好排错：超时时能把 mock 实际收到的 action 全打出来
    let action: (ReturnType<typeof mock.actions>[number]) | undefined;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      action = mock.actionsOf('send_group_msg')[0];
      if (action !== undefined) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (action === undefined) {
      console.error('没有等到 send_group_msg；mock 实际收到:', JSON.stringify(mock.actions(), null, 2));
      return 1;
    }
    const replyText = extractText(action.params);
    console.log('');
    console.log('=== dev:mock 结果 ===');
    console.log(`捕获发送动作: ${action.action}`);
    console.log(`机器人回复(段): ${replyText}`);
    console.log(`LLM 调用次数: ${llm.callCount}`);
    console.log(`mock 收到的 action 数: ${mock.actions().length}`);

    // 等落盘（memory.write 在发送前入队，但给一点时间）
    await new Promise((resolve) => setTimeout(resolve, 300));
    const sessionFile = join(config.app.dataDir, 'sessions', 'group_10001.jsonl');
    try {
      const content = await readFile(sessionFile, 'utf8');
      const count = content.trim() === '' ? 0 : content.trim().split('\n').length;
      console.log(`会话流已落盘: ${sessionFile}（${count} 条）`);
    } catch {
      console.log(`会话流未找到: ${sessionFile}`);
    }

    if (replyText.trim() === '') {
      console.error('没有抓到回复文本，演示失败');
      return 1;
    }
    return 0;
  } finally {
    await app.stop();
    await mock.stop();
  }
}

const isEntry =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntry) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    },
  );
}
