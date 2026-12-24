# Stella 项目文档索引（新会话从这里开始）

> **现行状态（2026-12-24，Stella 技术更名后）**：已进入**构想与细节对齐阶段，暂停新的功能实现**（D-033）；执行用户明确指示的技术更名属于命名迁移，不新增功能（D-035）。活动目录现为 `E:\stella`，包名、默认应用/日志/启动标识、配置类型与测试夹具已改为 `stella`；**Philia 只保留为情感人格角色名**。冻结归档、旧进度/决策条目、历史标签、旧备份与尚未在 GitHub 后台更名的远端 URL 保留旧名。不同工作区的 agent **只通过仓库内文档和提交同步**（D-034），对话和本地文件不互通。
>
> **先看 [HANDOFF.md](HANDOFF.md) 顶部「当前协作状态」**：那里区分了用户已确认口径、各端实测差异、既有 v1 基线与待确认项。其下方「原端快照」是 2026-12-23 白天原端 `E:\philia` 的历史记录，不代表每个端都有相同凭据和现场；旧「下一步」和 v0.2 候选不是用户批准的任务。
>
> 跨端记录规则：用户新确认的命名/边界/决定 → 追加 [DECISIONS.md](DECISIONS.md)；每轮同步与验收 → 追加 [PROGRESS.md](PROGRESS.md)；现状、各端差异、未决项 → 更新 [HANDOFF.md](HANDOFF.md)（顶部共享状态，旧快照保留）。

> 本项目的开发**不依赖聊天上下文**。新会话、上下文压缩后继续、换人接手，都按本文件恢复，不需要历史对话。

## 0. 三条铁律

1. **需要提权/审批时理由一律中文**：写清"做什么、为什么、影响范围、怎么撤销"。不要大段英文。
2. **重要改动必须落盘**：决策进 [DECISIONS.md](DECISIONS.md)，进度进 [PROGRESS.md](PROGRESS.md)，现状进 [HANDOFF.md](HANDOFF.md)。聊天记录不算账；旧记录追加不改写。
3. **按需载入**：先读本文件 + HANDOFF，再按任务读对应章节；不要假设自己记得上次对话。

> Git 提示：活动仓库是 SHA-256 仓库，原归档历史已翻译导入（D-029）。旧记录里的 `7b1fd8f` 等是归档原仓库的 SHA-1 短号，只在备份 zip 的原 `.git` 里可解析；在活动仓库里用标签名（`design-baseline-v1`、`v1.0.0`）或新提交号。

## 1. 最小载入集（新会话必读，约 3 分钟）

1. [HANDOFF.md](HANDOFF.md) —— 先读顶部「当前协作状态」：阶段、用户确认口径、各端差异、现在到哪了
2. [DECISIONS.md](DECISIONS.md) —— 已定决策（先看最新 D-032 起；旧条目的 active 是实现/历史口径，不自动等于用户确认的新需求）
3. [PROGRESS.md](PROGRESS.md) —— 最近同步与验收（看顶部最新条目；旧日志只追加不改写）
4. 本文件

## 2. 按任务载入

| 要做的事 | 读 |
|---|---|
| 设计/评审 | [design-v1.md](design-v1.md)、[decisions-open.md](decisions-open.md)；未来构想见 [design/stella-agent-outline.md](design/stella-agent-outline.md)（未排期） |
| 开工/分工 | [tasks-v1.md](tasks-v1.md)（T1–T6 已完成；其中的环境数字是当时快照） |
| 可靠投递 / 触发 | design-v1.md `4、`5 |
| 授权 / 动作 | design-v1.md `6 |
| 记忆 / 人格 | design-v1.md `7、decisions-open.md `2 |
| 通道 / 协议端 | design-v1.md `8、[qq-gateway-snowluma.md](qq-gateway-snowluma.md) |
| 故障测试 | design-v1.md `10、[smoke-checklist.md](smoke-checklist.md) |
| 真机联调 | [qq-gateway-snowluma.md](qq-gateway-snowluma.md)、[smoke-checklist.md](smoke-checklist.md) |
| 你填的 80 题 | [archive/baseline-v1/philia-answers.md](archive/baseline-v1/philia-answers.md)（冻结副本，只作背景） |

## 3. 文档地图

| 文件 | 内容 | 状态 |
|---|---|---|
| [../README.md](../README.md) | 项目简介、快速开始、工程约定 | 现行 |
| [../归档说明.md](../归档说明.md) | 本机冷备份的位置、校验与恢复注意 | 现行 |
| [../napcat-onebot11-survey.md](../napcat-onebot11-survey.md) | QQ 通道勘探（外部资料） | 参考 |
| [design-v1.md](design-v1.md) | 设计规格 v1：决定 + 理由 + 后果（个别工具/协议选型以 DECISIONS 为准） | 现行 |
| [decisions-open.md](decisions-open.md) | 当初 5 个待拍板项的摊开与解耦 | 背景 |
| [tasks-v1.md](tasks-v1.md) | 工程定稿 + 任务板 + 分工（T1–T5 已交付、T6 验收完成） | 历史任务板 |
| [DECISIONS.md](DECISIONS.md) | 决策记录（唯一权威，D-001 起） | 追加 |
| [PROGRESS.md](PROGRESS.md) | 进度日志（追加式） | 追加 |
| [HANDOFF.md](HANDOFF.md) | 交接快照（每阶段更新） | 更新 |
| [smoke-checklist.md](smoke-checklist.md) | 真机冒烟清单（T6 产出） | 现行 |
| [qq-gateway-snowluma.md](qq-gateway-snowluma.md) | **现行真机路线**：SnowLuma（接已登录 QQ 进程，OneBot 11） | 现行 |
| [llbot-setup.md](llbot-setup.md) | LLBot 接入手册（**路线已弃用**：需 Auth Token 且官方暂停新用户注册，见 D-026） | 历史 |
| [design/stella-agent-outline.md](design/stella-agent-outline.md) | 用户导图"Stella_Agent 群设计纲要"的整理稿；[原图](design/stella-agent-mindmap.jpg) | 未来构想，未排期 |
| `archive/` | 被取代的旧文档与遗留工作区记录 | 归档 |
| [archive/legacy-workspace-session.md](archive/legacy-workspace-session.md) | 2026-12-11 归档后留在根目录的临时工作记录（含当时 DSH 视觉配置说明）；[原始 OCR 草稿](archive/legacy-workspace-session-ocr.txt) | 历史 |
| [archive/baseline-v1/README.md](archive/baseline-v1/README.md) | **原始设计基线（只读）**：设计正本/决策/任务板/问卷/答卷；回到设计节点的方法见该 README | 归档 |

## 4. 记账格式

- **决策**：`D-XXX | 日期 | 决定 | 理由 | 状态（active / superseded）| 来源`
- **进度**：`YYYY-MM-DD HH:mm | 任务 | 做了什么 | 改了哪些文件 | 怎么验证 | 遗留`
- **交接**：每完成一个里程碑，更新 HANDOFF 的"现状 / 下一步 / 环境事实"。

## 5. 上下文压缩应对

- 不假设"我记得"：所有决定写文件，写代码前先读对应章节。
- 每完成一个任务立刻落盘；压缩后从本文件恢复。
- 文档与代码不一致时：**以磁盘为准**，并立刻改文档（QQmassage 的教训：文档说 A、磁盘是 B）。
- 任务结束前自检：改动是否已进 PROGRESS？决策是否已进 DECISIONS？HANDOFF 是否仍准确？

