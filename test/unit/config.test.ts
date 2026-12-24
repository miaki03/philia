import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ConfigError,
  configWarnings,
  expandEnvString,
  loadConfig,
  parseDotEnv,
} from '../../src/config/index.js';

const examplePath = resolve('config.example.yaml');
const fixture = (name: string): string => resolve('test/fixtures/config', name);

afterEach(() => {
  delete process.env['STELLA_TEST_WS_URL'];
});

describe('loadConfig', () => {
  it('示例配置可加载且默认值生效', async () => {
    const config = await loadConfig(examplePath, { envFile: false });
    assert.equal(config.app.name, 'stella');
    assert.equal(config.channel.type, 'onebot11');
    assert.equal(config.trigger.profiles['private']?.context.windowMessages, 40);
    assert.deepEqual(config.trigger.profiles['quiet-group']?.rules, ['prob-group', 'quiet-hours']);
    assert.equal(config.agent.maxSteps, 6);
    assert.equal(config.llm.temperature, 1.1);
    assert.equal(config.policy.localEnabled, false);
  });

  it('展开 ${ENV} 且环境变量优先于默认值', async () => {
    process.env['STELLA_TEST_WS_URL'] = 'ws://127.0.0.1:9999';
    const config = await loadConfig(fixture('env-placeholder.yaml'), { envFile: false });
    assert.equal(config.channel.url, 'ws://127.0.0.1:9999');
  });

  it('未定义的占位符报错并指出变量名', async () => {
    await assert.rejects(loadConfig(fixture('missing-env.yaml'), { envFile: false }), /STELLA_TEST_MISSING_ENV/);
  });

  it('未知字段被 strict 拒绝', async () => {
    await assert.rejects(
      loadConfig(fixture('unknown-key.yaml'), { envFile: false }),
      (error: unknown) => error instanceof ConfigError,
    );
  });

  it('缺少 channel 时报错', async () => {
    await assert.rejects(loadConfig(fixture('missing-channel.yaml'), { envFile: false }), /channel/);
  });

  it('配置文件不存在报 ConfigError', async () => {
    await assert.rejects(
      loadConfig(fixture('no-such-file.yaml'), { envFile: false }),
      (error: unknown) => error instanceof ConfigError,
    );
  });
});

describe('configWarnings', () => {
  it('示例配置会提示空 token / 空 apiKey / 空 owners', async () => {
    const config = await loadConfig(examplePath, { envFile: false });
    const warnings = configWarnings(config).join('\n');
    assert.match(warnings, /accessToken/);
    assert.match(warnings, /apiKey/);
    assert.match(warnings, /owners/);
  });
});

describe('env 工具', () => {
  it('expandEnvString 支持默认值', () => {
    assert.equal(expandEnvString('a-${MISSING_X:-fallback}-b', {}), 'a-fallback-b');
    assert.equal(expandEnvString('${ONLY}', { ONLY: 'v' }), 'v');
  });

  it('parseDotEnv 忽略注释与空行', () => {
    assert.deepEqual(parseDotEnv('# c\nA=1\n\nB="x y"\nbad-line\n'), { A: '1', B: 'x y' });
  });
});
