import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nullLogger } from '../../../src/log/logger.js';
import type { ActionRequest } from '../../../src/contracts/index.js';
import { createPolicy } from '../../../src/policy/index.js';
import { PolicySectionSchema } from '../../../src/config/schema.js';

function policyOf(overrides: Partial<ReturnType<typeof PolicySectionSchema.parse>> = {}) {
  const config = PolicySectionSchema.parse({
    owners: ['1'],
    whitelist: ['2'],
    ...overrides,
  });
  return createPolicy({ config, logger: nullLogger() });
}

function request(overrides: Partial<ActionRequest> = {}): ActionRequest {
  return {
    name: 'info.getGroupInfo',
    domain: 'info',
    risk: 'low',
    args: {},
    sessionKey: 'group:100',
    requesterId: '9',
    ...overrides,
  };
}

describe('Policy 分域与风险级', () => {
  it('低危 info 动作对未知用户放行', async () => {
    const decision = await policyOf().check(request());
    assert.equal(decision.allow, true);
  });

  it('中危动作未授权拒绝，白名单放行', async () => {
    const policy = policyOf();
    const unknown = await policy.check(request({ risk: 'medium' }));
    assert.equal(unknown.allow, false);
    assert.equal(unknown.allow === false ? unknown.code : '', 'not-whitelisted');

    const whitelisted = await policy.check(request({ risk: 'medium', requesterId: '2' }));
    assert.equal(whitelisted.allow, true);
  });

  it('高危动作只有 owner 放行', async () => {
    const policy = policyOf();
    const outsider = await policy.check(request({ risk: 'high' }));
    assert.equal(outsider.allow, false);
    assert.equal(outsider.allow === false ? outsider.code : '', 'owner-required');

    const owner = await policy.check(request({ risk: 'high', requesterId: '1' }));
    assert.equal(owner.allow, true);
  });

  it('local.* 即使 owner 也默认拒绝（v1 不注册）', async () => {
    const decision = await policyOf().check(
      request({ domain: 'local', risk: 'high', requesterId: '1', name: 'local.run' }),
    );
    assert.equal(decision.allow, false);
    assert.equal(decision.allow === false ? decision.code : '', 'domain-disabled');
  });

  it('localEnabled=true 且 owner 且不强制二次确认时放行（未来开关）', async () => {
    const policy = policyOf({ localEnabled: true, requireOwnerForHighRisk: false });
    const decision = await policy.check(
      request({ domain: 'local', risk: 'high', requesterId: '1', name: 'local.run' }),
    );
    assert.equal(decision.allow, true);
  });
});

describe('Policy 跨会话', () => {
  it('群会话不允许操作别的群', async () => {
    const decision = await policyOf().check(request({ args: { group_id: '999' } }));
    assert.equal(decision.allow, false);
    assert.equal(decision.allow === false ? decision.code : '', 'cross-session');
  });

  it('群会话操作当前群放行', async () => {
    const decision = await policyOf().check(request({ args: { group_id: '100' } }));
    assert.equal(decision.allow, true);
  });

  it('私聊不允许换 user_id', async () => {
    const policy = policyOf();
    const other = await policy.check(
      request({ sessionKey: 'private:5', args: { user_id: '6' }, domain: 'info' }),
    );
    assert.equal(other.allow, false);

    const same = await policy.check(
      request({ sessionKey: 'private:5', args: { user_id: '5' }, domain: 'info' }),
    );
    assert.equal(same.allow, true);
  });

  it('memory 动作只能作用于当前说话人', async () => {
    const policy = policyOf();
    const other = await policy.check(
      request({ domain: 'memory', name: 'memory.remember', requesterId: '2', args: { qq: '3' } }),
    );
    assert.equal(other.allow, false);
    assert.equal(other.allow === false ? other.code : '', 'cross-session');
  });
});
