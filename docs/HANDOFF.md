# 交接快照（HANDOFF）

> 每完成一个里程碑更新本文件。目标：任何人/新会话/新 agent 读完这一份就能接手。最近更新：**2026-12-24，原端执行 Stella 技术更名（D-035）并把仓库同步/验证阀门脚本化（D-036）；D-032～D-034 的跨端命名原则与阶段口径保持有效。**
>
> 本文件分两段：顶部「当前协作状态」是各工作区共享的当前口径；下方「原端快照」保留 2026-12-23 白天原端 `E:\philia` 的接管记录。两者冲突时，以顶部最新用户确认和 `DECISIONS.md` 新条目为准。

## 当前协作状态（2026-12-23 晚，新协作端同步）

### 用户已明确确认

| 主题 | 当前口径 | 记录 |
|---|---|---|
| 项目命名 | **Stella 是总项目；Philia 只是其中一个分支/角色**，在 Stella 构想导图中是「情感人格」分支。2026-12-24 用户指示执行更名，原端已按 D-035 完成活动实现的技术更名：目录 `E:\stella`，包名、默认应用/日志/启动标识、配置类型和测试夹具为 `stella`。默认 persona 与 `@Philia` 等角色称呼继续保留；冻结归档、旧进度/决策、历史标签、旧备份及 GitHub 远端名暂保留旧名。 | D-032 / D-035 |
| 当前阶段 | **先不做新的功能实现，先把用户构想与项目细节同步到位。** 用户自述构想尚不完善；AI 不替用户补全项目。只有用户明确给出的内容才算确认；空白、默认值和前序 agent 的建议不能冒充用户决定。 | D-033 |
| 跨端同步方式 | **不同工作区的 agent 只能通过仓库内文档和提交同步。** 用户在当前对话的确认、新发现、约定和各端差异都要写进被跟踪的文档并提交；未入库的聊天、本地临时文件和内存状态不假定别的端知道。 | D-034 |
| 交接状态 | **交接已完成。** 原端 2026-12-23 20:35 记录的用户澄清：桌面协作包只是交接时的时间点产物，原端不再重建、刷新或维护它；后续说「同步」是同步状态/记录并按需普通 git 同步，不擅自重新打包。真实密钥和 QQ 登录现场始终只留各端本地，不进仓库。 | 原端远端提交 `743a09d`、`11b7694`；本端已取回并保留 |

### 明确不当作需求或授权的内容

- 前序 agent 自行选择的方案、旧文档里的「active(可推翻)」、既有 v1 实现与 mock 默认值，只说明过去怎么定或代码现在怎么跑，**不等于用户确认的产品意图**；需要时向用户逐项核对。
- [docs/design/stella-agent-outline.md](design/stella-agent-outline.md) 是接管时前序 agent 对原导图的整理稿，可能含整理者理解；[原导图 JPG](design/stella-agent-mindmap.jpg) 才是用户放进去的原始材料。两者有差异时以原图和用户最新表述为准。
- 本端生成的 `D:\philia\stella-mindmap\index.html` 是协作可视化原型：根节点按用户更名改为 Stella，正文逐节点誊录自原导图，用来讨论和纠偏。它同样**不是最终规格**；位于仓库外，是本地工件，不会随 git 自动同步到别端。
- 归档里的「下一步」「v0.2 候选」「Stella 长期构想」等是历史建议或原始构想材料，不是已批准的任务列表。本阶段不据它们开工。

### 各工作区事实（按端记录，不互相覆盖）

| 项 | 原端（原端归档/交接文档记载） | 新协作端（本端 2026-12-23 实测） |
|---|---|---|
| 工作区 | `E:\stella`（2026-12-24 已由旧名目录更名；旧快照仍保留 `E:\philia` 历史记录） | `D:\philia\philia-collab-20261223\philia`（从 `philia-collab-20261223.zip` 解压；仓库外另有 [AGENT_START_HERE.md](../../AGENT_START_HERE.md)，不入库） |
| 环境 | Windows PowerShell 7.7、Codex desktop；D-029 沙箱实测 Node v24.24.0、pnpm 11.25.0；2026-12-24 更名验收实测 Node v24.20.0、pnpm 11.21.0、Git 2.55.0 | Windows PowerShell、Codex desktop；Node v24.21.0、pnpm 11.25.0、Git 2.56.0 |
| 依赖与产物 | 归档恢复的 `node_modules/`、原端本地产物 | 随包 `node_modules/` 与 `dist/`；离线直接运行，不需联网或重装 |
| 本机现场/凭据 | 原端记录：有 `.env`、`config.yaml`、`.snowluma/` 等；`LLM_API_KEY` 为空，SnowLuma/QQ 未在运行。**本端无法直接复核这些现场。** | **没有** `.env`、`config.yaml`、`.snowluma/`、`.npmrc`、DeepSeek key、QQ 登录态或聊天数据；只有示例配置。只能离线 mock。 |
| 代码验收 | 原端记录 `pnpm check` 245/245、`pnpm dev:mock` 通过 | 本端实测 `CI=true pnpm check` **245/245**（单元 226 + e2e 19），`CI=true pnpm dev:mock` 全链路通过并优雅退出；生成的 `data/` 已清理，工作树干净 |
| 真机联调 | 文档结论：真实 SnowLuma + DeepSeek 尚未完成 | 本端没有真机现场，不能把 mock 通过当真机通过 |

### 仓库与共享状态

- 本轮最初同步的基线是 `e98e450d84564d2228a974cd40f6c61834d1b76a3b7b2bfef7f3a8b60515a210`（D-031 之后）；D-032～D-034 那轮只改文档。
- 2026-12-24 原端按用户“执行更名任务”完成 D-035：活动目录已是 `E:\stella`，代码/配置把总项目与应用技术标识改为 `stella`；默认人格与其他情感人格角色称呼仍为 Philia。原端用 Node v24.20.0 + pnpm 11.21.0 实测 `pnpm check` **245/245**、`pnpm dev:mock` 全链路通过，日志为 `Stella 启动` / `app=stella-mock` / `stella-2026-12-24.jsonl` / `Stella 已退出`。不改业务逻辑、依赖、协议或已发布历史；其他端须 pull 后按各自实际路径/环境验收，不能把原端结果冒充本端实测。
- 2026-12-24 17:11 原端按用户要求完成 D-036：同步仓库与验证同步改为脚本阀门。入口为 `pnpm sync` / `sync:status` / `sync:pull` / `sync:push` / `sync:verify` / `sync:hooks`；实现与退出码见 `scripts/repo-sync.mjs --help`。`pnpm check` 现在包含应用测试与 `pnpm test:sync`（同步脚本临时 git 仓库测试）。原端已启用 `core.hooksPath=.githooks`；验证命令输出由脚本捕获，成功只报耗时、失败才回显末 30 行；直接 git push 会被 pre-push 阀门拦截删除/强推/脏树并要求验证。其他工作区 pull 后各运行一次 `pnpm sync:hooks`（或首次 `pnpm sync`/`sync:push` 自动启用）；脚本不替代用户对 push 的授权。
- 2026-12-24 新端经本机代理用 HTTPS 读取 GitHub `miaki03/philia`：远端 `main` 已在 `11b7694`，包含原端后来提交的 `743a09d`（记录远端同步与核对）和 `11b7694`（同步交接完成状态，含原端确认「不再刷新协作包」）。新端保留这两条历史，把本端文档同步提交重放到它们之后得到 `c96cf99`，没有改写远端已发布历史。
- 2026-12-24 16:50 左右，用户要求把同步提交到远程仓库并完成本机 GitHub 浏览器授权；新端执行普通 `git push origin main`，远端 `11b7694..c96cf99` 快进成功，`git ls-remote origin refs/heads/main` 回读与本地一致。随后这条记账提交也按普通快进推送，最新 OID 以 `git rev-parse HEAD` 与远端 `refs/heads/main` 为准；其他工作区 `git pull --ff-only` 即可取得 D-032～D-034。
- 原端 `origin` 的 SSH 别名 `github-mephisto` 在新端不可解析；新端仅把自己的本地 `origin` URL 设为同一仓库的 HTTPS 地址，并经本机代理访问。跨工作区同步只走共享 git 历史的普通快进，无强推、不改写或删除标签；协作包不再重建/刷新。
- 新增事实的落盘顺序：用户确认或新约定 → `DECISIONS.md`；本轮做了什么/怎么验证 → `PROGRESS.md`；长期现状、端差异、未决项 → 本文件顶部。旧快照与旧进度只追加不改写。

### 当前工作重心与待定

- 当前只做**构想梳理、细节核对、文档同步和忠实可视化**。用户未逐项确认前，不把任何旧候选或 AI 推论变成实现任务。
- 命名：Stella 作为总项目名已确认，原端本地技术更名已由 D-035 执行；Philia 角色名、冻结归档、旧历史与旧备份不改。GitHub 远端仓库名仍是 `miaki03/philia`（本端无 GitHub CLI/已存 API 凭据，未在后台改名），待有权限一端完成更名后再更新各端 `origin`；其他工作区的本地目录/包名是否同步由用户安排。
- 构想内容：等用户继续讲解、纠正和补充；本文件不替用户列产品需求。
- 原端真机阻塞项和历史风险仍保留在下方快照中，仅供追溯；它们不是当前阶段的开工指令。

## 原端快照（2026-12-23 白天，原端 `E:\philia`；以下为历史记录，不代表各端当前现场）

> 以下为 D-029～D-031 接管验收时的原端记录，保留原文仅供追溯。其中「下一步」、v0.2 候选、真机阻塞等均为当时前序 agent 的记录/建议，**不是用户批准的需求或当前任务**；新协作端现场见上方「当前协作状态」。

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

