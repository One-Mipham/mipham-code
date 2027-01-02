# Mipham Code CLI 参考

> 从 [CLAUDE.md](../CLAUDE.md) 迁出的迁移说明与参考章节（原位于 `prompt-exclude` 列表）。系统规则见 CLAUDE.md。

## 技术栈

| 层         | 技术                                                                             |
| ---------- | -------------------------------------------------------------------------------- |
| CLI 运行时 | Bun 1.2+（推荐）/ Node.js 22+                                                    |
| CLI 框架   | React 19 + Ink 7（终端 UI）                                                      |
| Web        | Next.js 15 + React 19 + Tailwind CSS 3                                           |
| 语言       | TypeScript 5.5+（strict）                                                        |
| 包管理     | pnpm 9.15                                                                        |
| 测试       | Vitest 5（CLI）/ 测试框架待定（Web）                                             |
| CI/CD      | GitHub Actions（typecheck → lint → format → build → test → audit → penetration） |
| 共享库     | @mipham/shared（types, constants）                                               |

### Monorepo 结构

```
mipham-code/
├── apps/
│   ├── cli/                    # CLI 终端（Bun + React/Ink）
│   │   ├── bin/mipham.ts       # 入口（commander）
│   │   ├── src/
│   │   │   ├── core/           # engine, context, permission, hooks, instructions, rules-loader, session-log
│   │   │   ├── vajra/          # Vajra-Hṛdaya 自建内核（context/service/events/compose/leaf）
│   │   │   ├── providers/      # anthropic, openai-compat, registry, bootstrap
│   │   │   ├── tools/          # 35 个工具（file/exec/agent/network/system/scheduling/artifact/computer）
│   │   │   ├── skills/         # loader（Skills 唯一接线路径）
│   │   │   ├── mcp/            # MCP 客户端 + Tool Search
│   │   │   ├── lsp/            # LSP 客户端（Diagnostics 工具 + 写后自动诊断：initialize/didOpen/publishDiagnostics）
│   │   │   ├── agent/          # 后台 Agent、消息总线、类型定义
│   │   │   ├── agent-view/     # Agent 会话管理 UI
│   │   │   ├── workflow/       # Workflow 运行时 + Schema 验证
│   │   │   ├── config/         # loader + defaults
│   │   │   └── ui/             # app, chat, input, commands, picker
│   │   ├── skills/             # 28 个内置技能（22 standard + 6 mipham）
│   │   ├── test/               # 704 个测试文件，9393 个测试
│   │   └── assets/             # icon.jpg, icon.icns
│   ├── telemetry/              # 遥测接收端（T1b，Node 22 + systemd 部署，本仓库唯一对外服务）
│   │   ├── src/                # config schema validate request dedup aggregate store crypto ratelimit server report
│   │   └── test/               # 12 个测试文件，179 个测试
│   └── web/                    # Web 产品页（Next.js）
│       └── src/app/code/       # 6 个页面组件
├── packages/
│   └── shared/                 # 共享类型、常量（@mipham/shared）
├── infrastructure/
│   ├── brew/mipham.rb          # Homebrew formula
│   └── vscode/                 # VS Code 扩展（package.json + extension.js）
├── docs/superpowers/           # 设计规格 + 实施计划
├── install.sh                  # 一键安装脚本
└── MIPHAM.md                   # AI 人格定义 v2.0（compassionate communication）
```

---

## Provider 层（13 家，按字母序）

| Provider       | 类型                        | 路由                         |
| -------------- | --------------------------- | ---------------------------- |
| anthropic      | 原生（Anthropic SDK）       | `providers/anthropic.ts`     |
| deepseek       | OpenAI 兼容                 | `providers/openai-compat.ts` |
| doubao         | OpenAI 兼容（ByteDance）    | `providers/openai-compat.ts` |
| google         | OpenAI 兼容（Gemini）       | `providers/openai-compat.ts` |
| hunyuan        | OpenAI 兼容（Tencent）      | `providers/openai-compat.ts` |
| kimi           | OpenAI 兼容（Moonshot）     | `providers/openai-compat.ts` |
| minimax        | OpenAI 兼容（MiniMax 国内） | `providers/openai-compat.ts` |
| minimax-global | OpenAI 兼容（MiniMax 国际） | `providers/openai-compat.ts` |
| mipham         | OpenAI 兼容（MiphamAI）     | `providers/registry.ts`      |
| ollama         | OpenAI 兼容（本地）         | `providers/openai-compat.ts` |
| openai         | OpenAI 兼容                 | `providers/openai-compat.ts` |
| qwen           | OpenAI 兼容                 | `providers/openai-compat.ts` |
| xai            | OpenAI 兼容（SpaceXAI）     | `providers/openai-compat.ts` |

模型按能力等级排序（Ultra → Pro → Plus → Flash → Lite），Ctrl+P 调用两级选择器。

**共享 registry 的会话隔离（`registry.fork`，2026-12-05）**：daemon 的 registry 只是**模板** —— fork 共享 provider 实例、默认 provider 与进程级预算，但**选择**（active provider/model）是自己的。此前共享选择，服务多个会话时建第二个会话、或任一会话里的 provider 回退，都会把另一会话下一次请求的模型**静默**换掉（请求照样成功，所以没有任何报错）。`daemon/session-engine.ts` 的 `createDaemonEngine` 是唯一装配点，测试断言引擎拿到的不是模板本身、且建 B 会话不改 A 的 provider。引擎生命周期同样按会话：空闲驱逐经 `releaseSessionEngine` 释放缓存项，并把捕获该引擎的唤醒处理器换成只闭包会话 id 的池路由处理器（显式关闭才摘除）——此前驱逐只丢 worker，引擎连同上下文、日志缓冲与 provider fork 留到进程结束。daemon 侧 `SessionWorker` 订阅引擎的 `onWakeupEnqueued` 并在每轮结束时排空队列（回合中到达的唤醒保留到本轮结束，不撞 busy）——这是 `ScheduleWakeup` 在 daemon 会话里真正会执行的落点，此前它只把 prompt 放进引擎队列而没有任何东西去排空。daemon 启动时（`resumeWakeupsOnBoot`，仅 daemon 入口开启，测试用的 server 不读也不删真实 `~/.mipham/wakeups`）把上一进程留下的条目接回：仍在未来者重新武装、下线期间到期者以同一 `missedWakeupNotice` 交回模型、会话已不存在则丢弃。

## 工具层（35 个工具）

| 分类            | 工具                                                                                                       |
| --------------- | ---------------------------------------------------------------------------------------------------------- |
| File（7）       | read, write, edit, apply-patch, glob, grep, diagnostics                                                    |
| Exec（6）       | bash, BashOutput（后台 shell 读/停）, git, task, EnterWorktree, ExitWorktree                               |
| Agent（10）     | agent, skill, plan, memory, workflow, EnterPlanMode, ExitPlanMode, ReportFindings, SendMessage, listAgents |
| Network（2）    | web-fetch, web-search                                                                                      |
| System（4）     | config, mcp, tool-search, session-search                                                                   |
| Artifact（1）   | artifact                                                                                                   |
| Computer（1）   | computer-use                                                                                               |
| Scheduling（4） | schedule-wakeup, cron-create, cron-delete, cron-list                                                       |

**内置工具延迟加载**：12 个低频工具（`ScheduleWakeup` / `CronCreate` / `CronDelete` / `CronList` / `Workflow` / `Artifact` / `ComputerUse` / `EnterWorktree` / `ExitWorktree` / `SendMessage` / `ListAgents` / `SessionSearch`）默认**不下发**——提示里只列名字，`ToolSearch` 命中后经 `Engine.loadDeferredTool` 加载，下一轮起可调用（空查询只列清单、不加载）。隐藏的是**广告**不是执行；会话内有效，重启/恢复后重新按需加载。受限 profile 的 `tools` allow-list 是上限：加载不能绕过它。

工具结果可携带图片（`ToolResult.images`）：`Read` 读图片文件、`ComputerUse` 截图都以 image block 送到模型，正文只留说明；非视觉模型收到的是文本省略说明（不会发出会 400 的 image 块）。图片在 token 估计里按每张 1,600 计，会话日志随 tool_result 一起往返。

## Skills 系统（28 个内置技能）

**Standard（22）**: code-review, codebase-design, compassionate-communication, debug-loop, doc-generator, domain-modeling, github-ops, grill-with-docs, implement, memory, mipham-code-setup, research, safe-coding, security-review, self-review, superpower, tdd, to-spec, triage, trim-process-prose, web-access, web-search

> `web-access`（v2.5.0）是首个**带可执行资产**的 standard skill：CDP Proxy 直连用户已登录 Chrome（脚本随二进制内嵌，首次调用提取到 `~/.mipham/skills/web-access/`）。

**Mipham Exclusive（6）**: om-artifact, om-model-optimize, om-security, self-audit, doc-sync, save-to-wiki

**「双轨运行时」已于 T4 删除**：`src/skills/{standard,mipham}/runtime.ts` 自 v0.1.0（`27609bf`）起生产零引用 —— `loader.ts` **从不加载它们**，是又一例「有定义、无施加点」。Skills 的实际生效路径只有 `loader.ts` 一条。

**市场安装完整性（2026-12-05）**：`skills/provenance.ts` 把每次安装的 **git blob sha1**（与 GitHub tree API 条目同一算法：`sha1("blob <byteLen>\0" + bytes)`）记入 `~/.mipham/skills/.provenance.json`（0600、原子写）。市场安装**先校验下载字节**与 listing 返回的 blob sha 再写盘 —— 缺失或不等一律拒绝且不落盘（分支在 listing 与下载之间移动、或下载被改动，只有这一步能发现）；升级沿用「先 remove 再 install」的显式两步。`/skill-doctor` 重算本地文件摘要并报告 `modified`（安装后被改过）与 `missing`。**是完整性，不是真实性**：没有签名链，回答不了「上游作者是不是本人」。**上游漂移（`/skill-doctor --check-upstream`）**：`skills/upstream.ts` 按记录里的 `owner/repo` + `path` 查 GitHub tree API 的当前 blob 摘要（每仓库一次 listing），分型 `current` / `changed` / `gone` / `unreachable` / `not-checkable` —— 网络失败不能读成「上游没变」，URL 安装没有可比较对象也不能读成「已是最新」；默认 doctor 路径不联网，显式 flag 才查，且比较对象是默认分支 tip 而非安装时的那个提交。**安装内容闸（SKILL-INJECT §7.5 / §10.3）**：三条外部安装路径（社区注册表 / marketplace / 直接 URL）在写盘前都过 `validateExternalSkillContent`（与 CRSI 同一套确定性筛查：隐藏 Unicode / 凭据形状 / 判题私有内容 / 基准任务 id / 提示注入，skill 代码段豁免注入检查），拒绝时不落盘、不记溯源，错误串只报类别与计数。

## Slash 命令系统（165 个）

按分类：Session & Identity / Workflow / Tools & Skills / Model & Provider / Project / Code Quality / History / GitHub / Environment / Account / Agents / Artifact / Other（总数随版本演进，以 `/help` 实际列出为准）。

**终端窗口 +（`/window`）**：`core/terminal-window.ts` + `ui/terminal-window-bar.tsx`。`/window`（`+` / `new`）在当前目录新开一个 OS 终端窗口运行新的 Mipham 会话 —— macOS 同时支持 Terminal.app 与 iTerm2（按 `TERM_PROGRAM` / `LC_TERMINAL` / `ITERM_SESSION_ID` 判定，`MIPHAM_TERMINAL_APP=iterm|terminal` 可覆盖），Linux 探测 `x-terminal-emulator`/`gnome-terminal`/`konsole`/`xfce4-terminal`/`xterm`，Windows 优先 `wt` 否则 `cmd start`；新窗口经 `MIPHAM_TERMINAL_WINDOW=1` 从启动即显示窗口长条，原窗口执行成功后立即显示。长条内容：会话标题 + `(Mipham)`、右侧黄色圆点 `●` + `⌘ 1`、当前工作目录、`Mipham.exe working`（空闲 `Mipham.exe idle`）；会话标题来自 `/rename` 或首条消息自动标题，品牌一律 Mipham（不显示 Claude / Claude.exe）。

**会话审计导出（`/audit export [path]`，2026-12-05）**：`core/audit-export.ts` 把本次会话落成一份 JSON（`mipham-audit/v1`），三个来源各带自己的边界、不合并成一个「可信」总分 —— 会话日志给工具调用/失败/时间窗（`tool/call` 与 message 内嵌 `tool_use` 两种形状都数；重启时合成的 in-flight 结果记为 `unknownOutcome`，不算失败）；`~/.mipham/permission-audit.jsonl` 只有**分类器裁决**（手动批准/拒绝从未写入该台账，报告里逐字声明，且只带出本会话时间窗内的裁决）；成本是**当前模型单价表**对四个 token 桶的估算，`no-price` / `incomplete` / `file-error` 分开表达，绝不印 0。文件 0600、原子写；attached 到 daemon 时会话的审计在 daemon 进程里，命令改走 `GET /api/v1/sessions/:id/audit` 取 daemon 自己的报告（带 token 的 REST），落盘时连同信封里的 `scope` 与 `warnings` 一起带出——读不到 daemon 时说「读不到」，不说「没有日志」。daemon 侧同形状的出口是 `GET /api/v1/sessions/:id/audit`：有活引擎时用其内存日志 + 用量 + 价格表；**没有活引擎时回读磁盘 `daemon-sessions/daemon-<id>.jsonl`**（跨引擎代际累积）；每轮结束追加一张**本代累计**的 `usage/snapshot`，读侧按代取最后一张再相加（同代内相加会按回合数重复计），故被驱逐的会话仍能报用量并按当前单价表计价，快照本身不进 `session.events`；日志里一张快照都没有才 `usage: null` / 成本 `unavailable`（没测过 ≠ 0），有引擎代一轮都没跑完（或回合中被杀）时信封带 warning 说清覆盖了几代；两处都没有才 `available:false` 加原因。报告字段因此允许 `usage: null`（null ≠ 0）与 `cost.kind: 'unavailable'`（≠ `no-price`）；有预算账本时报告带 `budget`（CLI 本地与 daemon 活引擎路径；磁盘来源**没有该字段**——账本只在内存，缺席 ≠ 没配帽子）；损坏行被跳过时信封带 `warnings`（报告因此变短这件事要说出来）。写侧在 8 MiB 处轮转到 `<id>.1.jsonl`、只留一代（daemon 会话可活很多天，日志不能只增不减；CLI 的会话文件是恢复来源，不开轮转），读侧按 `.1` → 当前 的顺序合并后再过 20 MiB 审计帽——只读当前文件会静默丢掉审计最关心的那段早期窗口。

## 记忆系统

- **Memory 工具** — AI 可自主 `read`/`write`/`list` 持久化记忆
- **`/memory` 命令** — 查看已存记忆；子命令 `gc`（归档零召回 auto-*）/ `consolidate`（聚簇合并）/ `dedup`（近重复，只读）/ `doctor`（只读体检：无 frontmatter、重名、断链、索引漂移）
- **自动分析引擎** — 对话后自动识别值得持久化的信息
- 存储位置：`~/.mipham/memory/*.md`（YAML frontmatter + Markdown）

## 遥测与崩溃上报（T1 CLI 侧 + T1b 接收端）

`src/telemetry/`：**默认关闭**，`/telemetry status|on|off|reset-id|endpoint` 控制，开关落
`settings.json`（**不落 `config.yml`** —— 那会让首装向导因「文件已存在」而永不再现，且其浅合并
会打掉兄弟表默认值）。三级 fail-closed：`MIPHAM_TELEMETRY=off` 硬关 > 用户 opt-in > 项目
**只能否决**（否则 clone 一个仓库 = 被它代授同意）。无任何环境变量可授予同意。

采集与发送**必须解耦**：`process.on('exit')` 不能 await ⇒ 退出时**同步**落本地队列
（`~/.mipham/telemetry/queue.jsonl`，0600，上限 100 条），**下次启动**异步发送（失败静默留队）。
崩溃上报装 `uncaughtException`/`unhandledRejection`（**记录后必须 exit，否则崩溃变静默挂起**），
且**无条件安装**（关闭遥测时也装 —— 它是防挂起的那一环）。栈**脱敏截断**：cwd → `<cwd>`、home → `~`、
home 下第一段 → `<dir>`（否则 `~/proj/...` 仍泄露项目名），只发消息 hash 不发正文。

工具计数有**两条路径**，两处都要接并有**一致性断言测试**：主漏斗 `engine.ts` `executeTool`（入口计数）
与旁路 `agent/sub-agent.ts`（直接 `tool.execute`，workflow 经它派生）。只接一条 ⇒ 子代理与 workflow
的调用**一次都统计不到**。数据字典：[`docs/telemetry.md`](telemetry.md)。

**接收端（T1b）**：`apps/telemetry/` —— `log.onemipham.com/v1/events`，**公开、只写、无读端点**
（CLI 请求不带鉴权头，而本仓库 Apache 2.0 发布到 npm ⇒ 硬编码 token 不是秘密）。
**只存维度聚合**：按**服务端接收日**（UTC，不可伪造）分区，客户端 `occurredAt` 只进偏移桶。
四组关键决策：① **服务端状态码由客户端 ack 语义倒推决定** —— `transport.ts:58` 把 2xx 与 4xx
一律 ack 删条，所以 **429 绝对禁止**（它既在 `RETRYABLE_STATUSES` 里被重试 2 次、又终归 4xx
被静默丢弃，等于「1 次信号换 3 次请求后永久丢失」），过载一律 **503**；**且绝不发 `Retry-After`**
（`fetch-utils.ts:54` 无上限信任它、`sleep` 持有事件循环 ⇒ `Retry-After: 3600` 就是挂住一小时）。
② **校验前向兼容**：`400` 是销毁数据的按钮，只在「非 JSON / 非对象 / 缺 `id`·`kind`」时用；
不认识 `schemaVersion` **不拒收**（服务端必然滞后于客户端发布），字段级问题只丢字段。
③ **`counters` 用服务端 allowlist 而非基数上限** —— 端点是公开无鉴权的写端点，数值上限可被
**填满**（发满垃圾 label 把真实 label 挤进 `__other__` ⇒ 毒化 T4 赖以投票的数据）；allowlist
由脚本从 CLI 源码派生 + 完整性测试逐字比对。**不存任何原始 label**（`docs/telemetry.md`
承诺 no free text，而 `command_calls.<用户敲的东西>` 正是自由文本）。
④ **装机数用 HLL 不用精确集合** —— 精确集合落盘的恰恰就是「当天的安装清单」，是逐安装日志；
`installId` 只在内存里喂 HLL。**去重单边偏置**（bloom 假阳性被 exact 集救援、exact 逐出当新）
⇒ 误差只会虚高、**永不误删唯一事件**（T4 按**存在性**投票，误删 ⇒ 删活代码）。
**`stackFrames` 已按 `schemaVersion: 2` 从线上撤掉（2026-09-15 落地）** —— 「只存聚合」下帧串
一个字节都留不下（服务端的汇聚路径至今仍在，只为已发布、收不回来的 v1 客户端），发它只换来
~3 KB/次与一个隐私面。**帧仍脱敏、但只留本进程内存**（不落盘、不上网），`frameCount` 保留 ——
它才是「栈短」与「栈被截」的区分依据。**顺序不可颠倒**（服务端必须先接受 v1），且这次撤帧
的代价已认下：**崩溃通道永远不能告诉你崩在哪一行**。
**诚实边界：204 不代表已持久化**（每 25 条 / 10s 才 flush，SIGKILL 丢最近一个窗口）。
**上线状态（2026-09-15）**：端点已在主机 2 实跑，`--check` = no drift、服务 active、
journald 指纹与 `keys init` 一致；真 CLI 端到端两跑 ⇒ 第一条被 ack 删条、报告侧
2 事件 2 会话 2 安装、unknown/discarded 全 0。**已知偏离：该端点实际 TLS 1.2+1.3** ——
主机 2 上同一 443 地址的握手版本由**该地址的默认 server（api）**决定（版本在 OpenSSL 处理
ClientHello 时定死，**早于** nginx 的 SNI 回调；官方 wontfix 到 1.29.2），故 vhost 里写
`TLSv1.3;` 无效，现为如实声明 `TLSv1.2 TLSv1.3`（行为不变、配置不说谎、将来升 nginx 也不会
突然改变行为）。套件仍是前向安全的 ECDHE-ECDSA-AES\*-GCM，遥测不含金融数据，属 §二 例外申请。
**这也是「本机验过 ≠ 验的是生产那个对象」的实例**（本机 1.31.5 已带该修复、主机 1.24.0 不带）。
细节见 `apps/telemetry/deploy/README.md`「已知的诚实边界」。
**端点默认已不是空串**（T1b 第 7 步落地）：`resolveEndpoint()` 按 `env > 用户 settings > 官方接收端`
解析，`OFFICIAL_TELEMETRY_ENDPOINT` 就是 `log.onemipham.com` 那条路径；`'none'` 哨兵是**唯一**能
表达「开着但哪儿都不发」的写法（空串是假值，会一路下沉到默认值 —— 这正是哨兵存在的理由）。
**零网络保证的施加点随之从「端点为空」移到 `initTelemetry` 的 `if (consent.enabled)`** ——
从前是物理上打不出去，现在是唯一一道判断，故该断言在 `index.test.ts` 里被点名标注为不可弱化。
跨 app 契约测试 `apps/cli/test/integrity/telemetry-contract.test.ts` 是
「契约漂移 ⇒ 每个事件 404 ⇒ 静默全丢」的**唯一机械防线**。

## 核心引擎

- `engine.ts` — 对话引擎（消息管理、工具调用编排、SSE 流式输出、Rules 注入、后台任务通知）。**目标模式**：`/goal` 设目标后，TUI 回合入口经 `ui/goal-turn.ts` 路由到 `processWithGoal`（执行→验证→循环；`--verify-script` 真跑脚本）；`/goal clear` 退出；attach 的 `RemoteEngine` 没有目标循环，保持单趟。**只读工具并发**：`Read/Glob/Grep/Diagnostics/WebFetch/WebSearch/ListAgents/ToolSearch` 在静态权限链判为 `self` 时按相邻批 `Promise.all` 并行，结果仍按 tool_use 原序交回；写类与 `ask` 调用保持串行，审批提示经 `core/approval-queue.ts` 串行队列（永不并发弹窗）。子代理循环仍是串行
- `context.ts` — 上下文管理（系统提示、历史压缩）
- `permission.ts` — 权限控制（**内部枚举 5 档**：default/acceptEdits/plan/auto/bypassPermissions；Shift+Tab 转盘只有 4 档（`default → acceptEdits → plan → auto`），`bypassPermissions` **合法但不在转盘上**（用户级 `config.yml` / 用户级 `settings.json` 的 `permissions.defaultMode` / `--permission` / `MIPHAM_DAEMON_PERMISSION` 指名可达；项目级那两个文件**不是门**）—— CC 也是这个结构，其描述表列它、转盘数组不列。**第 6 档 `dontAsk` 刻意不加**（我们与 CC 的 `default` 行为本就等于 CC 的 `dontAsk` —— 没有弹窗，`ask` 即硬拒）。`permissionRestrictions`（forbiddenModes/maxAllowedMode）org 级强制降级，请求被禁模式时 fail-closed；auto 模式分类器的可重试失败（流错误/不可读响应等）在同一 `timeoutMs` 预算内自动重试一次，显式放行/拒绝与外部取消不重试）
- `hooks.ts` — 生命周期钩子（13 种事件，含 SubagentStart/Stop/PostToolUseFailure）
- `budget.ts` — **会话费用闸**（`--max-cost <amount>` + `--max-cost-currency USD|CNY`，或用户级 `~/.mipham/settings.json` 的 `limits.maxCost {amount, currency}`；flag 优先）。施加点 = `ProviderRegistry.chat` **请求前**检查 —— 主线、子代理、摘要调用都经此。**算不出钱的请求一律拒绝并说明原因**（无 `pricing.json` 条目 / 币种与帽子不一致 / 缺缓存单价），不做汇率换算、不按 0 计。同批补上 `UsageTracker` 此前漏记的三条实报路径：工具续轮、`max_tokens` 续写、轮次耗尽的强制总结；provider 不上报 usage 时按纯文本字符估算（图片 base64 不计）。**daemon 按会话记账（2026-12-05）**：共享 registry 上的是整机总额、引擎重建（WorkerPool 驱逐）会清零 —— 两条都不叫「按会话的帽子」，故预算由 `engine.setSessionBudget` 按 session id 记忆化安装（`daemon/engine-capabilities.ts` 的 `sessionBudgetFor`，配置取用户级 `limits.maxCost`），`ProviderRegistry.chat(req, budget)` 的**按调用账本参数**复用同一套 usage 检测/估算，不另写一份；`engine.getChatSeam()` 发给子代理 / 工具 / 评审者，任何拿到 LLM 缝的路径都记进本会话的账。对等守卫新增 `cli:setSessionBudget` 具名豁免（CLI 单会话，帽子本就在 registry 上）。**跨进程结转**：`sessionBudgetFor` 首次在本进程建账时经 `daemon/session-budget.ts` 的 `spentBeforeThisProcess` 把磁盘 `usage/snapshot` 里此前进程的花费按**各代自己 `session/start` 记的 provider/model** 与当前价格表折算进来（`CostBudget.seed`）——否则重启 daemon 就能把帽子清零；任何一代不可定价（缺单价 / 币种不符 / 老日志无 model）则**整笔不结转**，不拿能算的那部分冒充总额。改 `limits.maxCost` 需重启 daemon（与 skills/hooks 缓存同一条已认下的代价）。daemon 的 `GET /api/v1/sessions/:id` 同时回 `usage`（四桶 + 按工具明细 + 会话预算状态；**无活引擎时回读磁盘 `usage/snapshot`**——scope 标明 `on-disk`、跨代相加，预算账本只在内存故**不带** `budget` 字段（`null` 是「没配帽子」，不能混用）；两边都没有才 `available:false` 加原因。详情 GET 不建引擎、也不印 0）。**attach 模式的 `/cost`** 走 `stats` 帧的可选 `usage` 四桶（旧 daemon 不发 ⇒ 账单段整段省略，不是印 0；帧里没有按工具明细）；数字是 daemon **本代引擎**的读数，重置边界由 `commands.cost.remote_scope` 在账单段里明说。**列表用量**：`GET /api/v1/sessions?usage=1` 给每行附 `usage`——活引擎走内存，其余按列表顺序读磁盘 `usage/snapshot`，整次调用共享 8 MiB 扫描预算（按实际读到的 `bytesRead` 扣账；被拒绝的读不扣、也不冒充读完），预算用尽或日志没有快照的会话给明确原因而不是 0；不带该参数时一行日志都不读。
- `instructions.ts` — 指令加载链（集团/公司/用户层 + git 根→cwd 递归项目层；逐目录读 AGENTS.md / AGENTS.override.md / CLAUDE.md / MIPHAM.md 三格式，就近优先、读全部不丢弃）
- `rules-loader.ts` — 路径作用域规则（.mipham/rules/\*.md → glob 匹配 → 自动注入）。**已于 2.37.3 接线**：`index.tsx` 启动时 `new RulesLoader(process.cwd())` + `engine.setRulesLoader()`（setter 自带 `load()`）；注入点在**两处**工具执行后 —— `process()` 首轮（`engine.ts:760`）与 `continueWithTools()` 多轮（引擎多轮循环末尾），只接前者会让规则迟一轮用户输入才生效。以下为接线前的原始诊断（保留备查）：`new RulesLoader` 全历史零出现，`engine.ts:339` 的 `setRulesLoader` 零调用点（自 e2be832「Sprint 5 — rules system」起只有定义没有接线），`engine.ts:24` 该 import 的符号仅用于类型位故转换时被丢弃 → 模块从不加载、守卫永远早退；knip 未报（只看到 import 边），系覆盖率实测发现。**daemon 侧已于 2.44.0 收口**（`daemon/engine-capabilities.ts` 的 `wireDaemonEngine` + 源码对等/行为两条守卫）；原文写的「constitution 一个都没接」是误报 —— `align:` 全仓库无人声明，宪法执行链一直是活的

## Vajra-Hṛdaya 内核（自建服务内核）

Vajra-Hṛdaya（金刚·心）是 Mipham Code **自建的可组合服务内核**，概念对标 Cordis「心」（借概念不借代码，机制自造、词汇自立）。把 CLI 的「能力」（工具、LLM、skills、编排）统一抽象为可挂载的 `Service`，用作用域 + 事件 + 依赖注入组合，收三条 harness 旧账（测试可观测性 / 编排边界 / 版本依赖治理）。

| 原语       | 模块                        | 说明                                                                                                                                                                               |
| ---------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Context    | `vajra/context.ts`          | 作用域（`scope` keyed 缓存 + 局部遮蔽 + `releaseScope`）+ 依赖注入（`provide`/`get`/`inject`）+ 事件派发（`emit`/`waterfall`/`parallel`/`serial`）+ 生命周期（`effect`/`dispose`） |
| Service    | `vajra/service.ts`          | `Service`（`inject?` + `apply(ctx)`）+ `ServiceStatus` 状态机（inactive/loading/active/unloading/failed）                                                                          |
| 事件契约   | `vajra/events.ts`           | `DispatchMode`（emit/waterfall/parallel/serial）+ `EventMap`（declaration merging 扩展，不改内核）                                                                                 |
| 声明式组合 | `vajra/compose/`            | `BundleLine`/`Bundle`/`Profile` 类型 + `assemble`（concat + patch 按 id 整行替换）+ `mountProfile` + `dumpConfig`                                                                  |
| 真叶子     | `vajra/leaf/plan-runner.ts` | SDD 编排作为内核 Service（逐任务 `ctx.scope` + `ctx.llm` 一击 + `ctx.emit` 进度事件）；**内核能力证明，仅测试覆盖 —— profile-driven live startup 按 M3 决策未接，生产无调用者**    |

四缝（把 harness 旧能力升为 Service，strangler fig 收账）与统一装配根：

- **工具缝** `tools/seam.ts` — `createToolRegistry(ctx)` 挂工具为 Service，`credentialConfig` 全局走私改 `inject:['credentials']`；工具 Service 声明 `align`（通用基线 + 读写/执行类按能力追加原则，插件工具拿基线）
- **LLM 缝** `ctx.llm` — `Llm` 接口（chat）+ `ProviderRegistry`/`llm-replay` 回放器，engine `setLlm` + 默认回退 registry
- **skills 缝** `ctx.skills` — `Skills` 接口 + `mountSkills` + `SkillsLoader implements Skills`
- **对齐缝** `ctx.constitution` — `Constitution` 接口 + `CONSTITUTION_KEY` + `createConstitution(loader)` 桥接 `ConstitutionLoader`（内置基线原则恒已知，自定义文件可增补）；`Service.align?` 声明原则 id，`mount()` 在 apply 前过对齐门（声明未知 id 拒绝挂载）。宪法原则本体见 `apps/cli/src/core/alignment-vocabulary.json`（与 megasystem/ontology 对齐本体共享单一真源，8 原则含 `facet` 归属悲/智/金刚）
- **统一装配根** `core/vajra-runtime.ts` — CLI 与 daemon 共用 `createVajraRuntime`：根上下文提供 credentials + constitution（同一只 loader 也交给 `engine.setConstitutionLoader`，对齐门与工具闸门读同一份）+ 工具 Service；根上挂 skills/llm 缝（CLI 单会话），daemon 按会话 `openSession` 开子 scope 并挂会话级 skills/llm，释放时 `releaseSession`（`releaseScope` + effect 撤销）；`session/start` / `session/end` 经内核 serial 事件契约派发（CLI 与 daemon 的 SessionStart/End hooks 都从事件监听者执行）
- **愿力层** — 宪法 `preamble` 序言（悲/智/金刚 正向誓愿，非禁令）从词汇表 values 派生，注入 `self-critique` 审计提示词：先对齐愿力（是否体现悲与智、维护结构稳定）再核查禁令

会话日志（M1）：`core/session-log.ts` — `SessionEvent` 十变体 + `messageToEvents`/`deriveMessages` 字节级互逆 + append-only JSONL（「model-visible means logged」）。

CLI 命令 `--dump-config [--profile <name>]`（读 `~/.mipham/profiles/`）。测试：`test/vajra/`（events/service/context/compose/leaf/plan-runner）。

## Agent 系统

- `sub-agent.ts` — 子代理执行（同步 + 后台异步，AbortController）
- `background-registry.ts` — 后台代理生命周期管理（spawn/get/list/stop/onComplete）
- `message-bus.ts` — 代理间消息队列（post/poll/read/unreadCount）
- `agent-context.ts` — 代理上下文 + 三级记忆加载（user/project/local）
- `types.ts` — AgentDefinition（含 memory 字段：user|project|local）

## MIPHAM.md 人格系统

v2.0.0，定义 AI 交互人格：和平、友好、友善、友爱、包容、耐心、温情。对所有连接的 AI 模型生效。

---

## 部署与分发

| 渠道          | 状态 | 说明                                                      |
| ------------- | ---- | --------------------------------------------------------- |
| curl 一键安装 | ✅   | `curl -fsSL https://mipham.ai/install.sh \| bash`         |
| npm 全局安装  | ✅   | `npm install -g @miphamai/cli`                            |
| Homebrew      | 🔶   | formula 已写好（`infrastructure/brew/mipham.rb`），审核中 |
| macOS .app    | 🔶   | .icns 已准备，待打包                                      |

---

## 页面路由（Web）

| 路由              | 组件     | 内容     |
| ----------------- | -------- | -------- |
| `/code`           | page.tsx | 产品首页 |
| `/code/install`   | page.tsx | 安装指南 |
| `/code/docs`      | page.tsx | 文档     |
| `/code/dashboard` | page.tsx | 用户面板 |

---

## 🏗️ 邻居项目（跨项目操作必读）

> ⚠️ 本仓库不是孤岛。以下项目与本项目紧密相关。

| 项目         | 目录                         | 角色          | 部署方式                |
| ------------ | ---------------------------- | ------------- | ----------------------- |
| **国内官网** | `../websites/domestic/`      | onemipham.com | `deploy-cn.sh` → 腾讯云 |
| **国际官网** | `../websites/international/` | mipham.ai     | `vercel deploy --prod`  |

### 共享数据源

```
packages/shared/src/package-info.ts   ← 包名/版本/安装命令 单一数据源
packages/shared/package-info.json     ← JSON 版本，供网站读取
```

**修改规则**：包名或版本号变更时，改上面两个文件 + 网站各自的 `src/config/package-info.json`。部署脚本 `deploy-cn.sh` 会自动从 mipham-code 同步 JSON。

### 部署依赖链

```
mipham-code 变更（包名/版本）
    ↓
1. 更新 packages/shared/package-info.ts + .json
2. npm publish（如新版本）
    ↓
3. 国内站: bash deploy-cn.sh（自动同步 JSON + 构建 + rsync + PM2）
4. 国际站: vercel deploy --prod
```

### 禁止事项

- ❌ 不要在网站项目中硬编码 `@miphamai/cli` 包名——应从 `@/config/package-info.json` 读取
- ❌ 不要手动修改网站中的安装命令——改 `package-info.ts` 后自动传播

---
