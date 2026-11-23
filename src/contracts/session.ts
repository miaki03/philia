/**
 * 会话与身份（契约，T1 冻结）。
 *
 * sessionKey 是总线保序、WAL 分片、去重、日志串链的共同键：
 *   - 群聊: `group:<group_id>`
 *   - 私聊: `private:<user_id>`
 * 只在这里生成与解析，避免各模块自己拼字符串拼出不一致的键。
 */

export type ChatKind = 'group' | 'private';

/** 字符串别名，不做 branded type，避免队友写代码时到处 as。 */
export type SessionKey = string;

export function sessionKeyOf(kind: ChatKind, chatId: string | number): SessionKey {
  return `${kind}:${chatId}`;
}

export function parseSessionKey(key: SessionKey): { kind: ChatKind; chatId: string } {
  const index = key.indexOf(':');
  if (index <= 0) throw new Error(`非法 sessionKey: ${key}`);
  const kind = key.slice(0, index);
  if (kind !== 'group' && kind !== 'private') throw new Error(`非法 sessionKey 前缀: ${key}`);
  return { kind, chatId: key.slice(index + 1) };
}

/** 发送者视图：身份来自事件，白名单/owner 由路由层按配置补充。 */
export interface SenderView {
  id: string;
  nickname?: string;
  /** 群名片 */
  card?: string;
  role: 'owner' | 'admin' | 'member';
  /** 是否在 policy.whitelist 中；未知时为 undefined */
  whitelisted?: boolean;
  /** 是否为 policy.owners 之一 */
  owner?: boolean;
}

/** 会话视图：绑定到的 profile 名称由 trigger 决定。 */
export interface SessionView {
  key: SessionKey;
  kind: ChatKind;
  chatId: string;
  profileName: string;
}
