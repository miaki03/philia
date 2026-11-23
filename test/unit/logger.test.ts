import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createLogger, nullLogger } from '../../src/log/logger.js';

describe('logger', () => {
  it('输出一行一个 JSON，且带 level/msg/时间', () => {
    const lines: string[] = [];
    const logger = createLogger({ level: 'debug', sink: (line) => lines.push(line) });
    logger.info('hello', { component: 'test' });

    assert.equal(lines.length, 1);
    const record = JSON.parse(lines[0]!) as Record<string, unknown>;
    assert.equal(record['level'], 'info');
    assert.equal(record['msg'], 'hello');
    assert.equal(record['component'], 'test');
    assert.equal(typeof record['ts'], 'string');
  });

  it('child 合并固定字段，且按级别过滤', () => {
    const lines: string[] = [];
    const logger = createLogger({ level: 'warn', sink: (line) => lines.push(line) }).child({
      sessionKey: 'group:1',
    });
    logger.debug('hidden');
    logger.error('shown', { traceId: 't1' });

    assert.equal(lines.length, 1);
    const record = JSON.parse(lines[0]!) as Record<string, unknown>;
    assert.equal(record['sessionKey'], 'group:1');
    assert.equal(record['traceId'], 't1');
  });

  it('logContent=false 时正文脱敏', () => {
    const lines: string[] = [];
    const logger = createLogger({ level: 'debug', logContent: false, sink: (line) => lines.push(line) });
    logger.info('msg', { content: '秘密', text: '也秘密', other: 'ok' });

    const record = JSON.parse(lines[0]!) as Record<string, unknown>;
    assert.equal(record['content'], '[redacted]');
    assert.equal(record['text'], '[redacted]');
    assert.equal(record['other'], 'ok');
  });

  it('Error 字段被序列化', () => {
    const lines: string[] = [];
    const logger = createLogger({ level: 'debug', sink: (line) => lines.push(line) });
    logger.error('boom', { err: new Error('kaput') });

    const record = JSON.parse(lines[0]!) as Record<string, unknown>;
    assert.deepEqual(record['err'], {
      name: 'Error',
      message: 'kaput',
      stack: (record['err'] as { stack?: string }).stack,
    });
  });

  it('nullLogger 什么都不输出', () => {
    assert.doesNotThrow(() => nullLogger().child({ a: 1 }).info('x'));
  });
});
