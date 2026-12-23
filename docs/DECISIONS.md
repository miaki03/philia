# 决策记录（DECISIONS）

> 唯一权威。追加式：不改旧条目，改变时新增一条并把旧的标 `superseded`。
> 状态：`active` 生效中 · `active(可推翻)` 我先定、你随时可推翻 · `superseded` 被取代。

| ID | 日期 | 决定 | 理由 | 状态 | 来源 |
|---|---|---|---|---|---|
| D-001 | 2026-11-23 | 主语言 TypeScript / Node 24，pnpm，单包 ESM，TS strict | 项目 80% 是胶水（事件/JSON/工具 schema/WS）；协议端与 OneBot 生态在 Node；未来后台面板同语言 | active | 用户拍板（I1） |
| D-002 | 2026-11-22 | 项目形态 = 框架 + 同一仓库的参考应用 | 核心可复用，app 只做装配 | active | 问卷 A1 |
| D-003 | 2026-11-22 | 不预设"群聊优先/私聊优先"，场景由触发 profile 决定 | 用户：场景由触发器决定，可模仿真人可生硬触发 | active | 问卷 A2 自定义 |
| D-004 | 2026-11-22 | 真人小号 + 协议端；仅自用、不分发、私人仓库 | 用户原话：分发会成为黑灰产助力；风险自担 | active | 问卷 A3/A6 |
| D-005 | 2026-11-22 | 适配层只依赖 OneBot 11 标准，协议端可替换 | NapCat 已终止，标准跨实现保险 | active | 问卷 A4、勘探资料 |
| D-006 | 2026-11-23 | **群聊默认不处理**：未绑定 profile 的群只入缓冲、不调 LLM、不回复（记 no-group-rule） | 用户要求"群聊特殊化；没有针对群聊的规则就默认不处理" | active | 用户追加 |
| D-007 | 2026-11-23 | 上下文策略（窗口大小、是否翻旧账）归触发模块，由 profile 决定 | 用户要求把 I8 并进触发模块；记忆只负责存取 | active | 用户追加 |
| D-008 | 2026-11-22 | 触发模块（D+E 合并）独立可插拔：内置规则 + `rules/*.mjs` + 配置，热重载约 1s | 用户：触发规则要解耦、可替换、可自由更改 | active | 问卷 D 组补充 |
| D-009 | 2026-11-22 | 动作分域（chat/info/memory/local）+ Policy 判定；`local.*` v1 不注册；默认拒绝高危 | 用户：agent、聊天、本机动作分开，抉择部件 + 白名单 | active | 问卷 G3 |
| D-010 | 2026-11-22 | 正向 WS 双向 `/`；不开 HTTP POST 双发；监听 127.0.0.1；token 放 `.env` | 单连接、少一类重复源；个人设备足够 | active | 问卷 B2–B4 |
| D-011 | 2026-11-22 | 协议端首选 LLBot 无头，NapCat 可替换；真机联调后置（mock 先行） | 无头 + OneBot 11 出口 + 活跃；契约不变 | active(可推翻) | 问卷 B1、§8.2 |
| D-012 | 2026-11-22 | 不丢承诺按"乙档"实现：进系统后不丢不重 + 断线窗口告警 + v0.2 本地库补 | 唯一能兑现且成本可控的档位 | active(承诺文案待定) | 问卷 C1 |
| D-013 | 2026-11-22 | 可靠机制：WAL 每条 fsync；去重 `chatId+message_id` 300s/4096 首见起算；outbox echo 确认；unknown-ack 不重发进死信；重连静默 3–5s；死信落盘告警 | 防刷屏/失忆/重复回复 | active | 问卷 C2–C8 |
| D-014 | 2026-11-22 | 记忆：先定 MemoryPort；甲（persona+窗口）先行，乙（三层+memorize）增量；摘要/检索 v0.2 | 增量纯加法，不阻塞开工 | active | 问卷 F 组 |
| D-015 | 2026-11-22 | 二阶判官 v1 不做，触发接口留 hook | 省 token/延迟；规则先跑一周再评估 | active | 问卷 D5 |
| D-016 | 2026-11-22 | 工程基线：Node 24 + pnpm + tsc + vitest + ws/zod/yaml；YAML 配置；`data/` 落盘 | 见 tasks-v1 §1 | superseded（工具链调整见 D-023） | 问卷 I 组 |
| D-017 | 2026-11-23 | **文档与记账制度**：INDEX/DECISIONS/PROGRESS/HANDOFF；任务开始按需读取，结束必须落盘 | 用户：开发不依赖上下文记忆，压缩会丢内容，归档必须做好 | active | 用户追加 |
| D-018 | 2026-11-23 | **提权/审批理由一律中文**，写清目的、影响范围、撤销方式 | 用户：英文大段没空翻译 | active | 用户追加 |
| D-019 | 2026-11-22 | 历史补账不阻塞 v1：只做能力探测 + 缺口告警；本地库 v0.2 接（依赖 QQmassage） | QQmassage 未完成；外部依赖不进 v1 承诺 | active | 问卷 A5/B8/B9 |
| D-020 | 2026-11-22 | 归档：v1 用 JSONL；mephisto `chatlog.sqlite3` 归档后置 | 先跑通，归档可增量 | active | 问卷 B10 |
| D-021 | 2026-11-23 | 团队分工按 `tasks-v1.md`：T1 Lead → T2/T3/T4 并行三人 → T5 Lead → T6 verifier | 写作用域互不重叠、契约先行 | superseded（被 D-022 取代） | tasks-v1 |
| D-022 | 2026-11-23 | **分工收敛为"2 实现 + Lead"**：Lead 做 T1/T4/T5，`channel-dev` 做 T2，`glue-dev` 做 T3；T6 验证改为阶段性一次性 subagent，不设常驻 verifier | v1 总量小（三块各数百行），3+1 常驻的协调/评审成本高于并行收益；智能层（人格/工具/策略）与设计意图耦合最紧，留 Lead 边做边和你对齐；通道与胶水可对着 mock 独立验收，最适合外包 | active(可推翻) | 用户放权 + 会话评估 |
| D-023 | 2026-11-23 | **工具链按本机沙箱约束调整**：测试用 `node:test` + `node:assert/strict`，`tsc` 编译后跑 `dist/test/**/*.test.js`（`--test-isolation=none`）；移除 vitest/tsx；pnpm 配 `nodeLinker: hoisted`；本机 registry 走代理 7890（`.npmrc`，不入库） | DSH 沙箱禁止子进程管道（spawn EPERM）→ esbuild 服务起不来，vitest/tsx 整套不可用；本机无符号链接权限 → pnpm 默认 junction 布局下 Node ESM 解析传递依赖失败；registry 直连不通。node:test 零依赖、tsc 只编译不 spawn，是当前环境下唯一稳的组合 | active | T1 实测 |
| D-024 | 2026-11-23 | **集成期四处修正**：(1) `SilenceWindow.exemptMention` 语义统一为"true=被 @ 不受静默，false/缺省=@ 也静默"（原契约注释写反；schema 默认值从 true 改 false，与 rules/config/F9 一致）；(2) WAL 落 `data/wal/sessions/`，记忆会话流留 `data/sessions/`（design §4/§7 原稿同名会互相混读）；(3) `pnpm test` 加 `--test-force-exit`（部分用例留定时器，单进程测试跑完不自动退出）；(4) 修 mock 等待器被无关 action 消费后丢失的 bug（`waitForAction` 在中间 action 到达后不再被唤醒，已加回归测试） | 都是接线期实测暴露的问题；不修正则真机/演示会静默失败或 e2e 不稳定 | active | T5 集成实测 |
| D-025 | 2026-11-23 | **两条 v1 边界按实测钉死**：(1) `memory.dir` 基准 = **进程 cwd**（与 `rulesDir` 一致，默认 `data`；文档/注释同步，不改成相对 dataDir）；(2) F10（磁盘写失败）v1 行为 = WAL accept 抛错 → 该事件丢弃 + `handler-error` 死信 + error 告警 + 进程不崩、后续事件继续处理，**不做内存重试队列**（v0.2 再议） | T6 e2e 实测暴露文档与实现不一致；两条都选择"改文档/记边界"而不是加机制——v1 目标是稳定可解释，内存重试队列会引入新的丢/重语义 | active | T6 verifier 报告 |
| D-026 | 2026-11-28 | **真机接入暂时卡在 LLBot Auth Token**（不做绕过/伪造）：LLBot v8.x 启动强制检查 `bin/llbot/data/auth_token.txt`，占位 token 被 SignProxy 以 401 拒绝；官方 Manager（auth.luckylillia.com）当前 `registration_enabled=false`、`email_registration_enabled=false`，页面提示"暂停新用户注册及注册申请"，只有老账号能生成 token；旧版 v7.12.15 无 token 门禁，但其偏移服务器 `pmhq.luckylillia.com` 不可达且不支持本机 QQ 9.9.33-51802。决定：真机接入等用户提供 Manager 老账号 token 或官方恢复注册；期间继续 mock 联调；换协议端（NapCat/Lagrange 等）需用户拍板后再调研 | 全部为实测事实（v8.3.2/v8.2.1/v8.0.9 启动检查与 401 日志、v7 offset 失败、Manager 配置接口）；绕过鉴权既不合规也不可靠 | active | 用户"只负责登录"后的接入尝试 |
| D-027 | 2026-11-28 | **真机路线改为 SnowLuma（用户拍板"换路线"）**：放弃 LLBot（D-026 卡死），改用 SnowLuma v2.4.2 —— 2026-11 社区主流的 Windows QQ→OneBot 11 网关（接入已登录 QQ 客户端，无需注册/无 Auth Token）。SnowLuma 发行包放在 `.snowluma/`（gitignore，sha256 按官方 release.json 校验通过），配置 `ws://127.0.0.1:3001` + 与 `.env` 一致的 token；用户只需**双击启动脚本 + 登录 QQ 小号**，其余由 Lead 完成。Philia 代码零改动（只认 OneBot 11） | 用户无 LLBot Manager 账号；SnowLuma 是当前活跃生态（dsh-qq-hub 等多数 2026-11 的 QQ+LLM 项目都用它）；许可为非商业自用（与 D-004 一致）；风险与 NapCat/LLBot 同级（第三方协议端，小号自担） | active | 用户"换路线吧" |
| D-028 | 2026-12-11 | **项目整体归档、工作区腾出**：`E:\philia` 全量打包（含 `.git`、`node_modules`、`.pnpm-store`、`.llbot`、`.snowluma`、`.env`/`.npmrc`/`config.yaml` 等全部本机文件）到 `E:\philia-archive\philia-20261211.zip`，SHA256 逐文件校验完整性；工作区只保留 `归档说明.md`（包内同有一份）。本工作区此后用于开发其他项目；Philia 恢复方法见该说明 | 用户明确指示"全打包到一个文件夹，全部压缩打包，留一个说明 md，把工作区腾出来"；代码 v1 已完成（245/245），真机联调未完成但全部现场（含 SnowLuma 配置/日志/调试脚本）都在包内，可随时解压续作 | superseded（见 D-029，已恢复为活动工作区） | 用户指示 |
| D-029 | 2026-12-23 | **接管并从归档恢复工作区**：用户指定由 Codex 接管遗留工作区并要求整理、把文档对齐当前情况。将 `E:\philia-archive\philia-20261211.zip` 解包恢复到 `E:\philia`（原 zip 保持只读冷备份，前后 SHA-256 一致），按当前 Codex 环境重写 AGENTS/HANDOFF/INDEX/README 等文档；归档原 SHA-1 历史（10 次提交、`design-baseline-v1`/`v1.0.0`）用 fast-export/fast-import 翻译导入活动 SHA-256 仓库，再与仅含文档的临时 `main` 合并。保留 D-023 选定的 `node:test`+`tsc`+hoisted 工具链，不改写 v1 业务；`.llbot/`、`.ocr-tmp/` 等清理只影响活动工作区，归档 zip 保留全部旧现场 | 用户接管指示；磁盘事实显示归档前才是完整 v1 项目，而后来推送的远端只有 2 个文档提交。当前实测为 Node v24.24.0 / pnpm 11.25.0 / PowerShell 7.7，旧 DSH 沙箱限制不再作为现状；SHA-256 仓库可保留 GitHub 历史快进线并同时承载翻译后的完整历史，原始 zip 继续兜底 | active | 用户"这是遗留的工作区……你先整理工作区，把现状对齐到适合你的情况，文档也适当修改" + 接管实测 |
| D-030 | 2026-12-23 | **测试隔离：e2e 不加载真实 `.env`**：`StartAppOptions` 新增可选 `envFile?: string \| false` 并透传 `loadConfig`；e2e 脚手架调用 `startApp({envFile:false})`。生产/CLI 不传时仍默认加载进程 cwd 下 `.env`，行为不变 | Node v24.24.0 下接管首跑 `pnpm check` 为 244/245：e2e 的 `startApp` 默认读了仓库真实 `.env`，把 `ONEBOT_ACCESS_TOKEN` 写进同进程 `process.env`，污染随后运行的 `configWarnings` 单测；单跑配置测试则通过。关闭测试环境文件加载后恢复 245/245，也避免测试依赖或泄露本机 token/key | active | 接管实测 + 最小修复 |
| D-031 | 2026-12-23 | **预装依赖可随协作包离线重定位**：`pnpm-workspace.yaml` 顶层增加 `verifyDepsBeforeRun: false`；保留 `nodeLinker: hoisted` 与 `allowBuilds`。随包携带 `node_modules` 时直接运行 `pnpm check` / `pnpm dev:mock`；需要安装/升级仍显式 `pnpm install` | 制作桌面协作包的独立解压验收发现：pnpm 11.25 从新目录运行脚本前做依赖状态检查，复制的 `node_modules/.modules.yaml`、`.pnpm-workspace-state-v1.json` 仍记录原端绝对路径，会触发自动 `pnpm install` 并在离线/受限环境失败；关闭该自动检查后可从任意解压位置使用随包依赖。原仓库实测 `pnpm check` 仍 245/245 | active | 协作包打包实测 |
| D-032 | 2026-12-23 | **总项目名是 Stella，Philia 只是其中一个分支/角色**：在 Stella 构想导图中，Philia 属于「情感人格」分支。旧文档把整个项目称作 Philia 的口径作废。现有仓库目录、`package.json` 的 name、`origin` 与历史标签仍保留 `philia` 旧标识，正式更名的范围、方式和时点未定；本阶段不擅自批量改名。 | 用户在审阅 Stella 思维导图时明确纠正：“项目名称得更名，philia只是分支，Stella才是总项目”；必须把总项目与分支角色分清，避免其他工作区 AI 继续把旧实现名当总项目名 | active | 用户当前对话（新协作端，2026-12-23） |
| D-033 | 2026-12-23 | **阶段冻结：先同步构想与文档，不做新的功能实现；禁止 AI 代脑补**。只有用户明确确认的内容才算需求/口径；前序 agent 自定方案、现有代码与 mock 行为、默认参数、旧 v0.2 候选和测试通过只作材料，不能当成用户意图。缺口标「待确认」或提问，不替用户补全、扩写、选默认。 | 用户自述“我的构想不完善，我不希望让 ai 来补全我的项目”，并要求先同步项目细节；须避免把概率补全、无效总结或旧实现反推成产品定义 | active | 用户当前对话（新协作端，2026-12-23） |
| D-034 | 2026-12-23 | **跨工作区协作只通过仓库内文档和提交同步**：用户确认、决策、现状、约定、端差异写进被跟踪文档并提交；未入库的聊天、本地临时文件和内存状态不假定他端可见。协作包与目录副本是时间点快照；一个端的本地提交不自动出现在另一端，push/pull 或重新打包由用户决定，禁止未经授权强推或改写历史。 | 用户说明“现在你们不同工作区的 ai 只能通过文档和仓库同步了”；此前交接包已证实不是实时双向同步，必须把口头共识落盘为共享事实 | active | 用户当前对话（新协作端，2026-12-23） |