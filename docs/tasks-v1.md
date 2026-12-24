# 工程定稿与任务板 v1

> **现状提示（2026-12-23 接管更新）**：T1–T6 已完成交付；本文保留原始任务板、分工与验收记录。表中 Node/pnpm 版本、沙箱原因、早期 vitest 命令是 2026-11 的历史快照；实际工具命令以 [AGENTS.md](../AGENTS.md) / [README.md](../README.md) 为准，现状与后续见 [HANDOFF.md](HANDOFF.md)（D-023/D-029/D-030）。

> 前提：主语言 **TypeScript / Node 24**（你已定）；设计依据 `docs/design-v1.md`；待拍板项见 `docs/decisions-open.md`。
> 本文只解决两件事：**工程细节定稿**、**子 agent 怎么分工**。

## 1. 工程细节定稿（这些不再问，直接执行）

| 项 | 定稿 | 备注 |
|---|---|---|
| 运行时 | Node v24.20.0（本机已有） | 你已选 TS |
| 包管理 | pnpm 11.21.0 | 本机已有；store 在 `E:\stella\.pnpm-store`（同盘硬链接，已 gitignore） |
| 仓库 | 单包（不拆 monorepo），`E:\stella`，git 私人仓库 | 目录边界即契约边界，后期要拆不用重写 |
| 模块格式 | ESM（`"type": "module"`），TS strict | |
| 构建 | `tsc -p tsconfig.build.json` → `dist/`（含 `dist/src` 与 `dist/test`）；运行产物 `node dist/src/app/main.js` | D-023 |
| 测试 | `node:test` + `node:assert/strict`；`pnpm check` = `tsc --noEmit && tsc -p tsconfig.build.json && node --test --test-isolation=none "dist/test/**/*.test.js"` | 全离线；vitest/tsx 因沙箱 spawn 限制不可用（D-023） |
| 运行时依赖 | `ws`、`zod`、`yaml` | 最小集；不引 undici/axios（Node 自带 fetch） |
| 开发依赖 | `typescript`、`@types/node`、`@types/ws` | 不加依赖 esbuild 的工具 |
| 配置 | `config.yaml` + `${ENV}`；zod 校验；`config.example.yaml` 入库 | |
| 数据 | `data/`（gitignore）：`sessions/` `users/` `dead/` `logs/` `state/` | |
| 规则插件 | `rules/*.mjs`，ESM 默认导出 `TriggerRule[]` | 热重载约 1s |
| 日志 | 结构化 JSON 行；`stella tail` 回放；正文默认记录、可关 | I8 |
| 进程 | 本机 nssm/pm2（T5 之后）；协议端另行部署 | |
| 启动 | `pnpm build && node dist/src/app/main.js --config config.yaml`；`pnpm dev:mock` 起 mock 全链路 | D-023 |

**目录结构（写作用域按目录切）**

```
E:\stella
├─ package.json / tsconfig.json / vitest.config.ts / .gitignore / .env.example
├─ config.example.yaml
├─ rules/                    示例触发规则
├─ src/
│  ├─ contracts/             类型与端口（T1 冻结，其他人只读）
│  ├─ bus/                   类型化总线、每会话保序（T3）
│  ├─ reliability/           WAL、去重、outbox、死信（T3）
│  ├─ trigger/               管线、规则引擎、profile 绑定（T3）
│  ├─ egress/                拆段、延迟、频率闸（T3）
│  ├─ channel/onebot11/      WS 客户端、API、翻译、能力探测（T2）
│  ├─ agent/                 LLM 循环、工具注册、上下文装配（T4）
│  ├─ memory/                identity/users/sessions（T4）
│  ├─ policy/                工具分域与授权（T4）
│  ├─ config/                zod schema + loader（T1）
│  └─ app/                   main、doctor、tail（T5，Lead）
├─ test/
│  ├─ mock/                  mock-onebot（T2）、mock-clock（T3）、mock-llm（T4）
│  ├─ unit/                  各模块单测（随模块）
│  └─ e2e/                   F1–F10 剧本（T6）
└─ docs/                     设计、决策、任务板
```

## 2. 子 agent 分工（6 个任务 / 3 个执行者；D-022）

**规则**：T1 由我先做（脚手架 + 契约冻结）；完成后放 `channel-dev`（T2）与 `glue-dev`（T3）并行；T4（智能层）我自己做；T5 我收口；T6 用一次性 verifier subagent 验收，不设常驻。写作用域互不重叠，契约只由我改。

> 为什么不是三个实现 agent：v1 总量不大，常驻第三人的 brief/review/集成对账成本超过并行收益；真正必要的是"契约先行 + 按可独立验收的界面切"，不是人数。T3 若爆量再考虑把 T4 外包，随时可加。

| ID | 任务 | 负责人 | 依赖 | 写作用域 | 交付与验收 |
|---|---|---|---|---|---|
| T1 | 脚手架 + 契约冻结 + 配置 schema | Lead | — | `package.json` `tsconfig` `vitest.config` `src/contracts/**` `src/config/**` `config.example.yaml` `rules/` `.gitignore` | `pnpm install` 通过；`pnpm check` 绿；契约（Envelope/Channel/TriggerRule/MemoryPort/Policy/Tool/ProfileConfig）编译通过且有注释 |
| T2 | OneBot 11 适配器 + mock 协议端 | channel-dev | T1 | `src/channel/onebot11/**`、`test/mock/mock-onebot.ts`、`test/unit/channel/**` | 连接/鉴权/echo 配对/心跳/退避重连；段与 CQ 双向；能力探测；mock 可投事件、捕获 action、模拟断连与重复投递；单测绿 |
| T3 | 总线 + 可靠投递 + 触发 + 出站 | glue-dev | T1 | `src/bus/**` `src/reliability/**` `src/trigger/**` `src/egress/**`、`test/mock/mock-clock.ts`、对应 `test/unit/{bus,reliability,trigger,egress}/**` | 每会话保序；WAL 重放；去重窗口；outbox 状态机；死信；**群默认不处理（no-group-rule）**；profile 绑定；规则热重载；拆段/延迟/频率闸；单测绿 |
| T4 | 应答 Agent + 工具 + 策略 + 记忆 | **Lead** | T1 | `src/agent/**` `src/memory/**` `src/policy/**`、`test/mock/mock-llm.ts`、对应 `test/unit/{agent,memory,policy}/**` | mock LLM 循环（6 步上限、超时、工具错误回灌）；工具注册（zod→JSON Schema）；Policy 分域 + 默认拒 `local.*`；MemoryPort 甲实现（identity+窗口）；上下文装配消费触发决策；单测绿 |
| T5 | 装配 + doctor + dev:mock | Lead | T2,T3,T4 | `src/app/**`、`README.md` 运行段 | 一条命令跑通：mock 事件 → 触发 → LLM 工具调用 → 拆段发送 → echo 回执 → 落盘；doctor 打印配置/能力/规则 |
| T6 | 故障剧本 e2e + 触发矩阵 | Lead + 一次性 verifier | T5 | `test/e2e/**`、`docs/smoke-checklist.md` | F1–F10 全绿；群未绑定/已绑定的差异；重复投递只处理一次；重启不重发；零网络 |

**状态（2026-11-23）**：T1 ✅ Lead · T2 ✅ channel-dev-2（73 用例）· T3 ✅ glue-dev（89 用例）· T4 ✅ Lead（43 用例）· T5 ✅ Lead（`pnpm dev:mock` 全链路通）· T6 ✅ verifier（19 e2e）；全量 `pnpm check` **245/245 绿**。

**协作规则**
1. 契约（`src/contracts`）只在 T1 冻结；任何变更由我改并广播，其他人不许私改。
2. 每个 teammate 只写自己作用域内的文件；跨域需求发消息给 Lead，不直接改别人文件。
3. 各自跑自己的单测（`pnpm vitest run test/unit/<自己的目录>`），不跑别人的；我在 T5 跑 `pnpm check` 全量。
4. 失败不进主分支：Lead 定位后按作用域返工，不越过 owner 修。
5. 团队插件不可用时降级为我单线程按同一任务板执行，验收不变。
6. **每个任务开工先读 `docs/INDEX.md`；结束必须记账**（见下 §2.1），否则不算完成。

### 2.1 记账要求（每个任务，硬性）

| 何时 | 做什么 |
|---|---|
| 开工前 | 读 `docs/INDEX.md` → `HANDOFF.md` → `DECISIONS.md` → 自己任务的章节；按需读 `design-v1.md` 对应节 |
| 完成后 | 在 `docs/PROGRESS.md` 追加一条（时间/任务/做了什么/改了哪些文件/怎么验证/遗留） |
| 有新决策 | 在 `docs/DECISIONS.md` 追加 `D-XXX`；旧决策被改则标 `superseded` |
| 里程碑完成 | 更新 `docs/HANDOFF.md` 的现状/下一步/环境事实 |
| 交接给队友 | 消息里写清"读哪些文件 + 你的作用域 + 验收命令"，不依赖聊天记忆 |

> 原因：用户会压缩上下文省 token，聊天记录不是可靠存储；归档文件才是。

### 2.2 技术约定（所有人，含子 agent）

1. **import 一律带 `.js` 后缀**（NodeNext ESM）；类型导入用 `import type`。
2. **测试用 `node:test`**：`import { describe, it } from 'node:test'` + `import assert from 'node:assert/strict'`；不要用 vitest/jest。
3. **跑测试前先编译**：`pnpm build`，再 `node --test --test-isolation=none "dist/test/unit/<你的目录>/**/*.test.js"`。`--test-isolation=none` 必须带（沙箱禁止子进程）。
4. **pnpm 命令带 `$env:CI='true'`**（PowerShell）可避免交互式提示；本机 registry 走代理，`.npmrc` 已配好（不入库）。
5. **不能改**：`src/contracts/**`、`package.json`、`tsconfig*.json`、`pnpm-workspace.yaml`、`config.example.yaml`、`rules/**`（Lead 作用域）。有需求发消息给 Lead。
6. **只跑自己的测试目录**，全量 `pnpm check` 由 Lead 在集成前跑。
7. 提交任何代码前自检：`pnpm typecheck` 必须绿（全仓库共享一个 tsc，你的类型错误会让所有人构建失败）。

**时间（粗估）**：T1 1–2h；T2/T3/T4 并行各 4–8h；T5 2–3h；T6 2–4h。

## 3. 磁盘与资源（已实测）

| 盘 | 总量 | 可用 |
|---|---|---|
| C: | 149.1 GB | 16.8 GB |
| E:（项目盘） | 400 GB | **33 GB** |
| F:（QQ 安装盘） | 381.2 GB | 1.6 GB |

预计占用：仓库 + 依赖 + pnpm store ≈ **0.5–1 GB**（同在 E:，硬链接）；测试数据 < 100 MB；协议端（LLBot/NapCat）另算，桌面版几百 MB、容器 1–2 GB。**E: 的 33 GB 足够开工**；别往 F: 放（只剩 1.6 GB）。C: 的 16.8 GB 留给系统与协议端。

## 4. 开工顺序

T1（我）→ 冻结契约 → 起 `channel-dev`（T2）/ `glue-dev`（T3）并行，我同时做 T4 → 我收口 T5 → 起一次性 verifier 跑 T6 → 给你 `pnpm dev:mock` 演示与测试报告。

> 补：T2/T3 交付后我先跑全量 `pnpm check` 并做一次契约回看；若 T3 实际体量远超预期，再把 T4 的一部分外包给第三个 agent（届时更新本表与 D-022）。
