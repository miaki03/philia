# 交接快照（HANDOFF）

> 每完成一个里程碑更新本文件。目标：任何人/新会话/新 agent 读完这一份就能接手。最近更新：**2026-12-23，用户确认交接已完成**。

## 现状（2026-12-23：已恢复并由 Codex 接管，D-029/D-030/D-031）

- **交接状态（2026-12-23 20:35 用户确认）**：用户**已经完成向另一个协作端的交接**。桌面协作包只是交接时使用的时间点产物，原端**不再重建、刷新或维护协作包**；后续不要因为"同步"等指令擅自重新打包。这里的"同步"指同步项目状态/记录。真实密钥与 QQ 登录现场仍只留各端本地，不在仓库或交接包中。
- **活动工作区已恢复**：`E:\philia` 从 `E:\philia-archive\philia-20261211.zip` 解包恢复（包内前缀 `philia/` 已剥掉；归档里乱码的两处中文文件名已按 GBK 还原）。归档 zip 保持只读冷备份，大小 424,351,621 字节，恢复前后 SHA-256 一致：`42BA67CE133772B4AD8FDC3324D1BCCB875366E52B6108FFAECB28E2AEF94550`。**不要再把 zip 直接解压覆盖活动工作区**。
- **代码阶段**：v1 的 T1–T6 全完成。当前 Codex 环境（Node v24.24.0 + pnpm 11.25.0）实测 `$env:CI='true'; pnpm check` **245/245 通过**（单元 226 + e2e 19）；`pnpm dev:mock` 全链路通过：注入群消息 → 触发 → 工具调用 → 拆段 send → ack → 会话流落盘。测试用的临时 `data/` 已在整理时清掉。
- **接管时修了一个测试隔离问题（D-030）**：Node v24.24.0 下首跑是 244/245，因为 e2e 的 `startApp` 默认加载仓库真实 `.env`，把 `ONEBOT_ACCESS_TOKEN` 写进同进程 `process.env`，污染 `configWarnings` 单测。现在 `StartAppOptions` 支持 `envFile?: string | false`，e2e 脚手架传 `envFile: false`；生产启动默认行为未变。
- **协作包离线可重定位（D-031）**：`pnpm-workspace.yaml` 设 `verifyDepsBeforeRun: false`。pnpm 11.25 在复制后的目录运行脚本会因 `node_modules` 内记录原端绝对路径而自动尝试 `pnpm install`；关闭检查后，随包携带的依赖可从任意解压位置直接跑 `pnpm check` / `pnpm dev:mock`。改依赖后仍需显式 `pnpm install`。
- **项目文档/素材已整理**：根目录临时 `工作记录.md` 移入 `docs/archive/legacy-workspace-session.md`（原始 OCR 草稿一并归档）；根目录设计图改名移到 `docs/design/stella-agent-mindmap.jpg`，并整理出 [design/stella-agent-outline.md](design/stella-agent-outline.md)（未来构想，未排期）；`.ocr-tmp/` 临时切片已删；已弃用的 `.llbot/` 发行包从活动工作区移除（归档 zip 里仍保留）；`.dsh-write-probe` 已删。`AGENTS.md`、`README.md`、本文件、`INDEX` 与根目录 `归档说明.md` 已对齐当前状态。
- **本机运行现场**：`node_modules/`、`.pnpm-store/`、`.snowluma/`、`config.yaml`、`.env`、`.npmrc` 已恢复。`.env` 里 `ONEBOT_ACCESS_TOKEN` 已填（不展示），`LLM_API_KEY` 仍为空；`.snowluma/启动SnowLuma.bat` 与 `.snowluma/app/config/onebot.json` 已就位。接管检查时 **SnowLuma、QQ、Philia 均未运行**，本机 3001/5099/3080/3081 均无监听。
- **真机结论未变**：代码与离线故障剧本完成，真实 SnowLuma + DeepSeek 的联调还没跑通；不能把 mock 通过当作真机通过。

### Git 状态与历史

- 活动仓库 `E:\philia\.git` 是 **SHA-256** 仓库，`origin` = `git@github-mephisto:miaki03/philia.git`（SSH 别名）。
- 归档原 `.git` 是 SHA-1、没有 remote，含原始 10 次提交与两个附注标签。接管时用 `git fast-export | git fast-import` 翻译导入活动仓库，再把当前文档线与导入线合并到 `main`；原始 zip 中仍保留未经改动的原对象库。
- 远端已同步（2026-12-23）：`git push --atomic origin main refs/tags/design-baseline-v1 refs/tags/v1.0.0` 成功，首轮快进把 `main` 从 `1f4f443` 推到 `e98e450d84564d2228a974cd40f6c61834d1b76a3b7b2bfef7f3a8b60515a210`；GitHub 上该 main 与两个附注标签及其指向提交均已核对与本地一致。接管前远端只有文档两次提交，本次无强推；导入的归档原始 main 仍是 `dc2edb8`（原 `249a455`）。同步后的这条记账提交随后按普通快进推送，最新 OID 以 `git rev-parse HEAD` / `origin/main` 为准。
- 标签已导入并指向翻译后的提交（树内容一致，OID 因对象格式改变而不同）：

| 标签 | 归档原提交（SHA-1） | 活动仓库提交（SHA-256） | 含义 |
|---|---|---|---|
| `design-baseline-v1` | `7b1fd8f` | `5462d98` | 设计定稿/开工节点 |
| `v1.0.0` | `b4ca3a4` | `eef7465` | v1 实现完成、基线归档后 |

- 旧文档/旧日志中出现的其他 40 位或短 SHA-1 都是归档原仓库 ID，只能在 zip 内原 `.git` 解析；在活动仓库请用标签名或 `git log --all` 查看新 ID。

## 当前环境事实（2026-12-23，Codex 接管实测）

| 项 | 值 |
|---|---|
| 接管代理 | Codex desktop；shell Windows PowerShell 7.7 |
| Node | v24.24.0（Codex 自带运行时；满足 `>=24`） |
| pnpm | 11.25.0；依赖已恢复，本轮未重装、未复测 registry |
| 工具链 | 沿用 D-023：`node:test` + `tsc`；`nodeLinker: hoisted`；D-031：`verifyDepsBeforeRun: false` 让预装依赖离线可重定位；`pnpm check` 在本环境正常运行，未见旧 DSH 的 `spawn EPERM` |
| 测试 | `pnpm test` = `node --test --test-isolation=none --test-force-exit "dist/test/**/*.test.js"`；全量用 `pnpm check`（含 typecheck/build） |
| Git | 2.55.0.windows.5；`user.name=miaki03`；SHA-256 仓库；Codex 沙箱默认只读 `.git`，写对象/提交需按审批机制提权（本次导入与提交已获准） |
| 磁盘 | E: 恢复并清理后约 63.3 GB 可用（实测时点） |
| 旧环境说明 | 旧 HANDOFF 的 Node v24.20.0 / pnpm v11.21.0 / DSH 沙箱 / 代理 7890 是 2026-11 的记录；DSH 专属限制不代表当前 Codex 环境 |

## 已实现的模块与入口（v1，未改业务逻辑）

| 模块 | 入口 / 关键 API |
|---|---|
| 契约 | `src/contracts/index.ts`（Lead 冻结；`ChatMessage.toolCalls`、`SilenceWindow.exemptMention` 语义见 D-024） |
| 配置 | `loadConfig(path, options?)`、`configWarnings(config)`；`config.example.yaml` / `config.mock.yaml`；`options.envFile` 可透传（D-030） |
| 日志 | `createLogger({level,logContent,filePath,sink})`；`philia tail`（`src/app/tail.ts`） |
| 通道 | `createOneBot11Channel(config.channel, {logger, probeGroupId})`；mock 协议端 `test/mock/mock-onebot.ts` |
| 总线 | `createBus({logger, deadLetters})`（每会话保序、drain/close） |
| 可靠 | `FileWal({dataDir: data/wal, ...})`、`FileOutbox({dataDir})`、`FileDeadLetters`、`LruDedupe`、`planRecovery`/`republishPending` |
| 触发 | `new PipelineTrigger({config, logger, policy:{whitelist,owners}, deadLetters})` → `await init()`；未绑定群返回 `UNBOUND_PROFILE` |
| 出站 | `createEgress({config,logger,channel,outbox,policy,bus,deadLetters})` → `attach(bus)`；靠 `respond.request` 配对 |
| 智能 | `createFsMemory`、`createPolicy`、`ToolRegistry` + `createBuiltinTools`、`createReasoner`、`createOpenAiCompatibleLlm`；mock LLM `test/mock/mock-llm.ts` |
| 装配 | `startApp({configPath, overrides?:{channel,llm}, envFile?, logSink?})`（`src/app/main.ts`）；`dev:mock` = `src/app/dev-mock.ts` |

## 落地约定（实现者定的，后续要遵守）

- `OutboundMessage.echo` 同时用作 WS action 的 echo（幂等键一致）；断线时 `send()` 返回 `status='unknown'`（不抛错），由 outbox/egress 决定死信。
- 触发概率路径：私聊→normal（缺省 1）、@我/回复我→mention（缺省 0.9）、旁听→chimeIn（缺省 0.15）；`policy.whitelist` **为空 = 不限制**。
- `respond.request` 必须先于 `respond.result` 发布（egress 靠它配对 event/decision）；T5 已按此接线。
- WAL 的 `markProcessing/markDone/markFailed` 要求先 `loadPending`（启动恢复流程天然满足）。
- 去重 LRU 是内存态；重启的"不重复回复"由 `planRecovery` 依据 outbox 痕迹兜住（有 queued/sending/sent/acked 的事件不重放）。
- v1 score 阈值固定 0（概率在规则内部掷）；`ProfileConfig` 没有 score 阈值字段，留 v0.2。
- `memory.dir` 基准 = **进程 cwd**（与 `rulesDir` 一致，默认 `data`），**不是**相对 `app.dataDir`（D-025）；换 dataDir 时记得同步 memory.dir。
- F10（磁盘写失败）v1 边界：WAL accept 抛错 → 该事件丢弃 + `handler-error` 死信 + error 告警，进程不崩、后续事件继续；**不做内存重试队列**（D-025）。
- `StartAppOptions.logSink` 是**替换** stdout sink（测试静音用），文件日志仍写。
- `StartAppOptions.envFile` 透传给 `loadConfig`；测试/演示想完全隔离本机环境时传 `false`，生产/CLI 不传仍读 cwd 下 `.env`。

## 下一步（按顺序）

1. **真机联调（需要用户参与登录/密钥）**：按 [qq-gateway-snowluma.md](qq-gateway-snowluma.md) 操作——把 DeepSeek key 填进本机 `.env` 的 `LLM_API_KEY`；由用户在桌面双击 `E:\philia\.snowluma\启动SnowLuma.bat` 并登录 QQ 小号。随后读 `.snowluma/app/logs/snowluma.log` 确认 OneBot WS 3001 在监听、账号已注入；跑 `node dist/src/app/doctor.js --config config.yaml --probe`、`pnpm dev`，按 [smoke-checklist.md](smoke-checklist.md) 先验私聊，再绑群，逐项留证据。
2. **v0.2 候选（按用户优先级，未开工）**：持久化去重、历史补账（QQmassage）、记忆乙档（三层 + memorize）、摘要/检索、后台面板、成本闸、F10 内存重试队列。`docs/design/stella-agent-outline.md` 是多角色长期构想，尚未映射为 Philia v1 需求或排期。

## 未决 / 风险

- **未决/阻塞真机**：`LLM_API_KEY` 为空；SnowLuma 未启动、QQ 小号未登录/未注入；C1 承诺文案；记忆甲/乙切换时点；本地库补账接入；F5 真·双开只能真机验（e2e 用重复投递近似）。
- **风险**：协议端版本与 QQ 风控；QQmassage 的 key 抓取需要管理员+登录态；去重非持久（重启窗口清零，靠 outbox 兜底）；SnowLuma 自带 Node 的 IPC/fork 在当前 Codex 沙箱内能否启动**未实测**，先按桌面双击路线走。
- **Git**：`origin/main` 已与本地 `main` 同步，两个标签也已上传；之后同步优先普通 `pull --ff-only` / `push`，不要强推或改写已上传历史；旧 SHA-1 文档命令只在归档原 `.git` 有效。
- **本机杂物**：`.tmp/` 是 gitignore 的本地调试目录（归档带来的 SnowLuma 探针脚本仍在，可按需清）；`.npmrc` 只在本机，不入库；`data/` 运行时生成、不入库，含聊天内容时勿外发。

## 恢复方式

新会话/压缩后：读 `docs/INDEX.md` → 本文件 → `DECISIONS.md` → `PROGRESS.md` 顶部新条目；需要历史细节再按 INDEX 按需载入。不要依赖聊天记录。

