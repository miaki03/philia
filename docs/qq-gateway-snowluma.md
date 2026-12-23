# 真机网关：SnowLuma（替代 LLBot 的路线）

> 结论：**LLBot 新版要官方 Manager 的 Auth Token，而该站当前暂停新用户注册（D-026）**，新账号走不通。
> 2026-11 的 Windows 社区主流路线换成了 **SnowLuma**：它直接接入你正在运行的 QQ 客户端，提供 **OneBot 11**，
> 不需要注册官方账号、不需要 Auth Token；你只需要**登录 QQ 小号**。
> 我们的协议层只认 OneBot 11，所以换成 SnowLuma 后 **Philia 代码零改动**。

## 它是什么

- SnowLuma（v2.4.2）是面向 QQ 客户端的 TypeScript 互操作运行时：把 QQ 原生会话转换成 **OneBot v11** 动作/事件，
  通过 **WebSocket / HTTP / WebUI / SDK / MCP** 暴露。
- 运行方式：Windows 解压即跑（自带 Node），`launcher` 启动后 WebUI 在 `http://127.0.0.1:5099`；
  原生模块接入已登录的 QQ 进程（本机 QQ 版本 `9.9.33-51802` 由 v2.4.2 覆盖）。
- 许可：源码可见**非商业**许可（EULA），个人自用/研究可以；**仅自用，不分发**（与 D-004 一致）。
- 风险与 NapCat/LLBot 同级：非官方协议工具，可能触发 QQ 风控；**用小号、风险自担**。

## 工作区里已经准备好的东西

| 项 | 位置 | 说明 |
|---|---|---|
| SnowLuma v2.4.2 | `E:\philia\.snowluma\app\` | 官方发行包；**sha256 已按官方 release.json 校验通过** |
| 启动脚本 | `E:\philia\.snowluma\启动SnowLuma.bat` | 双击运行；带自动同意 EULA/隐私 + 自动接入 QQ 进程 |
| OneBot 配置 | `.snowluma\app\config\onebot.json` | 正向 WS `127.0.0.1:3001`、`accessToken` 与 `.env` 的 `ONEBOT_ACCESS_TOKEN` 一致 |
| Philia 配置 | `.env` / `config.yaml` | `ONEBOT_WS_URL=ws://127.0.0.1:3001` 已就绪；DeepSeek key 待填 |

> 注意（2026-12-23 接管时更新）：原文“DSH 沙箱 spawn EPERM”是归档前环境的事实；当前是 Codex 环境，接管时**没有尝试**在沙箱内启动 SnowLuma（它会 fork 子进程 + IPC，还要接管已登录的 QQ），真机仍按本手册由用户**在桌面双击脚本并登录 QQ 小号**。

## 步骤（你只需要两步 + 一句"好了"）

1. **双击** `E:\philia\.snowluma\启动SnowLuma.bat`
   - 会弹一个命令行窗口（**保持开着，最小化即可**）；不会再自动打开浏览器。
   - WebUI 控制台**不需要进**；如果浏览器里还开着登录页，直接忽略/关掉（它只是管理面板，不影响接入）。
   - 如果 Windows 防火墙弹窗，允许（只监听 127.0.0.1）。
2. **打开 QQ 登录小号**
   - `F:\Tencent\QQNT\QQ.exe`（或开始菜单里的 QQ）；扫码/密码登录**小号**，别登主号。
   - SnowLuma 会自动接入这个 QQ 进程（脚本里设了自动接入）。
   - 如果 WebUI 里显示"未接入"之类，点一下「接入/加载进程」，选 `QQ.exe`。
3. 回来告诉我"好了"。我会：
   - 读 `app\logs\snowluma.log` 确认 OneBot 3001 在监听、账号已接入；
   - 跑 `doctor --probe` 验证 OneBot 连接；
   - 启动 Philia，让你私聊小号发一句"在吗"，验证第一个真实回合（工具调用 → 拆段 → 回执 → 落盘）。

## 常见问题

| 现象 | 处理 |
|---|---|
| 双击后窗口一闪而过 | 看 `app\logs\snowluma.log`；多半是 Node 版本/杀毒拦截（原生 dll 可能被拦） |
| WebUI 打不开 | 等 10–15 秒；或手动开 <http://127.0.0.1:5099> |
| WebUI 要密码 | 初始凭据打印在 `app\logs\snowluma.log`（"Initial WebUI Credentials"）；也可不管 WebUI，接入是自动的 |
| QQ 登不上/被风控 | 换时间/换小号；第三方协议端风险（EULA 已写明） |
| Philia 连不上 3001 | 确认 SnowLuma 日志里 OneBot WebSocket 已监听；确认 `.env` token 与 `config/onebot.json` 一致（已自动同步） |

## 安全提醒

- `config.yaml`、`.env`、`.snowluma/`、`data/` 都已 gitignore，**不会入库**；内含 QQ 登录态，别外发。（已弃用的 `.llbot/` 只在归档 zip 里保留，活动工作区已清理。）
- SnowLuma WebUI 默认只监听 `127.0.0.1`，不要改成公网。
- 本项目仍为"仅自用、不分发"（D-004）。
