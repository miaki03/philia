# 真机冒烟清单（T6 产出）

> 目的：在**真实协议端（当前路线 SnowLuma；LLBot / NapCat 为历史或备选，均走 OneBot 11 正向 WS）+ 真实 LLM（DeepSeek）**上，按顺序验证
> Stella 的私聊 / 群绑定 / @ / 断线重连 / 回执与死信 / 会话流与日志 / 重启恢复 / 回滚。
>
> 离线故障剧本 F1–F10 已由 `test/e2e/**` 覆盖（`node --test --test-isolation=none --test-force-exit "dist/test/e2e/**/*.test.js"`，
> 19 个用例、全离线、约 6s）；本清单只做人真机能验证的部分，**每项都写"操作 + 预期"，照着做即可**。
>
> 约定：
> - 命令都在仓库根 `E:\stella` 下执行；PowerShell 先 `$env:CI='true'`。
> - 所有 `node dist/...` 命令都要求先 `pnpm build`（改了 TS 不 build 等于跑旧代码）。
> - 进程用 `Ctrl+C` 优雅退出（会打日志 `Stella 已退出`）；不要直接杀终端。
> - 真实 token / 聊天正文 / 人格文件**只留在本机**：`config.yaml`、`.env`、`data/` 都在 `.gitignore` 里，不入库。
> - **第一次接真机先看 [qq-gateway-snowluma.md](qq-gateway-snowluma.md)**（当前路线：桌面双击启动 SnowLuma、登录 QQ 小号、核对 WS/token）；[llbot-setup.md](llbot-setup.md) 是已弃用的历史路线，只作参考。

## 0. 命令速查

```powershell
$env:CI='true'
pnpm build                                                   # 编译到 dist/
node dist/src/app/doctor.js --config config.yaml             # 离线自检（配置/规则/数据/告警）
node dist/src/app/doctor.js --config config.yaml --probe     # 真连一次协议端，打印 status/capabilities 后断开
node dist/src/app/main.js --config config.yaml               # 启动（前台跑，Ctrl+C 退出）
node dist/src/app/tail.js --limit 100 --level info           # 回放最近日志
node dist/src/app/tail.js --session group:123456789 --grep 应答完成 --limit 50
pnpm dev:mock                                                # 不接真机时的离线全链路自检（mock 协议端+mock LLM）
```

数据目录（默认 `data/`，`.gitignore`）：

| 路径 | 内容 |
|---|---|
| `data/logs/stella-<date>.jsonl` | 结构化日志（一行一条 JSON，`tail` 回放） |
| `data/wal/sessions/<key>.jsonl` | 入站事件 WAL（accepted→processing→done/failed，每条 fsync） |
| `data/state/outbox.jsonl` | 出站 outbox（queued→sending→sent→acked/failed） |
| `data/dead/<date>.jsonl` | 死信（unknown-ack / send-failed / rule-error / handler-error） |
| `data/sessions/<key>.jsonl` | 会话流（user + assistant 两个角色） |
| `data/identity/persona.md` | 人格正文（可选，人可读可改） |
| `data/users/<qq>.json` | 用户记忆（`memory.remember` 工具才写） |

---

## 1. 启动前检查

| # | 操作 | 预期 |
|---|---|---|
| 1.1 | `Copy-Item config.example.yaml config.yaml`，按真机改 `channel.url` / `channel.accessToken` / `llm.*` / `trigger.groups` | 文件存在；`trigger.profiles` 里至少有 `private`；`trigger.defaultPrivateProfile` 指向存在的 profile |
| 1.2 | 在 `.env` 里配密钥（或直接写进 `config.yaml`）：`ONEBOT_ACCESS_TOKEN`、`LLM_API_KEY`；`.env` 与协议端里的 token **一致** | `node dist/src/app/doctor.js --config config.yaml` 的"配置告警"里不再出现 `accessToken 为空` / `llm.apiKey 为空` |
| 1.3 | 按 [qq-gateway-snowluma.md](qq-gateway-snowluma.md) 启动 SnowLuma（或备选 OneBot 11 协议端），确认 **正向 WebSocket** 监听 `ws://127.0.0.1:3001`、token 与 `.env` 一致、QQ 小号已注入 | SnowLuma 日志显示 OneBot WS 已监听且账号在线；`node dist/src/app/doctor.js --config config.yaml --probe` 打印 `状态: {"state":"connected",...}`、`selfId` 是自己小号、`online` 为 true、能力 `notes` 有探测结果（`未配置 probeGroupId` 属正常） |
| 1.4 | `doctor` 看"触发"段：`rulesDir` 下的 `.mjs` 规则文件列表、每个 profile 的 gate/silence、群绑定列表 | 列出的规则文件就是 `rules/` 里真实存在的；`群绑定: …` 是你要测的群号；改完 `config.yaml` 要重启进程（profile/groups 不走热重载） |
| 1.5 | 检查 `agent.maxSteps` / `llm.timeoutMs` / `egress.maxSegments|maxCharsPerSegment|segmentDelayMs` 是否合理 | 默认即可；真机慢可把 `llm.timeoutMs` 保持 ≥30000 |
| 1.6 | 磁盘与权限：确认 `E:` 有空间（日志/WAL 会持续增长）；`data/` 可写 | `doctor` 的"数据目录"段正常打印；首次启动会自动建目录 |
| 1.7 | 免打扰检查：`trigger.profiles.*.silence`（默认 23:30–07:30）按**本机本地时区**算 | 若现在落在窗口内，回复会被静默——这是预期行为；先临时改窗口或等到窗口外再测基本回复 |
| 1.8 | 人格（可选）：放 `data/identity/persona.md` | 机器人说话风格跟随该文件；`doctor` 显示 `persona 文件: 存在` |
| 1.9 | 备份：`Copy-Item data data.bak -Recurse`（首次可跳过） | `data.bak` 存在；后面做崩溃恢复实验时可回滚 |
| 1.10 | 先跑离线回归：`pnpm check` | 245/245 通过（226 单测 + 19 e2e），再上真机 |

---

## 2. 私聊冒烟

| # | 操作 | 预期 |
|---|---|---|
| 2.1 | `node dist/src/app/main.js --config config.yaml` | 日志依次有 `Stella 启动`、`通道已连接`（含 status/capabilities）、`触发规则已加载`；**无 error 级日志** |
| 2.2 | 用你的小号给机器人发私聊：`在吗` | 0.8–2.4s（`profile.delay`）后回一条口语化短回复；同一条消息**只回一次**；会话流新增 user+assistant 各一条 |
| 2.3 | 发：`你现在状态正常吗？`（触发工具） | 日志出现 `LLM 请求工具`（`info.selfStatus`）与 `应答完成`（`steps≥2`）；回复与在线状态有关 |
| 2.4 | 发：`记住我喜欢喝茶`（`memory.remember`，仅当策略允许；默认低危放行） | 回复确认；`data/users/<你的QQ>.json` 出现 `notes`，说明工具闭环生效（注：v1 甲档上下文只注入人格+最近会话流，**不会**把用户记忆读回 prompt，D-014 乙档才做；别期待跨会话回忆） |
| 2.5 | 连续发 3 条普通私聊 | 按 `reply.probability.normal`（默认 0.9）基本都回；未回的日志有 `不回复 reason=no-rule-hit` 或概率未命中 |
| 2.6 | 频率闸：临时把 `egress.rate.perUserPerMin` 改 `1` 后重启，连发 3 条 | 只回 1 条，日志 `频率闸拦截，不发送`，`data/dead/<date>.jsonl` 出现 `rate-limited`；验证后**改回原值并重启** |
| 2.7 | 让机器人发长回答（例如"讲讲你在干嘛，多讲一点"） | 按句拆成多段（≤`maxSegments`=4 段、每段 ≤180 字），段间 0.8–2.4s；**首段是引用回复**，后续段不带引用 |
| 2.8 | 断线期间发私聊（见 §4） | 断线期间不回复；重连后新消息恢复正常，旧消息不补（v1 承诺边界，D-012） |

---

## 3. 群绑定与 @ 冒烟

> 顺序很重要：**先在"未绑定"状态验证默认不处理，再绑定**（D-006 群默认不处理）。

| # | 操作 | 预期 |
|---|---|---|
| 3.1 | 绑群前：在测试群里 @ 机器人发一句话 | **不回复**；日志 `不回复 … reason=no-group-rule`；该消息仍进历史缓冲 |
| 3.2 | `config.yaml` 的 `trigger.groups` 加 `"<群号>": quiet-group`（或你自定义的 profile），**重启进程** | 日志 `Stella 启动` 里 `groups` 数量 +1；`doctor` 显示 `群绑定: <群号>→quiet-group` |
| 3.3 | 群里 @ 机器人：`@Philia 在吗` | 回复；日志 `应答完成`；**回复是引用你那条 @ 消息** |
| 3.4 | 群里发普通消息（不 @、不回复机器人） | 不回复；日志 `不回复 reason=gate-closed`（quiet-group 没开 `eavesdrop`） |
| 3.5 | 群里 @ 别人（不是机器人） | 不回复；不应被当成 @ 机器人（`atMe=false`） |
| 3.6 | 让机器人回一次后，再用第二个小号观察机器人自己发的消息 | 机器人自己的消息**不触发自己**（日志 `过滤自身回声` / `reason=self-echo`），不产生"A 回 B、B 回 A"循环 |
| 3.7 | @全体成员（若协议端支持） | 不当作 @ 机器人（不回复，`gate-closed`）；若你的 profile 开了 `eavesdrop` 则按旁听概率处理 |
| 3.8 | 同一消息被协议端重复上报（正常单开不会；可用"协议端双开/重连窗口"复现） | 只处理一次、只回一条；日志 `重复投递，已忽略`（F4/F5；去重是内存态 300s） |
| 3.9 | 白名单（可选）：`policy.whitelist` 填某个群成员 QQ 后重启；让**非白名单**用户 @ 机器人 | 不回复；日志 `ACL 拒绝触发（仍入缓冲） reason=not-whitelisted`；白名单用户 @ 能正常回 |
| 3.10 | 免打扰时段内 @ 机器人（把 `silence` 临时改到覆盖当前时间） | 不回复；日志 `silence 否决（可压过 @）`，decision `silenced=true`；`exemptMention: true` 时才允许 @ 突破静默（验证完改回） |

---

## 4. 断线重连

| # | 操作 | 预期 |
|---|---|---|
| 4.1 | 运行中重启协议端（或临时拔网线/关闭 SnowLuma / 断开 QQ 注入） | 日志 `通道断开` → `安排重连`（指数退避：`minDelayMs` 1s 起、封顶 `maxDelayMs` 30s、带 jitter）；**Stella 进程不退出** |
| 4.2 | 恢复协议端 | 日志 `通道重连成功，进入静默期`（`quietPeriodMs` 默认 4000）；`doctor`/`tail` 可见状态回到 connected |
| 4.3 | 重连后 4s 内 @ 机器人 | 不立刻发；日志 `静默期内，发送延后`；静默期结束后发出（发送被推迟而非丢弃） |
| 4.4 | 重连静默期后再 @ 一次 | 快速正常回复；`status().reconnectAttempt` 归 0 |
| 4.5 | 断线期间别人发的消息，重连后 | **不补发**（v1 只告警不补账，D-012/D-019）；新消息正常处理；日志有断线记录可供事后对账 |
| 4.6 | 反复断连 3 次 | 每次都能重连；退避延迟逐步增大但不超过 `maxDelayMs`；无未捕获异常/进程崩溃 |

---

## 5. 回执 / 死信

| # | 操作 | 预期 |
|---|---|---|
| 5.1 | 正常回一条消息后，检查 `data/state/outbox.jsonl` 末尾 | 该 `echo` 的最新一行是 `status:"acked"`，带 `ackMessageId`；`echo` 与协议端 action 回执一致；**无** `死信落盘` 日志 |
| 5.2 | 模拟"写进 socket 但没回执"：启动后杀掉协议端再触发一条回复 | 日志 `发送回执未知（可能已发出），不重发，进死信`；outbox 该 echo 变 `failed`；`data/dead/<date>.jsonl` 出现 `reason:"unknown-ack"`；**绝不自动重发**（outbox 里同一 echo 只有一次 `sending`） |
| 5.3 | 模拟明确失败：协议端拒绝发送（如被禁言/风控），或临时把 `channel.accessToken` 改错后重启（连接被拒属连接失败，非 send 失败） | 日志 `协议端明确失败，不重试，进死信`；死信 `reason:"send-failed"` 且 payload 带 `retcode`；不重试 |
| 5.4 | `Get-ChildItem data/dead` + `Get-Content data/dead/<date>.jsonl` | 每条死信有 `id/ts/topic/reason/payload`；`topic` 能区分 `egress` / `outbox` / `trigger` / `recovery` / `inbound.event` |
| 5.5 | 恢复协议端后**不要**手动重发死信 | 死信是"人工确认后处理"的口子；v1 不自动重放 unknown-ack（防刷屏，D-013） |
| 5.6 | `node dist/src/app/tail.js --grep 死信 --limit 50` | 能看到对应死信告警日志，与 `data/dead/` 对得上 |

---

## 6. 会话流与日志

| # | 操作 | 预期 |
|---|---|---|
| 6.1 | 回一条消息后看 `data/sessions/<sessionKey>.jsonl`（群=`group:<群号>`，私聊=`private:<QQ>`） | 两条记录：`role:"user"`（含 `text`/`messageId`/`senderId`）+ `role:"assistant"`（`text`=发出去的文本）；顺序正确 |
| 6.2 | 看 `data/wal/sessions/<key>.jsonl` | 同一条事件依次 `accepted` → `processing` → `done`；正常退出后**没有**残留的 `accepted/processing` |
| 6.3 | `node dist/src/app/tail.js --limit 100` | 回放最近日志；每行是合法 JSON；能看到 `应答完成`（含 `action/reason/steps/usage`）、`不回复`（含 `reason`） |
| 6.4 | `node dist/src/app/tail.js --session group:<群号> --grep 应答完成 --limit 50` | 按会话+关键字过滤正常，定位一条消息的全链路 |
| 6.5 | 隐私：`app.logContent: false` 后重启，发一条消息 | 日志里 `text/content/plainText` 显示 `[redacted]`；会话流文件仍然落盘（如需更严格可整体关了数据目录） |
| 6.6 | 日志文件按天分：`data/logs/stella-<YYYY-MM-DD>.jsonl` | 跨天自动新文件；`tail` 默认取最新 |
| 6.7 | 检查回复内容 | 回复是纯文本、无"我说："前缀/分析过程；分点仅在合适时出现（不符则调 persona/系统提示词） |

---

## 7. 重启恢复

| # | 操作 | 预期 |
|---|---|---|
| 7.1 | `Ctrl+C` 正常退出 | 日志 `收到退出信号` → `Stella 已退出`；WAL 无 pending；`data/state/outbox.jsonl` 无 queued |
| 7.2 | 正常重启 | 不重发历史消息；日志 `Stella 启动` 后无异常恢复动作 |
| 7.3 | 崩溃恢复（已回复）：回复发出后立刻强杀（`Stop-Process -Id <pid> -Force`，确认 pid 是 node），再重启 | **不重复回复**：日志 `启动恢复` 提示已有 acked 痕迹，WAL 补记 `done`；会话流/群里没有第二条相同回复 |
| 7.4 | 崩溃恢复（发送途中）：在"发送回执"还没回来时强杀，再重启 | **不重发**：日志 `启动恢复：有 outbox 条目可能已发出，已按不重发处理`；outbox 该条 `failed`；`data/dead` 出现 `reason:"unknown-ack-after-restart"`（有时还有 `wal-abandoned`） |
| 7.5 | 崩溃恢复（入队未发）：回复已入 outbox 但还没 send 时强杀，再重启 | 安全重发一次：日志 `启动恢复：重发成功`；群里只出现一条 |
| 7.6 | 崩溃恢复（管线中途）：触发已决定回复、WAL 还是 processing、outbox 无痕迹，再重启 | 重放一次：WAL `attempt` +1（可追），可能补回一条回复（这是"不丢"优先，D-012） |
| 7.7 | 检查恢复后状态 | `doctor` 无异常；`data/dead` 里每条都有对应日志；连续再发消息正常 |
| 7.8 | 已知限制 | 去重 LRU 是**内存态**，重启清零；重启后若协议端重投同一 `message_id` 且该事件无 outbox/WAL 痕迹，仍可能回一次（v0.2 持久化去重） |

---

## 8. 回滚方式

| # | 场景 | 操作 | 预期/说明 |
|---|---|---|---|
| 8.1 | 停止 Stella | 前台进程 `Ctrl+C`；confirm `Get-Process node` 无残留 | 优雅退出会打 `Stella 已退出`；卡死时 `Stop-Process -Id <pid>`（先确认 pid，别杀错 node） |
| 8.2 | 配置改坏 | 恢复备份：`Copy-Item config.yaml.bak config.yaml -Force`；或从 `config.example.yaml` 重新复制 | `doctor --config config.yaml` 重新通过；改 `trigger.*` 需重启 |
| 8.3 | 代码回滚 | `git log --oneline` → `git checkout <上一个好提交>`（或 `git revert <坏提交>`）→ `pnpm build` → `pnpm check` → 再启动 | 全量 245/245 绿再上真机；回滚后 data/ 格式兼容（WAL/outbox 只追加字段） |
| 8.4 | 数据回滚 | 停进程 → `Remove-Item data -Recurse`（或从 `data.bak` 恢复）→ 重启 | 恢复 `data/` 会自动跑恢复流程；**清空 `data/state/outbox.jsonl` 前确认没有未决事件**（否则崩溃恢复会重放/丢判断依据） |
| 8.5 | 规则改坏 | 恢复 `rules/<坏文件>.mjs` 内容 | 加载失败时旧版本规则会保留 + 写 `rule-error`/`rule-load` 死信；恢复后约 1s 热重载生效（`hotReload: true`）或重启 |
| 8.6 | 紧急降级（不想让它回群） | `trigger.groups: {}` 后重启（群全部不处理）；或把 profile 的 `gate` 全部关掉；或临时改 `llm.apiKey` 为空（回复静默、有告警） | 群不再回复；私聊按 profile 处理；降级本身不产生额外死信（除 apiKey 空导致 llm 静默时） |
| 8.7 | 停用/卸载 | 若用 nssm/pm2 托管：`nssm stop <服务名>` / `pm2 stop stella`；然后停协议端 | 不再启动；确认 `data/` 是否要归档（含聊天内容，别提交/外发） |
| 8.8 | 回滚后验证 | `node dist/src/app/doctor.js --config config.yaml --probe` + 私聊发一句 | 状态 connected；私聊正常回复；日志无 error |
| 8.9 | 灾难兜底 | 本机环境事实与权限备份见 `docs/HANDOFF.md`（ACL 备份脚本在 `C:\Users\Miaki\dsh-acl-recovery\`） | 换机/重装时按 HANDOFF 恢复 Node/pnpm/代理配置 |

---

## 9. 通过判定（一次完整冒烟）

- [ ] `doctor --config config.yaml` 正常、`--probe` connected、selfId 正确、告警清零（token/key 已填）。
- [ ] 私聊：正常回复 + 工具调用 + 长回复拆段 + 频率闸（各自验一次）。
- [ ] 群：未绑定不处理 → 绑定后 @ 回复 → 不 @ 不回 → 自己回声不回。
- [ ] 断线：协议端重启后自动重连，静默期生效，之后恢复。
- [ ] 回执：正常 acked；杀掉协议端触发一次 unknown-ack 死信且不重发。
- [ ] 会话流/WAL/outbox/日志四份落盘对得上同一条消息（messageId/echo 可串起来）。
- [ ] 重启：正常重启不重发；强杀一次按 outbox 状态正确收敛（不重发/安全重发/死信）。
- [ ] 全程无未捕获异常、无进程崩溃；`pnpm check` 仍全绿。

> 出现不符合预期时：先 `tail` 拉日志 + 看 `data/dead/` 与 `data/state/outbox.jsonl` 对应 echo，
> 再对照本清单与 `docs/design-v1.md §10` 的剧本；确认是代码缺陷则记录最小复现（消息内容可脱敏）
> 找 Lead，**不要在现场直接改 `src/` 后跑真机**（先 `pnpm check` + e2e 回归再上）。
