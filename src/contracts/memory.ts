/**
 * 记忆契约（契约，T1 冻结）。见 design-v1 §7。
 *
 * 记忆只负责"存取"，不决定"看多久"——窗口策略在 trigger 的 ContextPolicy。
 * 先落 MemoryPort；方案甲（persona + 窗口）由 T4 实现，方案乙（三层 + memorize）
 * 是纯增量，不阻塞开工（D-014）。
 */

import type { SessionKey } from './session.js';

export type TranscriptRole = 'user' | 'assistant' | 'system';

/** 一条会话事件（sessions/<key>.jsonl 的一行）。 */
export interface TranscriptRecord {
  id: string;
  sessionKey: SessionKey;
  ts: number;
  role: TranscriptRole;
  text: string;
  /** 对应入站消息 id（assistant 记录可为空） */
  messageId?: string;
  senderId?: string;
}

export interface PersonaDoc {
  /** 自报家门用的显示名 */
  name: string;
  /** 人格正文（Markdown） */
  text: string;
  updatedAt: number;
}

/** 用户模型条目（方案乙用；方案甲可空实现）。 */
export interface MemoryNote {
  id: string;
  text: string;
  createdAt: number;
  sourceMessageId?: string;
  tags?: string[];
}

export interface UserModel {
  qq: string;
  aliases: string[];
  notes: MemoryNote[];
  updatedAt: number;
}

/** 轻量场景状态（方案乙用；1–3 字段，不做情绪引擎）。 */
export interface SceneState {
  mood?: string;
  /** 0..100 */
  energy?: number;
  present?: boolean;
  updatedAt: number;
}

export interface MemoryPort {
  loadPersona(): Promise<PersonaDoc>;
  savePersona(persona: PersonaDoc): Promise<void>;

  loadUser(qq: string): Promise<UserModel>;
  saveUser(user: UserModel): Promise<void>;

  appendTranscript(record: TranscriptRecord): Promise<void>;
  /** 取最近 limit 条（旧→新）；没有记录返回 [] */
  readRecent(sessionKey: SessionKey, limit: number): Promise<TranscriptRecord[]>;

  loadScene(sessionKey: SessionKey): Promise<SceneState>;
  saveScene(sessionKey: SessionKey, scene: SceneState): Promise<void>;
}

/**
 * 总线 `memory.write` 的载荷：由 Reasoner 产生、记忆模块（或 T5 装配层）消费。
 * 走总线而不是直接调用 MemoryPort，是为了保持"回合末写入"可审计、可重放。
 */
export type MemoryWriteRequest =
  | { kind: 'transcript'; record: TranscriptRecord }
  | { kind: 'user'; user: UserModel }
  | { kind: 'scene'; sessionKey: SessionKey; scene: SceneState };
