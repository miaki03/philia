# 进度日志（PROGRESS）

> 追加式，只加不改。每条格式：
> `YYYY-MM-DD HH:mm | 任务 | 做了什么 | 改了哪些文件 | 怎么验证 | 遗留`

## 2026-11-23

- `2026-11-23 21:40 | T4 智能层 | 实现 Policy（分域/风险级/跨会话）、MemoryPort 文件实现（persona/sessions/users/scene、原子写+fsync、坏行容忍）、zod→JSON Schema、工具注册表（校验→Policy→handler）、5 个内置工具（info.getGroupInfo/getGroupMember/selfStatus、memory.remember/forget）、Reasoner（6 步上限/超时/工具错误回灌/上下文窗口/persona）、OpenAI 兼容 LLM 客户端（fetch+Bearer+超时+function calling）、mock-llm；contracts/llm.ts 补 `ChatMessage.toolCalls`（T2/T3 不用，广播无需动作） | src/agent/**, src/memory/**, src/policy/**, src/contracts/llm.ts, test/mock/mock-llm.ts, test/unit/{agent,memory,policy}/** | T4 单测 43/43 通过（node --test --test-isolation=none 三个目录） | 待 T2/T3 合流后跑全量 pnpm check；T5 装配时接 reasoner/egress |
- `2026-11-23 21:40 | T5 准备 | app 骨架前置件：命令行参数解析（args.ts）、日志回放 tail.ts、dev:mock 配置（config.mock.yaml）、README 初稿 | src/app/args.ts, src/app/tail.ts, config.mock.yaml, README.md | pnpm typecheck 绿 | main/doctor/dev-mock 待 T2/T3 API 落定后写`
- `2026-11-23 21:35 | T1 契约冻结 | 写全 src/contracts/**（ids/session/envelope/logger/channel/trigger/memory/policy/tool/llm/reasoner/reliability/bus/index）与 src/config/**（zod schema + env 展开 + loader + warnings）、src/log/logger.ts、config.example.yaml、rules/prob-group.mjs、rules/quiet-hours.mjs、3 个单测（20 用例）；pnpm check 绿 | package.json, tsconfig.json, tsconfig.build.json, pnpm-workspace.yaml, .gitignore, .env.example, .npmrc(不入库), config.example.yaml, rules/**, src/contracts/**, src/config/**, src/log/**, test/unit/**, test/fixtures/config/** | pnpm check（tsc --noEmit + build + node --test --test-isolation=none）20/20 通过 | 契约从此只由 Lead 改；T2/T3 可开工 |
- `2026-11-23 21:20 | 工具链 | 按沙箱约束换工具链（D-023）：registry 直连不通 → 代理 127.0.0.1:7890（.npmrc）；pnpm 默认 junction 布局导致 Node ESM 解析传递依赖失败 → nodeLinker: hoisted；沙箱禁止子进程管道，vitest/tsx 的 esbuild 服务 spawn EPERM → 换 node:test + tsc 编译后跑 dist；esbuild 安装脚本显式禁用 | package.json, tsconfig*.json, pnpm-workspace.yaml, .npmrc, pnpm-lock.yaml, 删除 vitest.config.ts | pnpm check 绿 | 若将来沙箱放开可回 vitest（不必须） |
- `2026-11-23 21:07 | 分工 | 按用户放权定案方案 A：Lead 做 T1/T4/T5，起 channel-dev(T2)/glue-dev(T3) 并行，T6 用一次性 verifier；D-021 标 superseded，新增 D-022 | docs/DECISIONS.md, docs/tasks-v1.md, docs/PROGRESS.md, docs/HANDOFF.md | 人工核对 | 等 T1 契约冻结后放人`
- `2026-11-23 21:03 | 文档归档制度 | 建立 INDEX/DECISIONS/PROGRESS/HANDOFF/AGENTS；把已定决策落成 D-001~D-021；补记本次会话的工作 | docs/INDEX.md, docs/DECISIONS.md, docs/PROGRESS.md, docs/HANDOFF.md, AGENTS.md | 人工核对与 INDEX 交叉引用 | 无`
- `2026-11-23 21:03 | 环境 | 修复 E:\philia 的 Windows 写权限（DSH 沙箱 grantWrite 失败）；之后 pwsh 可正常执行。备份与回滚脚本在 C:\Users\Miaki\dsh-acl-recovery\acl-backup-ee9d0d83b4c34fa09ccf3fc426787536.json(.ps1) | 无代码文件 | Get-ChildItem / node --check 可运行 | 工作区里 6 字节 .dsh-write-probe 沙箱拒绝删除，忽略`
- `2026-11-23 21:03 | 工程定稿 | 按 TS 选定稿工程细节与团队任务板（T1–T6、写作用域、验收） | docs/tasks-v1.md | 人工核对 | 任务板中每个任务补记账要求（见 tasks-v1 §5）`

## 2026-11-22

- `2026-11-22 08:24 | 问卷 | 交付 decisions.html（80 题 / 10 组，离线、自动保存、导出 JSON/MD）；用户填写并导出 philia-answers.md | decisions.html | node --check + 数据校验（10 组 80 题、ID 唯一、推荐值在选项内）+ DOM 模拟全链路 | 无`
- `2026-11-22 | 规格 | 产出设计规格 v1、5 项决策摊开与解耦、工程定稿与任务板；主语言经用户拍板为 TS | docs/design-v1.md, docs/decisions-open.md, docs/tasks-v1.md | 人工评审 | 待开工`
- `2026-11-22 | 资料 | 阅读 napcat-onebot11-survey.md、agent.txt、E:\study\QQmassage 交接包（QQ 本地库加密/解析、离线缺口、官方 Bot 无历史） | 无 | 无 | 作为设计依据`
