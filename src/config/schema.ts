/**
 * 配置 schema（T1 冻结）。zod 校验 + 默认值全部在这里。
 *
 * 约定：
 * - 所有 section 用 `.strict()`：字段名拼错直接报错，不静默忽略（配置是人写的）。
 * - 默认值 = design-v1 里的拟定值；文档与这里不一致时改这里并更新 design-v1。
 * - 字符串里的 `${ENV}` / `${ENV:-default}` 在 loader 里展开（见 loader.ts）。
 */

import { z } from 'zod';

export const LogLevelSchema = z.enum(['debug', 'info', 'warn', 'error']);

const hhmm = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式必须是 HH:mm');

export const GateConfigSchema = z
  .object({
    /** 私聊直接放行 */
    private: z.boolean().optional(),
    /** @我 放行 */
    mention: z.boolean().optional(),
    /** 回复我 放行 */
    replyMe: z.boolean().optional(),
    /** 旁听概率 0..1（0/缺省 = 关闭） */
    eavesdrop: z.number().min(0).max(1).optional(),
  })
  .strict();

export const ContextPolicySchema = z
  .object({
    windowMessages: z.number().int().positive().default(40),
    windowChars: z.number().int().positive().default(12000),
    allowOlderLookup: z.boolean().default(false),
  })
  .strict();

export const ProbabilitiesSchema = z
  .object({
    normal: z.number().min(0).max(1).optional(),
    mention: z.number().min(0).max(1).optional(),
    chimeIn: z.number().min(0).max(1).optional(),
    interject: z.number().min(0).max(1).optional(),
  })
  .strict();

export const SilenceWindowSchema = z
  .object({
    start: hhmm,
    end: hhmm,
    timezone: z.string().default('Asia/Shanghai'),
    /** true = 被 @ 时不受静默；false/缺省 = @ 也静默（silence 可压过 @，F9） */
    exemptMention: z.boolean().default(false),
  })
  .strict();

export const RateLimitsSchema = z
  .object({
    perUserPerMin: z.number().int().positive().optional(),
    perGroupPerMin: z.number().int().positive().optional(),
    globalPerMin: z.number().int().positive().optional(),
    globalPerDay: z.number().int().positive().optional(),
  })
  .strict();

export const DelayConfigSchema = z
  .object({
    minMs: z.number().int().nonnegative().default(800),
    maxMs: z.number().int().nonnegative().default(2400),
  })
  .strict()
  .refine((d) => d.maxMs >= d.minMs, { message: 'delay.maxMs 必须 >= delay.minMs' });

export const ReplyConfigSchema = z
  .object({
    atAlwaysReply: z.boolean().optional(),
    probability: ProbabilitiesSchema.optional(),
    mergeWindowMs: z.number().int().nonnegative().optional(),
    maxRepliesPerHour: z.number().int().positive().optional(),
  })
  .strict();

export const ProfileSchema = z
  .object({
    gate: GateConfigSchema.default({}),
    rules: z.array(z.string()).default([]),
    context: ContextPolicySchema.default({}),
    reply: ReplyConfigSchema.optional(),
    silence: SilenceWindowSchema.optional(),
    delay: DelayConfigSchema.optional(),
    rate: RateLimitsSchema.optional(),
  })
  .strict();

export const AppSectionSchema = z
  .object({
    name: z.string().min(1).default('stella'),
    dataDir: z.string().min(1).default('data'),
    logLevel: LogLevelSchema.default('info'),
    /** I8：日志默认记录消息正文；私密场景可关 */
    logContent: z.boolean().default(true),
  })
  .strict();

export const ReconnectSchema = z
  .object({
    minDelayMs: z.number().int().positive().default(1000),
    maxDelayMs: z.number().int().positive().default(30000),
    jitter: z.number().min(0).max(1).default(0.2),
    /** 重连后静默期，给协议端 flush 回执（§4.3 C5） */
    quietPeriodMs: z.number().int().nonnegative().default(4000),
  })
  .strict()
  .refine((r) => r.maxDelayMs >= r.minDelayMs, { message: 'reconnect.maxDelayMs 必须 >= minDelayMs' });

export const ChannelSectionSchema = z
  .object({
    type: z.literal('onebot11').default('onebot11'),
    /** 协议端正向 WS 地址（本机：ws://127.0.0.1:3001） */
    url: z.string().refine((u) => /^wss?:\/\//.test(u), 'channel.url 必须是 ws:// 或 wss://'),
    accessToken: z.string().default(''),
    /** 等 echo 回执的超时；超时按 unknown 处理，不重发（§4.3） */
    echoTimeoutMs: z.number().int().positive().default(10000),
    reconnect: ReconnectSchema.default({}),
  })
  .strict();

export const DedupeSchema = z
  .object({
    windowMs: z.number().int().positive().default(300_000),
    maxEntries: z.number().int().positive().default(4096),
  })
  .strict();

export const TriggerSectionSchema = z
  .object({
    rulesDir: z.string().min(1).default('rules'),
    hotReload: z.boolean().default(true),
    bufferSize: z.number().int().positive().default(200),
    dedupe: DedupeSchema.default({}),
    defaultPrivateProfile: z.string().min(1).default('private'),
    profiles: z.record(z.string(), ProfileSchema).default({}),
    /** 群号 → profile 名；没列出的群 == 不处理（D-006） */
    groups: z.record(z.string(), z.string()).default({}),
  })
  .strict();

export const AgentSectionSchema = z
  .object({
    /** 工具循环上限（H4） */
    maxSteps: z.number().int().positive().max(20).default(6),
    timeoutMs: z.number().int().positive().default(60_000),
    /** 空数组 = 启用全部已注册工具；否则只启用列出的 */
    enabledTools: z.array(z.string()).default([]),
  })
  .strict();

export const LlmSectionSchema = z
  .object({
    provider: z.literal('openai-compatible').default('openai-compatible'),
    baseUrl: z.string().url().default('https://api.deepseek.com/v1'),
    apiKey: z.string().default(''),
    model: z.string().min(1).default('deepseek-chat'),
    temperature: z.number().min(0).max(2).default(1.1),
    maxTokens: z.number().int().positive().default(2048),
    timeoutMs: z.number().int().positive().default(60_000),
  })
  .strict();

export const SegmentDelaySchema = z
  .object({
    min: z.number().int().nonnegative().default(800),
    max: z.number().int().nonnegative().default(2400),
  })
  .strict()
  .refine((d) => d.max >= d.min, { message: 'segmentDelayMs.max 必须 >= min' });

export const EgressSectionSchema = z
  .object({
    maxSegments: z.number().int().positive().default(4),
    maxCharsPerSegment: z.number().int().positive().default(180),
    segmentDelayMs: SegmentDelaySchema.default({}),
    rate: RateLimitsSchema.default({}),
    /** 多段时只有第一段带引用回复 */
    replyToFirstSegment: z.boolean().default(true),
  })
  .strict();

export const MemorySectionSchema = z
  .object({
    /** 甲 = persona + 窗口；乙 = 三层 + memorize（D-014：甲先行） */
    plan: z.enum(['persona-window', 'three-layer']).default('persona-window'),
    /** 相对**进程 cwd**（与 rulesDir 一致）；identity/users/sessions/scene 都在其下 */
    dir: z.string().min(1).default('data'),
    personaFile: z.string().min(1).default('persona.md'),
    retainDays: z.number().int().positive().default(90),
    userNotesLimit: z.number().int().positive().default(50),
  })
  .strict();

export const PolicySectionSchema = z
  .object({
    /** 白名单 QQ（可触发信息类动作） */
    whitelist: z.array(z.string()).default([]),
    /** owner QQ（高危动作的唯一放行者） */
    owners: z.array(z.string()).default([]),
    /** v1 恒 false：local.* 注册表为空（§6） */
    localEnabled: z.boolean().default(false),
    requireOwnerForHighRisk: z.boolean().default(true),
  })
  .strict();

export const StellaConfigSchema = z
  .object({
    app: AppSectionSchema.default({}),
    channel: ChannelSectionSchema,
    trigger: TriggerSectionSchema.default({}),
    agent: AgentSectionSchema.default({}),
    llm: LlmSectionSchema.default({}),
    egress: EgressSectionSchema.default({}),
    memory: MemorySectionSchema.default({}),
    policy: PolicySectionSchema.default({}),
  })
  .strict();

export type StellaConfig = z.infer<typeof StellaConfigSchema>;
export type ProfileConfig = z.infer<typeof ProfileSchema>;
export type AppSection = z.infer<typeof AppSectionSchema>;
export type ChannelSection = z.infer<typeof ChannelSectionSchema>;
export type TriggerSection = z.infer<typeof TriggerSectionSchema>;
export type AgentSection = z.infer<typeof AgentSectionSchema>;
export type LlmSection = z.infer<typeof LlmSectionSchema>;
export type EgressSection = z.infer<typeof EgressSectionSchema>;
export type MemorySection = z.infer<typeof MemorySectionSchema>;
export type PolicySection = z.infer<typeof PolicySectionSchema>;
