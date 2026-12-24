# 真机接入手册：装 LLBot，拿到"WS 地址"和"access_token"

> 你在问的两个值（LLBot 的 WS 地址、access_token）**不是现成的东西，是装好 LLBot 之后它自己生成/提供的**。
> 这份手册从零到"私聊能回复"，照着做即可；卡住就把界面截图或报错贴给我。
> **先看 §0.5：新版 LLBot 还需要一个官方 Manager 的 Auth Token，目前该站暂停新用户注册（2026-11-28 实测）。**
> 官方依据：[LLBot 文档 · 快速安装](https://luckylillia.com/guide/choice_install)、[LLBot 配置](https://luckylillia.com/guide/config)、[协议开发对接](https://luckylillia.com/guide/develop)。

## 0. 先理清三个概念

| 名词 | 通俗解释 | 从哪来 |
|---|---|---|
| **小号 QQ** | 机器人登录用的 QQ 账号（别用主号，见 §1 风险） | 你自己注册/已有的号 |
| **LLBot（LuckyLilliaBot）** | 一个本地程序：替你登录小号 QQ，并把 QQ 的消息通过一个"插座"交给我们的程序、把我们的回复发回 QQ | 从 GitHub 下载安装 |
| **WS 地址** | 上面那个"插座"的位置，形如 `ws://127.0.0.1:3001` | 装好 LLBot、打开 OneBot 11 正向 WS 后就有（默认端口 3001） |
| **access_token** | 插座上的口令（防止本机别的程序乱连），默认**空**=不校验 | LLBot 配置里的 `token` 字段；空着也能用，建议设一个随机串 |
| **DeepSeek API key** | 模型调用密钥 | **你已经有了**，填进 `.env` 的 `LLM_API_KEY` 即可 |

一句话：**LLBot 没装，所以这两个值现在不存在；装上它就都出来了，而且默认值正好和我们的默认配置对得上。**

## 0.5 先确认：Auth Token（2026-11 起的新前置，重要）

**LLBot v8.x 启动前会检查 `bin/llbot/data/auth_token.txt`，没有就直接退出（"错误: 没有 Auth Token"）。**
这个 token **不是** OneBot 的 `access_token`，而是 LLBot 官方 Manager 站的**账号令牌**（用于它的签名服务 SignProxy）。

- 获取地址：<https://auth.luckylillia.com>（大陆接入点：<https://llbot.wumiao.wang>）
- 流程：登录（GitHub OAuth / 微信扫码）→ 「我的 Token」→「生成 Token」→ 复制 → 粘贴到
  `E:\stella\.llbot\cli\bin\llbot\data\auth_token.txt`（明文只显示一次，丢了重新生成，旧的立即失效）。
- **当前状态（2026-11-28 实测）**：该站 `registration_enabled=false`、`email_registration_enabled=false`，
  页面明确写"当前暂停新用户注册及注册申请，已有账号仍可正常登录"。
  → **没有 Manager 老账号就拿不到 token**。用占位 token 会被签名服务 401 拒绝（实测）。
- 旧版本 v7.12.15 不需要 token，但它的偏移数据服务器 `pmhq.luckylillia.com` 已不可达，
  且不支持本机 QQ `9.9.33-51802`（实测报"未找到当前 QQ 版本的偏移数据"）→ 旧版也走不通。
- **结论**：真机接入暂时卡在 Auth Token。等你能登录 Manager 账号（或官方恢复注册）后，
  把 token 写进上面那个路径，我这边即可继续（其余已全部准备好）。

## 1. 风险先说清

- LLBot 是第三方 QQ 协议端（非官方），**有被腾讯风控/封号的可能**；官方也提示"无头模式有掉线风险，号体质不佳的慎用"。
- 所以：**用一个小号**、仅自己用、不分发（项目已定 D-004）。主号不要登。
- 本机监听默认 `onlyLocalhost: true`，不要暴露到公网。

## 2. 安装 LLBot

打开官方快速安装页，三选一（Windows 推荐 **Desktop** 或 **CLI**）：

- 官方页面：<https://luckylillia.com/guide/choice_install>
- 仓库（参考）：<https://github.com/LLOneBot/LuckyLilliaBot>

| 形态 | 适合 | 说明 |
|---|---|---|
| **Desktop** | 第一次装、想要界面 | 有 GUI，左侧「Bot 配置」里改配置 |
| **CLI** | 不想装 GUI | 解压即用，配置在 `bin/llbot/data/config_<QQ>.json` |
| Docker | 熟悉容器 | 配置在 volume 里 |

两种运行模式（官方文档）：
- **HOOK（有头）**：需要本机装 QQ 客户端，LLBot 挂在 QQ 上；
- **纯协议（无头）**：不需要 QQ 客户端，但官方提示有掉线风险（`pmhq_config.json` 里 `headless: true`）。

> 建议先用 Desktop 默认形态把链路跑通，稳了再考虑无头。

## 3. 登录小号 + 打开 OneBot 11 正向 WS

1. 启动 LLBot，打开 **WebUI：<http://localhost:3080>**（Desktop 也可以直接点左侧「Bot 配置」）。
2. 按提示用**手机 QQ 扫码**登录小号（二维码在终端或 WebUI 上）。
3. 在配置里确认 OneBot 11（`ob11`）：
   - `enable: true`
   - `connect` 里 **`type: "ws"`（正向 WS）`enable: true`**
   - `port: 3001`（默认；你也可以改，但要跟着改 `.env`）
   - `token: ""`（默认空；**建议**换成随机串，比如 32 位字母数字，然后 `.env` 里填同一个）
   - `messageFormat: "array"`（默认 array，保持即可；我们 CQ 字符串也支持）
   - 顶层 `onlyLocalhost: true`（默认）
4. 反向 WS（`ws-reverse`）**不要开**——我们是"客户端连它"的正向 WS。

**到这里你就有两个值了：**
- WS 地址：`ws://127.0.0.1:3001`（端口改过就换成你的）
- access_token：你刚设的 token（没设就是空）

## 4. 填进 Stella

仓库根 `E:\stella` 下（这两个文件已被 gitignore，不会入库）：

```powershell
Copy-Item config.example.yaml config.yaml
Copy-Item .env.example .env
```

**`.env`**（只改这两行，key 不要贴到聊天里）：

```ini
ONEBOT_WS_URL=ws://127.0.0.1:3001
ONEBOT_ACCESS_TOKEN=            # LLBot 的 token；没设就留空
LLM_API_KEY=sk-你的DeepSeekKey
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_MODEL=deepseek-chat
```

**`config.yaml`**：先用示例默认值即可，注意两点：
- `trigger.groups` 先保持 `{}`（群默认不处理，D-006），**先只测私聊**；
- 默认免打扰 **23:30–07:30**，如果现在是这个时段，回复会被静默——先在 `trigger.profiles` 的 `silence` 里临时改窗口，或等窗口外再测。

## 5. 验证（两条命令）

> 前置：`auth_token.txt` 已写入有效 token（见 §0.5）；本机已准备好 `.llbot/cli`（LLBot v8.3.2）与配置（WebUI `127.0.0.1:3081`、OneBot11 正向 WS `3001`、随机 access_token 已同步进 `.env`）。

```powershell
$env:CI='true'
pnpm build
node dist/src/app/doctor.js --config config.yaml --probe     # 真连一次协议端
node dist/src/app/main.js --config config.yaml               # 前台启动，Ctrl+C 退出
```

预期：

| 检查 | 预期 |
|---|---|
| `doctor --probe` | `状态: {"state":"connected",...}`、`selfId` 是你的小号、`online: true` |
| `doctor` 配置告警 | 不再出现 `accessToken 为空` / `llm.apiKey 为空` |
| `main` | 打印 `通道已连接`；没有反复 `通道连接失败` |
| 真发消息 | 用你的主号**私聊小号**发"在吗" → 收到回复 |
| 日志 | `node dist/src/app/tail.js --limit 30` 能看到 `触发决策` → `LLM 响应` → `应答完成` |
| 落盘 | `data/sessions/private_<主号>.jsonl` 出现 user + assistant 两条 |

## 6. 常见问题

| 现象 | 原因/处理 |
|---|---|
| `连接被拒` / `401` | token 不一致（LLBot 里设了、`.env` 没填，或反过来）；或没开 OneBot 11 正向 WS |
| probe 成功但发消息没反应 | ① 免打扰时段（§4）；② 小号未真正登录（LLBot 里看状态）；③ 私聊 profile 的 `gate.private` 被关了；④ 看 `tail` 的决策 reason |
| 群里不回 | **预期**：群默认不处理。要在 `trigger.groups` 写 `"群号": "quiet-group"` 这类绑定并重启进程 |
| LLBot 频繁掉线 | 无头模式风险；换 Desktop/HOOK，或配官方"掉线邮件通知" |
| WebUI 打不开 | 端口 3080 被占/被改；看 LLBot 日志里的实际地址 |

## 7. 装好之后

把 `doctor --probe` 的输出（QQ 号可打码）发我，我判断下一步：
先私聊跑通 → 再绑定一个群测 @ → 再按 `docs/smoke-checklist.md` 逐节过。
装的过程中任何一步卡住，直接把 LLBot 的界面截图或报错原文贴过来。
