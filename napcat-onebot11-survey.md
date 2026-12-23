# QQ 民间协议端勘探报告（NapCat / OneBot 11）

> 用途：供开发 QQ 通道适配层（OneBot 11 客户端）的 Agent 直接消费。非人类阅读优化，事实密度优先。
> 勘探日期：2026-11-20（当日三轮：第二轮补齐 Milky/LLBot 形态等遗留项；第三轮补能力矩阵与参考实现，并剔除边界告警类内容）。所有信源访问于当日。
> 事实分级：**[一手]**＝官方文档/仓库直接抓取核实；**[多源]**＝≥2 独立二手信源印证；**[单源]**＝单一二手信源，使用前须复核；**[推断]**＝基于原理的推断，未实证。

---

## 0. 最重要结论（先读）

1. **NapCatQQ 主仓库已终结**。README 仅剩 "Ending / 到这里告一段落。"，main 分支 2 commits。[一手]
2. **OneBot 11 标准没有群消息历史拉取 API**。`get_group_msg_history` 不在标准公开 API 清单中，属 go-cqhttp 系私有扩展（NapCat 有实现）。补账功能不能假设跨实现可用，必须运行时探测。[一手（标准清单）+ 多源（NapCat 实现）]
3. **适配层按 OneBot 11 标准写，不要按"针对 NapCat"写**。标准是跨协议端保险：协议端死亡时可换实现（LuckyLilliaBot / Lagrange 等）而适配器零改动。
4. 正向 WS 的 `/event` 推送**不处理响应**，快速操作（reply/kick/ban 回执）仅 HTTP POST 上报可用。走 WS 就必须显式调 API。[一手]
5. **LLBot（LuckyLilliaBot）已确认具备无头纯协议模式**（完整实现 NTQQ 协议、不依赖 QQ 客户端），是 NapCat 首选继任协议端；官方文档站 `luckyLillia.com` 提供 OpenClaw/AstrBot 等对接指南。[一手]

---

## 1. 协议端生态现状（2026-11-20）

### 1.1 NapCatQQ — 已终结

- 仓库 `NapNeko/NapCatQQ`（12.9k stars / 2.0k forks）：README 标题改为 "Ending"，正文仅 "到这里告一段落。"，main 分支仅 2 commits。历史代码已清空（git 历史仅剩壳）。[一手]
- 停更背景：社区归因于 2026-11 上旬腾讯对第三方协议端生态的治理行动（SnowLuma 转私、qq-bridge 归档同期发生，均无官方信源）。[单源]
- **存量可用性**：已部署的 NapCat 实例（含镜像分发的发行版）在当前 NTQQ 版本下仍可运行；停更后后续 NTQQ 协议变更无上游修补。[多源]
- 镜像通道：`gitcode.com/gh_mirrors/na/NapCatQQ` 存在（多份技术文章引用其作为项目地址）。本机直连该镜像被 HTTP 418 拦截，如需拉取源码建议换出口网络。高 star 仓库普遍有 GitHub 镜像站备份，找归档/被封仓库时优先查镜像站。[多源]
- 官方文档站 `napcat.napneko.icu` 仍在线（以现在时态描述项目，无停更公告）：定位「天生无头，不依赖框架加载，不依赖 Electron，内存占用低至 50~100 MB」，Core/Adapter 架构。存量支撑资源可访：官方对接框架 `node-napcat-ts.huankong.top`、二次开发文档 `napneko.github.io/develop/plugin`、四个官方 QQ 群 + Telegram 社区仍挂在页面上。[一手]

### 1.2 幸存协议端

| 协议端 | 状态 | 协议 | 备注 |
|---|---|---|---|
| **LuckyLilliaBot**（原 LLOneBot，仓库经转移/改名） | 活跃（3.8k stars，3339 commits，GPL-2.0，Node ≥ 24） | OneBot 11 + Satori + Milky 三协议 | 官网/文档站 `luckyLillia.com`。[一手] **两种运行模式：① HOOK（有头）通过 PMHQ 暴露 QQ 功能；② 纯协议（无头）完整实现 NTQQ 协议、不依赖 QQ 客户端**——NapCat 死后的首选继任形态。[一手，官方文档] 安装形态：Desktop/CLI/Docker。[一手] 仓库地址存在两个：抓取 `LuckyLilliaDev/LuckyLilliaBot` 成功（经 `LLOneBot/LLOneBot` 重定向抵达），而文档站 GitHub 链接指向 `LLOneBot/LuckyLilliaBot`——组织迁移期歧义，使用前需复核。[一手，两地址均当日访问] 官方对接指南覆盖 Koishi/NoneBot2/AstrBot/Entari/真寻/DDBot/云崽/ZeroBot/**OpenClaw**。[一手] |
| **Lagrange.Core** | 活跃（master 为 V2，3.1k stars，739 commits） | 纯 C# NTQQ 协议实现；对外服务走 **Lagrange.Milky**（实现 Milky 协议） | 仓库 `LagrangeDev/Lagrange.Core`；v1 分支已 sunset；开发仓库 LagrangeV2 于 2026-07-23 归档并入 Core。[一手] 另有 `Lagrange.Core.NativeAPI` 提供 C ABI 兼容封装供非 .NET 语言调用。[一手] |
| NapCat fork | 未勘探到明确社区接棒 fork | OneBot 11 | 停更后 2k forks 中是否有人接棒未验证；如需可再勘探 |

### 1.3 协议标准动向

- **OneBot 11**：规范库 `botuniverse/onebot-11`（728 stars），官方文档站 `11.onebot.dev`。标准稳定，是当前事实上的最大公约数。[一手]
- **Milky**：新一代接口规范（官网 `milky.ntqqrev.org`，本机直连超时未读到原文；以下形态经 LLBot 官方文档交叉印证 [一手]）。通道三种：HTTP API 调用 / HTTP Webhook 推送 / WS 接收。**关键差异：WS 仅收推送、不支持调 API，所有 API 走 HTTP POST**（端点形如 `POST /api/get_login_info`）；WS 与 HTTP 共用一个端口（WS 路径 `/event`，另有 SSE `GET /event` 可流式取事件）。LLBot 官方评价：「开发起来比 OneBot11 友好很多，但目前发展中，功能没有 OneBot11 多」。结论：预留第二适配器位，当前仍先落 OneBot 11（生态成熟度优先）。[一手 + 推断]
- **Satori**：跨平台聊天协议（`satori.chat`）。LLBot 接入形态：HTTP 调用（Header 必须带 `Satori-Platform` + `Satori-User-ID`（机器人 QQ 号），端点形如 `POST /v1/friend.list`）+ WS 接收（连 `ws://.../v1/events` 后发 `{"op": 3}` 鉴权包即开始推送）。[一手，LLBot 文档]

### 1.4 官方路线（对照项，非本路线）

QQ 开放平台官方 Bot（含 `tencent-connect/dsh-qqbot` 官方插件、`@tencent-connect/qqbot-connector` SDK）健在且是官方主推。WebSocket 网关带 seq/session_id/Resume 断线补发。与民间路线的差异已在前期对话确认，此处不重复。民间路线选中理由：账号本体语义（私聊收件箱自动补发、群管理 API 全量、无消息模板审核）。[一手（官方文档）]

---

## 2. OneBot 11 契约精要

> 全部 [一手]，逐字提炼自 `11.onebot.dev` 官方规范（通信/消息段/事件/API/鉴权/元事件/字符串格式七页）。

### 2.1 正向 WebSocket（适配层推荐通道）

- OneBot 实现（协议端）启动 WS 服务器，接受三种路径：`/api`（仅调用）、`/event`（仅推送）、`/`（**双向，推荐**）。所有数据 JSON。
- 默认配置：`ws.enable=false`（需在协议端配置开启）、`ws.host=0.0.0.0`、`ws.port=6700`。
- **action 调用**（客户端→协议端）：
```json
{"action": "send_private_msg", "params": {"user_id": 10001000, "message": "你好"}, "echo": "123"}
```
  `echo` 可选、任意类型，响应原样带回（请求-响应配对键，适配层可用 UUID）。
- **action 响应**（协议端→客户端）：
```json
{"status": "failed", "retcode": 1404, "data": null, "echo": "123"}
```
  `retcode`↔HTTP 状态码映射：1400→400，1401→401，1403→403，1404→404。1401/1403 实际不会出现——**鉴权失败时连接直接断开**。
- `/event` 推送格式与 HTTP POST 上报完全一致，但：**无签名**（HTTP POST 的 X-Signature 无 WS 等价物）、**不处理响应数据**（即无法通过事件连接回执快速操作）。
- `/` 接口在同一条连接上提供两个方向的服务。
- 若同时启用 HTTP POST 上报 + 正向 WS：协议端会先 POST 上报、处理完响应后再向 `/event` WS 客户端推送（事件双发，注意幂等）。

### 2.2 鉴权

- 配置 `auth.access_token`（默认空）非空时：
  - 请求头 `Authorization: Bearer <token>`；
  - 或 query 参数 `?access_token=<token>`（无法改请求头时的后备）。
- 反向 WS 时由协议端在连接请求头中带 Bearer（本适配层不使用反向 WS）。

### 2.3 消息段（message segment，收发通用）

数组格式（推荐）每段 `{"type": ..., "data": {...}}`；字符串格式为 CQ 码。

| type | data 关键字段（收/发） | 说明 |
|---|---|---|
| `text` | `text` | 纯文本 |
| `face` | `id` | QQ 表情 ID |
| `image` | `file`(收发)、`url`(仅收)、`flash`(闪照)、`cache`/`proxy`/`timeout`(发送网络 URL 时可选) | 发送时 `file` 支持 4 种形式：**收到的文件名直接回发 / 绝对路径 `file:///...`（RFC8089）/ 网络 URL / `base64://...`** |
| `record` | `file`、`url`(仅收)、`magic`(变声)、`cache`/`proxy`/`timeout` | 语音；发送 `file` 形式同 image |
| `video` | `file`、`url`(仅收)、`cache`/`proxy`/`timeout` | 短视频 |
| `at` | `qq` | QQ 号或 **`all`**（全体成员） |
| `rps` / `dice` / `shake` | 无 | 猜拳/骰子/窗口抖动 |
| `poke` | `type`、`id`、`name`(仅收) | 戳一戳（type/id 语义见 Mirai PokeMessage） |
| `anonymous` | `ignore` | 匿名发消息（发送用） |
| `share` | `url`、`title`、`content`、`image` | 链接分享 |
| `contact` | `type`(qq/group)、`id` | 推荐好友/群 |
| `location` | `lat`、`lon`、`title`、`content` | 位置 |
| `music` | `type`(qq/163/xm/custom)、`id` 或 `url`/`audio`/`title` | 音乐分享；custom 时 url/audio/title 必填 |
| `reply` | `id` | **回复时引用的消息 ID** |
| `forward` | `id` | 合并转发（收）；内容需 `get_forward_msg` 取 |
| `node` | `id` 或 `user_id`+`nickname`+`content` | 合并转发节点（发）；content 可为字符串(CQ)或段数组 |
| `xml` / `json` | `data` | XML/JSON 消息 |

**CQ 码转义规则**（字符串格式时适配层必须正确实现）：
- 纯文本中：`&`→`&amp;`，`[`→`&#91;`，`]`→`&#93;`
- CQ 码参数值中：以上三项再加 `,`→`&#44;`
- CQ 码内不应有多余空格（`[CQ:face, id=178]` 是错的）。
- 数组格式无转义问题——**优先用数组格式**，CQ 仅在必须字符串时兜底。

### 2.4 消息事件结构

顶层公共字段：`time`(int64)、`self_id`(int64 机器人 QQ 号)、`post_type="message"`、`message_type`、`sub_type`、`message_id`(int32)、`user_id`、`message`、`raw_message`、`font`、`sender`。

- **私聊**：`message_type="private"`，`sub_type` ∈ `friend`/`group`(群临时会话)/`other`。`sender`: `user_id`/`nickname`/`sex`/`age`。
- **群聊**：`message_type="group"`，`sub_type` ∈ `normal`/`anonymous`/`notice`(系统提示)。另有 `group_id`、`anonymous`(匿名信息，非匿名时 null；含 `id`/`name`/`flag`，**禁言匿名用户需传 flag**)。`sender` 含 `user_id`/`nickname`/**`card`(群名片，@显示名优先取这个)**/`sex`/`age`/`area`/`level`/`role`(owner|admin|member)/`title`。
- ⚠️ **`sender` 字段是"尽最大努力提供"：不保证存在、不保证正确（缓存可能过期）**。适配层对 sender 做空值兜底。

**快速操作**（事件回执内 reply/at_sender/delete/kick/ban/ban_duration）：仅 HTTP POST 上报响应可用；**正向 WS /event 不处理响应，适配层不要依赖**，回复一律显式调 `send_*_msg`。

### 2.5 元事件

- `post_type="meta_event"`：
  - **lifecycle**：`sub_type` ∈ `enable`/`disable`/`connect`。**`connect` 仅（正/反向）WS 可收到**——这是适配层「连接就绪」初始化钩子的正确时机（触发补账流程）。
  - **heartbeat**：`status`(对象，含 online/good)、`interval`(距下次心跳毫秒)。**协议端默认 `heartbeat.enable=false`、interval=15000ms**——适配层依赖心跳做断连检测时，须在协议端配置中显式开启。
- 消息/通知/请求三类事件之外，元事件上报方式与普通事件完全一致。

### 2.6 公开 API 清单（标准全量）

发送类：
- `send_private_msg`(user_id, message, auto_escape) → message_id
- `send_group_msg`(group_id, message, auto_escape) → message_id
- `send_msg`(message_type, user_id/group_id, message, auto_escape) → message_id
  - `auto_escape` 仅在 message 为字符串时有效（true＝不解析 CQ 码）

消息获取类：
- `get_msg`(message_id) → time/message_type/message_id/real_id/sender/message
- `get_forward_msg`(id) → 消息内容（node 段数组）
- `delete_msg`(message_id)

群管理类：
- `set_group_kick`(group_id, user_id, reject_add_request)
- `set_group_ban`(group_id, user_id, duration；0＝解禁)
- `set_group_anonymous_ban`(group_id, anonymous 或 anonymous_flag, duration)
- `set_group_whole_ban`(group_id, enable)
- `set_group_admin` / `set_group_anonymous` / `set_group_card`(group_id, user_id, card) / `set_group_name` / `set_group_leave`(group_id, is_dismiss) / `set_group_special_title`
- `set_friend_add_request`(flag, approve, remark) / `set_group_add_request`(flag, sub_type, approve, reason)

信息类：
- `get_login_info` → user_id/nickname
- `get_stranger_info`(user_id, no_cache)
- `get_friend_list` → [{user_id, nickname, remark}]
- `get_group_info`(group_id, no_cache) → group_name/member_count/max_member_count
- `get_group_list`
- `get_group_member_info`(group_id, user_id, no_cache) → 含 role/card/level/join_time/last_sent_time/title 等
- `get_group_member_list`(group_id) → 列表态部分字段缺失，**以单查为准**
- `get_group_honor_info`(group_id, type) → 龙王/群聊之火等

媒体类：`get_record`(file, out_format)（需 ffmpeg）、`get_image`(file)、`can_send_image`、`can_send_record`

系统类：`get_status`(online/good)、`get_version_info`(app_name/app_version/protocol_version)、`set_restart`(delay，异步)、`clean_cache`

其他：`send_like`(user_id, times；每日上限 10)、`get_cookies`/`get_csrf_token`/`get_credentials`

### 2.7 契约级缺口（适配层设计必须处理）

1. **无群历史拉取标准 API**。标准仅有 `get_msg`(单条，需已知 message_id) 和 `get_forward_msg`(合并转发)。`get_group_msg_history` 是 go-cqhttp 系私有扩展（NapCat 实现并支持按 message_seq 定位回溯 [多源]，CSDN 有用它拉历史遍历图片的实证 [多源]）。**LLBot 官方自述其 OneBot11「兼容绝大多数 GoCQ 接口」[一手]，故大概率也实现该扩展**——但未一手逐项验证（apifox 文档站无法遍历、GitHub 源码直连超时），此为强推断。**补账模块必须运行时探测该扩展是否可用**（调用看 retcode），不可用则降级「接受丢失窗口」（该不确定性已被原设计天然兜底）。
2. 私聊收件箱语义（离线私聊登录后由服务器投递）与群聊存档语义（服务器保留、需主动拉）为架构原理推断，非规范条文，但与 OneBot 事件模型自洽。[推断，前期对话已论证]
3. 快速操作仅 HTTP POST 可用（见 2.4）。
4. `/event` 推送与 HTTP POST 上报可能双发（见 2.1 末条）——若协议端两者都配了，幂等必须以 `message_id` 为准。

### 2.8 实现级扩展参考（LLBot / GoCQ 系，非标准）

> 来源：LLBot 官方 API 文档站事件 schema（api.luckylillia.com/schema-189483988）。[一手] 这些字段**非 OneBot 11 标准内容**，是 GoCQ 兼容系的实现习惯（NapCat 同族）。适配层策略：可用则用、缺省兜底。

事件层扩展：
- **`message_seq`（消息序列号，LLBot 事件必填字段）**——补账位点的天然锚点，比 message_id 更适合按序回溯（NapCat 的 `get_group_msg_history` 正是按 message_seq 定位）
- `post_type` 枚举含 **`message_sent`**——自消息回显事件（Agent 能「看见自己发的话」，多轮上下文构建无需自行记账）
- `target_id`（自消息目标）、`temp_source`（临时会话来源，0=群聊）、`real_id`（仅 get_msg 响应）
- `sender` 增 `group_id`（临时聊天来源群号）

消息段扩展（2.3 标准表之外）：
- `keyboard`：QQ 按钮消息（rows/buttons，含 render_data 与 action/permission 结构）
- `markdown`：Markdown 段（content）
- `mface`：商城表情包（emoji_package_id/emoji_id/key/summary/url）
- `file`：文件段（file/url/path/file_size/file_id/thumb/name）
- `dice`/`rps` 携带 `result` 结果值；**`at` 段增 `name`（显示名）**——LLBot 下 @ 翻译层可免查映射表
- `record`/`video` 增 url/path/file_size/name/thumb

API 响应扩展：`status/retcode/data` 之外增 **`message`/`wording`**（错误描述，便于诊断）与 `echo`。

### 2.9 能力矩阵与参考实现

**能力矩阵**（标准层 = OneBot 11 规范；扩展层 = GoCQ 兼容系实现习惯）：

| 能力 | 标准层 | 扩展层 | 备注 |
|---|---|---|---|
| 群管理全量（2.6 所列：踢/禁/管理员/名片/群名/头衔/荣誉/审批/点赞/戳一戳） | ✅ | — | 直接注册为工具 |
| 群公告 / 群文件 / 精华消息 | ❌ | ✅ GoCQ 系扩展 | 运行时探测后注册 |
| 群历史补账 | ❌ | ✅ `get_group_msg_history`（NapCat 按 message_seq 定位；LLBot 强推断） | 运行时探测 |
| 富消息感知（接龙/红包/卡片/小程序） | ✅ `json`/`xml` 段收 | — | 进站翻译层文本化 |
| 发接龙（原生卡片） | ❌ | ❌ 无专用接口；伪造 app 消息受服务端校验限制，未证实可行 | 文本形式参与可行 |
| QQ 支付 / 转账 / 拆红包 | ❌ | ❌ 消息协议范围外，无协议端实现 | 不在通道能力域内 |

**参考实现：openclaw-napcat**（`github.com/Aliang1337/openclaw-napcat`）——OpenClaw 的 QQ 消息通道插件，基于 NapCat 的 OneBot 11 反向 WS；将 17 项 QQ 操作做成 agent 工具（点赞、用户/群信息、禁言、踢人、戳一戳、群名片、好友/群列表、群管理、群公告、群荣誉等），含语音 STT 转文字、@提及自动识别 QQ 号。与本项目「Agent + OneBot 11 通道」架构同构，工具划分与命名可直接参考。[repo 自述经搜索摘要取得，未直抓页面，使用前复核]

---

## 3. 现有编排框架的空白（拟人化 Agent 建议模块）

> 调研对象：AstrBot（2.7万+ stars，IM-native 编排平台 [多源，百科+官方站]）、LangBot（多平台 AI 聊天平台 [多源]）。以下为它们**没做好/没内置**、而「高度模拟真人」的 Agent 应当补的模块清单，按优先级排序。

### M1. 节奏/时机引擎（Timing Engine）— 最高优先级

- 现状：框架全部是「事件→立即回复」的同步管道。概率回复、可变延迟、随机忽略、免打扰时段在社区只有零散自研（ARM64+RAG 方案自建过 Timing Agent 规则引擎 [单源]；拟人化教程把「概率回复/模拟真人节奏」列为难点 [单源]）。AstrBot 的主动关怀靠第三方插件（`astrbot_plugin_proactive_chat`；Conversa 插件支持免打扰时段/无回复冷却/上下文条数 [多源]）。
- 建议设计：独立决策层，位置在 **LLM 输出之后、发送之前**——不揉进提示词（提示词管不了延迟和频率）。输入（会话热度、最近活跃时间、话题相关度、@与否、时段），输出（回/不回、延迟多少秒、拆几条发）。参数化：基础延迟分布（如 lognormal）、回复概率曲线、深夜降频。
- 附带收益：消息发送频率上限天然内建。

### M2. 群聊补账模块 — 高优先级

- 现状：**没有任何框架做**。AstrBot/LangBot 只消费实时事件流。
- 建议设计：每会话持久化位点（最后处理 message_id/seq）→ lifecycle `connect` 钩子触发 → 探测 `get_group_msg_history` 扩展可用性 → 可用则回拉 diff 追灌管线、不可用则标记丢失窗口。全程以 message_id 幂等。私聊无需补账（收件箱语义）。

### M3. 出站拟人化排程 — 中优先级

- 现状：LLM 长回复一股脑单条发出。Conversa 被实测吐槽「主动消息不会分段」[单源]。
- 建议设计：长回复按句子边界拆多条，条间随机间隔（模拟打字）；偶发表情段（face）混排。与 M1 同层实现。

### M4. 身份映射缓存 — 中优先级

- 现状：@ 翻译（qq→显示名）是各框架通病（腾讯云文章点名「@ 的解析」是 IM 机器人经典坑 [多源]）。
- 建议设计：进站时把 at 段文本化为 `@{card||nickname}(qq=xxx)`；出站 DSL（如 `[at:qq]`）翻译回 at 段。映射表用 `get_group_member_list` 拉取 + TTL 缓存 + 进站事件增量更新（sender.card 实时刷新缓存）。显示名优先级：`card` > `nickname`（群名片优先，规范语义）。GoCQ 系实现（LLBot）的 at 段自带 `name` 显示名（见 2.8），存在时直接用、缺失再走映射表。

### M5. 会话隔离与人格记忆 — 中优先级

- 现状：AstrBot 已内置人设/Sub Agents/长期记忆/定时任务 [多源]，LangBot 有流水线人设。此块自研 Agent 的增量价值在于**与 DSH 式系统提示词体系融合**（本项目已有 dsh-standard-prompt-template.md 素材）。
- 建议设计：群/私聊上下文分离；群内按 group_id 维护滚动窗口；长期记忆摘要落盘。boundary conditions 里写清上下文裁剪规则。

### 统一设计原则

**凡「文本模型世界」与「结构化协议世界」交界处，显式建翻译/决策层**：进站文本化（M4）、出站结构化（M4）、节奏决策（M1/M3）、中断恢复（M2）。这四层与人格/工作流完全解耦，平台无关——将来换协议端或加 Milky/官方 Bot 适配器，上层零改动。

---

## 4. 给开发 Agent 的最小落地路径

1. **协议端选型**：当前推荐 **LLBot 无头（纯协议）模式**（OneBot 11 出口，文档站 luckyLillia.com）；存量 NapCat 实例可继续跑至 NTQQ 断链。适配层对两者零差异（同一契约）。
2. **OneBot 11 正向 WS 客户端**：连 `ws://<host>:<port>/`（协议端开启 ws，默认 6700；LLBot 的 OneBot11 另支持 HTTP/反向 WS/HTTP POST 全四通道，任选；LLBot HTTP 通道还提供 SSE `/_events` 事件流），Bearer 鉴权；echo 用 UUID 配对；`lifecycle.connect` 触发初始化；heartbeat 超时判死连重连（协议端需开启心跳）。
3. **消息段双向翻译**：数组格式为 canonical；实现 CQ 转义器备用；@/reply/image 按 2.3 表处理；LLBot 扩展段见 2.8。
4. **位点 + 幂等**：每会话 last message_id 落盘（LLBot 下优先 `message_seq`，见 2.8）；处理前查重。
5. **启动补账**（M2 流程）。
6. **API 注册为 Agent 工具**：至少 `send_group_msg`/`send_private_msg`/`get_group_member_list`/`get_group_msg_history`(探测)/`set_group_ban`。工具 schema 直接映射 API 参数表（见 2.6），LLM function calling 传结构化参数，不靠文本约定发 @。
7. **节奏层**（M1）串在发送前。
8. 部署形态：协议端容器 `restart=always`；私聊重要流程优先（收件箱语义天然不丢）。

---

## 5. 信源清单

一手（当日直接抓取成功）：
- NapCatQQ 仓库现状：https://github.com/NapNeko/NapCatQQ （Ending/2 commits/12.9k stars）
- OneBot 11 规范（7 页全量）：https://11.onebot.dev/ （communication/ws.html、communication/authorization.html、message/segment.html、message/string.html、event/message.html、event/meta.html、api/public.html）
- 规范库：https://github.com/botuniverse/onebot-11 （728 stars/20 commits）
- LuckyLilliaBot：https://github.com/LuckyLilliaDev/LuckyLilliaBot （经 LLOneBot/LLOneBot 重定向；3.8k stars/3339 commits/GPL-2.0/三协议）
- LLBot 官方文档站：https://luckyLillia.com/ （guide/introduction 双模式与纯协议无头声明、guide/develop 三协议通道细节、guide/faq）
- LLBot API 文档站（apifox）：https://api.luckylillia.com/doc-7202281 、事件 schema https://api.luckylillia.com/schema-189483988 （扩展字段一手来源）、API 样例 https://api.luckylillia.com/api-149035376
- NapCat 官方文档站：https://napcat.napneko.icu/ （仍在线；生态与社区链接）
- Milky/Satori 接入形态一手来源均为 LLBot 文档（Milky 官网 milky.ntqqrev.org 本机直连超时）
- LagrangeV2（归档）：https://github.com/LagrangeDev/LagrangeV2 （2026-07-23 归档，指向 Lagrange.Core）
- Lagrange.Core：https://github.com/LagrangeDev/Lagrange.Core （3.1k stars/V2 on master/Lagrange.Milky）
- AstrBot 官方站：https://docs.astrbot.app/
- QQ 官方 Bot Agent 接入文档（前期对话核实）：https://bot.q.qq.com/wiki/agent-qqbot/ 、WebSocket 网关 Resume 语义：https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/reference.html

多源印证（二手）：
- NapCat 实现 get_group_msg_history 扩展及用法（GitHub issue #1521 等）、NapCat 无头架构与 OneBot 11 完整实现、LuckyLilliaBot 三协议支持、AstrBot 主动消息插件生态与「不分段」吐槽、腾讯云「IM 机器人十一渠道」工程文（@解析/频率坑位）
- gitcode 镜像存在性：gitcode.com/gh_mirrors/na/NapCatQQ（多篇技术文章引用）

单源（使用前须复核）：
- 生态治理行动传闻（SnowLuma 转私、qq-bridge 归档等，2026-11 社区叙事）
- openclaw-napcat repo 自述（经搜索摘要，未直抓）
- 拟人化 Timing Agent 自研案例（CSDN 163763920）、拟人化接入难点叙事（CSDN 164518538）

未验证（明确存疑待查）：
- NapCat 最后发行版本号（GitHub releases 直连不通、文档站子路径 404、搜索噪音未果；建议以镜像站/gitcode 发行包核实）与社区是否有接棒 fork
- LLBot 对 `get_group_msg_history` 的逐项实现（强推断可用，运行时探测兜底）
- LLBot 仓库组织名歧义（抓取路径 `LuckyLilliaDev/LuckyLilliaBot` vs 文档站 GitHub 链接 `LLOneBot/LuckyLilliaBot`）
- Milky 官方规范原文（milky.ntqqrev.org 直连超时；形态经 LLBot 文档交叉印证）

