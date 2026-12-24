# Stella

> **命名口径（D-032/D-035）**：**Stella 是总项目，Philia 只是其中一个分支/角色**（构想导图中的「情感人格」分支）。2026-12-24 用户指示执行更名：活动目录现为 `E:\stella`，包名、默认应用/日志/启动标识、配置类型和测试夹具已改为 `stella`；默认人格与 `@Philia` 等角色称呼继续保留。冻结归档、旧记录、历史标签和尚未在 GitHub 后台更名的 `origin` URL 保留旧名，详见 `docs/HANDOFF.md` 与 D-035。
>
> **当前阶段（D-033）**：先同步构想、项目细节与文档，**不做新的功能实现**。用户自述构想尚不完善；前序 agent 自定内容、已实现的 v1 行为、mock 默认值和旧候选清单都只是待核对材料，不代表用户确认的产品定义，AI 不应自行补全。
>
> **跨工作区协作（D-034）**：不同工作区的 agent 只能通过仓库内文档和提交同步；先读 [docs/HANDOFF.md](docs/HANDOFF.md) 顶部「当前协作状态」与 [docs/DECISIONS.md](docs/DECISIONS.md) 的 D-032 起条目。

现有代码是 Stella 总项目下已经落地的 v1 实现基线：一个 QQ 机器人 agent 框架，包含适配层、触发、可靠投递、记忆与人格的胶水层。**仅自用、私人仓库、不分发。**

> 原端归档与恢复记录见 D-028/D-029；新协作端的实测结果、两端差异和当前待确认项见 [docs/HANDOFF.md](docs/HANDOFF.md)。
> 设计规格：[docs/design-v1.md](docs/design-v1.md) ｜ 决策记录：[docs/DECISIONS.md](docs/DECISIONS.md) ｜ 任务板：[docs/tasks-v1.md](docs/tasks-v1.md) ｜ 真机冒烟：[docs/smoke-checklist.md](docs/smoke-checklist.md)
> 新会话/换人接手：先读 [docs/INDEX.md](docs/INDEX.md) 与 [docs/HANDOFF.md](docs/HANDOFF.md)。

## 是什么

```
OneBot WS ──► ① Adapter ──► 总线 ──► ② Ingress/Trigger(可插拔规则) ──► Decision
                                              │ respond
                                        ③ Reasoner(LLM ⇄ 工具) ◄──► ④ Memory
                                              │
                                        ⑤ Egress(拆段/延迟/频率/回执/死信) ──► OneBot API
                                        [Policy] 横切：动作分域、白名单、默认拒高危
```

- **通道只认 OneBot 11 标准**：协议端可替换，适配层不感知实现。当前真机路线是 SnowLuma（见 [docs/qq-gateway-snowluma.md](docs/qq-gateway-snowluma.md)）；LLBot/NapCat 属于历史或备选。
- **群聊默认不处理**（D-006）：没绑定 profile 的群只入缓冲、不调 LLM、不回复。
- **承诺边界**：进入系统之后不丢、不重、可追溯；断线期间的消息靠协议端，v1 只告警（D-012）。
- **可靠性**：WAL 每条 fsync、去重、outbox echo 回执、unknown-ack 不重发进死信、崩溃重放。

## 快速开始（开发）

当前工作区已带恢复好的 `node_modules/`，可直接跑检查和离线演示；只有依赖缺失或要升级时才需要重装（registry/代理可达性以当时实测为准）。

```powershell
# 全量检查：类型检查 + 编译 + 单测 + e2e + 同步脚本测试（应用 245/245；同步脚本 11/11）
$env:CI='true'; pnpm check

# 全链路离线演示（mock 协议端 + mock LLM，不需要真实 QQ / key）
pnpm dev:mock
```

真实接入（步骤见 [docs/qq-gateway-snowluma.md](docs/qq-gateway-snowluma.md)）。真实凭据与协议端现场是否具备**按端不同**：原端归档记录里已有本机配置；本协作包刻意未带，新端当前只能跑离线 mock。

```powershell
# 仅在需要真机接入且本端已准备 SnowLuma 时创建；不要提交 config.yaml / .env / .snowluma
Copy-Item config.example.yaml config.yaml   # 仅在新环境需要
Copy-Item .env.example .env                 # 再填 ONEBOT_ACCESS_TOKEN / LLM_API_KEY
pnpm build
node dist/src/app/main.js --config config.yaml
```

诊断与日志：

```powershell
node dist/src/app/doctor.js --config config.yaml   # 配置/规则/数据目录/能力探测
node dist/src/app/tail.js --limit 100              # 回放结构化日志
```

## 仓库同步（脚本阀门）

同步与验证由 `scripts/repo-sync.mjs` 执行，不靠临场推理或手工拼 `git push/pull`：

```powershell
pnpm sync          # 抓取后：落后则 fast-forward；领先则先过 pnpm check 再 push；一致则 no-op；分叉/脏树停止
pnpm sync:status   # 报告 clean/dirty、ahead/behind、真实远端 HEAD、hooks 状态（只读）
pnpm sync:verify   # 严格核对工作树干净、hooks 已启用、local HEAD == origin/main == 真实远端 HEAD
pnpm sync:hooks    # 每个新克隆启用一次；sync/push 也会自动启用仓库内 .githooks/pre-push
pnpm test:sync     # 临时 git 仓库测试同步/验证/分叉/强推保护（当前 11 项）
```

- 退出码：`0` 成功；`1` 用法；`2` 状态不满足（脏树/未启用 hooks 等）；`3` 分叉或方向冲突；`4` 验证阀门拒绝；`5` 同步/远端/推送后校验失败。
- `sync` 永不 force、永不自动 merge/rebase/stash；验证失败或推送后远端核对不一致都会以非零退出。
- 验证命令由脚本捕获并收敛输出：成功只报耗时；失败才打印末尾 30 行诊断，避免把整份测试日志灌进上下文。
- 已启用 `.githooks/pre-push` 时，直接 `git push` 也会被阀门检查：拒绝删除远端引用、非快进/强推、脏工作树，并运行默认 `pnpm check`（可用 `STELLA_SYNC_CHECK` 覆盖；`--no-check` 是显式、会告警的绕过）。
- 完整选项与退出码以 `node scripts/repo-sync.mjs --help` 为准；`pnpm check` 已包含 `pnpm test:sync`。

## 目录

| 目录 | 内容 | 原任务归属 |
|---|---|---|
| `src/contracts/` | 类型与端口（冻结，只由 Lead 改） | T1 |
| `src/config/` | zod schema + YAML 加载 + `${ENV}` 展开 | T1 |
| `src/log/` | 结构化 JSONL 日志 | T1 |
| `src/channel/onebot11/` | OneBot 11 WS 适配器 + 能力探测 | T2 |
| `src/bus/` `src/reliability/` `src/trigger/` `src/egress/` | 总线 / WAL+去重+outbox / 触发管线 / 出站 | T3 |
| `src/agent/` `src/memory/` `src/policy/` | LLM 循环+工具 / 记忆三层 / 授权 | T4 |
| `src/app/` | main / doctor / tail / dev:mock（装配） | T5 |
| `rules/` | 触发规则插件（ESM，热重载） | 配置 |
| `scripts/` | 仓库同步/验证脚本及临时仓库测试 | 运维 |
| `.githooks/` | Git pre-push 阀门（`pnpm sync:hooks` 启用） | 运维 |
| `test/` | 单测（node:test）+ mock 协议端/时钟/LLM + e2e | 各自 |
| `docs/` | 设计、决策、任务板、进度、交接、接管整理的设计资料 | 全部 |

## 工程约定

- TypeScript / Node 24，ESM，strict；import 带 `.js` 后缀。
- 测试用 `node:test` + `node:assert/strict`（**不是** vitest；D-023 的工具链选择继续沿用，当前 Codex 环境已实测）。
- `pnpm check` = 上述类型检查/编译/应用测试，再执行 `pnpm test:sync` 的同步脚本测试。
- 测试必须隔离本机 `.env`（D-030）；e2e 启动应用时传 `envFile: false`。
- 预装依赖可随协作包离线移动（D-031）：`pnpm-workspace.yaml` 关闭 pnpm 运行脚本前的自动依赖检查；显式重装/升级仍用 `pnpm install`。
- 改动必须记账：决策进 `DECISIONS.md`，进度进 `PROGRESS.md`，里程碑更新 `HANDOFF.md`。

## 安全与隐私

- 仅自用、不分发；账号风险自行承担（真人小号 + 协议端）。
- 不提交真实 token、聊天正文、明文数据库；`.env` / `config.yaml` / `data/` 均已 gitignore。
- 协议端只监听 `127.0.0.1`，`access_token` 放 `.env`。

