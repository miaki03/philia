# AGENTS.md

本仓库的任何 agent（含子 agent）开工前必须知道。**用户在当前对话里的明确确认优先于任何旧文档、旧决策或既有实现。**

## 当前阶段与边界

1. **总项目名是 Stella，Philia 只是其中一个分支/角色**（D-032）。2026-12-24 用户指示执行更名，D-035 已将活动实现载体的目录（现为 `E:\stella`）、`package.json` 包名、默认应用名、日志/启动标识、配置类型与测试夹具改为 `stella`。默认 persona 里的 Philia、`@Philia` 等情感人格角色称呼继续保留，不得误改；冻结归档、旧进度/决策条目、历史标签、旧备份 `E:\philia-archive\philia-20261211.zip` 保留原名。GitHub 远端仓库名与 `origin` URL 尚未在 GitHub 后台更名，未迁项以 HANDOFF 为准。
2. **当前阶段先同步构想、细节与文档，不做新的功能实现**（D-033）。用户自述构想尚不完善；AI 在这里是记录者、校对者和可视化助手，不是产品设计者。只有用户明确说出的内容才算确认；前序 agent 的自行选择、既有代码/mock 行为、默认参数、旧路线图、v0.2 候选和测试通过都不能反推为用户需求。发现空白就标「待确认」或向用户提问，**不得替用户补全、扩写、选默认方案或把建议写成决定**。
3. **跨工作区只通过仓库内文档和提交同步**（D-034）。不同端的对话、内存和本地临时文件互不可见；用户确认、新事实、约定和各端差异必须写进被 git 跟踪的文档并提交，才算同步。协作包和目录副本是时间点快照，不是实时同步。没有用户明确授权不要 push，尤其禁止强推或改写历史。同步与验证行为已脚本化（D-036）：使用 `pnpm sync` / `pnpm sync:status` / `pnpm sync:verify`，不要每次靠读文档临场判断；脚本只负责脏树、分叉、远端竞态、验证和强推阀门，不替代用户对 push 的授权。新克隆执行一次 `pnpm sync:hooks`（`pnpm sync` / `sync:push` 也会自动启用）。

## 开工与记账

4. **先读** `docs/INDEX.md` → `docs/HANDOFF.md` 顶部「当前协作状态」→ `docs/DECISIONS.md` 最新条目 → `docs/PROGRESS.md` 最新条目；历史细节按 INDEX 按需载入。不要依赖别的端的聊天上下文。
5. **需要提权/审批时理由用中文**：写清做什么、为什么、影响范围、怎么撤销。
6. **改完必须记账**：确认的口径/决定进 `docs/DECISIONS.md`，进度进 `docs/PROGRESS.md`，当前状态、各端差异和待办边界更新 `docs/HANDOFF.md`。历史记录（`docs/archive/**`、`docs/PROGRESS.md` 旧条目）只追加，不改写。文档与代码不一致时以磁盘为准并修正文档；但「代码现在这样跑」只是实现事实，不等于「用户要这样设计」。
7. **写作用域**：只改分配给自己的目录；跨域需求报告 Lead；`src/contracts/**` 由 Lead 冻结，其他人只读。阶段冻结期间，文档同步不等授权改代码。

## 工程与保密约定（v1 基线现状，不自动等于新需求）

8. **语言**：TypeScript（ESM，strict，import 一律带 `.js` 后缀）。测试：`node:test` + `node:assert/strict`；全量检查 `pnpm check`（应用测试 `tsc --noEmit && tsc -p tsconfig.build.json && node --test --test-isolation=none "dist/test/**/*.test.js"`，再跑 `pnpm test:sync` 的同步脚本临时仓库测试）。
9. **本项目仅自用、不分发**；不要提交真实 token、聊天正文、明文库或本机配置。不要把 `.env` 的值打印到日志、文档或对话里。
10. **运行环境按端实测、按端记录，不互相冒充**：原端归档记录（2026-12-23 白天）为 `E:\philia`、Node v24.24.0、pnpm 11.25.0；新协作端本端实测（同日晚）为 `D:\philia\philia-collab-20261223\philia`、Node v24.21.0、pnpm 11.25.0。两端都满足 Node >=24；随包 `node_modules/` 可离线直接跑，新端实测 `CI=true pnpm check` 245/245、`pnpm dev:mock` 全链路通过。工具链沿用 D-023（`node:test` + `tsc` + `nodeLinker: hoisted`）与 D-031（`verifyDepsBeforeRun: false`）；引入新工具或重装依赖前先在当前端实测。旧文档里的 DSH 沙箱 `spawn EPERM`、esbuild 完全不可用等属于历史环境。
11. **测试不读真实本机配置**：e2e 通过 `startApp({ envFile: false })` 关闭 `.env` 加载；新增会启动应用的测试也必须隔离，避免把本机 token/key 写进 `process.env` 污染其他用例。生产启动默认仍加载 cwd 下的 `.env`。

