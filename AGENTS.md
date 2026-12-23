# AGENTS.md

本仓库的任何 agent（含子 agent）开工前必须知道：

1. **先读** `docs/INDEX.md`（含最小载入集与按任务载入表）。不要依赖聊天上下文。
2. **需要提权/审批时理由用中文**：写清做什么、为什么、影响范围、怎么撤销。
3. **改完必须记账**：决策进 `docs/DECISIONS.md`，进度进 `docs/PROGRESS.md`，里程碑更新 `docs/HANDOFF.md`。
4. **写作用域**：只改分配给你的目录；跨域需求报告 Lead；`src/contracts/**` 由 Lead 冻结，其他人只读。
5. **文档与代码不一致时以磁盘为准**，并立刻修正文档。历史记录（`docs/archive/**`、`docs/PROGRESS.md` 旧条目）只追加，不改写。
6. **语言**：TypeScript（ESM，strict，import 一律带 `.js` 后缀）。测试：`node:test` + `node:assert/strict`；全量检查 `pnpm check`（`tsc --noEmit && tsc -p tsconfig.build.json && node --test --test-isolation=none "dist/test/**/*.test.js"`）。
7. **本项目仅自用、不分发**；不要提交真实 token、聊天正文、明文库或本机配置。不要把 `.env` 的值打印到日志、文档或对话里。
8. **当前运行环境（2026-12-23 接管时实测）**：Codex desktop + Windows PowerShell；Node v24.24.0、pnpm 11.25.0。依赖已随归档恢复到 `node_modules/`，`$env:CI='true'; pnpm check` 可离线跑完 245/245。D-023 选定的 `node:test` + `tsc` + `nodeLinker: hoisted` 继续沿用；D-031 在 `pnpm-workspace.yaml` 关闭 pnpm 运行脚本前的自动依赖检查，使预装依赖可从任意解压位置离线使用（改依赖后仍显式 `pnpm install`）。旧文档里的 DSH 沙箱 `spawn EPERM`、esbuild 完全不可用等描述属于历史环境，不要当作当前事实。引入新工具或重装依赖前先在当前环境实测。
9. **测试不读真实本机配置**：e2e 通过 `startApp({ envFile: false })` 关闭 `.env` 加载；新增会启动应用的测试也必须隔离，避免把本机 token/key 写进 `process.env` 污染其他用例。生产启动默认仍加载 cwd 下的 `.env`。

