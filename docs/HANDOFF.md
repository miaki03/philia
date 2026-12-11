# 交接快照（HANDOFF）

> 每完成一个里程碑更新本文件。目标：任何人/任何新会话读完这一份就能接手。

## 现状（2026-12-11：项目已整体归档，D-028）

- **工作区已腾出**：`E:\philia` 全量打包到 **`E:\philia-archive\philia-20261211.zip`**（含 `.git` 全部历史、`node_modules`、`.pnpm-store`、`.snowluma`、`.llbot`、`.env`/`.npmrc`/`config.yaml` 等本机文件），解包逐文件 SHA256 校验通过。工作区仅保留根目录 `归档说明.md`（包内同有一份），此后用于开发其他项目。
- **恢复/续作**：解压 zip → 读 `归档说明.md` 与 `docs/INDEX.md` → 按下方归档前快照继续。真机联调未完成（SnowLuma 未注入 QQ、`LLM_API_KEY` 未填），现场全部在包内。
- 以下"归档前快照"保留原样，作为恢复后的接手依据。

## 归档前快照（2026-11-28 22:20）

- **阶段**：**T1–T6 全部完成**。`pnpm check` 全绿（**245 个用例** = 单元 226 + e2e 19）；`pnpm dev:mock` 全链路跑通（mock 协议端 + mock LLM，一条命令：注入群消息 → 触发 → 工具循环 → 拆段 → send → ack → 会话流落盘）。
- **原始设计已冻结归档**：`docs/archive/baseline-v1/`（只读；设计正本/决策/任务板/问卷/答卷），回退方法见其中 `README.md`；git tag：`design-baseline-v1`（设计定稿节点 @7b1fd8f）、`v1.0.0`（v1 实现完成）。
- **真机路线已切换（D-027）**：LLBot 因官方 Auth Token（新用户注册暂停）弃用（D-026）→ 改用 **SnowLuma v2.4.2**（接已登录 QQ 进程，OneBot 11，无需注册）。发行包在 `.snowluma/app`（sha256 已按官方 release.json 校验），已预写 `config/onebot.json`（WS `127.0.0.1:3001`，token 与 `.env` 一致），双击脚本 `.snowluma\启动SnowLuma.bat`（自动同意 EULA/隐私 + 自动接入 QQ）。
  - **沙箱限制**：SnowLuma 自带 supervisor 用 IPC 子进程，DSH 沙箱里启动会 spawn EPERM → **必须由用户在桌面双击脚本运行**（然后登录 QQ 小号）。
  - 用户操作完成后 Lead 的下一步：读 `app/logs/snowluma.log` → `doctor --probe` → 起 Philia → 验证私聊回合。
- **T6 产出**：`test/e2e/**`（F1–F10 + 触发矩阵，19 用例）、`docs/smoke-checklist.md`（真机冒烟 9 节）。
- **未开始**：真实 LLM（DeepSeek key 填进本机 `.env` 即可）+ 真实协议端的联调（等 SnowLuma 启动）。
- **仓库**：`E:\philia`，git 私人仓库；T2/T3 由 `channel-dev-2`/`glue-dev` 交付，T6 由一次性 `verifier` 交付，T1/T4/T5 由 Lead 交付。

## 环境事实（已实测 2026-11-23）

| 项 | 值 |
|---|---|
| Node | v24.20.0 |
| pnpm | 11.21.0；store `E:\philia\.pnpm-store\v11`；**`nodeLinker: hoisted`**（本机无 symlink 权限） |
| npm registry | 直连不通，**必须走代理 `http://127.0.0.1:7890`**；`.npmrc` 已配（gitignore）；pnpm 命令加 `$env:CI='true'` 免交互 |
| 测试 | `node:test` + `node:assert/strict`；`pnpm test` = `node --test --test-isolation=none --test-force-exit "dist/test/**/*.test.js"`；**必须带 `--test-isolation=none`**（沙箱禁止子进程） |
| 沙箱 | DSH workspace-write；`spawn` 子进程带管道报 EPERM（esbuild/vitest/tsx 因此不可用）；D-023 |
| git | 2.55.0.windows.5；user.name=miaki03 |
| 磁盘 | C: 149.1GB 可用 16.8GB · **E: 400GB 可用 33GB** · F: 381.2GB 可用 1.6GB |
| 权限备份 | `C:\Users\Miaki\dsh-acl-recovery\acl-backup-ee9d0d83b4c34fa09ccf3fc426787536.json` + `.ps1` |

## 已实现的模块与入口

| 模块 | 入口 / 关键 API |
|---|---|
| 契约 | `src/contracts/index.ts`（Lead 冻结；`ChatMessage.toolCalls`、`SilenceWindow.exemptMention` 语义已修正，见 D-024） |
| 配置 | `loadConfig(path)`、`configWarnings(config)`；`config.example.yaml` / `config.mock.yaml` |
| 日志 | `createLogger({level,logContent,filePath,sink})`；`philia tail`（`src/app/tail.ts`） |
| 通道 | `createOneBot11Channel(config.channel, {logger, probeGroupId})`；mock 协议端 `test/mock/mock-onebot.ts` |
| 总线 | `createBus({logger, deadLetters})`（每会话保序、drain/close） |
| 可靠 | `FileWal({dataDir: data/wal, ...})`、`FileOutbox({dataDir})`、`FileDeadLetters`、`LruDedupe`、`planRecovery`/`republishPending` |
| 触发 | `new PipelineTrigger({config, logger, policy:{whitelist,owners}, deadLetters})` → `await init()`；未绑定群返回 `UNBOUND_PROFILE`（别拿它索引 profiles） |
| 出站 | `createEgress({config,logger,channel,outbox,policy,bus,deadLetters})` → `attach(bus)`；靠 respond.request 配对 |
| 智能 | `createFsMemory`、`createPolicy`、`ToolRegistry` + `createBuiltinTools`、`createReasoner`、`createOpenAiCompatibleLlm`；mock LLM `test/mock/mock-llm.ts` |
| 装配 | `startApp({configPath, overrides?:{channel,llm}, logSink?})`（`src/app/main.ts`）；`dev:mock` = `src/app/dev-mock.ts` |

## 落地约定（实现者定的，T6/后续要遵守）

- `OutboundMessage.echo` 同时用作 WS action 的 echo（幂等键一致）；断线时 `send()` 返回 `status='unknown'`（不抛错），由 outbox/egress 决定死信。
- 触发概率路径：私聊→normal（缺省 1）、@我/回复我→mention（缺省 0.9）、旁听→chimeIn（缺省 0.15）；`policy.whitelist` **为空 = 不限制**。
- `respond.request` 必须先于 `respond.result` 发布（egress 靠它配对 event/decision）；T5 已按此接线。
- WAL 的 `markProcessing/markDone/markFailed` 要求先 `loadPending`（启动恢复流程天然满足）。
- 去重 LRU 是内存态；重启的"不重复回复"由 `planRecovery` 依据 outbox 痕迹兜住（有 queued/sending/sent/acked 的事件不重放）。
- v1 score 阈值固定 0（概率在规则内部掷）；`ProfileConfig` 没有 score 阈值字段，留 v0.2。
- `memory.dir` 基准 = **进程 cwd**（与 `rulesDir` 一致，默认 `data`），**不是**相对 `app.dataDir`（D-025）；换 dataDir 时记得同步 memory.dir。
- F10（磁盘写失败）v1 边界：WAL accept 抛错 → 该事件丢弃 + `handler-error` 死信 + error 告警，进程不崩、后续事件继续；**不做内存重试队列**（D-025）。
- `StartAppOptions.logSink` 是**替换** stdout sink（测试静音用），文件日志仍写。

## 下一步（按顺序）

1. **真机联调**（需要你）：先按 [llbot-setup.md](llbot-setup.md) 装 LLBot（WebUI `localhost:3080` 扫码登录小号 → OneBot 11 正向 WS 默认 `ws://127.0.0.1:3001`、token 可空），把 DeepSeek key 填进本机 `.env`；再按 `docs/smoke-checklist.md` §1 跑 `node dist/src/app/doctor.js --config config.yaml --probe`；`pnpm dev` 私聊跑通后再绑群。`config.yaml`/`.env` 已在本机生成（gitignore）。
2. **v0.2 候选**（按需）：持久化去重、历史补账（QQmassage）、记忆乙档（三层 + memorize）、摘要/检索、后台面板、成本闸、F10 内存重试队列。

## 未决 / 风险

- **未决**：C1 承诺文案；记忆甲/乙切换时点；本地库补账接入；真机端点；F5 真·双开只能真机验（e2e 用重复投递近似）。
- **风险**：协议端版本与风控；QQmassage 的 key 抓取需要管理员+登录态；`F:` 盘只剩 1.6GB；沙箱 spawn 限制（D-023）；去重非持久（重启窗口清零，靠 outbox 兜底）。
- **已知小问题**：`E:\philia\.dsh-write-probe` 沙箱拒绝删除，无害；`.npmrc` 含本机代理，不入库；`.tmp/` 为本地调试目录（gitignore）。

## 恢复方式

新会话/压缩后：读 `docs/INDEX.md` → `HANDOFF.md` → `DECISIONS.md` → `PROGRESS.md` 尾段；按 `tasks-v1.md` 继续。不要依赖聊天记录。
