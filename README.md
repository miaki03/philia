# Philia

QQ 机器人 agent 框架：适配层、触发、可靠投递、记忆与人格的胶水层。**自用、私人仓库、不分发。**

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

- **通道只认 OneBot 11 标准**：协议端（LLBot / NapCat）可替换，适配层不感知实现。
- **群聊默认不处理**（D-006）：没绑定 profile 的群只入缓冲、不调 LLM、不回复。
- **承诺边界**：进入系统之后不丢、不重、可追溯；断线期间的消息靠协议端，v1 只告警（D-012）。
- **可靠性**：WAL 每条 fsync、去重、outbox echo 回执、unknown-ack 不重发进死信、崩溃重放。

## 快速开始（开发）

```powershell
# 依赖（本机 registry 需代理，见 .npmrc；CI=true 避免交互提示）
$env:CI='true'; pnpm install

# 全量检查：类型检查 + 编译 + 单测
$env:CI='true'; pnpm check

# 全链路离线演示（mock 协议端 + mock LLM，不需要真实 QQ / key）
pnpm dev:mock
```

真实接入：

```powershell
Copy-Item config.example.yaml config.yaml
Copy-Item .env.example .env   # 填 ONEBOT_ACCESS_TOKEN / LLM_API_KEY
pnpm build
node dist/src/app/main.js --config config.yaml
```

诊断与日志：

```powershell
node dist/src/app/doctor.js --config config.yaml   # 配置/规则/数据目录/能力探测
node dist/src/app/tail.js --limit 100              # 回放结构化日志
```

## 目录

| 目录 | 内容 | 负责人（任务） |
|---|---|---|
| `src/contracts/` | 类型与端口（冻结，只由 Lead 改） | T1 |
| `src/config/` | zod schema + YAML 加载 + `${ENV}` 展开 | T1 |
| `src/log/` | 结构化 JSONL 日志 | T1 |
| `src/channel/onebot11/` | OneBot 11 WS 适配器 + 能力探测 | T2 |
| `src/bus/` `src/reliability/` `src/trigger/` `src/egress/` | 总线 / WAL+去重+outbox / 触发管线 / 出站 | T3 |
| `src/agent/` `src/memory/` `src/policy/` | LLM 循环+工具 / 记忆三层 / 授权 | T4 |
| `src/app/` | main / doctor / tail / dev:mock（装配） | T5 |
| `rules/` | 触发规则插件（ESM，热重载） | 配置 |
| `test/` | 单测（node:test）+ mock 协议端/时钟/LLM + e2e | 各自 |
| `docs/` | 设计、决策、任务板、进度、交接 | 全部 |

## 工程约定

- TypeScript / Node 24，ESM，strict；import 带 `.js` 后缀。
- 测试用 `node:test` + `node:assert/strict`（**不是** vitest；本机沙箱下 esbuild 类工具不可用，D-023）。
- `pnpm check` = `tsc --noEmit && tsc -p tsconfig.build.json && node --test --test-isolation=none "dist/test/**/*.test.js"`。
- 改动必须记账：决策进 `DECISIONS.md`，进度进 `PROGRESS.md`，里程碑更新 `HANDOFF.md`。

## 安全与隐私

- 仅自用、不分发；账号风险自行承担（真人小号 + 协议端）。
- 不提交真实 token、聊天正文、明文数据库；`.env` / `config.yaml` / `data/` 均已 gitignore。
- 协议端只监听 `127.0.0.1`，`access_token` 放 `.env`。
