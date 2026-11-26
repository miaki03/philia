# 原始设计基线（baseline-v1）

**这是"设计定稿、代码刚开工"那一刻的冻结快照。以后不管项目走多远，本目录只读、不删、不改。**

## 冻结内容

| 文件 | 说明 |
|---|---|
| `design-v1.md` | 设计规格 v1（原则、架构、可靠投递、触发、授权、记忆、通道、故障剧本）——**原始设计正本** |
| `decisions-open.md` | 当时 5 个待拍板项的摊开与解耦（C1/F/I1/B1/D5） |
| `tasks-v1.md` | 当时的工程定稿与任务板（T1–T6、写作用域、验收） |
| `DECISIONS.md` | 当时的决策记录（D-001 ~ D-023；**不含**实现期才产生的 D-024/D-025） |
| `INDEX.md` | 当时的文档索引 |
| `decisions.html` | 80 题离线问卷原文（问题、选项、推荐值） |
| `philia-answers.md` | 你填写的 80 题答卷 |

快照来源：git 提交 `7b1fd8f`（T1 完成 = 脚手架 + 契约冻结，业务代码尚未开始），2026-11-23。

## 为什么有它

设计是"最初节点"：以后要么按设计继续加功能，要么发现方向不对、回到设计重来。无论哪种，都需要一个**不会被后续开发改写的原稿**。本目录就是那个原稿；live 的 `docs/*.md` 会随开发修订，两者不一致时：

- 想知道"当初怎么设计的" → 看本目录；
- 想知道"现在实际怎么做" → 看 `docs/DECISIONS.md` / `docs/HANDOFF.md` / 代码（以磁盘为准）。

## 怎么回到这个节点

### 1) 只做对照（最常用，零风险）

直接读本目录；或看设计在开发中怎么演化的：

```powershell
git diff 7b1fd8f..HEAD -- docs/        # 从"设计定稿"到"现在"的文档变化
git show design-baseline-v1:docs/design-v1.md   # 直接取原稿
```

### 2) 从"设计定稿、代码为空"重新开始（推荐给"全部推倒重来"）

```powershell
git switch -c v2 7b1fd8f     # 新分支：当时的骨架+契约+设计文档，业务代码为空
```

这样保留契约与工程基线，只重写业务实现；按 `docs/tasks-v1.md` 的任务板重做。

### 3) 只回退文档、保留现有实现

```powershell
# 会覆盖 live 文档，先备份！
git checkout 7b1fd8f -- docs/design-v1.md docs/decisions-open.md docs/tasks-v1.md docs/DECISIONS.md
```

## 标签

- `design-baseline-v1` → 指向 `7b1fd8f`（设计定稿/开工节点），本目录内容即该节点的文档部分。
- `v1.0.0` → 指向 v1 实现完成、基线归档之后的提交（当前产物）。

> 恢复方式变更时更新本文件；但**本目录内的设计文档本身不要改**，要改设计请改 live 的 `docs/design-v1.md` 并记 `DECISIONS`。
