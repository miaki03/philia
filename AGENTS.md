# AGENTS.md

本仓库的任何 agent（含子 agent）开工前必须知道：

1. **先读** `docs/INDEX.md`（含最小载入集与按任务载入表）。不要依赖聊天上下文。
2. **提权/审批理由必须用中文**：写清做什么、为什么、影响范围、怎么撤销。
3. **改完必须记账**：决策进 `docs/DECISIONS.md`，进度进 `docs/PROGRESS.md`，里程碑更新 `docs/HANDOFF.md`。
4. **写作用域**：只改分配给你的目录；跨域需求报告 Lead；`src/contracts/**` 由 Lead 冻结，其他人只读。
5. **文档与代码不一致时以磁盘为准**，并立刻修正文档。
6. 语言：TypeScript（ESM，strict，import 一律带 `.js` 后缀）。测试：`node:test` + `node:assert/strict`；全量检查 `pnpm check`（`tsc --noEmit && tsc -p tsconfig.build.json && node --test --test-isolation=none "dist/test/**/*.test.js"`）。
7. 本项目仅自用、不分发；不要提交真实 token / 聊天正文 / 明文库。
8. **本机工具链事实（D-023）**：pnpm `nodeLinker: hoisted`；registry 需代理（`.npmrc` 已配，不入库）；沙箱下 esbuild 类工具（vitest/tsx）用不了，别引入依赖 esbuild 的开发工具。
