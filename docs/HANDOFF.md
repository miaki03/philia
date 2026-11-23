# 交接快照（HANDOFF）

> 每完成一个里程碑更新本文件。目标：任何人/任何新会话读完这一份就能接手。

## 现状（2026-11-23 21:35）

- **阶段**：**T1 完成**（脚手架 + 契约冻结 + 配置 + 日志 + 示例规则，`pnpm check` 绿 20 用例）。
  - 并行中：T2（`channel-dev`）、T3（`glue-dev`）；Lead 同时做 T4（agent/memory/policy）。
  - 之后：Lead 收口 T5 装配 → 一次性 verifier 跑 T6。
- **契约已冻结**：`src/contracts/**`（13 个文件）+ `src/config/**` + `src/log/logger.ts`。其他人只读，变更走 Lead。
- **主语言**：TypeScript / Node 24（D-001）。ESM，import 带 `.js` 后缀。
- **仓库**：`E:\philia`，git 私人仓库（初始提交见 PROGRESS）。
- **已交付文档**：`docs/design-v1.md`、`decisions-open.md`、`tasks-v1.md`、`INDEX.md`、`DECISIONS.md`、`PROGRESS.md`、`HANDOFF.md`、根 `AGENTS.md`。

## 环境事实（已实测 2026-11-23）

| 项 | 值 |
|---|---|
| Node | v24.20.0 |
| pnpm | 11.21.0；store `E:\philia\.pnpm-store\v11`；**`nodeLinker: hoisted`**（本机无 symlink 权限，junction 布局下 Node ESM 解析失败） |
| npm registry | 直连不通，**必须走代理 `http://127.0.0.1:7890`**；`.npmrc` 已配（gitignore，不入库）；pnpm 命令加 `$env:CI='true'` 免交互 |
| 测试 | `node:test` + `node:assert/strict`，`tsc` 编译后跑 `dist/test/**/*.test.js`，**必须带 `--test-isolation=none`**（沙箱禁止子进程管道） |
| 沙箱 | DSH workspace-write；`spawn` 子进程带管道报 EPERM（esbuild/vitest/tsx 因此不可用）；D-023 |
| git | 2.55.0.windows.5；user.name=miaki03 |
| 磁盘 | C: 149.1GB 可用 16.8GB · **E: 400GB 可用 33GB** · F: 381.2GB 可用 1.6GB |
| 权限备份 | `C:\Users\Miaki\dsh-acl-recovery\acl-backup-ee9d0d83b4c34fa09ccf3fc426787536.json` + `.ps1`（可回滚 ACL） |

## 契约速览（T2/T3/T4 对接点）

| 文件 | 关键类型 |
|---|---|
| `src/contracts/session.ts` | `ChatKind`、`SessionKey`、`sessionKeyOf/parseSessionKey`、`SenderView`、`SessionView` |
| `src/contracts/ids.ts` | `ulid()`、`isUlid`、`ulidTime`（全链路 id 统一用这个） |
| `src/contracts/envelope.ts` | `Topic`、`Envelope<T>`、`TraceContext` |
| `src/contracts/bus.ts` | `BusPort`（publish/subscribe/drain/close，同 sessionKey 保序）、`TopicPayloads` |
| `src/contracts/channel.ts` | `ChannelPort`、`InboundEvent`、`MessageSegment`、`OutboundMessage`、`OutboundAck`、`EscalationPort` |
| `src/contracts/trigger.ts` | `TriggerPort`、`TriggerRule`、`RuleResult`、`TriggerCtx`、`TriggerDecision`、`ProfileConfig` |
| `src/contracts/memory.ts` | `MemoryPort`、`TranscriptRecord`、`PersonaDoc`、`UserModel`、`SceneState`、`MemoryWriteRequest` |
| `src/contracts/policy.ts` | `PolicyPort`、`ActionRequest`、`PolicyDecision`、`ActionDomain`、`RiskLevel` |
| `src/contracts/tool.ts` | `defineTool`、`ToolDefinition`、`ToolResult`、`ToolContext` |
| `src/contracts/llm.ts` | `LlmPort`、`LlmRequest`、`LlmResponse`、`ChatMessage`、`LlmToolSpec` |
| `src/contracts/reasoner.ts` | `RespondRequest`、`RespondResult` |
| `src/contracts/reliability.ts` | `WalPort`、`OutboxPort`、`DedupePort`、`WalRecord`、`OutboxEntry`、`DeadLetter` |
| `src/config/*` | zod schema + `loadConfig` + `configWarnings` |

## 下一步（按顺序）

1. 起 `channel-dev`（T2：`src/channel/onebot11/**` + `test/mock/mock-onebot.ts` + `test/unit/channel/**`）与 `glue-dev`（T3：`src/bus|reliability|trigger|egress/**` + `test/mock/mock-clock.ts` + 对应单测）；任务板见 `tasks-v1.md` §2 与团队任务。
2. Lead 做 T4：`src/agent/**` `src/memory/**` `src/policy/**` + `test/mock/mock-llm.ts` + 单测。
3. T5 装配（`src/app/main.ts|doctor.ts|tail.ts`、`config.mock.yaml`、README 运行段）+ 全量 `pnpm check`。
4. T6 一次性 verifier 跑 F1–F10 e2e + `docs/smoke-checklist.md`。

## 未决 / 风险

- **未决**：F 记忆甲/乙切换时点（默认先甲）；C1 承诺文案；本地库补账接入时间（依赖 QQmassage）；B1 真机联调端点；T6 时点。
- **风险**：协议端（LLBot/NapCat）版本与风控；QQmassage 的 key 抓取需要管理员+登录态；`F:` 盘只剩 1.6GB，别放项目；沙箱 spawn 限制导致部分前端工具链不可用（已按 D-023 规避）。
- **已知小问题**：`E:\philia\.dsh-write-probe`（6 字节）沙箱拒绝删除，无害；`.npmrc` 含本机代理，不入库。

## 恢复方式

新会话/压缩后：读 `docs/INDEX.md` → `HANDOFF.md` → `DECISIONS.md` → `PROGRESS.md` 尾段；按 `tasks-v1.md` 继续。不要依赖聊天记录。
