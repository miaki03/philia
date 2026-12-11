# Philia 文档索引（新会话从这里开始）

> **2026-12-11：项目已整体归档（D-028）**，归档包 `E:\philia-archive\philia-20261211.zip`，工作区已腾出。恢复/续作先读根目录 `归档说明.md`，再按本文件载入。

> 本项目的开发**不依赖聊天上下文**。新会话、上下文压缩后继续、换人接手，都按本文件恢复，不需要历史对话。

## 0. 三条铁律

1. **提权/审批理由一律中文**：写清"做什么、为什么、影响范围、怎么撤销"。不要大段英文。
2. **重要改动必须落盘**：决策进 [DECISIONS.md](DECISIONS.md)，进度进 [PROGRESS.md](PROGRESS.md)，现状进 [HANDOFF.md](HANDOFF.md)。聊天记录不算账。
3. **按需载入**：先读本文件 + HANDOFF，再按任务读对应章节；不要假设自己记得上次对话。

## 1. 最小载入集（新会话必读，约 3 分钟）

1. [HANDOFF.md](HANDOFF.md) —— 现在到哪了、下一步、环境事实
2. [DECISIONS.md](DECISIONS.md) —— 已定决策（含"可推翻"标记）
3. [PROGRESS.md](PROGRESS.md) —— 最近做了什么（看尾部）
4. 本文件

## 2. 按任务载入

| 要做的事 | 读 |
|---|---|
| 设计/评审 | [design-v1.md](design-v1.md)、[decisions-open.md](decisions-open.md) |
| 开工/分工 | [tasks-v1.md](tasks-v1.md) |
| 可靠投递 / 触发 | design-v1.md §4、§5 |
| 授权 / 动作 | design-v1.md §6 |
| 记忆 / 人格 | design-v1.md §7、decisions-open.md §2 |
| 通道 / 协议端 | design-v1.md §8 |
| 故障测试 | design-v1.md §10 |
| 你填的 80 题 | `../philia-answers.md`（已消费，只作背景） |

## 3. 文档地图

| 文件 | 内容 | 状态 |
|---|---|---|
| `../napcat-onebot11-survey.md` | QQ 通道勘探（外部资料） | 参考 |
| [design-v1.md](design-v1.md) | 设计规格 v1：决定 + 理由 + 后果 | 现行 |
| [decisions-open.md](decisions-open.md) | 5 个待拍板项的摊开与解耦 | 现行 |
| [tasks-v1.md](tasks-v1.md) | 工程定稿 + 任务板 + 分工 | 现行 |
| [DECISIONS.md](DECISIONS.md) | 决策记录（唯一权威） | 追加 |
| [PROGRESS.md](PROGRESS.md) | 进度日志（追加式） | 追加 |
| [HANDOFF.md](HANDOFF.md) | 交接快照（每阶段更新） | 更新 |
| [smoke-checklist.md](smoke-checklist.md) | 真机冒烟清单（T6 产出） | 现行 |
| [llbot-setup.md](llbot-setup.md) | LLBot 接入手册（**路线已弃用**：新版需 Auth Token 且官方暂停新用户注册，见 D-026） | 历史 |
| [qq-gateway-snowluma.md](qq-gateway-snowluma.md) | **现行真机路线**：SnowLuma（接已登录 QQ 进程，OneBot 11，无需账号） | 现行 |
| `archive/` | 被取代的旧文档 | 归档 |
| `archive/baseline-v1/` | **原始设计基线（冻结只读）**：设计正本/决策/任务板/问卷/答卷；回到设计节点的方法见其中 `README.md` | 归档 |

## 4. 记账格式

- **决策**：`D-XXX | 日期 | 决定 | 理由 | 状态（active / superseded）| 来源`
- **进度**：`YYYY-MM-DD HH:mm | 任务 | 做了什么 | 改了哪些文件 | 怎么验证 | 遗留`
- **交接**：每完成一个里程碑，更新 HANDOFF 的"现状 / 下一步 / 环境事实"。

## 5. 上下文压缩应对

- 不假设"我记得"：所有决定写文件，写代码前先读对应章节。
- 每完成一个任务立刻落盘；压缩后从本文件恢复。
- 文档与代码不一致时：**以磁盘为准**，并立刻改文档（QQmassage 的教训：文档说 A、磁盘是 B）。
- 任务结束前自检：改动是否已进 PROGRESS？决策是否已进 DECISIONS？HANDOFF 是否仍准确？
