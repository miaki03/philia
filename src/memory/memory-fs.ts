/**
 * MemoryPort 的文件实现（T4，方案甲/乙共用底层）。
 *
 * 布局（相对 memory.dir）：
 *   identity/<personaFile>   人格正文（Markdown，人可读可改）
 *   sessions/<key>.jsonl     会话事件流（append+fsync，容忍坏行）
 *   users/<qq>.json          用户模型（方案乙用；甲默认不写）
 *   scene/<key>.json         轻场景（方案乙用）
 *
 * 设计取舍：
 * - 只负责"存取"，窗口大小/看多久由 trigger 的 ContextPolicy 决定（D-007）。
 * - 会话流 append-only + fsync；读最近 N 条走文件尾部，避免整读。
 * - JSON 写用 tmp+rename 原子替换，避免半截文件。
 */

import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type {
  MemoryPort,
  MemoryNote,
  PersonaDoc,
  SceneState,
  SessionKey,
  TranscriptRecord,
  UserModel,
} from '../contracts/index.js';
import type { Logger } from '../contracts/index.js';
import type { MemorySection } from '../config/schema.js';

export const DEFAULT_PERSONA = [
  '你是 Philia，一个在 QQ 上聊天的伙伴。',
  '说话自然、简短，像真人聊天，不像客服；不敷衍，也不长篇大论。',
  '不确定的事就说不确定，不编造。',
].join('\n');

/** sessionKey → 文件安全名：`group:123` → `group_123`。 */
export function sanitizeKey(key: string): string {
  return key.replace(/[^A-Za-z0-9._-]/g, '_');
}

export interface FsMemoryOptions {
  config: MemorySection;
  logger: Logger;
  /** 基准目录（通常是进程 cwd）；config.dir 相对它 */
  baseDir?: string;
  /** 可注入时钟，测试用 */
  now?: () => number;
}

const TAIL_BYTES = 512 * 1024;

export class FsMemory implements MemoryPort {
  private readonly dir: string;
  private readonly personaFile: string;
  private readonly logger: Logger;
  private readonly now: () => number;

  constructor(options: FsMemoryOptions) {
    const base = options.baseDir ?? process.cwd();
    this.dir = join(base, options.config.dir);
    this.personaFile = options.config.personaFile;
    this.logger = options.logger.child({ component: 'memory' });
    this.now = options.now ?? Date.now;
  }

  private get identityDir(): string {
    return join(this.dir, 'identity');
  }

  private get sessionsDir(): string {
    return join(this.dir, 'sessions');
  }

  private get usersDir(): string {
    return join(this.dir, 'users');
  }

  private get sceneDir(): string {
    return join(this.dir, 'scene');
  }

  private sessionPath(sessionKey: SessionKey): string {
    return join(this.sessionsDir, `${sanitizeKey(sessionKey)}.jsonl`);
  }

  private userPath(qq: string): string {
    return join(this.usersDir, `${sanitizeKey(qq)}.json`);
  }

  private scenePath(sessionKey: SessionKey): string {
    return join(this.sceneDir, `${sanitizeKey(sessionKey)}.json`);
  }

  private async ensureDir(dir: string): Promise<void> {
    await mkdir(dir, { recursive: true });
  }

  private async appendLine(filePath: string, line: string): Promise<void> {
    await this.ensureDir(dirname(filePath));
    const handle = await open(filePath, 'a');
    try {
      await handle.write(line + '\n');
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  private async writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
    await this.ensureDir(dirname(filePath));
    const tmp = `${filePath}.tmp-${process.pid}-${this.now()}`;
    await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
    try {
      await rename(tmp, filePath);
    } catch (error) {
      await unlink(tmp).catch(() => undefined);
      throw error;
    }
  }

  private async readJson<T>(filePath: string): Promise<T | undefined> {
    let text: string;
    try {
      text = await readFile(filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    try {
      return JSON.parse(text) as T;
    } catch (error) {
      this.logger.warn('记忆文件 JSON 损坏，按空处理', { filePath, err: error });
      return undefined;
    }
  }

  private async readTailLines(filePath: string, maxLines: number): Promise<string[]> {
    let fileStat;
    try {
      fileStat = await stat(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const start = Math.max(0, fileStat.size - TAIL_BYTES);
    const length = fileStat.size - start;
    if (length <= 0) return [];

    const handle = await open(filePath, 'r');
    let text: string;
    try {
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, start);
      text = buffer.toString('utf8');
    } finally {
      await handle.close();
    }
    if (start > 0) {
      // 丢弃可能被截断的首行
      const newline = text.indexOf('\n');
      text = newline >= 0 ? text.slice(newline + 1) : '';
    }
    return text.split('\n').filter((line) => line.trim() !== '').slice(-maxLines);
  }

  async loadPersona(): Promise<PersonaDoc> {
    const filePath = join(this.identityDir, this.personaFile);
    let text: string;
    try {
      text = await readFile(filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return { name: 'Philia', text: DEFAULT_PERSONA, updatedAt: 0 };
    }
    const name = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? 'Philia';
    return { name, text, updatedAt: (await stat(filePath)).mtimeMs };
  }

  async savePersona(persona: PersonaDoc): Promise<void> {
    await this.ensureDir(this.identityDir);
    const filePath = join(this.identityDir, this.personaFile);
    await writeFile(filePath, persona.text, 'utf8');
  }

  async loadUser(qq: string): Promise<UserModel> {
    const stored = await this.readJson<Partial<UserModel>>(this.userPath(qq));
    return {
      qq,
      aliases: Array.isArray(stored?.aliases) ? stored.aliases.filter((a) => typeof a === 'string') : [],
      notes: Array.isArray(stored?.notes)
        ? stored.notes.filter((note): note is MemoryNote => typeof note?.text === 'string' && typeof note?.id === 'string')
        : [],
      updatedAt: typeof stored?.updatedAt === 'number' ? stored.updatedAt : 0,
    };
  }

  async saveUser(user: UserModel): Promise<void> {
    await this.writeJsonAtomic(this.userPath(user.qq), { ...user, updatedAt: this.now() });
  }

  async appendTranscript(record: TranscriptRecord): Promise<void> {
    await this.appendLine(this.sessionPath(record.sessionKey), JSON.stringify(record));
  }

  async readRecent(sessionKey: SessionKey, limit: number): Promise<TranscriptRecord[]> {
    if (limit <= 0) return [];
    const lines = await this.readTailLines(this.sessionPath(sessionKey), limit);
    const records: TranscriptRecord[] = [];
    for (const line of lines) {
      try {
        records.push(JSON.parse(line) as TranscriptRecord);
      } catch {
        this.logger.warn('会话记录坏行已跳过', { sessionKey });
      }
    }
    return records;
  }

  async loadScene(sessionKey: SessionKey): Promise<SceneState> {
    const stored = await this.readJson<Partial<SceneState>>(this.scenePath(sessionKey));
    return {
      ...(typeof stored?.mood === 'string' ? { mood: stored.mood } : {}),
      ...(typeof stored?.energy === 'number' ? { energy: stored.energy } : {}),
      ...(typeof stored?.present === 'boolean' ? { present: stored.present } : {}),
      updatedAt: typeof stored?.updatedAt === 'number' ? stored.updatedAt : 0,
    };
  }

  async saveScene(sessionKey: SessionKey, scene: SceneState): Promise<void> {
    await this.writeJsonAtomic(this.scenePath(sessionKey), { ...scene, updatedAt: this.now() });
  }
}

export function createFsMemory(options: FsMemoryOptions): MemoryPort {
  return new FsMemory(options);
}
