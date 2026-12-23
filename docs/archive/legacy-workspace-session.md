# 遗留工作区临时工作记录（2026-12-11）

> **归档说明（2026-12-23 接管整理）**：本文原是归档后留在根目录的临时 `工作记录.md`，现原文移入 `docs/archive/` 保存，不改写当时的 DSH 环境事实。
> 文中提到的根目录 `IMG_1796639433698.jpg` 已改名移到 `docs/design/stella-agent-mindmap.jpg`，整理稿见 `docs/design/stella-agent-outline.md`；`.ocr-tmp/ocr.txt` 的原始草稿移到 `docs/archive/legacy-workspace-session-ocr.txt`，临时切片已清理。
> 后两节记录的“工作区首次入库”是仅含文档/图片的临时 SHA-256 仓库；2026-12-23 已把归档原项目的 10 次提交与两个标签翻译导入并合并，现状见 `docs/HANDOFF.md` 与 D-029。

## 2026-12-11 补完模型视觉输入声明

### 起因

用户在工作区放入下一步计划图 `IMG_1796639433698.jpg`（Stella_Agent 群设计纲要思维导图，4089×12225 超长截图）。`read_image` 拒绝载入，报错 `model "qwen4-max" does not declare image input`。用户要求查明原因，随后指示：**按当前载入的模型配置补完，并留工作记录**。

### 调查结论（证据链）

1. 拒绝来自 DSH 工具层的**声明检查**，不是端点能力探测：`dsh-tool-fs/lib/index.js:905` 检查当前路由 `inputModalities` 是否含 `image`，不含即拒绝（设计意图：纯文本路由的持久历史不混入图片块）。
2. `qwen4-max` 是用户在 web profile 补丁 `C:\Users\Miaki\.dsh\profiles\web\cordis.patch.yml` 里自定义的模型（provider `qwen`，阿里云 MaaS 专属部署端点，`QWEN_API_KEY`），条目只写了 `id`/`name`，**没有 `input` 声明**。
3. pi-ai 提供层对未声明的自定义模型回退 `DEFAULT_INPUT = ["text"]`（`dsh-llm-pi-ai/lib/index.js:687,940`），故被当作纯文本路由。
4. 官方内置目录中**没有 qwen4-max**；百炼聚合对应三个官方预设 **Qwen Token Plan CN / Qwen Token Plan / Qwen Token Plan Individual**（Token Plan 订阅专用端点与 key）。用户选择保留现有自定义配置，不走官方预设。

### 变更内容

文件：`C:\Users\Miaki\.dsh\profiles\web\cordis.patch.yml`（工作区外，经沙箱越权批准修改）

为 `qwen` provider 下三个模型条目补 `input: [text, image]`：

| 模型 | 声明依据 |
|---|---|
| qwen4-max | 用户确认补视觉 |
| deepseek-v4.1-flash | 与官方目录声明一致（text+image） |
| deepseek-v4.1-flash-1017 | 日期快照，随基线模型推断 |

条目上方加了注释说明日期、依据与回退方法。**回退方式：删掉对应 `input` 行即可。**

### 验证结果

- 配置**热加载生效，无需重启**：修改后 `read_image` 的模态拒绝立即消失。
- 原图高 12225px 超过 `read_image` 的 8192px 单边上限 → 改用 OCR 阶段已生成的 2400px 切片（`.ocr-tmp/chunk_0..3.png`）逐片载入，**4 片全部成功**，端点真实支持视觉输入。
- 此前无视觉时已用本机 Windows 中文 OCR（WinRT，不联网）提取全文存于 `.ocr-tmp/ocr.txt`；本次目视原图后修正如下。

### 目视导图后的 OCR 修正

- 角色定位：**yuri = 人机交互**（QQ/OneBot 门户），**Philia = 情感人格**（代表"我"的立场）；OCR 曾把"情感人格"误挂到 yuri。
- Mephisto：集成所有工具和技能，且**不维护自身人格**（OCR 作"不维护自身"）。
- Philia：**主要任务**是维护关于我的数据（OCR 作"主要人物"）。
- "类似 **REA** 这样成熟的工具"——REA 为导图原文，非 OCR 错误；具体所指待用户说明，不猜测。
- Saseo 分支含"信息搜集方式：（未定）"节点。
- 末级分支为"**临时会话：开发者** → 架构：对 DeepseekHarness 的高度修改与定制"，其下说明：Agent 间通信和工具调用泛式采用 dsh 规则，不重复造轮子，约束和角色自己设计。
- 其余内容与 OCR 一致：核心约定（消歧义、防 AI 废料补全）、核心决策 MAGI（Philia/Saseo/MAGI 三方，人类反对需提交可信报告）、模式：互补与协作（以人为核心、时刻归档、确认后再开工，设计中）。

## 2026-12-11 工作区首次入库（git 仓库初始化）

用户指示"先把工作区同步到仓库"。结果：

- 仓库 `https://github.com/miaki03/philia.git`，实际推送走 SSH 别名：`git@github-mephisto:miaki03/philia.git`（密钥 `~/.ssh/id_ed25519_mephisto`，认证为 miaki03）。
- **远端是 SHA-256 对象格式**：首次推送报 `the receiving end does not support this repository's hash algorithm`（协商显示远端广告 `object-format=sha256`），本地以 `git init --object-format=sha256 -b main` 重建后推送成功。后续新设备 clone 不受影响，新建仓库需注意同一格式。
- 首次提交 `d5ab91e chore: 初始化工作区仓库`，入库 4 个文件：`.gitignore`、`归档说明.md`、`工作记录.md`、`IMG_1796639433698.jpg`；`.ocr-tmp/`、`.env`、`node_modules/` 等按 `.gitignore` 排除。
- 已验证 `git ls-remote origin`：`refs/heads/main` 与本地一致。
- 环境注意（多设备同步时适用）：DSH 沙箱内推送需越权（git 调起 `ssh.exe` 子进程受限）；HTTPS + Git Credential Manager 首次认证会卡住（本机无已存 GitHub 凭据），因此远端固定用 SSH 别名。

## 遗留 / 待办

- **工作流优化方案待用户拍板**（多 agent/多设备同步：仓库 `miaki03/philia` 已完成首次入库，当前仍可匿名读即 public；方案含 sync.mjs start/end、AGENTS.md、HANDOFF/PROGRESS/DECISIONS 三件套）。拍板前不动工。
- `.ocr-tmp/`（4 张切片 + ocr.txt）保留：原图超尺寸，切片是可直接载入的副本；工作流落地时决定入库或清理。
- 思维导图原图与 OCR 文本建议随首批提交入库（`docs/design/`），待工作流方案一并拍板。
