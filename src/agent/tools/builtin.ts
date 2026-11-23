/**
 * v1 内置工具（T4）。
 *
 * 工具 = LLM 能申请的动作；真正执行前已经过 Policy（见 registry）。
 * v1 只注册 info.* 与 memory.*；local.* 不注册（design-v1 §6）。
 * chat.* 不需要工具：模型最终输出的文本由 Egress 负责发送，避免同一条消息发两遍。
 */

import { z } from 'zod';
import type {
  AnyToolDefinition,
  ChannelPort,
  Logger,
  MemoryPort,
  MemoryNote,
  ToolContext,
  ToolResult,
} from '../../contracts/index.js';
import { defineTool } from '../../contracts/index.js';
import { ulid } from '../../contracts/index.js';

export interface BuiltinToolDeps {
  channel: ChannelPort;
  memory: MemoryPort;
  logger: Logger;
  now?: () => number;
  /** 每个用户最多保留多少条记忆（超出挤掉最旧） */
  userNotesLimit?: number;
}

function ok(content: string, data?: unknown): ToolResult {
  return { ok: true, content, ...(data !== undefined ? { data } : {}) };
}

function fail(content: string, errorCode: string): ToolResult {
  return { ok: false, content, errorCode };
}

function resolveGroupId(groupId: string | undefined, ctx: ToolContext): string | undefined {
  if (groupId !== undefined && groupId !== '') return groupId;
  return ctx.event.kind === 'group' ? ctx.event.chatId : undefined;
}

export function createBuiltinTools(deps: BuiltinToolDeps): AnyToolDefinition[] {
  const now = deps.now ?? Date.now;
  const notesLimit = deps.userNotesLimit ?? 50;

  const getGroupInfo = defineTool({
    name: 'info.getGroupInfo',
    description: '查询一个群的基本信息（群名、成员数）。默认查当前群。',
    domain: 'info',
    risk: 'low',
    parameters: z.object({
      groupId: z.string().regex(/^\d+$/).optional().describe('群号；不填=当前群'),
    }),
    async handler(args, ctx) {
      const groupId = resolveGroupId(args.groupId, ctx);
      if (groupId === undefined) return fail('当前不是群聊，也未提供 groupId', 'invalid-args');
      const response = await deps.channel.call<{ group_id: number; group_name: string; member_count: number }>(
        'get_group_info',
        { group_id: Number(groupId) },
      );
      if (response.status !== 'ok' || response.data === undefined) {
        return fail(`查询群信息失败: ${response.message ?? response.retcode}`, 'channel-error');
      }
      const data = response.data;
      return ok(`群 ${data.group_name}（${data.group_id}），成员 ${data.member_count} 人`, data);
    },
  });

  const getGroupMember = defineTool({
    name: 'info.getGroupMember',
    description: '查询群成员的昵称/群名片/角色（需提供群号和 QQ 号）。',
    domain: 'info',
    risk: 'low',
    parameters: z.object({
      groupId: z.string().regex(/^\d+$/).optional().describe('群号；不填=当前群'),
      userId: z.string().regex(/^\d+$/).describe('要查询的 QQ 号'),
    }),
    async handler(args, ctx) {
      const groupId = resolveGroupId(args.groupId, ctx);
      if (groupId === undefined) return fail('当前不是群聊，也未提供 groupId', 'invalid-args');
      const response = await deps.channel.call<{ nickname?: string; card?: string; role?: string }>(
        'get_group_member_info',
        { group_id: Number(groupId), user_id: Number(args.userId), no_cache: true },
      );
      if (response.status !== 'ok' || response.data === undefined) {
        return fail(`查询群成员失败: ${response.message ?? response.retcode}`, 'channel-error');
      }
      const data = response.data;
      const name = data.card !== undefined && data.card !== '' ? data.card : (data.nickname ?? args.userId);
      return ok(`${name}（${args.userId}），角色 ${data.role ?? '未知'}`, data);
    },
  });

  const selfStatus = defineTool({
    name: 'info.selfStatus',
    description: '查询机器人自己当前在协议端的在线状态。',
    domain: 'info',
    risk: 'low',
    parameters: z.object({}),
    async handler() {
      const response = await deps.channel.call<{ online?: boolean; good?: boolean }>('get_status', {});
      if (response.status !== 'ok') {
        return fail(`查询状态失败: ${response.message ?? response.retcode}`, 'channel-error');
      }
      const data = response.data ?? {};
      return ok(`在线: ${String(data.online ?? '未知')}，状态正常: ${String(data.good ?? '未知')}`, data);
    },
  });

  const remember = defineTool({
    name: 'memory.remember',
    description: '记住关于当前说话人的一条信息（一句话，别记无关紧要的内容）。',
    domain: 'memory',
    risk: 'low',
    parameters: z.object({
      text: z.string().min(1).max(500).describe('要记住的一句话事实，例如：用户下周三生日'),
      tags: z.array(z.string().max(20)).max(5).optional().describe('可选标签，如 生日/偏好'),
    }),
    async handler(args, ctx) {
      const user = await deps.memory.loadUser(ctx.requesterId);
      const note: MemoryNote = {
        id: ulid(now()),
        text: args.text,
        createdAt: now(),
        ...(ctx.event.messageId !== '' ? { sourceMessageId: ctx.event.messageId } : {}),
        ...(args.tags !== undefined ? { tags: args.tags } : {}),
      };
      user.notes = [...user.notes, note].slice(-notesLimit);
      await deps.memory.saveUser(user);
      return ok(`已记住：${args.text}`, { noteId: note.id, noteCount: user.notes.length });
    },
  });

  const forget = defineTool({
    name: 'memory.forget',
    description: '删除记忆：给 noteId 删单条，不给则清空当前说话人的全部记忆。高危动作，仅 owner 可用。',
    domain: 'memory',
    risk: 'high',
    parameters: z.object({
      noteId: z.string().optional().describe('要删除的记忆条目 id；不填=清空全部'),
    }),
    async handler(args, ctx) {
      const user = await deps.memory.loadUser(ctx.requesterId);
      if (args.noteId !== undefined) {
        const before = user.notes.length;
        user.notes = user.notes.filter((note) => note.id !== args.noteId);
        if (user.notes.length === before) return fail(`没有找到记忆条目 ${args.noteId}`, 'not-found');
        await deps.memory.saveUser(user);
        return ok(`已删除 1 条记忆，剩余 ${user.notes.length} 条`);
      }
      const count = user.notes.length;
      user.notes = [];
      await deps.memory.saveUser(user);
      return ok(`已清空 ${count} 条记忆`);
    },
  });

  return [getGroupInfo, getGroupMember, selfStatus, remember, forget];
}
