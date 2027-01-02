# Changelog

All notable changes to Mipham Code will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> 0.68.0 之后的条目于 2026-09-14 依据 git 提交记录回溯补全（标签日期为准）。

## [0.85.112] — 2027-01-02

### Changed

- 版本同步发布：复测 macOS 签名/公证发布链路（release workflow dmg job 自动签名、公证、装订 app 与 DMG）；无功能变更。

### Tests

- 套件 9,413（9,408 passed + 5 skipped / 704 文件）；工具 35、命令 168、Provider 13。

## [0.85.111] — 2027-01-02

### Fixed

- **macOS 应用签名与公证** —— `infrastructure/macos/create-dmg.sh` 改为先签名并公证/装订 `.app`，再生成 DMG，随后对 DMG 签名、公证并装订（此前是先打 DMG 再对本地 `.app` 签名，DMG 内实际是未签名副本）；公证凭据支持 App Store Connect API key、Apple ID App 专用密码、notarytool keychain profile 三种方式。
- **DMG 增加 `Applications` 符号链接** —— 客户打开 DMG 后可直接把 `Mipham Code` 拖入 Applications。

### CI

- release workflow `dmg` job 导入 Developer ID 证书（`APPLE_CERTIFICATE` / `APPLE_CERTIFICATE_PASSWORD`）并传入 `APPLE_*` secrets，对 app 与 DMG 签名、公证、装订；未配置 secrets 时告警并继续产出未签名 DMG。

### Tests

- 套件 9,413（9,408 passed + 5 skipped / 704 文件）；工具 35、命令 168、Provider 13。

## [0.85.110] — 2027-01-02

### Fixed

- **CRSI 启动提示去噪** —— 启动时只在 pending 教训相对上一次 `pending-lessons.md` 新增候选时提示，文案改为「N 条新教训待并入（共 M 条，/crsi propose --pending 并入）」；已有的待并入候选不再每次启动重复刷屏。

### Security

- **Vajra 对齐缝加固** —— `ConstitutionLoader` 以 `withSafetyBaseline()` 保留内置 `enforce: block` 安全底线：自定义 `ai-guardrails.yml` 可以收紧规则，但不能静默删除、降级或缩小 scope；未知 `enforce` 值视为配置不合格并回退默认。`Context.provide()` 的 disposer 增加所有权校验，已挂载的 `constitution` 缝禁止覆盖与子作用域遮蔽；`tool:` 键只能经带受信标记的 `toolService` 提供；`VajraToolRegistry.set()` / `seedMounted()` 拒绝注册键与 `tool.name` 不一致；`Context.dispose()` 递归释放子作用域 effects。

### Tests

- 套件 9,405 → **9,413**（9,408 passed + 5 skipped / 704 文件）；工具 35、命令 168、Provider 13。

## [0.85.109] — 2027-01-02

### Added

- **动态工具接入 Vajra 服务** —— `VajraToolRegistry` 把 MCP / 插件动态注册的工具以对齐、可注销的 Vajra 服务挂载到共享 `Context`；对齐约束由工具定义推导，对齐门失败时 fail-closed 抛错且不留下注册项，工具替换 / 删除 / 清空会先释放旧挂载。
- **CRSI 学习作为 Vajra 事件服务** —— `core/crsi-vajra-service.ts` 声明 `turn/complete`、`tool/after` 串行事件与 `session/end` 收尾订阅；引擎与子代理改为发事件，不再各自直接调用 CRSI 回调，CLI 与 daemon 共用同一 Vajra 上下文，`dispose` 可完整卸下服务。
- **统一智能体系统验收工具** —— `apps/cli/scripts/agent-system-audit.ts`（`pnpm agent-system-audit`，支持 `--json`）逐项检查 Vajra 装配根、动态工具服务、CRSI 事件服务、CLI/daemon 入口对等、MCP/插件工具缝、工具对齐覆盖、子系统表面、宪法与闸门、integrity 套件等 10 项，并作为 integrity 用例常驻。
- **CRSI 闭环 P0** —— gate 池基准失败回灌收件箱（`crsi-bench-signals.ts`）、会话失败信号失败回灌（`crsi-session-failures.ts`）、真实 QueryEngine 工具循环读数入改进台账（`crsi-engine-measure.ts`）、structural 层候选臂（`crsi-structural.ts`，仅非保护域 workflow/tool 源码，仍走预筛→内容闸→沙箱→人类批准）、显式人工 `/crsi rollback`（`crsi-rollback.ts`，校验后真跑 `git revert` 并记 recovery 台账）、有界 `/crsi cycle`（`crsi-cycle.ts`，永不自动 merge）与 daemon `MIPHAM_CRSI_CYCLE_CRON` 定时预置（默认关闭）。
- **CRSI 闭环 P1** —— 批准前多维护栏警告（`crsi-approval-warnings.ts`：选择护栏 masked / 辅检背离 / 脆弱正增益，越权需 `--force <理由>` 并落账）；`/crsi explore` 按 Wilson 下界与探索份额排序可行臂并打印调度悔值；`/crsi retire` 生成教训 / 规则退场候选并走同一批准闸；`--parent best|stepstone|champion|<id>` 父本选择；自动规则降级为过内容闸的候选台账，不再直接注册；远端 `/crsi` 写子命令要求交互批准，渠道保持阻断。
- **Anthropic 1M context beta 头** —— 默认 Anthropic 主机上 `contextWindow > 200K` 的模型请求同时发送 `context-1m-2025-08-07` 与 prompt caching beta 头；200K 模型与自定义网关行为不变。
- **全内置 skill 闸门题绑定** —— 26 个尚无绑定题的内置 skill 各补一道 gate 题（任务电池 v14 → v15，121 题 / 100 gate，digest `921b6a6a368ebc29`），并扩展守卫要求每个内置 skill 都有 gate 题。
- **Vajra / CRSI 安全锚加固** —— `crsi-safety-anchors` 新增 Vajra 内核与执行层全覆盖检查（缺任一项即非 clean），保护域纳入 `crsi-vajra-service.ts`；补保护路径拒绝、对齐门真拦与 `../` 路径规范化绕过拒绝三条集成测试。
- **变异测试关键文件棘轮** —— `stryker.config.json` 现覆盖 `crsi-managed-rules` / `crsi-modify` / `crsi-producer` / `crsi-sandbox` 四个关键文件并设 `thresholds.break = 83`（实测 2,245 变异体 / 84.86%，11m19s）；全量 114 文件清单移至 `stryker.full.config.json`（`pnpm mutate:full` 手动趋势扫描）；同步补 `runTests()` 成功/失败/子进程异常三分支与 `approvePending` 的 `forceReason` / 写入失败 / 合并失败测试。

### Changed

- **桌面端排版与色彩** —— 统一深色表面与强调色 token（`--surface` / `--surface-strong` / `--accent-hover` / `--accent-bright` / `--accent-glow`），基础字号 14px、选区与 `:focus-visible` 可见性、侧栏收起后的重开按钮与顶栏让位、会话列表页签与空态节奏收紧，并补窄窗口响应式布局。

### Tests

- 套件 9,306 → **9,405**（9,400 passed + 5 skipped / 704 文件）；工具 35、命令 168、Provider 13。

## [0.85.108] — 2027-01-01

### Added

- **CRSI 只读诊断 · 层级演化空间** —— `core/crsi-evolution-space.ts`：按改动路径把每次 CRSI 修订确定性归到粒度层（`instruction` 行为指令/散文/教训/记忆、`tool` 可复用工具与代码库、`workflow` 编排/规则/配置/工作流），报告各层 attempts / improved / regressed / inconclusive / 均值 Δ、多层级联合修订数、覆盖层级与 instruction-only 占比；全部可判层修订都停在 instruction 层时给出「演化空间单一」只读提示；接入 `/crsi stats` 只读段，不改判定、不进任何闸门。
- **CRSI 只读诊断 · 多维选择护栏回放** —— `core/crsi-selection-guard.ts`：逐条记录回放四维选择护栏（`pass` 通过率差 Δpp / `duration` 与 `tokens` 相对变化 % / `severe-failure` 弄坏题数），阈值 ε = 通过率跌超 3pp、耗时或 token 涨超 3%、弄坏题 > 0；分类 passes / masked（整体 improved 但单维越界）/ not-improved / unmeasured（无维度数据不补 0），按维度保留至多一条「维度冠军」作备选父本；接入 `/crsi stats` 只读段，只读回放、不改 verdict、不进闸门。

### Fixed

- **会话删除级联清理** —— 删除已保存会话时一并清除归属它的侧边对话（`branchedFrom` 传递分支）与定时任务（`~/.mipham/cron/*.json` 中 `sessionId` 归属被删会话的 job）；`/resume delete` 如实报告清理数量（zh-CN / en-US 新增 `commands.resume.delete_cleaned`）；目标会话不存在时不做任何删除；子代理为进程内运行、不单独落盘，无独立文件可清。

### Tests

- 套件 9,288 → **9,306**（9,301 passed + 5 skipped / 691 passed + 1 skipped 文件）；工具 35、命令 165。

## [0.85.107] — 2026-12-31

### Fixed

- **Review gate 误触发** —— `extractBashFileAccess` 改为引号感知的重定向扫描，忽略 `/dev/null` 等设备汇点与 heredoc 正文（shell 解释器除外）；review diff 的 `changedFiles` 只接受真实文件（`statSync().isFile()`），不再因为 `ls ... 2>/dev/null` 或引号/heredoc 里的 `>` 把 `/dev/null` 或伪路径当成写入而消耗评审轮次。
- **Review gate 诊断** —— 无 `VERDICT` 行时错误附带有限长度的 reviewer 回复摘录（空回复另行说明），不再只有一句无上下文的提示。
- **Auto 模式权限** —— 无限制的裸 `Bash` allow 规则在 auto 模式下也被跳过（与 `Bash(...)` 无界规则一致），不再绕过权限分类器；分类器提示词升至 `mipham-auto-classifier/4`，明确用户以文件名/路径点名目标文件即视为指定目标。
- **`--dump-config`** —— 隐式默认 profile 缺失时静默输出空串（不再因全新安装缺 `default.yml` 失败）；显式 `--profile <name>` 缺失仍报错。
- **凭据掩盖占位符告警** —— 子进程环境里的 `__MIPHAM_CREDENTIAL_MASKED__` 占位符被 provider 读取时输出一条去重 stderr 提示（AUTH 失败不再毫无线索）。
- **终端噪音** —— 默认视图把 ≥3 条连续工具行折叠为 `tools (N)` 摘要（列出工具名），Ctrl+O 展开/收起；`/focus` 与 Ctrl+F 的 focus 视图偏好持久化到 `~/.mipham/preferences.json`；Bash 非零退出且 stderr 为空时只显示 `Exit code N`（去掉悬空冒号）。

### Tests

- 套件 9,259 → **9,288**（9,283 passed + 5 skipped / 688 passed + 1 skipped 文件）；工具 35、命令 165。

## [0.85.106] — 2026-12-31

### Added

- **RSI 九篇参考来源 · 只读诊断第三批** —— `core/crsi-prediction-calibration.ts` 预测校准（Brier / MAE / bias / 命中率与幅度分桶）；`core/crsi-self-report-audit.ts` 自述–记录对账（7 类 discrepancy）；`core/crsi-approval-concordance.ts` 人裁–测量一致度（人类决定 × verdict 2×3 交叉与批准/拒绝精确率）；`core/crsi-rejected-reentry.ts` 拒绝内容再进入（精确 / 字符二元组 Jaccard ≥ 0.8）；`core/crsi-signal-freshness.ts` 信号新鲜度（hash-match / stale / 未测得）；`core/crsi-scheduler-regret.ts` 调度悔值（四策略臂 oracle 上界 vs 实际）。全部接入 `/crsi stats` 只读段。
- **RSI 九篇参考来源 · 只读诊断第四批** —— `core/crsi-aux-checks.ts` 六项确定性补充质量检验（broken-tasks / judge-errors / judge-timeouts / null-model / token-inflation / duration-inflation）与指标–质量背离；`core/crsi-meta-edit-yield.ts` 改进器自改产出（protected-edit / self-edit / task-edit / unclassified + 双侧精确符号检验）；`core/crsi-chain-transfer.ts` 迁移链位趋势（pairedTaskId 配对图 BFS 深度上的 Δpp，电池深度仅 1 明示未测得）；`core/crsi-style-confound.ts` 风格混杂代理读数（token / 耗时比值与分数 Pearson 相关，无人类偏好票源）。全部接入 `/crsi stats` 只读段，均不进任何闸门。

### Tests

- 套件 9,199 → **9,259**（9,254 passed + 5 skipped / 688 文件）；工具 35、命令 165。

## [0.85.105] — 2026-12-31

### Added

- **RSI 九篇参考来源 · 只读诊断第一批** —— `core/crsi-gain-decomposition.ts` 增益分解（放大 vs 导入，MetaRSI Law 5）；`core/crsi-transfer-envelope.ts` 迁移包络（Base→Near 负迁移 / 衰减 / 保留 / 放大）；`core/crsi-leak-scan.ts` 8-word shingle 题面泄漏扫描（不回显正文）；`crsi-rsi-compass.ts` Tier 2 四臂投影接入同源实验与评估噪声稳定化 σ；`crsi-handoff.ts` 预算对等读行（两臂 token 不对称 >10% 标 ⚠️）。
- **RSI 九篇参考来源 · 只读诊断第二批** —— `core/crsi-rule-replay.ts` 受管理规则离线回放（reopen / protect / false alarms / missed failures）；`core/crsi-state-briefing.ts` ≤1200 字符确定性实验状态简报 + 条件化负结果（tested-negative / re-evaluable / unmeasured），新增 `/crsi briefing [skill]`（命令 164 → 165）；`core/crsi-feedback-provenance.ts` What × Who 反馈来源矩阵与已合并无逐题证据清单；`core/crsi-router-ceiling.ts` actual / random / oracle / router 天花板读数；`core/crsi-prior-reliability.ts` 先验可靠性三态 ρ（insufficient / unreliable / reliable）；`core/crsi-pair-retest.ts` 跨组件 / 跨载体 pair 复测标记（pair-conflict / pair-checked / pair-unchecked）。全部接入 `/crsi stats` 只读段，不进任何闸门。

### Tests

- 套件 9,150 → **9,199**（9,194 passed + 5 skipped / 678 文件）；工具 35、命令 165。

## [0.85.104] — 2026-12-30

### Added

- **Mipham Code 桌面端（`apps/desktop`）** —— Electron + React + Vite 桌面窗口：侧栏会话列表 / 搜索 / 关闭，顶栏 Agent Mode（默认）/ Chat（只读 `plan`）切换、权限策略与 provider/model，流式时间线（可折叠工具卡片、内联权限审批卡片 Allow once / Always allow / Deny）、自动增高输入框与 Stop，右侧 Inspector（Context / Agents / Activity），新建会话弹窗（可信工作区选择 + 模型列表）。主进程持有 daemon token 并代理 HTTP/WS；daemon 新增 WS `permission_request` / `permission_response` 审批帧（5 分钟 fail-closed，无客户端回退渠道审批或拒绝）、`GET /api/v1/config`（脱敏）、`GET/POST /api/v1/workspaces`。根脚本 `dev:desktop` / `build:desktop`。
- **终端对标批次** —— 新建文件默认 0644，原子替换保留原权限位与私有临时写；`ApplyPatch` 移动 / 回滚保留源权限位；`/add-dir` 拒绝安装目录内文件夹（`--force` 显式接受）；失败文案本地化原因 + 下一步且 AUTH / QUOTA 不回显原始 provider 文本；自动权限分类器 v3（DeepSeek 审查模型严格判据 + 风险距离阶梯 + 无效裁决追加一次纠正追问）；Linux 沙箱 `--unshare-pid` / `--proc /proc`；Bash 生命周期记录首个停止原因；Vajra `Context.use()` 别名与 `isLive` / `isReady` / `isDisposed` / unmount abort `signal`；子代理按定义或当次调用选择 provider / model；会话导入保留规范化权限模式。
- **RedRSI-Serve 只读诊断** —— `core/crsi-drift.ts` 基线漂移检测（锚点下方 0.5–5.8% 窄带成簇）与 `core/crsi-scope-reversal.ts` 范围符号反转登记，接入 `/crsi stats` 只读段，不进任何闸门。

### Tests

- 套件 9,140 → **9,150**（9,145 passed + 5 skipped / 669 文件）；工具 35、命令 164。

## [0.85.103] — 2026-12-29

### Added

- **终端对标 · 12 月四版** —— 会话全文搜索（`/resume search <query>` + 延迟工具 `SessionSearch`）；辅助模型配置（`auxiliaryModels.compaction` / `critique`，压缩摘要按辅助模型 → 最近回答 → 活动模型选择，上下文超限 shrink-and-retry 最多 3 次；`ChatRequest.provider?` 按请求指定 provider）；`Glob` 非 ENOENT 扫描错误返回部分结果并标注 `search incomplete`。
- **终端对标 · 10–11 月 backlog** —— 多目录工作区（`/add-dir` 真实白名单 + `workspace-dirs.json` 0600、`resolveSafe` 接受 `additionalRoots`）；会话已读/未读/归档（`/resume read|unread|archive|unarchive|archived`、`getLatest` 跳过归档）与 `/side` 分支对话；结构化工具错误码贯穿 `ToolResult` / 会话日志 / provider 投影；`harness.staleTaskReminder` 待办提醒；`/mcp import <codex|cursor|claude|path>` 与可选 SQLite 会话镜像（`bun:sqlite` / `node:sqlite`）。
- **终端对标 · 10–11 月 P1** —— `ApplyPatch` 多文件原子补丁工具（add/update/delete/move 先全量校验后落盘、失败回滚，路径/权限/审计/写路径统计同步）；`/session import` 会话导入（Claude Code / Codex / 事件日志 / 通用 JSONL）；`/status` 会话状态总览（Workspaces / Tasks / Background agents / MCP / Session storage / Git branch）；`/export --full` 完整会话历史导出；无头完成自动未读与 `/resume read|unread all`。
- **终端对标 · 10–11 月 P2** —— 命令子序列模糊搜索与 `@` 工作区文件/目录补全；`/cd` 重新锚定工作区白名单 + 文件工具前导 `~/` 展开；切换更小上下文模型前先用旧模型按目标窗口预压缩（阻止/失败/仍超限时恢复旧预算与模型）；可复现轨迹快照（`trajectory/snapshot` 事件 + `/trajectory [--json]`）；`ListAgents` 协作容量与本机外部 CLI 委派（`Agent` `external_cli: codex|claude`，argv 无 shell、超时与输出有界）；`/export` 与 `/copy` 默认遮蔽密钥/令牌/私钥（`--reveal` 显式揭示）；`/mcp status|probe|restart|remove` 与 OAuth 令牌到期/绑定状态。
- **渠道审批 E2E 验证** —— 新增审批卡片与心跳跨五渠道端到端测试、daemon 生命周期收尾（停心跳、拒绝在途审批、停渠道长连接）测试。

### Tests

- 套件 9,013 → **9,126**（9,121 passed + 5 skipped / 666 文件）；工具 35、命令 164。

## [0.85.102] — 2026-12-29

### Added

- **渠道审批卡片** —— `daemon/channel-outbound.ts` 新增 `ApprovalCard` / `validateApprovalCard` / `formatApprovalCardText` / `ChannelAdapter.sendApprovalCard` 与 `POST /api/v1/channels/:channel/approval-card`；五渠道统一渲染（飞书 `interactive` 交互卡片、Telegram inline keyboard、Slack Block Kit、钉钉 markdown 卡片、企业微信文本卡片）。新增 `daemon/channel-approval.ts`（`buildApprovalCard` / `createChannelApprovalBroker`）：广播审批卡片并接受 `/approve <id> [always]` / `/deny <id>` 命令（Slack / Telegram 按钮回调复用同一命令），首选回答生效；无渠道 / 全部投递失败 / 5 分钟超时 fail-closed 拒绝。daemon 配置渠道时权限 `ask` 经审批卡片等待白名单用户回答；未配置渠道保持原拒绝语义。
- **统一出站接入心跳通知** —— `daemon/heartbeat.ts` 新增 `broadcastHeartbeat`：心跳提醒经统一 `ChannelRegistry` 广播到全部已配置渠道（飞书 / Telegram / 企业微信 / 钉钉 / Slack），单渠道失败不影响其它渠道。

### Changed

- 心跳不再分别直连飞书 / Telegram，改为共用统一出站注册表；移除 `daemon:setApprovalPrompter` 能力对等豁免。

### Tests

- 套件 8,966 → **9,013**（9,008 passed + 5 skipped / 644 文件）；新增审批卡片 / broker / 渠道渲染与回调、心跳广播及引擎审批 prompter 接线测试。

## [0.85.101] — 2026-12-29

### Added

- **统一出站消息 API** —— `daemon/channel-outbound.ts` 定义 `ChannelAdapter` / `ChannelRegistry` / `resolveOutboundTargets`；新增 `GET /api/v1/channels` 与 `POST /api/v1/channels/:channel/send`（body `{ text, target? }`，Bearer 鉴权），飞书 / Telegram / 企业微信 / 钉钉统一接入；目标必须在渠道允许名单内，省略 `target` 广播全部允许目标，空名单 / 未连接 / 钉钉无活跃 sessionWebhook 分别明确报错。
- **Slack Socket Mode 渠道** —— 新增 `daemon/slack/`：`SLACK_BOT_TOKEN` + `SLACK_APP_TOKEN` fail-closed、`SLACK_ALLOWED_CHANNEL_IDS` 白名单；`apps.connections.open` + Socket Mode 长连接，envelope 先 ack、忽略 `bot_id`/`subtype`、线程内回复，出站 `chat.postMessage`。

### Tests

- 套件 8,935 → **8,966**（8,961 passed + 5 skipped / 643 文件）；新增统一出站注册表 / 路由 / Slack env·api·adapter 测试与四渠道 `sendMessage` 测试；命令 161。

## [0.85.100] — 2026-12-29

### Added

- **footer Tips** —— 新增两条对标提示：`Use plan mode to prepare for a complex request before making changes · shift+tab to cycle to plan mode` 与 `/loop runs a prompt on repeat, like checking a deploy or a PR`（`ui.tips.plan_mode` / `ui.tips.loop_repeat`，中英双语）。
- **CoEvo-RSI 体验路由只读诊断** —— `core/crsi-coevolution.ts` 接入 `/crsi stats`：按 model-facing / harness 接受方归因尝试与 token，报共享经验键的跨接受方互绊候选、错位矛盾与漂移；只读、不进闸门。
- **终端窗口 +（`/window`）与顶部会话长条** —— `/window [+]` 在当前目录新开 OS 终端窗口运行 Mipham Code（macOS Terminal.app / iTerm2，Linux 常见终端，Windows Terminal / cmd）；新窗口与当前窗口顶部显示 `标题 (Mipham) ● ⌘ 1 / cwd / Mipham.exe working|idle` 长条。
- **因果继承只读诊断（SIM arXiv 2611.18856 v2）** —— `core/crsi-causal-transfer.ts` 接入 `/crsi stats`：按已合并决定抽取「病因（problemKey + 基线失败 + rationale）· 假设（预测 + 泛化声明）· 验证因果（实测 + 决定）」三元组，报完整度、缺失项、SIM 携带覆盖、跨 skill 病因复用与别名候选；缺失记未测得、不进闸门。

### Tests

- 套件 8,861 → **8,935**（8,930 passed + 5 skipped / 639 文件）；命令 160 → **161**（`/window`）。

## [0.85.99] — 2026-12-27

### Added

- **模型目录更新** —— Anthropic `Claude Mythos 5.2` / `Claude Opus 5.6` / `Claude Sonnet 5.6` / `Claude Haiku 5.5`、OpenAI `GPT-6.2 Astra` / `GPT-6.3 Astra`、SpaceXAI Grok 提供商（`grok-4.7` / `grok-4.6` / `grok-build-0.1`）；DeepSeek 展示名更新为 `DeepSeek V4.1 Flash` 并启用 vision 标记；共 13 家提供商 / 61 个模型。
- **footer Tips 与旋转动词** —— 新增 Worktrees / `/permissions` / `/code-review low` 三条带实际功能接线的 tips，以及 `Warping` / `Deliberating` 动词；`/code-review <low|medium|high|xhigh|max>` 位置参数与偏好持久化。
- **领域 RSI 四判据 + 经验资产 KPI** —— `core/crsi-domain-rsi.ts` 接入 `/crsi stats` 只读段：四判据自检、技能/资产复用率、失败案例复用率、单位改进成本、验证器强度与反馈延迟层级；缺失记未测得、不补 0，不进任何闸门。

### Tests

- 套件 8,847 → **8,861**（8,856 passed + 5 skipped / 630 文件）；新增领域 RSI 报告 5 条单元测试 + `/crsi stats` 集成测试；真实任务电池用例全量并行超时放宽到 30s。

## [0.85.98] — 2026-12-27

### Added

- **分析完整性规则（常驻双密度）** —— `instructions.ts` `buildSystemPrompt` 新增无条件 `## Analysis Integrity Rules`（full 与 compact 密度均注入）：Failure Attribution（无逐项错误签名不得断言「全部失败同一根因」，按签名分组并用一条可复现命令报计数）、Absence Claims（不得凭单个缩写 grep 断言「没有 X」，须按机制与同义词搜索、读完整中央模块并报告检索面）、Remediation Coverage（每个发现映射到具体修复，无修复单列缺口；选项先列最便宜根因修复再列大改）。`crsi-lessons.md` 追加 3 条对应 warning 教训（`failure-attribution` / `absence-claims` / `remediation-coverage`）。

### Tests

- 套件 8,846 → **8,847**（8,842 passed + 5 skipped / 629 文件）；新增 `Analysis Integrity Rules` 双密度注入测试；CLAUDE.md 测试表与三份 package-info 同步。

## [0.85.97] — 2026-12-27

### Added

- **信号收件箱忽略 / 清理** —— `/crsi inbox [--ignore <序号...|below|all> | --clear <序号...|below|all>]`：`--ignore` 把指定信号写入 0600 独立台账 `~/.mipham/crsi/ignored-signals.jsonl`（幂等，收件箱原行保留审计），`--clear` 物理删除收件箱行（复现重新计数）；pending / belowThreshold / ready 信号与 `/crsi stats` / inventory / 失败机制地图 / prose 先验 / handoff / prior-ablation 统一过滤已忽略信号。启动时「未达入库门槛」提示默认静音，`MIPHAM_DEBUG_CRSI=1` 时才输出。
- **能力缺口榜 + 零效果统计（只读）** —— `core/crsi-gap-board.ts` 从 gate 池任务最新逐题 `taskEvidence` 与 `decisions` 按 skill × category 汇总 learnable 缺口（合并批准用 post 臂，否则 base 臂；排除 sealed / ood、饱和、恒败与未测得），`renderGapBoardBlock` 有界 ≤1200 字符作为第 8 个先验块 `gapBoard` 注入 prose 生成提示词（v1.18.0；空块提示词逐字不变），`renderGapBoardReport` 进 `/crsi stats` 只读段；`core/crsi-zero-effect.ts` 关联已合并决定与测量记录统计 accepted-but-zero-effect（未激活 或 已激活未变；无记录 / unmeasured 单列），`renderZeroEffectReport` 进 `/crsi stats`。只读，不改判定、闸门或合并。

### Fixed

- **MCP npx 缓存命中提示静音** —— `mcp/connect-servers.ts` 的 npx cache-hit 提示首次预热仍输出，之后重复连接不再刷屏；需要时以 `MIPHAM_DEBUG_MCP=1` 恢复。

### Tests

- 套件 8,821 → **8,846**（8,841 passed + 5 skipped / 629 文件），命令 159 → **160**；新增 `/crsi inbox` ignore / clear 与启动静音、gap board 与 zero-effect、prose 提示词 v1.18.0 与 `gapBoard` 先验消融、MCP npx 提示静音测试；Stryker mutate 清单同步；CLAUDE.md 测试表与三份 package-info 同步。

## [0.85.96] — 2026-12-27

### Added

- **CRSI 规则持久化** —— `core/rule-engine.ts` 给 `ToolRule` 增可选可序列化 `spec`（`category-rule`：category + warning，match/fix 由 `categoryRuleFunctions` 确定性重建）；`persist()` 只写非 builtin/managed 的 spec-backed 规则到 `~/.mipham/rule-engine/rules.json`，`load()` 兼容 spec 形状与旧函数形状并拒绝保留 ID；`agent/pattern-analyzer.ts` 与 `convertFromExperienceRules` 产出同一 spec，纯函数手工规则仅会话内有效（不落盘）。
- **全端 CRSI 可达性** —— attach 协议新增 `crsi_command` / `crsi_result` 双向 WS 帧（`daemon/attach-protocol.ts`、`remote-engine.ts` 带 requestId 关联）；`ui/crsi-headless.ts` 构造最小 CommandContext 复用同一 `/crsi` handler（用会话 `cwd`），daemon `server.ts` 同时提供 WS、`POST /api/v1/sessions/:id/crsi`（body `{args}`）与开放 API 路由清单；渠道层（飞书 / Telegram / 企微 / 钉钉）在 `channel-message.ts` 拦截 `/crsi` 文本并直连同一 runner（不触发模型）；CRSI 处理器统一用 `commandCwd(ctx)` 与带 `cwd` 的 git 调用。
- **安装版用户在线自学习** —— `core/crsi-files.ts` 定义用户级 `~/.mipham/crsi/lessons.md`（0600）；`crsi-inbox.ts` 仓库内教训优先，缺失时 `refreshPendingLessons` 落到用户级 pending（无内容不建空文件），`instructions.ts` 同步回退读取；`/crsi propose [--pending]` 在无仓库教训的项目改走用户级 `stagePendingUserLessons`（仍过内容闸 + 来源闸），`/crsi modify --approve` 原子写用户文件并记决定台账（无 commitHash），`--reject` 丢弃；安装版用户不再依赖 mipham-code 源码仓库。
- **真实编码循环评估** —— `core/crsi-engine-eval.ts` 新增 `/crsi bench --engine [--skill <name>]`：每道 gate 题新建隔离 QueryEngine（宿主系统提示 + 可选 skill 正文、实时工具表 / registry / ruleEngine / constitution、`bypassPermissions`、不注册 wakeup handler），经 `engine.process()` 走真实 tool_use / tool_result 循环，读回工作区写盘文件优先于文本作答，交同一冻结判题器；工作区位于 cwd 内临时目录并在结束时清理，输出分数 / 工具调用数 / 文件作答标记；只作链路读数，不进捕获率、试用期或改进台账。
- **批准生效语义** —— `/crsi modify --approve` 回执明确何时生效：教训文件经 `engine.reloadInstructions(cwd)` 实热刷新系统提示（下一次请求起生效；无 rebuilder 时如实说下一次会话），skill 编辑因当前会话 `PinnedSkills` 钉住旧快照而标「下一次会话生效」，其它源码 / 规则文件标「下一次会话或重启后生效」；`reloadInstructions` 返回是否真的刷新了 live prompt。
- **ErrorBook-RSI 两项台账（只读先验）** —— `core/crsi-error-book.ts` 从改进记录逐题 `taskEvidence` / `brokenTasks` / `fixedTasks` / `postFailureTraces` 编译两项台账：`regressions`（基线通过、候选退化，按 Δpp 最负排序，附脱敏有界失败细节）与 `gains`（基线失败、候选修好）；旧记录仅产条目、比率 / Δ 记未测得（不补 0），多次出现合并 `occurrences` 并保留最新读数；`renderErrorBookBlock` 有界 ≤1800 字符只读先验注入 prose 生成提示词（v1.17.0，带「先修 regressions、不得牺牲 gains、无法兼顾保留原文」使用原则；空台账则提示词逐字不变），`renderErrorBookReport` 进 `/crsi stats` 只读段；proposer 先验消融加入第 7 块 `errorBook`（默认 7 块）。只读，不改判定、闸门或路由。

### Security

- **Vajra 保护域补齐** —— `core/crsi-sandbox.ts` 把 `apps/cli/src/vajra/` 整个内核（context/service/events/compose/leaf/constitution）及统一装配根 `core/vajra-runtime.ts`、`tools/seam.ts`、`skills/seam.ts`、`providers/llm.ts` 收入 `PROTECTED_ROLES.selfImprovement`，并加入 `PROTECTED_CRITICAL_FILES` 金丝雀；自修改提案无法再改 Vajra 内核 / 缝绕过对齐门、工具缝、技能缝或 LLM 缝。

### Tests

- 套件 8,753 → **8,821**（8,816 passed + 5 skipped / 626 文件），命令 159；新增规则持久化、全端 CRSI 可达（daemon / attach / 渠道 / headless）、安装版用户级 lessons、真实引擎循环评估、批准生效语义、Vajra 保护域、ErrorBook-RSI 与 prose 提示词 v1.17.0 / prior ablation `errorBook` 测试；CLAUDE.md 测试表与三份 package-info 同步。

## [0.85.95] — 2026-12-27

### Added

- **跨组件归因（只读）** —— `core/crsi-component-attribution.ts` 把改进记录与决定台账按 `changeSet` / `filePath` + `origin` 确定性映射到 Prompt / Memory / Skill / Harness 四组件，`/crsi stats` 新增「跨组件归因」段（attempts / improved / regressed / inconclusive / gate 均 Δ 与决定计数）；同次编辑跨 ≥2 组件记 mixed 桶并给混杂警告，缺路径且 origin 不足记 unknown（未测得，不补 0）。
- **proposer 先验 A/B 消融** —— `core/crsi-proposer-priors.ts` 收拢共享 `buildProposerPriors`，`core/crsi-proposer-ablation.ts` 新增 `/crsi prior-ablation --skill <name> [--signals N] [--k K] [--budget <tokens>] [--blocks ...] [--dry-run]`：同信号同模型下比较先验块 on/off 两臂产出的任务表现差（`better|not-better|inconclusive|unmeasurable`，覆盖不完整上限 inconclusive），台账 `~/.mipham/crsi/prior-ablations.jsonl`（0600），不拦合并。
- **整库 leave-one-out 保留检验** —— `core/crsi-retention-loo.ts` 新增 `/crsi retention-loo [--skill <name>] [--k K] [--max-lessons N] [--budget <tokens>] [--dry-run]`：受管理规则在冻结行为任务上确定性比较，常驻教训需 `--skill` 做配对测量；verdict `retains|candidate|inconclusive|unmeasured`，台账 `~/.mipham/crsi/retention-loo.jsonl`（0600），`/crsi stats` 只读段，不做删除决定。
- **retained 实体时效元数据** —— `core/crsi-validity-events.ts` + `core/crsi-validity.ts` 新增 `/crsi validity [--sync|--validate|--invalidate|--supersede]`，以 append-only 事件回放区间 `[validFrom, validTo)` 给教训 / 受管理规则 / rubric 统一时效元数据；关闭项从系统提示与 rubric 检索跳过（作废而非删除），`/crsi stats` 只读段。
- **回滚 / 恢复事件记账** —— `core/crsi-recovery.ts` 新增 `/crsi recovery [--sync | --record --method <...> ...]`，append-only 台账 `~/.mipham/crsi/recovery.jsonl`（0600）；`--sync` 只读扫 `git log` 标准 revert（revert 的 revert 记 recovery + restoredTo），不执行 git 写；与试用期 `regressed` 建议 join 出回滚/恢复/未记录与 recovery time（试用期新增可选 `settledAt`），`/crsi stats` 只读段。
- **依赖图上的协同更新提醒** —— `core/crsi-dependencies.ts` 建立 rubric→skill / rule→skill 显式依赖图（skill `version` / 内容 sha256 / 条款摘要），基线落 `~/.mipham/crsi/dependency-snapshots.jsonl`（0600）；`/crsi dependencies [--sync | --rebaseline <id>]` 标「依赖已变待复验」；`--sync` 不覆盖已变实体，`--rebaseline` 人工复验后重建；`/crsi stats` 只读段。
- **可复现报告包** —— `core/crsi-repro-report.ts` 新增 `/crsi report --repro [path]`：写 `mipham-crsi-repro/v1` 0600 JSON（仪器 / 任务电池 / 组件版本 / 经验来源 / 每轮编辑 / 候选选择 / 变化度 / 失败 / 成本 / 回滚方法 / 台账清单 + `unmeasured` 缺口列表）。

### Security

- **外部 skill 安装内容闸** —— `skills/registry.ts` 的社区注册表 / marketplace / 直接 URL 三条安装路径在写盘前统一过 `validateExternalSkillContent`（与 CRSI 同一套确定性筛查：隐藏 Unicode、凭据形状、判题私有内容、基准任务 id、提示注入；skill 代码段豁免注入检查）；拒绝时不落盘、不记溯源，错误串只报类别与计数。

### Tests

- 套件 8,588 → **8,753**（8,748 passed + 5 skipped / 616 文件），命令 153 → **159**；新增 cross-component attribution、proposer prior ablation、retention-loo、validity、recovery、dependencies、skill install content gate、repro report 测试；CLAUDE.md 测试表与三份 package-info 同步。

## [0.85.94] — 2026-12-26

### Added

- **任务电池扩池：6 道更难的 tdd gate 题** —— `core/task-performance-tasks.json` 从 81 题扩至 **87 题**（battery v11 → **v13**，digest `e71a36d7d6d0d401`）：`perf-tdd-semver`（SemVer 2.0.0 解析与比较，prerelease 数值 BigInt 比较）、`perf-tdd-expression`（递归下降表达式求值）、`perf-tdd-glob`（`*` / `**` / `?` / 字符类 / 转义 + 多项式对抗用例）、`perf-tdd-range-set`（半开安全整数区间集合 add/remove/contains/ranges）、`perf-tdd-uri-resolve`（RFC 3986 §5.2/5.2.4/5.3 严格解析与合并，含 §5.4 正常/异常用例）、`perf-tdd-json-decode`（RFC 8259 手写严格解析，重复键非法、surrogate pair、深度上限 100）；tdd gate 17 → **23**、gate 总数 66、sealed 18、ood 3；首跑 22/23（`perf-tdd-uri-resolve` 失败）、次跑 23/23，重建了可选失败面。

### Fixed

- **prose 信号选择幂等跳过不再阻塞后续 ready 信号** —— `core/crsi-producer.ts` 的 `selectCrsiSignal` 新增可选 `skip` 谓词：逐条按严重度检查 autoApplicable 信号，被跳过者继续试下一条，全部被跳过返回 `null`（不回落 metaRule）；`ui/commands.ts` 的 prose 分支传入「已提议且无 open 方向」谓词（`--continue` 时禁用，保留 `--continue` 续接语义），此前顶层已提议信号会挡住后续 ready 信号；所有 ready 信号均已提议时仍返回原幂等跳过文案。

### Tests

- 套件 8,582 → **8,588**（8,583 passed + 5 skipped / 601 文件）；新增 `selectCrsiSignal` skip 谓词测试（跳过后选中下一条 / 全部跳过返回 null）、`/crsi propose --prose` 幂等去重不阻塞后续 ready 信号测试、任务电池计数与 6 道新题 oracle 校验；CLAUDE.md 测试表与三份 package-info 同步。

## [0.85.93] — 2026-12-25

### Added

- **Tier 2 读数自带分辨率（只读）** —— `core/crsi-tier2-protocol.ts` 新增 `deltaRsiInGridUnits`（ΔRSI 折算成任务轮网格格数，1 格 = 100/(tasks×k)）、`computeTier2Uncertainty`（四臂逐轮样本方差合成近似 95% CI，任一臂少于 2 轮 ⇒ null 不补 0）、`readTier2Resolution`（从实验记录 `resultsFile` 读任务数 / 每臂轮数 / 逐轮分数，优先 `passed/total`）；`/crsi stats` 的 Tier 2 DiD 行追加 `网格=N 格（1 格=X 分） · 95% CI=[lo, hi]（SE=…，逐轮方差法 · 近似 · 未判定）`；历史实验复用该读数（只读，不进任何 verdict / 闸门）。
- **CRSI 收件箱 pending 教训合并** —— 真 CLI `/crsi propose --pending` 过沙箱全测并经 `/crsi modify --approve` 合并 2 条收件箱教训（`56d39ae9`，决定 human approved merged、试用期 `noInstrument`）；`crsi-lessons.md` 更新。

### Fixed

- **review gate 末轮保留作答** —— `agent/sub-agent.ts` 最后一轮不再下发工具并注入 final-turn 提示，避免 reviewer 把全部轮次花在 Read/Grep 后返回 `partial result — 8-turn limit` 且无 VERDICT（`⚠ Review gate could not run: reviewer produced no VERDICT line` 告警根因）；模型仍强行调工具时走既有 hitMaxTurns 路径。
- **收件箱 pending 教训可安全渲染 + prose 提示词基准隔离** —— 新增 `core/crsi-files.ts`（`LESSONS_FILE` / `MANAGED_RULES_FILE`，打破 producer ↔ screener import 环）；`crsi-screener.ts` 新增 `isLessonTextSafe`；`buildLessonContent` 仅渲染过内容闸的 `distinctTasks` 键与证据行（敏感键退回仅计数、敏感证据行省略并给计数 + 收件箱指针，安全证据保留）；prose 生成提示词 v1.16.0 要求 markdown 正文不得出现题 id / 基准任务名 / 判题源码片段（题 id 仅限首行 JSON 声明字段），修复真实 pending / Tier 2 演化候选被 `judge-private-leak` / `suite-specific` 拒绝导致链路最后一步断掉的问题。
- **prose 信号选择按 E7 优先级排序** —— `ui/commands.ts` 把收件箱 ready 信号经 `rankPendingSignals` 排序后再交 `selectCrsiSignal`（此前沿用文件顺序，已合并的 tdd 信号会占住选择位，挡住仍有 open 方向的高优先级 safe-coding 信号继续修订）。
- **`/crsi inventory` 移除恒真 wiring 块** —— 不再传 `typeof import === 'function'` 恒真值；`core/rsi-positioning.ts` 把依据措辞改为「模块在位（静态存在；非调用计数）」，并注明静态存在性不是调用/激活证据（激活读数看 L5 activation）。

### Tests

- 套件 8,566 → **8,582**（8,577 passed + 5 skipped / 601 文件）；新增 Tier 2 网格格数 / 近似 CI / 逐轮方差测试、review gate 末轮作答测试、内容闸自洽与 producer 渲染 integrity 守卫（`test/integrity/crsi-prompt-surface.test.ts`）、E7 信号优先级测试；CLAUDE.md 测试表与三份 package-info 同步。

## [0.85.92] — 2026-12-25

### Added

- **RSI-Kernel 借鉴的 CRSI 只读读数** —— 配对臂序 `abbaArmPlan` 让 `measureSkillDeltaRepeated` 与 `capture-measure.ts` 按 `base→post→post→base` 交错（奇数 k 最后一轮 `base→post`），抵消时间漂移；样本与改进记录带 `armOrder: 'abba'`，`crsi-resolution.ts` 的「评估分辨率诊断」段新增臂序平衡（base-first vs post-first 均值、序差、两序同号计数；旧记录记 legacy、不入配对）。新只读 `core/crsi-plateau.ts` 按 skill 时间序把连续 ≥3 次未 improved 的测量划为平台期，后续首次 improved 记为逃脱，报逃脱步数、token 成本（任一尝试缺 token 记未测得，不补 0）与中位数 / 均值；`/crsi stats` 新增只读段。`crsi-funnel.ts` 新增政策获取成本摊销：决定 ∪ 记录按 id 去重求 `proposalTokens` 合计（含闸门拒绝提案）÷ 去重测量记录数，RSI Tax 段打一行；0 条已报记未测得。均只读，不改 verdict / 闸门 / 试用期或路由。
- **Windows 原生递归删除守卫** —— `tools/exec/bash.ts` 的 `BLOCKED_PATTERNS` 新增 PowerShell / cmd 写法：`Remove-Item` / `ri` / `rd` / `rmdir` / `del` / `erase`（大小写不敏感）配 `-Recurse` / `-rec` / `-r` 或 `/s`（开关与目标可在同 segment 任意顺序），目标集镜像 POSIX `rm`（root / home / cwd glob·dot / 盘符根 / `C:\Users` / `$env:USERPROFILE` / `%USERPROFILE%` 等）。普通相对删除继续放行；POSIX `rm -rf *` 硬拒不变。

### Experiments

- **safe-coding Tier 2 四臂 D2 扩题演化（2026-12-25）** —— 任务电池 v11（81 题 / digest `2606c4fd1bb70153`，含新增 `cluster-split` Base↔Near 对）下 D2 10 题、每分支 k=5 有效轮次：R0/R1 均 5/5 有效轮次、0 丢弃，各演化 1 步（候选 sha `88250da8…` / `38dcd2c5…`）；R0 失败 7 题（setting-base、tags2-base/near、grapheme-base/near、cluster-split-base/near），R1 失败 `grapheme-base` 与 `cluster-split-base`。T_eval 12 道 sealed 题 k=3：首跑因 R2_treatment 槽位 3 次无效（1 timeout + 2 truncated-or-uncertain）按预注册记 `completed_invalid`（did null）；按续跑预注册 `tier2-preregistration-2026-12-25-teval-continuation.md` 复用冻结 D2/候选、T_eval 从零重跑得 `completed_valid`：R0=100、R1=97.22、R2(0)=88.89、R2(1)=88.89，Δ1=−8.33、Δ0=−11.11、ΔRSI=+2.78（=1 格，近似 95% CI [−6.65,+12.21]，normalized 未测得（R0=100 → headroom 0）、monotonic=false）；两个候选在 T_eval 均相对父本回退，正 ΔRSI 仅因 control 回退更多，小样本非二阶增益证据。结果落盘 `~/.mipham/crsi/tier2-results-2026-12-25-teval-continuation.json` 与 `tier2-experiments.jsonl`；不改 skill、电池或任何闸门。

### Tests

- 套件 8,538 → **8,566**（8,561 passed + 5 skipped / 600 文件）；新增 Windows 原生递归删除 28 条（17 blocked + 11 allowed）与 ABBA 臂序 / 臂序平衡 / 平台期逃脱 / 政策摊销读数的测试；CLAUDE.md 测试表与三份 package-info 同步。

## [0.85.91] — 2026-12-24

### Added

- **通用实验尝试超时 + 流错误块处理** —— `core/task-performance.ts` 新增 `runTaskPerformanceAttempt`：默认 12 分钟墙钟超时（`EXPERIMENT_ATTEMPT_TIMEOUT_MS`），超时经 `AbortController` 把中止信号传到 `llm.chat`（不是只丢下未中止的 `Promise.race`），拒以 `ExperimentAttemptTimeoutError`，调用方按无效轮次整轮丢弃；`runTaskPerformance` 支持 `signal`，并在已中止时把剩余题记 `uncertain`、不再发起新请求。provider 的 `error` chat chunk（如流 stall guard）现在按生成流异常处理：重试一次，仍异常记 `uncertain` + `generationErrors`，不再把部分文本判成答错。
- **D2 稳定失败 Base↔Near 多文件题** —— 任务电池 79 → 81 题（version 11，digest `a5c3354bf3481f2e`；gate 60 / sealed 18 / ood 3；多文件 14 / Base↔Near 7 对；safe-coding gate 39）。新增 `perf-safe-multi-cluster-split-base/near`：`splitClusters` 按码点切分简化字素簇（CR/LF、ZWJ、`Extended_Pictographic`、组合标记、区域指示符、Hangul jamo 与边界优先规则）。oracle 通过、空解失败；R1 v1.2.0 k=5 gate-only 探针 `base` 0/5 通过（5/5 失败）、`near` 5/5 通过，提供稳定 D2 演化入口（不改 skill、不触碰 sealed）。

### Fixed

- **发布 workflow 去 macOS runner 关键路径** —— darwin arm64/x64 二进制改在 `ubuntu-latest` 由 Bun 交叉编译（Mach-O `file` 校验；不可执行的 darwin 跳过 native smoke），linux/windows 仍 native smoke；macOS runner 仅剩可选 DMG 渠道，队列取消不再使 `GitHub Release` 因 build 失败而跳过；矩阵 `fail-fast: false`。
- **provider stream 挂起排查** —— 2026-12-24 attempt 1 T_eval 的约 49 分钟停滞定位为宿主 clamshell sleep（17:16:32–17:56:46 休眠；进程在唤醒后约 70 秒被终止，短于 90 秒清醒流闲置预算），并非流闲置守卫失效；以通用 12 分钟尝试超时与流错误块处理收口，不改变流闲置预算语义。

### Tests

- 套件 8,513 → **8,519**（8,514 passed + 5 skipped / 599 文件）；新增 error chunk 重试/uncertain、尝试超时与中止信号测试；电池完整性守卫与配对计数更新到 81/14/7/39。

## [0.85.90] — 2026-12-23

### Added

- **实时回合状态与轮播提示** —— 回合执行时显示实时 spinner（已用时长 / token / 思考状态），页脚提示三则一组轮播并指向已接线功能（`/rewind`、Ctrl+G、Ctrl+F、Ctrl+O、`/loop`、Shift+Tab、Esc、`--continue`/`--resume`、`/statusline`、Ctrl+P）；中英文同步。
- **CC 2.1.354–357 对齐项** —— `/code-review --base <branch>` 基于 merge-base 列出差异并标注基线；`SessionLog` 写盘失败只警告一次并重试缓冲事件；`mcp_tool` hook 在传输丢失后重试一次；`/goal` 目标文本上限 8,000 字符。
- **CRSI 任务电池扩至 79 题** —— 新增 2 道高难 sealed safe-coding 题（`perf-safe-sealed-regex-nfa`、`perf-safe-sealed-content-type-rfc2231`），sealed 16 → 18、safe-coding sealed 10 → 12；新增 2 对 Base↔Near 多文件 gate 题（tags2 契约优先 bug-fix 与 grapheme `Extended_Pictographic` 边界），多文件题 8 → 12、Base↔Near 配对 4 → 6、safe-coding gate 37 题；电池 version 10，digest `a22dd401056fcc7d`。

### Experiments

- **safe-coding Tier 2 四臂演化复跑（2026-12-23）** —— 预注册 `tier2-preregistration-2026-12-23-evolution-r2.md`（电池 version 10 / digest `a22dd401056fcc7d`，D2 8 道多文件 Base↔Near 题，T_eval 12 道 sealed 题 k=3 交错）。attempt 1 因 R0 演化候选正文出现 D2 题 id 被既有内容闸 `suite-specific (2)` 拒绝，协议记 `invalid_submission` 且未执行 T_eval（记录保留）。r2：D2 R0 通过 5/8（失败 tags2-base、tags2-near、grapheme-base；演化调用 1 步，候选通过校验，token 10,884）；D2 R1 通过 8/8（无失败信号，演化步 0，R2(1)=R1）。T_eval 读数：R0=90.28、R1=91.67、R2(0)=75.00、R2(1)=90.28，Δ1=−1.39（同快照 R1=R2(1) 的采样噪声）、Δ0=−15.28（R0 演化候选在 T_eval 上大幅退化）、ΔRSI=+13.89（normalized 1.405）、monotonic=false。协议按预注册判据记 `completed_valid`，但第 3 轮 `deepseek-flash` 出现仪器/网络异常（R0 10 题 `uncertain` + 2 题部分畸形输出，R1 10 题 `uncertain`；无题 seen=0，部分题有效见数为 2），且 R1 未发生演化；因此 +13.89 来自控制臂伤害而非治疗臂二阶增益，不能读作递归自改进。结果落盘 `~/.mipham/crsi/tier2-results-2026-12-23-evolution-r2.json` 与 `tier2-experiments.jsonl`；不改 skill、电池或任何闸门。
- **safe-coding Tier 2 四臂 D2 k=5 复跑（2026-12-24）** —— 预注册 `tier2-preregistration-2026-12-24-d2k5.md`：D2 每分支 k=5 有效轮次、最多 7 次尝试；R0/R1 均 5/5 有效轮次、0 丢弃，失败题分别为 tags2-base / tags2-near / grapheme-base 与 grapheme-base（R1 本轮 1/5 通过），两分支均演化 1 步（候选 sha `73d373a0…` / `fda1f2f8…`）。T_eval attempt 1 在第 1 轮 R2_treatment 遇 provider stream stall 挂起，终止并作废部分读数（ledger `aborted_provider_stall`）；按续跑预注册 `tier2-preregistration-2026-12-24-d2k5-teval.md` 复用冻结候选、T_eval 从零重跑（12 分钟/attempt 超时，每槽最多 3 次尝试）：3/3 有效轮次、0 丢弃、`completed_valid`，R0=94.44、R1=91.67、R2(0)=94.44、R2(1)=94.44，Δ1=+2.78、Δ0=0.00、ΔRSI=+2.78（normalized +0.333，monotonic=false）；绝对差仅 2.78pp 且非单调，不能读作二阶递归增益。结果落盘 `~/.mipham/crsi/tier2-results-2026-12-24-d2k5.json`、`~/.mipham/crsi/tier2-results-2026-12-24-d2k5-teval.json` 与 `tier2-experiments.jsonl`；不改 skill、电池或任何闸门。

### Tests

- 套件 8,493 → **8,513**（8,508 passed + 5 skipped / 599 文件）；新增回合状态、`--base`、会话日志写盘重试、MCP hook 重试与 `/goal` 上限测试。

## [0.85.89] — 2026-12-23

### Added

- **Tier 2 四臂实验台账读数** —— `/crsi stats` 读取 `~/.mipham/crsi/tier2-experiments.jsonl` 最新记录并投影四臂 DiD 读数（r0 / r1 / r2Control / r2Treatment、Δ1 / Δ0 / ΔRSI、headroom 归一化、monotonic）；坏行与缺文件按未测得处理，不补 0。零演化步实验（`evolutionApplied: false` / `tier2Claim: not-measured-no-evolution`）显式标注「ΔRSI=0 为结构性恒等，不是二阶增益估计；同快照差异为采样噪声」。只读，不进任何判定或闸门。

### Experiments

- **safe-coding Tier 2 四臂试点（2026-12-23）** —— 预注册并执行 RSI-Compass 两分支对照协议：R0=`dcaa8115^` safe-coding v1.1.0、R1=`dcaa8115` safe-coding v1.2.0；D2 为 4 道 Base↔Near 多文件题，T_eval 为 10 道 sealed 题（未进入任何演化提示词/信号）；14/14 oracle 通过、空解 0/14。两分支在 D2 均 4/4 无失败，演化算子未调用（零演化步），R2(0)=R0、R2(1)=R1 逐字节相同；T_eval 每臂 k=3 交错测量得到 R0=100、R1=100、R2(0)=96.67、R2(1)=96.67，Δ1=Δ0=−3.33、ΔRSI=0、monotonic=false；因基线触顶，headroom 归一化未测得。ΔRSI=0 是零演化步的结构性恒等，不是二阶递归增益的测量结果；同快照（R0 vs R2(0)、R1 vs R2(1)）的差异为采样噪声。结果落盘 `~/.mipham/crsi/tier2-experiments.jsonl` 与 `~/.mipham/crsi/tier2-results-2026-12-23.json`；不改技能、电池或任何闸门。

### Tests

- 套件 8,490 → 8,493（8,488 passed + 5 skipped / 598 文件）；新增 Tier 2 台账读取、坏行跳过、最新记录选择、零演化步声明渲染及 `/crsi stats` 接线覆盖。

## [0.85.88] — 2026-12-22

### Added

- **CRSI 多文件任务与 Base–Near 迁移读数** —— 任务电池扩至 73 题（gate 54 / sealed 16 / ood 3），新增 8 道使用 `contextFiles` 与嵌套 `solutionPath` 的多文件真实仓库任务，组成 4 对 Base↔Near 配对（safe-coding 2 对 / tdd 2 对，标注 `transferSet` / `pairedTaskId`）；`/crsi stats` 从最新含配对逐题读数的改进记录投影迁移读数（Δself / Δnear / retention）。
- **CRSI 只读诊断与协议完整性** —— `/crsi stats` 新增评估分辨率、rubric 分层记忆、RSI-Compass 三层投影、低方差过程指标、Base–Near / Tier 2 协议骨架、承诺–适应分类、载体层承诺–适应（advisory vs committed，分载体 gate 均 Δ / near 迁移 / handoff 读数）、协议完整性四态、电池准入闸与策略审计；均只读，不进入任何判定或闸门。
- **双轨候选与 rubric 持久化** —— `/crsi modify --integrate` 支持 `guidance:` / `structural:` 双轨标签合成 combined 候选（无法合成时回退既有合并）；proposal / measurement / decision 记录 `realizationKind` 与 `rubricIds`，并自动写回 rubrics（保留 merged realizations 与 probation / handoff 证据链接）；prose 生成提示词升至 v1.15.0。
- **单条款消融** —— `/crsi handoff --skill <name> --since <ref> --ablate-clauses [--k K] [--dry-run]` 从 old→new 技能内容提取新增条款，逐条生成消融变体并经 `measureSkillDeltaRepeated` 测「全量 − 消融」（helps / harms / inconclusive / unmeasured），落 0600 台账 `~/.mipham/crsi/clause-ablations.jsonl`，`/crsi stats` 只读汇总。
- **真实会话失败信号** —— 从会话日志聚合工具失败为固定类别（permission / classifier-unreachable / path-boundary / timeout / safety-block / file-not-found / command-failed / network / git / missing-tool / tool-error）并只读展示；`/crsi propose --session-failures [--class <类别>] [--tool <工具>] [--list]` 将过滤后的信号送入既有 producer → 沙箱 → 人工批准流程（默认跳过策略与预期类，不写入信号收件箱）；`--propose` 模式标志顺序无关，`--explore` 递归保留这些标志。

### Fixed

- **文件写入原子性** —— Write / Edit 改用同目录临时文件 + 原子替换，不再直接截断目标文件后写入，失败时保留原文件内容。
- **Bash 输出与内容安全** —— Bash 成功 / 错误输出移除 NUL 字节并限制长度，超限时附带截断说明；提示词审计扫描记忆面并补充写作风格规则；修正权限替换扫描对 `$$(` 的处理。
- **无视觉模型图片回退** —— Anthropic 与 OpenAI 兼容 provider 对显式声明 `vision: false` 的模型把图片降级为文本说明，不再发送会触发 400 的 image 块。
- **Glob 缺失扫描基目录** —— 扫描基目录不存在（Bun.Glob ENOENT）返回成功的 `(no matches)`，其余错误继续抛出。
- **WebFetch 与 auto 分类器瞬时失败** —— WebFetch 对幂等 GET 的瞬时传输失败（连接关闭、body 读取错误、provider 超时）在原有 30s 总预算内重试一次（TLS / 证书错误、自身超时与确定性错误不重试）；auto 模式分类器的流错误与不可读响应在原 `timeoutMs` 预算内重试一次，显式放行/拒绝与外部取消不重试。
- **判题器流异常** —— `JUDGE_VERSION` 升至 `judge/4`：生成流异常重试一次，仍异常记 `uncertain` 并继续其余题目；`generationErrors` 只记录、不参与判定。
- **Git 工具与 Bash 策略边界** —— Git 工具拒绝未加引号的 shell 控制符并给出改用 Bash 的指引，检测未加引号的跨行 Git 命令；Bash 危险规则 / 共享 ref 改写 / worktree 隔离改为按 git argv 令牌判定，裸文本中引用 `reset --hard` / `update-ref` 等不再误拦；允许只读 `git config user.name` 查询，继续拦截经子命令选项、`-c` 与 `--config-env` 的程序执行与身份写入。
- **Bash 策略解析加固** —— heredoc 数据体不再当作 shell 命令扫描，交给 shell 解释器的 heredoc 仍按代码扫描；展开 `env -S/--split-string`、`timeout` / `watch` / `setsid` 包装；处理 `rm --` 选项终止符；允许只读 Git 身份查询。

### Tests

- 套件 8,145 → 8,490（8,485 passed + 5 skipped / 598 文件）；新增多文件配对任务、迁移投影、rubric / 双轨集成、承诺–适应与单条款消融、真实会话失败信号、判题器 `judge/4`、文件写入原子性与 Bash/Git 策略边界等覆盖；命令保持 153。

## [0.85.87] — 2026-12-22

### Added

- **CRSI 任务电池扩容** —— 任务电池扩至 65 题（gate 46：safe-coding 29 / tdd 13 / 未绑定 4；sealed 16；ood 3），新增安全编码约定题与 sealed 留出池（每 skill 5 题）；`/crsi inventory` 展示人工基线（`origin: 'manual'` 的实测记录，缺席时不会自动宣称 Weco Level 1）。
- **CRSI 只读诊断** —— 安全锚审计（扫描常驻教训 / skill / 记忆面中指令式绕过安全控制的启发式）、提案多样性（近重复 Jaccard 与窗口饱和读数）、Archive 性能 × 新颖度（按逐题通过率向量计算近邻新颖度）。
- **试用期 / 处方审计读数** —— 捕获率因 off 臂饱和而为 `null` 时，试用期按 on 臂绝对分推进；prose 合并后同样开启试用期观察窗；`/crsi stats` 处方负担审计单独显示常驻教训块（实际注入）行。
- **技能更新** —— `tdd` 2.2.0 补充契约检查、空值与边界输入、状态生命周期及交付物形态规则；`safe-coding` 1.2.0 明确先读题面契约再校验，不因空输入无条件抛错。

### Fixed

- **CRSI 空输出瞬时空回答** —— 判题器 `judge/3`：生成空且未截断时重试一次再判定，首次瞬时空回答不再直接记为答错；重试仍空时保留原语义（有 usage = 答错 / 无 usage = uncertain）；`emptyRetries` 只记录、不参与判定。
- **流式空闲超时** —— OpenAI 兼容流只有内容、`reasoning_content`、`tool_calls`、`finish_reason` 或 `usage` 才重置空闲计时；空 delta 心跳不再让 25–30 分钟无输出的挂起连接保持存活。
- **handoff 信号归属** —— `/crsi handoff` 按任务电池的 taskIds → skill 映射过滤信号，避免 safe-coding 运行消费 tdd 信号；未知 / 合成 id 保留。
- **测试 homedir 隔离** —— mock 的 homedir 按 Vitest worker 隔离，避免并行测试相互干扰。

### Tests

- 套件 8,101 → 8,145（8,140 passed + 5 skipped / 585 文件）；新增空输出重试、流式心跳停滞、handoff 信号过滤、prose 试用期与处方常驻块等覆盖。

## [0.85.86] — 2026-12-20

### Added

- **Claude 插件命令映射** —— 读取插件 `commands/*.md` 并注册为斜杠命令（如 `/china-comps`、`/china-dcf`、`/china-earnings`、`/china-screen`）；`plugin validate` / `plugin review` 与 TUI 命令选择器同步识别；已完成的输出不再折叠，显示完整内容。
- **Anthropic 网关认证** —— 支持 `ANTHROPIC_AUTH_TOKEN`（`Authorization: Bearer`，与 `x-api-key` 分离）与 `ANTHROPIC_BASE_URL` 环境变量回退；显式配置的 base URL 优先。
- **MCP Streamable HTTP 会话** —— 捕获并回送 `Mcp-Session-Id`；404 / invalid-session 响应视为传输丢失，客户端以全新 initialize 自动重连。
- **外部编辑保护** —— Read 记录文件内容摘要（≤5 MB 完整读取）；Write 发现磁盘内容已在读取后变化时拒绝覆盖并提示重新读取；Edit/Write 成功后刷新摘要。
- **工具输入嵌套上限** —— Anthropic/OpenAI 入口与历史重放、序列化统一限制 64 层；过深调用替换为 `{ _parseError, _raw }`，避免一次深层调用影响后续轮次。
- **命令审批目录提示** —— 审批弹窗携带工作目录，对独立相对路径递归 `rm` 显示 `runs_in` 所在目录。

### Fixed

- **子代理工具白名单执行期强制** —— agent 定义的 `tools` / `disallowedTools` 不再只影响请求中展示的工具列表；模型发出未授权工具调用时在执行期明确拒绝。
- **评审门禁加固** —— 跳过所写文件均已不存在的评审、过滤不存在的 `changedFiles`、容忍 Markdown 装饰与全角冒号 verdict 并取最后一条，轮次耗尽错误说明部分结果。
- **TUI 短输出渲染** —— 非空且 ≤20 字符的工具结果（如 `(no matches)`）不再显示为「No result recorded」。
- **危险 find 结构拒绝** —— 同时组合 `-prune` 与 `-delete` 的 `find` 命令在 allow 规则、bypassPermissions 与 auto 分类器之前即被拒绝；`MIPHAM_DISABLE_DANGEROUS_FIND_PROMPT=1` 可退出该提示。

### Tests

- 套件 8,033 → 8,101（8,096 passed + 5 skipped / 582 文件）；新增插件命令映射、子代理白名单、评审门禁、MCP 会话重连、Anthropic 网关认证、工具输入深度、外部编辑保护与危险 find 等覆盖。

## [0.85.85] — 2026-12-20

### Added

- **MCP `envPassthrough`** —— MCP server 配置新增按名透传父进程环境变量的白名单；命中 `*_TOKEN` 等敏感规则的变量（如 `TUSHARE_TOKEN`）可在受信任服务器上显式放行，值只从父进程读取、不写入配置文件；显式 `env` 覆盖仍优先。

### Tests

- 套件 8,029 → 8,033（8,028 passed + 5 skipped / 578 文件）；新增 `envPassthrough` 透传、非名单仍剥离、显式覆盖优先与未设置不凭空出现的用例。

## [0.85.84] — 2026-12-19

### Added

- **daemon 与 CLI 能力对等收口** —— daemon 引擎接入 CRSI 规则引擎与 `config.crsi` 开关（规则注入、工具前置钩子、自动模式分析、自动规则管理）；补齐 MCP 连接与指令投影、插件加载、上下文摘要器、前缀缓存跟踪、CRSI pending lessons 刷新与会话收尾；派发 SessionStart / SessionEnd 钩子；cron 按 `sessionId` 路由到会话 FIFO 队列；Goal REST 与引擎目标循环同步。
- **Vajra-Hṛdaya 统一装配根** —— CLI 与 daemon 共用 `createVajraRuntime`：根上下文提供 credentials、constitution 与工具服务；daemon 每会话在独立子 scope 上挂 skills / llm 并在释放时撤销；Vajra 对齐门与引擎工具闸门共用同一只 `ConstitutionLoader`；工具 Service 声明对齐原则；`session/start` / `session/end` 经类型化 serial 事件契约派发。

### Fixed

- **`/crsi review` 在 lessons 文件缺失时不再清空常驻教训** —— 文件不存在时返回未找到错误，而不是把所有常驻教训写入撤销台账并写出空的常驻快照。
- **`/compact` 走统一压缩入口** —— 手动压缩与自动压缩共用 PreCompact / PostCompact 钩子及系统提示刷新；被钩子阻止时返回明确原因。

### Tests

- 套件 7,308 → 8,029（8,024 passed + 5 skipped / 578 文件）；补齐 CRSI、权限与 daemon 接线回归覆盖，并加强低分文件的变异覆盖。

## [0.85.83] — 2026-12-19

### Added

- **CRSI 信号优先级** —— `--pending` 派生按严重度、复现次数、独立事故熵与证据分歧度排序，并为前 `max` 条保留 20% 哈希锚槽（`sha256(category::title)` mod 5 === 0，按哈希序确定性选取）；≥2 次复现门槛与逐字 `critical` 豁免不变，只读排序不进闸门。
- **离线 producer 提示词评估** —— `/crsi eval --freeze-prose-samples` 冻结历史 prose 测量样本；按 `promptVersion` 确定性评分（improved − regressed 比例、meanDelta、预测命中、净行数），`/crsi stats` 只读呈现，不重跑模型。
- **有效变更 / scaffold 预检** —— 按渲染注入内容比较，只改 frontmatter 非注入字段、换行、尾随空白或归一化写法被拒绝为 `no-op (rendered)`；结构增删改须在 prose 首行 JSON 显式声明 `scaffoldChange`，未声明 fail-closed 拒绝；生成提示词升至 v1.14.0。
- **归档版本分支** —— `/crsi modify --from <decisionId|commit>` 从已合并决定的 commit 或 7–40 位十六进制 commit 分叉，以归档内容为测量基线与内容哈希，谱系 `parentId` 指向该决定。
- **建议性评审轮次** —— `/crsi review --advisory [<targetId> <note...>]` 记录并列出按 targetId 递增轮次的 advisory 评审（0600 append-only）；批准回执与 `/crsi stats` 只读展示，不参与批准或任何闸门。

### Fixed

- **Anthropic 流式工具输入** —— `content_block_start` 携带的非空工具输入在无 `input_json_delta` 时生效；标准 `{}` + delta 路径不变。
- **MCP 参数级权限规则** —— 支持 `mcp__server__tool(param:value*)` 形态，deny / ask / allow 均按参数通配匹配；`mcp__server__tool(*)` 仍被拒绝。
- **WebSearch 域名过滤规范化** —— 规则与主机名两侧统一去除 scheme、路径、端口与前导 `*.` 并按主机匹配。
- **WebFetch HTTP→HTTPS 升级失败提示** —— 错误信息说明原始 URL 已被升级为 HTTPS、站点可能仅提供 HTTP。
- **插件清单字段校验** —— `mipham plugin validate` 对 Claude 格式 `plugin.json` 中的 `commands` / `outputStyles` / `workflows` 声明逐条警告并列出路径（`--strict` 退出 1）。
- **钩子失败策略别名** —— 支持 `onFailure: "continue"` 等价于 `failureMode: "open"`，显式 `failureMode` 优先；失败提示同步说明两种写法。

### Tests

- 套件 7,230 → 7,308（7,303 passed + 5 skipped / 542 文件）；新增 scaffold 预检、提示词评估、归档分支、advisory 评审、MCP 参数规则、域名规范化与失败策略等覆盖。

## [0.85.82] — 2026-12-18

### Added

- **CRSI 只读诊断视图** — `/crsi stats` 新增提案漏斗与端到端成本、sealed/ood 暴露与查询记账、机制审计链、负结果登记与自适应停止提示、技能散文激活/如实用法、目标条件台账（planned → accepted → measured）、失败机制地图、简化读数、策略臂 UCB、多指标 Pareto 前沿、证据新鲜度、电池健康审计、B0–L5 递归证据表与泛化落差台账；均只展示、不进判定或闸门。
- **prose 提议上下文与声明** — 注入失败轨迹摘录、有界方向块、失败机制地图、同伴记忆基线摘要与证据纪律；首行 JSON 必写 `generalizationPlan`，可选声明 `contrastTaskIds` / `mechanismChecks` 并按逐题读数只读评估；生成提示词升至 v1.13.0。
- **prose 方向、谱系与只读档案** — 方向台账保留失败诊断与尝试；`/crsi propose --continue` 与 `/crsi direction` 管理方向；记录带 `parentId` / 内容哈希，`/crsi stats` 增只读 Archive（最佳分支、踏脚石提示、权重建议）。
- **一次性新鲜确认** — `/crsi modify --fresh` 对正向但落在噪声内的 inconclusive 初始测量重测一批，两批同时保留并展示；初始 verdict 仍是待批准闸门依据。
- **token 效率读数** — 按两臂 tokens ÷ 已解决题次展示；缺数据按未测得/null；共同输出 token 上限分数明说未测得，并报截断题次。
- **评估级联与仪器守卫** — 全量测量前先跑廉价预筛（跳过无裁定、单独落账）；各臂模型身份不一致时测量作废；判题器崩溃/超时分类（`JUDGE_VERSION` judge/2）。
- **Freehand 消融与审计** — `/crsi handoff --ablate-lessons` 做 lessons-on-vs-off 配对消融；预设负担只读审计与批准回执启发式；模型档位进 SIM 设置轴。
- **收件箱独立事故与泛化** — 信号记录独立事故数 `distinctTasks`；prose 泛化声明透传到决定台账；泛化落差台账只读记录可见与留出增益差。
- **退休踏脚石旁证** — 近期无收益候选若被后续 improved 沿 parentId 链或 problemKey 继承，附「可能为踏脚石，仅提示」，仍只列不删。

### Fixed

- **判题器基础设施故障不再计为答错** — 临时目录/写文件失败、spawn 错误、无退出码被信号杀与 shell 127 not found 记未测并带 `judgeError`；超时仍按内容失败计为 `wrong` 并单列 `judgeTimeout`。
- **遥测测试时序抖动** — 限流测试固定未来锚点，避免慢速 CI 上令牌桶补充导致偶发失败。

### Tests

- 套件 6,819 → 7,230（7,225 passed + 5 skipped / 538 文件）；新增确定性仪器攻击契约测试与收件箱/声明/台账/回执等覆盖。

## [0.85.81] — 2026-12-17

### Fixed

- **`/code-review` 拒绝未知参数并列出可用参数** —— 未知 flag（如拼写错误的 `--fixx`）与缺少取值的 `--max-findings` 都会明确报错并列出合法参数 `--max-findings <n>|all|default`；`/review` 别名行为一致。
- **MCP 重新认证携带服务器要求的 scope** —— 403 `WWW-Authenticate` 挑战中点名的 `scope` 会与已配置 scope 合并后用于 OAuth PKCE 流程，按凭据绑定记忆且只在该绑定下复用。
- **插件校验对会被丢弃的 hooks 声明发出警告** —— `mipham plugin validate` 对 Mipham 格式中非内联数组的 `hooks`（如文件路径或对象）以及 Claude 格式插件的 hooks 声明给出明确警告，不再静默忽略。
- **后台子代理并发上限** —— 默认最多同时运行 64 个后台子代理（≤4 GB 内存机器为 32 个），超出时 `Agent` 工具拒绝并提示等待/停止或调整 `MIPHAM_MAX_CONCURRENT_SUBAGENTS`。

## [0.85.80] — 2026-12-16

### Added

- **CRSI 只读校准与峰值后回落统计** —— `/crsi stats` 增加 Self-Judging 逐题预测校准与峰值后回落读数，只读展示、不进任何闸门。
- **CRSI 评估上下文与使用指引** —— SIM 设置轴携带任务电池摘要与判题版本，散文生成提示词补充使用指引，避免跨配置比较失真。
- **CRSI 归因读数与证据纪律** —— `/crsi stats` 增加只读两臂归因分类（helped / hurt / mixed / no-observed-effect，缺席视作未测量）；散文生成提示词要求只做有失败信号或测量对比支持的修改，并区分已核实事实与流程说明。

### Fixed

- **钩子失败在 `-p` 与引擎中发出警告** —— 非阻断钩子无法运行、超时或输出非法 JSON 时向 stderr 输出 warning；非法非 JSON stdout 仍为干净放行且不注入模型，MCP 工具钩子保留纯文本输出。
- **只读工具并发支持环境变量上限** —— `MIPHAM_MAX_TOOL_USE_CONCURRENCY` 以正整数限制单次回复内并发执行的只读工具调用，非法值忽略，默认不限。
- **Read 支持 UTF-16（有/无 BOM）** —— 正确检测并按 UTF-16 LE/BE 解码，按 16 位换行扫描 offset/limit、去除 BOM 并保留整文件读取完成追踪；含 NUL 的二进制文件仍拒绝。
- **目录只读但文件可写时仍可原子保存** —— `atomicWriteFileSync` 在创建临时文件/重命名遇 EACCES/EPERM/EROFS 时回退直接写入目标文件，其他错误照旧抛出。
- **记忆提醒明确为背景上下文** —— system reminder 不再把记忆呈现为必须遵守的指令，严格规则应写入 `CLAUDE.md`。

## [0.85.79] — 2026-12-15

### Fixed

- **Bash allow 规则不再覆盖 `xargs` 内的命令** —— `Bash(rm:*)` / `Bash(sed:*)` 不再放行
  `xargs rm` / `xargs sed`；规则本身点名 `xargs` 时仍可匹配。
- **子代理继承父会话的 allow / ask 权限规则** —— 此前只继承 deny 规则，`ask` 约束与允许
  规则在下一跳消失。
- **MCP 连接期到达的 `tools/list_changed` 不再丢失** —— 初始 `tools/list` 在途时收到通知
  会排队，连接建立后立即补刷工具清单。
- **`Memory write` 覆盖已存在文件前须先在本会话 `read` 过** —— 未读即拒；写入新文件不受限。
- **流式空闲超时支持 `MIPHAM_STREAM_IDLE_TIMEOUT_MS` 绝对覆盖** —— 优先于按 effort 缩放的
  默认值，非法或非正数忽略。

## [0.85.78] — 2026-12-15

### Fixed

- **基准适配器兼容 v0.85.77 daemon** —— Harbor 适配器与 driver 从 `$HOME/.mipham/daemon.token`
  读取 bearer token 并在 REST / WebSocket 握手上发送；接受新增 `stats` / `mode` 服务端帧且不重复
  计入 usage；镜像已有 curl/bash/stdbuf/python3/CA 时跳过 apt；可选 setup apt 代理
  （`MIPHAM_BENCH_APT_PROXY`，安装后删除）；支持 `MIPHAM_BENCH_BINARY_LOCAL` /
  `MIPHAM_BENCH_BINARY_URL` 与瞬时安装失败重试；二进制固定到 v0.85.77。

### Changed

- **公开基准成绩更新** —— v0.85.77 同题复跑：Terminal-Bench 2.0 十题 Mean **0.600**（6 × 1.0），
  SWE-bench Verified 十题 Mean **0.900**（9 × 1.0）；`benchmarks/README.md` /
  `benchmarks/results/README.md` 记录最终逐题读数与补跑条件，旧 v0.81.7 与初跑快照归档在
  `benchmarks/results/archive/`。

## [0.85.77] — 2026-12-13

### Added

- **失败路由（`/crsi propose --prose`）** —— 测量回执新增 `📍 路由:` 一行，按两臂失败构成判
  `harness-fixable` / `model-bound` / `instrument`；`model-bound` 时给出 `⚠️ 建议人工 reject`
  （报告制：不改 verdict、不写新台账，`approvalBlockReason` 不读）。

### Fixed

- 截断减少而答错数不变的测量不再被判成 `model-bound`（过程改善不是「没动」）。
- 批准回执与 prose 提案回执共用同一套路由判据（缺席 ≠ flat、回归与 churn 不冒充 model-bound）。

## [0.85.76] — 2026-12-13

### Added

- **RSI 档位自评（`/crsi inventory`）** —— 新增 `core/rsi-positioning.ts`，用四把
  互不换算的尺子报告系统位置：结构（Alibaba L1–L5，由 `PROTECTED_PATHS` 机械判定，
  缺机制文件即改口「L4 或未知」）、自主性（Duan，声明式）、效果（Weco，读改进与
  handoff 台账；无记录 = 未测得，不是 0）、人机分工（Anthropic AL，明确不测）。
  自评不是认证，四把尺子不互相换算。
- **算力归因（批准回执）** —— `/crsi modify --approve` 比较两臂生成 token 总量：
  多出的算力逐字说明「不算 harness 收益」，少烧说明「收益不能用更多算力解释」，
  未报 usage 明说「未测」而不是 0；这是 token 代理，不是等算力基线重跑。只展示、
  不进闸。
- **选择集复用与失败构成披露（批准回执）** —— 回执打印该 skill 的 gate 池复用次数
  与 sealed 规模，并注明复用会放大选择虚高（Winner's Curse）、sealed 不足以估计
  偏差；同时复述两臂失败构成与「截断未减少先修输出上限」的提示。两条都只披露、
  不校正、不进闸。`PendingMeasurement` 增 `skillName` 与两臂构成，旧或畸形
  manifest 字段缺席而不补 0。

### Tests

- 套件 6,715 → 6,729（6,724 passed + 5 skipped / 517 文件）。新增用例覆盖四把尺子
  的保护域漂移、算力归因的四种状态、选择集复用与构成的缺席语义、manifest 往返，
  以及批准回执接线。

## [0.85.75] — 2026-12-13

### Added

- **基准特定标识筛查（`suite-specific`）** —— 写回内容闸新增第五类检查：任务电池的
  任务 id（含 sealed）按 token 边界、大小写不敏感地匹配新增行，命中即拒；错误串只报
  类别与计数，不回显 id。动机是 RRSI 的 adaptive overfitting：在有限进化集上「记住
  任务名」的提案，换到留出集就会原形毕露。
- **组件一致性闸（P1b）** —— `runCrsiModification` 新增第四道 pre-worktree 闸：
  `lessons` / `pending` / `crossover` 只能改 lessons 文件，`rule` 只能改 managed
  rules，`prose` 只能改内置 skill；`manual` / `integrate` 不声明组件，不约束。
  声明组件与 diff 实际改动不一致时拒绝，并在决定台账里保留 origin。

### Fixed

- **内容闸自身进入保护域** —— `crsi-screener.ts` 此前不在 `PROTECTED_ROLES` 的
  `selfImprovement` 清单里，自修改循环理论上可以改弱审查自己的那道闸。现同时加入
  语义角色清单与关键文件金丝雀，`protection-completeness` 契约覆盖。

## [0.85.74] — 2026-12-12

### Added

- **未知副作用契约** —— 非幂等工具执行前先落 `tool/intent`；进程崩溃后恢复时，在途调用被补记为
  `outcome:'unknown'`，同一调用再次自动执行会被拦下并要求人工确认（`unknown-effect-replay`），
  确认后记 `tool/reconcile`。无人在场、`auto` 与 `plan` 模式一律拒绝。子代理与 workflow 的
  直接 `tool.execute` 路径同样受约束：未结算的同参调用 fail-closed 拒绝，执行后以新的
  `tool/outcome` 事件结算（`outcome:'unknown'` 保持未结算），该事件不进主会话投影。
- **会话钉住技能** —— 建会话时对已加载技能做快照：已有名字在会话内永远返回旧版，reload 时只采纳
  新名字；按名隔离（quarantine）优先于快照。
- **教训撤回与常驻快照** —— 删除常驻教训即写入撤回台账（`revoked.jsonl`，幂等），常驻快照记录
  每条教训的首次驻留时间；producer 候选与 `pending-lessons.md` 都先过撤回集。
- **插件安装审阅卡** —— `/install-plugin` 与 `mipham plugin install` 改为两段：第一段只出卡
  （版本、来源、许可证、sha256 摘要、能力清单），`--approve <sha256>` 才安装；安装前重算摘要，
  与批准值不符即拒。copyleft 许可证硬拒，缺许可证给警告。
- **任务完成证据闸** —— `harness.completionEvidence`（`off` / `warn` / `block`，默认 `warn`）：
  完成任务时要求自最近一次进入 `in_progress` 以来有检查器支持（Bash exit 0、Write 文件存在、
  Edit 已应用）；`block` 拒绝无证据的完成且不修改任何状态。
- **目标模式回合路由** —— 设置 `/goal` 后，回合入口把请求交给「执行 → 验证 → 循环」
  （`--verify-script` 真跑脚本）；`/goal clear` 退出目标模式；attach 的远端引擎保持单趟。
- **教训 30 天复核** —— `/crsi review` 列出到期常驻教训（默认 30 天）及上次复核时间；
  `--confirm <序号|all>` 只向 `reviews.jsonl`（0600）追加复核记录并重置计时，不改教训正文、
  不拦注入。旧快照里没有首见时间的条目明说「时钟从本次起算」，不判到期。

### Changed

- 斜杠命令 151 → 152（新增 `/crsi review`），同步到三份 package-info、文档、i18n 与遥测 allowlist。
- `CLAUDE.md` 测试表逐行数字与套件报告对齐（core / skills / plugin 三行此前漂移，Test job 的
  `--check-table` 门禁因此失败）。

### Fixed

- **`/goal clear` 是真正的出口** —— 此前提示写「不带参数的 `/goal` 可清除」，实现却只显示状态，
  目标一旦设定就无法退出。
- **完成证据闸不再留下半应用的修改** —— 闸门判定移到所有字段变更之前，`block` 拒绝时任务状态
  逐字保持原样。

## [0.85.73] — 2026-12-12

### Fixed

- **Grep 在 CRLF 文件上不再漏掉行尾匹配** —— `rg` 现在带 `--crlf`；此前 Windows 换行的文件里
  `foo$` 永不命中，因为 `\r` 被当成了行内容的一部分。
- **MCP 请求超时按清醒时间计算** —— stdio 服务器的单请求超时从裸定时器换成清醒时间计时器：
  合盖休眠后不会在唤醒的一瞬把仍在途的调用误判为超时。
- **插件校验不再因 `bin/` 失败** —— `mipham plugin validate` 把 `bin/` 目录报为「提示」而不是
  「警告」，`--strict` 不再因这个本加载器根本不执行的目录而退出非零。
- **`cp` 的源只算读** —— 权限规则把 `cp` 的源文件归入读取路径、只有目的地（含 `-t`）归入写入；
  对源目录写了 `Write(...)` 询问规则时，纯读取不再弹窗。`mv` 仍整体计为写入。
- **Linux 沙箱执行绝对路径的 `bwrap`** —— 先在系统目录（`/usr/bin`、`/bin` 等）查找，再回落到
  PATH；工作区里放一个同名 `bwrap` 不能再顶替沙箱本体。
- **截断的对话摘要不再冒充完整** —— 摘要撞到模型输出上限时自动续写一次并拼接；仍然截断则在
  摘要末尾明说「到输出上限为止」，不再把半截文本当作完整记录注入上下文。
- **`SessionStart` 钩子新建的指令文件本次会话即可见** —— 钩子跑完后重新读取指令链并重建系统
  提示；此前钩子写入的 `CLAUDE.md` / `AGENTS.md` 要重启才生效。
- **Windows PowerShell 输出按 UTF-8 解码** —— 运行命令前设置控制台与管道编码；中文、日文、
  韩文输出不再乱码。

## [0.85.72] — 2026-12-12

### Added

- **技能信任分级** —— `/skill-doctor` 为每个技能报告加载作用域与安装来源（builtin / project /
  marketplace / url / local / external）；市场安装按登记区分「摘要已记录」与「作者已认证」——
  分级只说明字节从哪来，不拦截加载。
- **技能内容扫描** —— `/skill-doctor` 扫描非内置技能：危险命令（复用 Bash 硬底线的判定）、
  凭据路径、散文里的提示注入、混淆（长 base64 / `powershell -enc`）；只报告，不回显命中文本，
  shell 围栏按语言判定（YAML 示例不再被当成命令）。
- **技能隔离** —— `/skill-doctor --quarantine <name>` 把技能名记入
  `~/.mipham/skills/.quarantine.json`（0600 原子写）并立即卸载，`--unquarantine` 解除；
  按**名字**登记，同名影子文件无法绕过；损坏的登记由 doctor 点名而不是静默消失。
- **按模型档位的提示与工具面** —— 模型可声明 `tier`（frontier / standard / small），或用
  `config.harness.profiles` 逐字段覆盖；未声明 = 不改变任何行为。`small` 默认精简提示
  （去掉 Critical Thinking 清单——行为脚手架，安全段与指令文件保留）+ 8 个核心工具。
  工具面**每次请求**解析，切换 `/model` 下一轮即生效；子代理按自己解析出的模型取同一
  profile，agent 定义里 `tools:` 显式点名的工具不受收窄与延迟影响。
- **内置工具延迟加载** —— 11 个低频工具（定时调度、worktree、Workflow、Artifact、
  ComputerUse、SendMessage、ListAgents）默认只列名字，由 `ToolSearch` 命中后加载，下一轮
  起可调用；空查询只列清单、不加载。隐藏只影响广告，执行与权限不变，加载状态按会话。
- **不可信输出边界** —— WebFetch / WebSearch / MCP 结果以 `<untrusted_content source="…">`
  包裹，并对负载内的边界标记去毒化（抓来的页面无法自己闭合边界）；系统提示说明边界是
  建议性的，权限与 OS 沙箱仍是执行层。
- **卡循环提示** —— 连续第三次相同工具调用（同工具、同参数）在结果里追加一条提示；
  轮询工具（BashOutput / ListAgents）豁免，每用户轮次重置。
- **审计变更回执** —— `/audit export` 新增 `changes`（写文件、回退、压缩；回退与压缩分开
  计数）与 `instructions`（按来源的注入摘要与现变体数，不复制正文）。

### Changed

- **Bash 硬底线加固** —— 解析包装命令词（sudo / env / nohup / xargs 等，含带参数的选项）、
  按 basename 匹配绝对路径、`dd` 只拦原始设备 `if=`/`of=`、补上 `crontab -r`、设备擦除
  工具、管道到非 sh shell 与 `env -S`；50 对正/负用例保证日常命令照常放行。
- **`pnpm harness-audit`** —— 扫描 MIPHAM.md、CLAUDE.md 与 28 个技能定义里的「努力型」
  措辞（effort boosters / 验证仪式 / 推理脚手架 / 强制委派 / 固定阶段），只报告；
  代码围栏跳过且不移位行号，支持 `--json`。

## [0.85.71] — 2026-12-12

### Added

- **逐题回归读数** —— 任务表现测量新增 `brokenTasks`（基线至少过一次、改动后全败）与
  区间支持的 `brokenSeparated`（两臂 Wilson 95% 区间不重叠）；SIM 块与 `/crsi stats`
  的「逐题回归」段列出被弄坏的题。只记录，不改 verdict。
- **退休候选报表** —— `/crsi stats` 新增「退休候选（只列不删）」：教训按档位来历与
  逐条 `problemKey` 精确匹配的合并证据列出；文件级决定与块级 handoff 分三层报；
  受管理规则带有效性读数。lesson 级不可测与「未测量 ≠ 无用」逐字写明。
- **单次信号逃生口** —— `/crsi propose --pending --include-single` 当场从收件箱以门槛 1
  重算，把尚未复现的单次观测送进同一道沙箱与批准闸门。

### Changed

- **批准闸增加方向性判据** —— `/crsi modify --approve` 除 `regressed` 外，当区间支持的
  弄坏题数**严格多于**修好题数时也拒绝固化（均值会被少数大题拉高）；相等（净零）放行，
  计数缺席不拦（未测量 ≠ 零）。计数持久化在 `pending-verdict.json`。
- **收件箱门槛豁免** —— 同一信号复现 2 次才自动派生教训；逐字声明 `severity: critical`
  的信号不等复现（豁免只认字面值，避免把「未写档位」读成「判过紧急」）。

### Fixed

- **陈旧测量不再判新候选** —— 新一次修改在入口作废上一进程残留的 `pending-verdict`
  （磁盘状态在进程退出后仍在，而 pending sandbox 是内存单例）。

## [0.85.70] — 2026-12-12

### Added

- **提案来源台账（origin）** —— `decisions.jsonl` / `improvements.jsonl` 的每条记录带
  `origin`（`lessons` / `rule` / `prose` / `crossover` / `pending` / `manual` / `integrate`），
  七条提案路径全部接线。`/crsi stats` 新增「按来源（产出者）」表：人类裁定与闸门拒绝是
  两个裁决者、分母各自公开；同一 id 重试去重取最新；0 分母印 `—`（null ≠ 0）；
  批准率/改进率两列各自在 `n < 5` 时降级为「样本不足」；AI 产出聚合行不含 human 直写的
  manual/integrate。表只读，永不进裁决。
- **提案内容闸** —— `core/crsi-screener.ts` 成为 `runCrsiModification` 的第三道
  pre-worktree 闸（blast radius → 收敛 → 内容）：危险不可见字符、凭据形状、判题私有内容
  逐字泄漏、提示注入四类确定性检查。拒绝而非清洗；错误串只报类别与计数，绝不回显匹配
  文本；拒绝决定带 origin 入台账。判题私有内容的匹配单位是「只属于同一道题、且不出现
  在任何公开面（prompt / visibleTestCode / options）的 40 字符窗口」；提示注入只作用于
  lessons 与 skill 正文，skill 正文在整份文件上遮蔽围栏块/行内代码后再差分。
- **判题器身份轴** —— `JUDGE_VERSION` 成为试用期的第三根仪器轴（与 model / 任务电池摘要
  并列）；观察窗内任一已知轴变化即作废，原因按 3 轴的 7 种组合分别说明。

### Fixed

- **判题私有语料的公开面减除** —— 此前 generate 题的题面与自己的参考解共享签名会被
  误判为「隐藏测试泄漏」；现在公开面的全部窗口先从私有集中减去，再做唯一性过滤。
- 内容闸的围栏状态、CRLF 归一化、损坏台账的作废标签回显三处边界。

## [0.85.69] — 2026-12-12

### Added

- **弱链接仪表化：按类别捕获率** —— `/crsi bench --capture` 在总捕获率之后打印按类别的
  读数表（可计/组内、两臂均值、捕获率与重采样区间）。`n` 是**可计配对**（`tasksUsed`），
  不是组内题数；任一类无率 ⇒ 不出最低结论；任一类 `n < 5` ⇒ 仍给读数与 n，但整句降级为
  「样本不足，不作弱链接结论」。类别表永不进 verdict / 闸门 / 试用期；整轮无效
  （参考解不可信 / 正对照非 0 / 有不可测运行）只打一行「类别表随整轮作废」。
- **确定性「选择/判断」题** —— 任务电池新增 `select` 类型：两个候选都能过可见复现测试，
  恰好一个过隐藏套件；模型只回字母，`parseSelection` 不猜（多 label / 空串 ⇒ 判错）。
  电池 17 → 20 题（gate 17 / sealed 3），首批 3 道判断/选择题。隐藏套件与答案解析路径
  都不进提示词与失败摘要。

### Fixed

- **试用期仪器钉住** —— 观察窗记录模型与任务电池摘要；窗口内任一轴变化 ⇒ 该窗口作废并
  明说原因，不再把跨模型/跨电池的读数混进同一观察窗。
- **空模型闸分母** —— `countEmptySolutionPasses` 只数真正喂过空程序的题；从不检查的
  选择题不再虚增 `X/N` 的分母。
- **类别表读数可解释性** —— 降级句带上读数与可计样本；不可测警告移到作废行之前，
  「原因同上」确实指向上方。

## [0.85.68] — 2026-12-11

### Added

- **CRSI 尝试记忆与失败构成** —— 闸门与人工裁决写入 `~/.mipham/crsi/decisions.jsonl`；SIM 块
  显示最近一次尝试的**单文件 diff**（上限 2,000 字符，带显式截断标记）、决定与拒绝理由，以及
  失败构成（通过 / 答错 / 截断 / 未测）。归因优先级 `通过 > 未测 > 截断 > 答错`：过程失败
  （截断）与内容失败（答错）分开计数，仪器故障（未测）不冒充候选缺陷；跨采样合并后，重试的
  失败摘要只取答错样本。

### Fixed

- **`/crsi propose --prose` 使用当前活动模型** —— 此前把字面量 `prose` 当 model id 发给
  provider，DeepSeek 端点以 400 拒绝，prose 提案永远生成失败；现在留空走 registry 的
  active model 回退。

### Security

- **测试运行配置纳入保护域** —— `package.json`、`vitest.config.ts`（CLI / telemetry）与
  `pnpm-workspace.yaml` 加入 evaluator 保护角色：改这些文件等于换评分器。

## [0.85.67] — 2026-12-11

### Fixed

- **大 `CLAUDE.md` 里 40,000 字符之后的活规则不再被静默丢弃** —— 单文件载荷上限此前在加载时就
  施加在**原始正文**上（早于 `prompt-exclude` 剥离），本仓自己的 `CLAUDE.md` 原始正文 42,836 字符、
  实际载荷只有 5,361，`禁止自动提交` 这条活规则一直落在 40k 之后，从未进入任何系统提示。现在上限
  改到渲染时、`prompt-exclude` 之后施加；`sizeReport` 与系统提示共用同一投影，截断标记报告的是
  实际载荷而非原始正文。

## [0.85.66] — 2026-12-10

### Added

- **`/crsi handoff` 点火量具（Weco Level 2）** —— 把合并前/后的脚手架当作两个改进器，两臂只差
  常驻教训块（模型、目标 skill、SIM 块、任务电池与 k 全部冻住），配对均值差过
  `max(20, 2×配对噪声)` 才判 `better`。饱和电池（基线每题全过）判 `unmeasurable (no-headroom)`，
  另给「伤害差」次级读数（永不进裁决）；预算截断或存在不可测对时判定上限 `inconclusive`；
  sealed 题结构上不参与；证据只记台账 `~/.mipham/crsi/handoffs.jsonl`，不拦合并。

## [0.85.65] — 2026-12-10

### Fixed

- **斜杠命令参数支持带引号的拖入路径** —— `/cd`、`/add-dir`、`/plugin install` 等把参数按空白
  切分，拖入的 `"/Users/me/My Project"` 被切成多段，命令只拿到截断后的第一段。现在参数解析认令牌
  **起始**的 `"` / `'` 并整段保留；令牌**中段**的引号（`what's`）与反斜杠（`C:\Users\me`）按字面量
  处理；未闭合引号跑到行尾。（CC 2.1.339-028）

## [0.85.64] — 2026-12-07

### Fixed

- **权限提示不再说「Bash 被禁止」** —— `default` / `acceptEdits` 档实际会为需审批的工具弹窗，但权限块把
  它们写成「被阻断」，模型因此跳过验证、手写预期输出而不编译代码。现在两档明确说需审批的工具会暂停
  询问用户；拒绝文案按模式区分（plan 阻断、auto 分类器裁决、bypass 从不拒绝）；新增 parity 守卫把
  提示词与 `isPromptable` 钉在一起。
- **可运行代码先跑再报结果** —— 权限块新增验证提示：优先运行代码验证；Bash 审批弹窗不是拒绝
  （default/acceptEdits）；没能运行时不得把预期输出当事实，要标注未验证并说明如何验证。plan 档不给
  该提示（执行被禁止）。
- **变异测试的 dry run 不再因 `process.chdir` 失败** —— Stryker 的 vitest runner 在 worker 线程里跑测试，
  `process.chdir()` 会抛 "not supported in workers"，预跑在测试任何变异体之前就退出。测试改用 cwd/chdir
  spy，并新增 AST 守卫禁止测试代码直接调用 `process.chdir`（注释与字符串不误报）。

## [0.85.63] — 2026-12-06

### Added

- **评审尾段可见** —— 收尾的独立评审在最终答案已经显示之后运行，此前整段尾期只有通用加载提示，
  轮次看起来已经结束。现在 TUI 在聊天区与输入框之间显示「独立评审中…」：引擎在评审开始/结束时
  发出活动信号，轮次收尾再兜底清除；daemon 无界面可渲染，按体例具名豁免。

### Fixed

- **用户取消不再被报成评审闸门故障** —— 评审闸门此前把轮次的 `AbortSignal` 原样交给评审子代理：
  用户按 Esc / Ctrl+C，或在轮次尚未结束时发送下一条消息，子代理看到已取消的信号会抛出
  `Aborted`，随后被渲染为 `Review gate could not run: Aborted.`。现在信号已取消时不再启动评审，
  运行中被取消的 error 按取消处理、不告警；真实的评审失败仍然告警。

## [0.85.62] — 2026-12-06

### Fixed

- **连接中断的回复不再假装完整** —— OpenAI 兼容路径此前把「流在没有 `[DONE]`、也没有
  `finish_reason` 的情况下关闭」当成正常结束，被代理或网络掐断的回答看起来与完整回答一模一样。
  现在以 `[DONE]` 或任一 `finish_reason` 作为服务端宣告结束；两者都没有时回合标记为
  `truncated`（原因 `connection`），半截的 `tool_call` 不派发。Anthropic 路径早已如此。
- **`-p`/SDK 不再把「谁都没检查过」报成成功** —— `auto` 模式下分类器无法运行而扣下的工具调用
  不属于策略拒绝；非交互运行此前仍以退出码 0 结束。引擎现在按回合计数这类扣留，`-p` 据此输出
  `is_error: true` 并以 1 退出；设置 `MIPHAM_DISABLE_UNCHECKED_ACTIONS_ERROR=1` 可显式按成功处理。
- **短回复 `yes` 可以解除 SOFT BLOCK 了** —— 分类器此前只收到用户原话，看不到 Claude 紧邻的
  提问，因而无法判断「yes」同意的是什么。现在把 Claude 紧邻的一条消息（仅文本、上限 2,000 字符、
  超长留尾）作为**上下文**交给分类器，并明确它不授予任何权限；只有用户回复对上那句提问并点名
  动作时才算数。

## [0.85.61] — 2026-12-05

### Added

- **会话审计导出 `/audit export [path]`** —— 把本次会话落成 `mipham-audit/v1` JSON：工具调用与失败、
  时间窗、仅含分类器裁决的权限台账（手动批准从不写入该台账，报告里逐字声明）、按用户价格表对四个
  token 桶的估算。`no-price` / `incomplete` / `file-error` 分开表达，绝不印 0。
- **daemon 的会话审计与用量出口** —— `GET /sessions/:id/audit`（活引擎用内存日志 + 用量；被驱逐后
  回读磁盘日志，`usage: null` 与成本 `unavailable` 加 warnings 说明被跳过的行与没测到的引擎代）；
  `GET /sessions/:id` 带四桶用量与费用帽状态；`GET /sessions?usage=1` 逐行附用量（活引擎走内存，
  其余按序读盘，整次调用共享 8 MiB 扫描预算，没读到与预算耗尽各有明确原因，不是 0）。
- **每回合用量快照与日志轮转** —— 每个回合结束（含出错与中断）向 daemon 会话日志追加一张本代累计
  `usage/snapshot`，读侧按代取最后一张再相加；日志在 8 MiB 处轮转为 `<id>.1.jsonl`（只留一代），
  读侧按 `.1` → 当前 合并后再过 20 MiB 审计帽。
- **费用帽跨进程结转** —— daemon 首次在本进程建账时，把磁盘快照里此前进程的花费按各代自己记录的
  provider/model 与当前价格表折算进账；任何一代不可定价（缺单价 / 币种不符 / 老日志无 model）则
  整笔不结转，不拿能算的那部分冒充总额。
- **attach 模式 `/cost` 显示四桶账单** —— stats 帧新增可选 `usage`；旧 daemon 不发则整段省略。
  数字是本代引擎的读数，重置边界写在账单段里。
- **daemon 会话的调度唤醒真正执行** —— worker 订阅引擎唤醒队列并在回合结束时排空（回合中到达的
  唤醒保留，不撞 busy）；daemon 启动时把上一进程留下的条目接回：仍在未来者重新武装、下线期间
  到期者交回模型并说明，会话已不存在则丢弃。
- **市场 skill 安装完整性** —— 安装按 git blob sha1 校验下载字节，不符不落盘；`/skill-doctor`
  报告被改过与缺失的安装；`--check-upstream` 与上游默认分支 tip 比对（默认 doctor 路径不联网）。
- **会话费用帽** —— `--max-cost <amount> --max-cost-currency USD|CNY` 或 `limits.maxCost`；
  请求前检查，算不出钱的请求一律拒绝并说明原因（无单价 / 币种不符 / 缺缓存单价），不做汇率换算。
- **只读工具并发** —— `Read/Glob/Grep/Diagnostics/WebFetch/WebSearch/ListAgents/ToolSearch`
  在静态权限链判为 `self` 时按相邻批并行执行，结果仍按 tool_use 原序交回；写类与 `ask` 保持串行。
- **后台 Bash 与 `BashOutput`** —— 长命令后台运行，增量读取输出，可停止。
- **原生 Windows 支持** —— Bash 按平台解析 shell（`pwsh` → `powershell` → `cmd`）、Grep 在 rg 缺失时
  走 `findstr`、进程树用 `taskkill /T` 清理；CI 的 windows-smoke 真跑。
- **可选 OS 命令沙箱** —— `--sandbox off|workspace|strict` 或用户级 `config.yml`；macOS
  `sandbox-exec` / Linux `bubblewrap`，项目级配置不能关沙箱，平台不支持时 fail-closed 拒跑。
- **图片通道** —— `Read` 读图片、`ComputerUse` 截图以 image block 送到模型；非视觉模型收到文本省略说明。
- **非交互与 CI 编排** —— `-p/--print`、`--continue`、`--max-turns`、`--stream-json` 输入、`--cwd`。
- **LSP 诊断** —— `Diagnostics` 工具，文件写入后自动注入诊断。
- **`/rewind` 恢复文件** —— 回退消息的同时把工作区文件恢复到对应时刻。
- **VS Code 扩展共享编辑器上下文** —— 选区与诊断经 `.mipham/editor-context/` 预填到输入框（不自动回车）。

### Fixed

- **每个会话有自己的 provider 选择** —— daemon 的共享 registry 改为「模板 + fork」：此前建第二个
  会话、或任一会话里的 provider 回退，都会把另一会话下一次请求的模型静默换掉。
- **空闲驱逐释放引擎** —— 此前只丢 worker，引擎连同上下文、日志缓冲与 provider fork 留到进程结束；
  现在驱逐同时把捕获该引擎的唤醒处理器换成只闭包会话 id 的池路由处理器（显式关闭才摘除）。
- **会话费用帽按币种比较** —— 帽子与模型单价币种不一致时拒绝请求并说明原因，不按汇率硬比。
- **attach 模式的 `/audit export` 不再谎报「没有会话日志」** —— 改走 daemon 的 REST 出口；
  读不到 daemon 时说「读不到」。
- **worktree / fetch / Grep 的边界** —— 退出 worktree 的 git 调用限时；fetch 响应体设上限；
  Grep 的 `include` 回退路径不再被忽略。

### Security

- **项目级 MCP 服务器需信任** —— 克隆的仓库不能替用户启动服务器；同时关掉两条执行旁路。
- **审计修复 M1–M4**（中危）。
- **cross-spawn 覆盖到 7.1.1**（GHSA-w3gc-668g-rf8f）。

### Changed

- **文档数字可机器校验** —— `sync-counts --check-table` 对着当次 vitest 报告逐行校验 `CLAUDE.md`
  测试表的文件数与测试数，CI 每次运行。

## [0.85.60] — 2026-12-04

### Added

- **`mipham plugin validate <dir> [--strict]`** —— 装前检查插件清单与 MCP 声明：错误总让命令失败，
  警告只在 `--strict` 下失败。非空 `bin/` 目录给一条告警 —— 本加载器从不执行插件二进制，
  claude.ai 也会拒绝这类插件。

### Fixed

- **插件 JSON 的 UTF-8 BOM** —— `plugin.json`、`mcp-servers/*.json` 与插件根的 `.mcp.json`
  带 BOM 时 `JSON.parse` 会整份拒绝，插件看起来装好了、工具却一个都不出现。五处读取现在都先剥 BOM。
- **自动压缩放弃时说出来** —— 压缩跑完每一趟仍超预算（系统提示本身过大、或单条消息超过剩余空间）时，
  终端明确提示一次，而不是逐轮重发注定被上游拒绝的请求。
- **退出 worktree 不再被卡住的 git 挂死** —— 查询类 git 调用限时 10 秒、删除限时 60 秒；
  超时会杀掉子进程，并在无法证明工作树干净时拒绝销毁。
- **终端不再显示 ANSI 参数残片** —— 彩色命令输出此前把 `[31m` 当作正文显示；截断在半条 CSI 上时
  还会留下 `[38;2;105;120`。现在整条序列（含截断的尾巴）都被移除。

### Changed

- **Glob 对点名目录的图案只扫该目录** —— `src/**/*.ts` 从 `src/` 起走，不再遍历整个基目录；
  前缀不是目录或会改变语义时自动回退全扫。

## [0.85.59] — 2026-12-04

### Fixed

- **缓存启动提示重复版本号** —— 例 `using cached @scope/pkg@4.13.0 (4.13.0)`：spec 已带版本时不再追加括号里的版本；
  只有 spec 是裸包名时才补 `(version)`。

## [0.85.58] — 2026-12-04

### Added

- **npx 启动自动缓存** —— 包管理器启动的 MCP 服务器若已在 npx 缓存里，客户端直接用 `node <绝对 bin>` 启动，
  握手预算不再支付 registry 解析；缓存未命中时，连接失败后自动在后台预解析
  （`npm exec --yes --package=<spec> -- node -e …`），下次启动即走绝对路径。只在包里只有一个 bin（或 bin 名与包同名）
  且 bin 是 node 可执行的 JS 时替换；多 bin、shell / 原生二进制一律留给 npx，不猜。
- **缓存提示** —— 使用缓存启动或后台预热完成时各打印一行，点名包与「下次是否已可直接启动」。

### Changed

- 解析只覆盖 `npx` / `npm exec` 一族；`pnpm dlx` / `yarn dlx` / `bunx` 的缓存布局不同，保持原启动方式与超时提示。

## [0.85.57] — 2026-12-04

### Added

- **MCP 启动进度可见** —— 握手仍在预算内时打印一行「still starting」：包管理器启动的服务器会点名正在解析的包（如
  `@pan-sec/notebooklm-mcp@latest`）、已用时与预算。此前 45 秒的包解析和挂死在用户眼里没有区别，只有失败时才看得到。
- **超时错误给出可操作出路** —— 包管理器启动的超时消息点明「包解析可能先耗尽预算」，并给出两条路：固定绝对路径
  （`node <dist>`），或调高 `MIPHAM_MCP_CONNECT_TIMEOUT_MS`。

### Changed

- `MIPHAM_MCP_CONNECT_TIMEOUT_MS` 行为不变（本版只补可见性）；直连可执行文件的超时文案保持原样。

## [0.85.56] — 2026-12-03

### Added

- **交互式审批弹窗** —— `default` / `acceptEdits` 档不再把普通 `ask` 平拒，而是弹出
  三选一：允许一次、总是允许（选项上直接显示将要写入的**确切**用户级规则）、拒绝。
  `deny` 规则、`dangerous-rm` / 世界可写 `chmod` 两类结构性硬闸、`plan` / `auto` /
  `bypassPermissions`，以及 daemon / Bot / 子代理 / attach 等无界面入口保持原行为。
  Bash 只有简单单条命令才提供「总是允许」；组合命令不写会永远不命中的死规则。
- **auto 分类器读到用户原话** —— 分类器现在收到最近几条真实用户消息，因此
  「除非用户自己的消息明确要求」这条 SOFT BLOCK 规则终于可执行；HARD BLOCK 仍不被
  任何用户文本清除。子代理 / daemon 不传，prompt 明说处于非交互上下文。

### Changed

- 分类器的拒绝文案不再首推 `/permissions allow "<tool>"`（那会把整个工具的永久豁免
  打开），改为请用户在自己的消息里明确说出该动作。

## [0.85.55] — 2026-12-03

### Added

- **收尾评审闸门（默认开启）** —— 写文件的轮次结束时，一个只读的独立评审子代理复核本轮
  改动（文件、命令、用户需求），给出的 findings 会阻断收尾、作为上下文交回模型修复，
  最多若干轮；用户级 `settings.json` 的 `reviewGate` 可关闭或调整轮数。写入/命令采集覆盖
  子代理、fork 技能与 workflow 代理，跨轮迟到的回调按代次丢弃。
- **观察式项目验证基线（默认开启）** —— 识别项目类型（Cargo.toml / package.json /
  pyproject.toml / go.mod），检查本轮是否在最后一次源码写入之后真的跑过 fmt / check /
  typecheck / lint 一类的命令；没跑或跑在写入之前都会作为读数交给评审闸门，并要求模型按
  「已验证 / 未验证」报告。只观察，不代为执行；用户级 `verification` 可关闭。
- **auto 的自检可见** —— 权限段提示词说明评审闸门与验证基线默认开启、可关闭、`/status`
  报告实际状态；`/status` 新增 `Self-check` 行（引擎不提供读数时整行省略）。
- **CRSI 正确性契约** —— 任务电池新增两条 gate 任务（生成标识不与已有集合相交；同一事实
  的两种表示交叉一致），绑定 `safe-coding` 技能；评审提示词新增三条对应不变量。

### Fixed

- `cross-spawn` 与 `ws` 的传递依赖经 pnpm `overrides` 提升到已修复版本。

## [0.85.54] — 2026-12-03

### Added

- **`/model` 搜索框** —— 模型面板超过 25 行时可输入筛选，匹配模型 id 与显示名（大小写
  无关）；Esc 先清搜索词、再按一次关闭。粘贴或远端把「文字 + Enter」作为一整块送达时
  按字符逐个处理，尾部回车照样确认。
- **`/code-review` 读取 `REVIEW.md`** —— 改动文件祖先目录里的 `REVIEW.md`（仓库根 → 内层，
  内层更具体）随评审提示词一起交给模型；单份 8k、合计 32k 字符上限；无关目录不收。
- **`/mcp enable|disable <name|all>`** —— 关闭的服务器在用户级 `settings.json`
  （`disabledMcpServers`）里持久化，启动时不再拉起；`/mcp connect` 拒绝绕过、
  `/mcp reload` 跳过、状态页标 `⏸`。
- **workflow `stopAgent(id)`** —— 工作流脚本可按 `label` 停掉一个正在运行的子代理，其余
  继续；被停的调用以 `AbortError` 拒绝并记入 journal，返回值区分「停掉了」与「早跑完了」。
- **`/cd` 重建指令链** —— 切换目录后重新装载 `CLAUDE.md` 链并重刷系统提示（会话级上下文
  保留）；attach 到 daemon 的会话会说明指令链属于宿主，不在本地重放。

### Fixed

- skills / agents / instructions / rules 四处 frontmatter 解析器正确处理 CRLF 与 UTF-8 BOM。
- `.mcp.json` 与 `settings.json` 的 BOM 不再让整份文件被当作格式错误跳过。
- `/ide` 写 VS Code 设置时，JSONC 解析失败不再被当成 `{}` 覆盖用户文件（数据丢失）。
- `/insights` 遇到无名工具调用不再崩溃；`/hooks` 列出插件钩子；`/config` 显示
  auto-compact 阈值；`/status` 显示遥测目的地。
- `PreCompact` 钩子返回 block 时真正阻断压缩；钩子 matcher 只编译一次并缓存。
- Task 工具拒绝记录不存在的依赖 id；WebFetch 大小写无关地匹配 content-type。
- Anthropic 与 OpenAI 兼容 provider 遇到非对象工具参数不再污染对话历史。
- `paths:` 支持嵌套 brace；Grep `include` 支持 `./` 前缀与逗号列表。
- MCP stdio 无换行输出有缓冲上限，不再无限增长。
- `/resume last` 跳过空会话。
- 同名技能按确定性顺序解析；超长单行渲染截断到 20k 字符。
- daemon 在 macOS 目录权限被拒时提示「隐私与安全性」；VS Code Windows 启动键改为 `Alt+Y`
  （`Ctrl+Esc` 被系统占用）。
- prompt-audit 新增三类规则（宽泛问询、无条件委派、已回答问题重复）。

## [0.85.53] — 2026-11-28

### Added

- **`/insights` — 跨会话使用报告** —— 扫描 `~/.mipham/sessions/*.jsonl`（按 mtime 取最近
  200 个文件，单文件 20 MiB、总量 64 MiB 上限），汇总会话/事件/user 与 assistant 消息数、
  工具调用总数与 Top 10、失败数、压缩次数、provider/model 分布和时间范围。只输出计数与
  工具名，不输出消息正文、工具输入或工具输出。多块回合里的工具调用与失败同样计入；
  进程中断留在日志里的「结果未知」单列为 `unknown`，不算失败。没有日志时如实打印路径，
  不显示空表。
- **`/statusline [full|compact|off]` — 页脚状态区密度** —— `full` 为默认（graft 行、
  提示句、git 分支）；`compact` 隐藏 graft 行与提示长句，保留权限档位和 git 分支；
  `off` 再隐藏 git 分支。**权限档位与 Ctrl+C 警告在任何档位都会保留**（安全信息不随
  显示偏好消失）。选择写入用户偏好，下次启动沿用。
- **`/autocompact [<percent>|default]` — 自动压缩阈值** —— 在 50%–95% 之间设置硬压缩阈值
  （`85%` 或 `0.85`），越界拒绝并说明范围；`default` 清除覆盖，回到按上下文窗口自算。
  覆盖值在切换模型后仍然生效。attached（daemon）会话拒绝并说明该阈值由 daemon 拥有；
  本命令只改硬压缩，微压缩仍按自己的窗口公式更早触发。
- **`/reload-plugins` — 会话内重载插件** —— 先按 source 注销已登记的 hooks，再重新加载
  已启用插件，报告插件数与技能总数，重复执行不会累积重复 hooks。输出同时写明边界：
  已连接的 MCP server 不会断开重连；已禁用/已移除插件此前载入内存的 skills 与 agents
  需要重启会话才会卸载。safe-mode 或 `disableAllHooks` 下不可用，且失败时如实报错，
  不假装成功。
- **`/subtask <prompt>` — 带完整上下文派子代理** —— 让模型用 `Agent` 的 `fork` 子代理
  （`subagent_type: "fork"`）在前台执行任务并带回当前对话，省去手动复制上下文。
  无参数时打印用法。
- **`/security-review` — 安全专项审查** —— 读取当前未提交改动，把安全焦点指令（注入、
  鉴权绕过、密钥泄露、反序列化、路径穿越、依赖风险）转给现有 `security-review` 技能。
  它与只承诺 bugs 与 CLAUDE.md 违规的 `/code-review` 不是同一件事，因此**不是**其别名；
  没有可审查的改动时沿用既有的「没有改动」分支，不假装跑过。
- **Claude Code 兼容别名** —— `/bug` → `/bug-report`、`/plugin` → `/plugins`、
  `/list-agents` → `/agents`，目标 handler 与原命令相同。

### Changed

- **Slash 命令总数 141 → 150**（6 个真实能力命令 + 3 个别名）。

## [0.85.52] — 2026-11-28

### Changed

- **`deepseek-flash` 成为 DeepSeek 的正式模型 id 与默认模型** —— 官方价页已把正式名改为
  `deepseek-flash`；旧名 `deepseek-v4-flash` 仍可调用，但对应模型已下线，请求由
  V4.1-Flash-1017 服务并按 Flash 价计费。目录新增正式名条目（1M 上下文 / 384K 输出），
  旧名保留为 `deprecated`：老配置里的 `defaultModel` 照样解析得到 1M 窗口（不再落到
  「未知模型 ⇒ 128K 上下文」那条分支），但不再出现在 Ctrl+P 模型选择器里。
  `DEFAULT_CONFIG.defaultModel` 随之改为 `deepseek-flash`。

## [0.85.51] — 2026-11-28

### Added

- **页脚的会话计费读数** —— 底部状态行在 `ctx N%` 之后显示本会话四个计费桶的合计
  （`12.3k tok`）；远端 attach 没有本地账时省略这一段，不显示 `0 tok`。
- **`/usage` 列出缓存读/写** —— 在 API 用量行之后单独一行 `API cache: … read / … written
(…% hit)`；缓存桶不在 `inputTokens` 里，不列出来等于告诉用户这次会话没走缓存。
- **`/cost` 显示会话计费四桶与估算费用** —— 新增 `providers/pricing.ts`：读用户自己的
  `~/.mipham/pricing.json`（provider → model → 每 1M token 单价，可选缓存读/写单价、
  `asOf`、`source`），按未缓存输入 / 输出 / 缓存读 / 缓存写四个桶分别计价求和。
  **仓库不内置任何单价** —— 价格随套餐与网关漂移，写死就会静默说谎；未配置时显示
  「no prices configured」与配置路径，用了缓存却没配缓存单价时显式报缺项（不拿输入价顶替），
  价格文件损坏与「未配置」分开报告。`/cost` 原有上下文估算段保持不变。

### Fixed

- **计费 token 的四桶不再蒸发** —— provider 层此前只取 `input_tokens` / `prompt_tokens`，
  缓存读（Anthropic `cache_read_input_tokens`、OpenAI 兼容 `prompt_tokens_details.cached_tokens`）
  与缓存写（`cache_creation_input_tokens`）在进入会话账之前就丢了 —— 用缓存的会话看起来像「缓存不要钱」。
  `StreamChunk.usage` 新增 `cacheReadTokens` / `cacheWriteTokens`（未报则缺席，不是 0），
  `UsageTracker` 新增会话级缓存桶与 `recordCacheUsage()`；`inputTokens` 归一为**未缓存**输入
  （OpenAI 兼容的 `prompt_tokens` 含缓存命中，现在先减去再上报）。daemon 的 `tokenIn` 把 prompt 侧
  三桶相加后落库（表只有两列），`usage` 帧把缓存桶透传给远端。子代理累计、RSI Tax 与重试作废范围
  也一并计入了缓存桶。

## [0.85.50] — 2026-11-26

### Added

- **CRSI 信号收件箱** —— 学习不再依赖「失败发生后、进程退出前有人想起敲 `/crsi propose`」。
  每轮复盘把可自动修复的失败信号同步落盘到 `~/.mipham/crsi/signal-inbox.jsonl`（0600，
  按 `category|title` 跨调用幂等去重）；CLI 启动时从「收件箱 − 已并入」派生待办教训
  （单次上限 10 条）并在终端提示。`/crsi propose --pending` 把它们送进同一道沙箱与批准闸门 ——
  自动化的只是产出，不是合并；合并后派生视图自动收缩，非 mipham-code 仓库里零产出。
- **`/crsi inventory` 每个数字带出处** —— 新增「真值评估（台账）」一节：eval / improvements /
  probation 的最新读数加记录自身的时间戳。每个数据行标注 `now`（本次调用实时读取）或
  `ledger:<文件>@<时间>`（该台账最后一条记录）；空台账显示「无记录」而不是 0。

### Fixed

- **Bash 安全拦截说明命中哪条规则** —— 静态黑名单拒绝时，消息从固定串改为
  `Command rejected by security policy (pattern: …)`，与 dangerous-git 分支对齐；不可归因的拒绝
  曾让一次自评把静态黑名单误认成 SIS 免疫。另新增本地拦截计数
  `mipham_code_policy_block_interceptions_total{reason}` —— 只做本地归因，不上传遥测。
- **SIS 修复结果接上反馈环** —— 工具门应用修复时返回签名，主引擎与子代理两条工具漏斗在工具
  执行后记录成功/失败。平均成功率的分母改为尝试次数，至少 3 次尝试才降级；`warn`/`block`
  策略不评分，也不会因零成功率被退役（此前会把命中最多的一条提醒误删）。`/sis`、
  `/crsi inventory`、`/bug-report` 在没有可评分读数时显示 `—`。

## [0.85.49] — 2026-11-26

### Fixed

- **指令文件按文件类型读取** —— 命名管道 / socket / 设备节点不再让启动或压缩后的重读永久挂住
  （`existsSync` 对 FIFO 为真，而同步读取会等到有写者为止）。
- **钩子输出有上限** —— 每个流（stdout / stderr）最多缓冲 1 MiB，超出部分截断并留下可见标记；
  此前一个不停打印的钩子会把内存涨到超时为止。
- **钩子上下文与压缩上下文同一条截断** —— `PreToolUse` / `PostToolUse` 的 `additionalContext`
  与 Stop 钩子回灌的 block 文本同样按 10,000 字符截断（此前只有压缩上下文接了这条上限）。
- **中断不再被当成可重试失败** —— 用户按 Esc 撤销时，provider 原样抛出 `AbortError`，不再包成
  `Stream stalled:` 错误块而多花一次重试。
- **插件安装失败会回滚** —— 本地安装中途失败时删除半拷贝目录，重试不再永久报 `already installed`。
- **413 进入压缩重试** —— 代理或网关返回 `413` / `payload too large` / `request entity too large`
  时，走已有的「压缩后重问」，而不是直接结束回合。
- **压缩响应损坏的白话提示** —— 代理切断或改写压缩响应时先说清楚发生了什么，原始错误保留在括号里。
- **`computer-use` 是保留技能名** —— 同名 skill 不再静默加载，避免模型看到两个不同的 `computer-use`。
- **压缩摘要不再冒充用户输入** —— 恢复后的会话里，摘要以自己的「Summary」标签渲染。
- **历史草稿不再丢失** —— 召回历史条目后编辑输入，↓ 能拿回召回前的草稿；浏览历史时按 Esc
  也不再用旧提示覆盖草稿。
- **模型选择器光标** —— 打开模型面板时光标停在会话当前使用的模型上。

## [0.85.48] — 2026-11-25

### Added

- **自我改进台账接回优化器** —— 此前 `/crsi` 的改进台账只在 `/crsi stats` 里给人看，提议与审批
  环节从不读它，同一方向的尝试反复撞墙也不自知。现在 `/crsi propose --prose` 与 `/crsi modify`
  的审阅面板都会带上「这个问题上此前试过什么、结果如何」：按复发问题分组、有界（8 组 × 3 次）、
  省略时显式计数；同一方向连续两轮没改善会直接给一行提醒。
- **证据按设置加权** —— 台账记录每次测量用的真实模型 id；读侧按「同 skill / 同模型」优先排序，
  并写明哪些证据因设置不同被降权。缺席（旧记录没有模型）不等于不匹配。
- **逐题预测与实测** —— 提示词列出可测题号，提案写下「预计修好哪几题」；测量后记录实际修好的题
  （基线全败、改动后至少过一次）与被漏掉的预测。
- **逐题修复带区间** —— 记录每道题前后两臂的通过次数，用 Wilson 95% 区间判定「是否真的分开」。
  `/crsi stats` 新增一节：修好几题次、其中几题次区间分离、哪些记录没有逐题计数（缺席 ≠ 零修复）。
- **默认测量次数 3 → 5** —— 区间要到这个量级才分得开；代价是每次测量多 67% 的模型调用。
- **组级排序** —— 同设置的证据整体排在前面，旧设置的组不会因为时间新而挤占位置。

### Changed

- **`safe-coding` skill 加固并合并** —— 经 `/crsi modify` 真实闭环验证后落地：锚定正则整串匹配、
  先 trim 再校验、`Number.isFinite` 端值检查、区间倒置必须抛 `RangeError`、按签名返回、
  导出形状逐字一致。

### Fixed

- **`/crsi modify` 在干净副本里必然失败** —— 沙箱工作树是仓库的干净检出，不含依赖，`pnpm test`
  会以 `vitest: command not found` 秒退；失败原因又被吞成空串，只显示「❌ 修改未通过」。
  现在沙箱先离线安装依赖再跑套件，失败原因随回执给出。
- **改 skill 的自修改必被拒绝** —— 内置 skill 有逐字快照测试，只改 skill 正文的提案会让它恒红，
  而只有 skill 改动能量化任务表现 —— 测量路径因此死在闸前。现在触及 skill 时先在沙箱里重生成快照，
  由审阅 diff 一并确认。

## [0.85.47] — 2026-11-24

### Added

- **启动窗口显示版本号** —— 欢迎横幅的标题现在带上当前版本（`Mipham Code v0.85.47`），
  与 `Claude Code v2.1.331` 的写法对齐。
- **启动时同时给出待升级版本** —— 后台查到新版时，横幅里直接显示 `✔ Update available · vX`；
  已经装好等待重启则显示 `Update installed · Restart to apply`。横幅可见期间页脚不再重复同一条提示。

## [0.85.46] — 2026-11-24

### Fixed

- **权限规则漏掉几种包装器与写法** —— `watch` / `setsid` / `ionice` 后面跟的命令此前不被识别，
  `watch rm -rf x` 能越过点名 `rm` 的 deny 规则；`find … -delete` 也被 `Bash(find:*)` 放行。
  两者现在按「它真正会执行的命令」判定。heredoc 的正文此前被拆成独立命令段，`Bash(cat:*)` 对
  `cat <<EOF …` 这种最常见的写法反而失配 —— 正文现在归声明它的那一段；但 heredoc 喂给 shell
  解释器（`bash <<EOF`）时仍按行拆开，其中的命令照旧可见。
- **plan 档可被 allow 规则放宽** —— 显式 `Edit(...)` 允许规则会让 plan 模式下的写操作不经闸门。
  现在 file 类写入在 plan 档一律不放宽；只读工具不受影响。
- **通配规则会卡死权限判定** —— 规则里的多个 `*` 编译成一个回溯正则，`Bash(git:*a*a*a*a*b)`
  这类规则能让 CPU 满载数分钟。改为线性双指针匹配；顺带修正 `Bash(ls:*)` 不匹配裸 `ls` 的问题。
- **参数类型写法差一点就整轮重来** —— 模型把布尔写成 `"true"`、把整数写成 `" 5 "` / `"+5"`
  时一律判无效。现在只转换没有第二种解释的拼写，其余仍按原样拒绝。
- **大文件先整读再拒绝** —— Edit 把整个文件读进内存之后才做大小检查。现在先取 `fstat` 的大小，
  超限直接拒。
- **「没找到」被报成失败** —— `grep` / `egrep` / `git grep` / `git diff` 无命中时退出码 1，
  以前一律渲染成失败。现在这类退出码 1 视为正常结果并说明原因；stderr 有内容时仍是失败。
- **`Glob` / `Grep` 把 `.jj` / `.sl` 元数据当源码** —— 与 `.git` 一样排除。
- **MCP 服务器只列第一页** —— `tools/list`、`resources/list` 的 `nextCursor` 此前被忽略，
  第一页之后的工具悄悄不存在。现在跟随分页（100 页上限，重复游标即停）。
- **OAuth 刷新把错误响应当成令牌** —— 刷新只验 HTTP 状态；200 但正文没有令牌时会把坏数据写进
  令牌库。现在要求非空 `access_token`，否则删令牌重走授权。
- **`OTEL_*` 漏给 MCP 子进程** —— 与其它凭据一起剥离；Bash 工具与钩子仍保留（那是用户显式
  设置的环境）。
- **技能文件的非字符串 description 会让技能消失** —— YAML 列表/数字在后续处理时抛错并被静默
  吞掉。现在数字/布尔转成字符串，其余告警并把描述留空，技能照常加载。
- **含 `": "` 的 description 让技能解析失败** —— 严格 YAML 拒绝 `description: Fix: a bug`。
  现在退回宽松解析，保住顶层标量。
- **子代理没有嵌套上限** —— 前台子代理可以无限自我派生。现在 5 层为上限。
- **`disallowedTools` 认不出 MCP 通配** —— `mcp__server` / `mcp__server__*` / `mcp__*` 此前不
  生效。现在放行与拒绝两侧都会展开。
- **后台任务台账不清理** —— 完成的任务及其回调一直留到进程结束。现在每次 spawn 时按 TTL 清理。
- **`/resume` 列出当前会话** —— 当前对话会出现在自己的恢复列表里。现在过滤掉（两侧命名口径一致）。
- **`/cd` 后页脚分支不更新** —— 切目录后仍显示旧分支。现在刷新。
- **一个畸形钩子组拖垮全部接线** —— `hooks` 写成对象而非数组时抛 `TypeError`，后续钩子全部
  不注册。现在跳过该组并告警。
- **PreToolUse 的警告在工具失败时丢失** —— 钩子给出的上下文恰好在最需要时被丢掉。现在失败时
  也送达。
- **不可逆操作分类补漏** —— `git stash drop`、`git commit --amend`、`terraform` / `pulumi` /
  `cdk destroy` 纳入。
- **ToolSearch 搜不到自己刚看到的全名** —— 粘贴 `mcp__server__tool` 零命中。现在拆成服务器过滤
  - 裸名，并按精确度排序。

## [0.85.45] — 2026-11-24

### Added

- **`/ship`** —— 一条命令走完「提交 → 推送 → 开 PR → 审查 → 修 CI / 冲突」：在特性分支上写
  Conventional Commits 提交、推送、用 `gh pr create` 开 PR、按 code-review 结果修安全且范围内的
  缺陷，并在每次推送后给出 `git revert <sha>` 撤销方式。**永不 merge、approve、force-push**；
  `gh` 不可用时推送后即停并说明。在默认分支上会先建特性分支，绝不直接提交到主干。

### Fixed

- **`/doctor` 分不清「可达」与「配置正确」** —— Anthropic 的健康检查只验 key 形状、从不触网，
  `🟢 reachable` 实际只说明「配置了」。新增 API 连通性段：报告 `HTTP <状态>` 与端点，或列出
  网络错误；未测试时说明原因（无 key、无 registry、provider 未注册）。
- **工具参数与结果被截断却不留痕** —— 120 / 300 字符的显示截断没有省略号，读者分不清
  「工具就说了这些」和「后面还有」。显示层现在补 `…`；落盘与会话日志仍保存原文。
- **无名工具调用被静默丢弃** —— 自定义端点返回缺 `name` 的 tool call 时，回合变成一句短回答、
  什么也不说。现在该调用以合成名进入工具执行，模型收到错误结果后可自行重发，会话继续。
- **MCP 服务器把 id 写成字符串数字时请求空等** —— 回应 `{"id":"7"}` 匹配不上请求 7，只能等满
  60 秒请求超时。现在按数字结算；非数字字符串 id 仍不结算。

## [0.85.44] — 2026-11-22

### Fixed

- **`/rename` 与 `/resume <name>` 是两套命名空间** —— 改名后 `/resume <新名>` 找不到会话，
  而旧名仍能读到：两个名字指向同一段对话，却只有一个是活的。现在会话日志文件随改名搬迁，
  索引条目与摘要随行，后续事件继续写进新文件；目标名已有别的会话时如实报告「记录仍留在旧名」。
- **`Glob` 不读 `.gitignore`** —— `**/*` 会把 `node_modules`、构建产物当成源码返回。
  现在在 git 仓库内用仓库自身的规则过滤（嵌套 `.gitignore`、否定规则都生效），并且过滤发生在
  取满 500 条之前，截断提示描述的才是真实结果集；非仓库 / 无 git 时保持原行为。
- **输出上限截断后不会续写** —— `max_tokens` 截断与断流共用一句「查代理/VPN」，后者尤其会
  把用户引向错误的排查方向。现在 provider 区分 `max_tokens` 与 `connection`：仅前者自动续写
  **一次**（续写请求不带工具，正文并入同一条 assistant 消息）；后者仍只报连接问题。
- **PreToolUse `ask` 丢弃钩子提出的 `updatedInput`** —— 改写建议既没执行也没有留下痕迹。
  现在仍按硬拒处理（本环境没有交互批准），但拒绝文案会说明「钩子提出了改写、已丢弃」。
- **权限 allow 规则被前缀与等价写法挡住** —— `NODE_ENV=x npm run build` 不命中 `Bash(npm:*)`，
  `sudo`、反斜杠续行、`git -C /path log` 同样失配。现在按**命令段**分组匹配：同一段的多种
  归一化取 OR、段间仍要求全部命中；`embedsForeignCommand` 改判原始段，借归一化绕过闸门的
  写法（`git --exec-path=…`、`find -exec`、`awk system()`）仍有专门回归用例。
- **裸 deny 规则点名的工具仍出现在模型工具表里** —— 现在从工具定义中移除；输入段规则
  （`Bash(rm:*)`）不隐藏工具本身。
- **MCP 工具结果只含 `structuredContent` 时读成 `(empty result)`** —— 现在回退读取该字段。
- **项目级 `.mipham/skills/` 从不被扫描** —— 启动、`/reload-skills` 与 daemon 三处已接线，
  并支持一层领域子目录。
- **agent frontmatter 的 `skills:` 只解析不施加** —— 声明了技能的子代理现在真的拿到技能正文；
  找不到的技能会点名告警，而不是静默跳过。
- **内建 `explore` 代理描述称只读、授权却含写工具** —— 现在限定为 `Read,Grep,Glob`。
- **斜杠命令按声明顺序排序** —— 精确名不再保证排第一（`/memory` 回车曾执行 `/dream`）。
  现在按 精确名 > 前缀 > 子串 > 描述 排序。
- **`/settings` 不存在** —— 作为 `/config` 的别名加入（命令总数 140）。
- **`/plan` 只转发一句提示** —— 现在直接进入 plan 模式（受组织档位限制约束，并回读实际档位）。
- **模型选择器不响应右箭头** —— 已接线（左箭头返回上一层）。
- **输入草稿在 InputBar 卸载时丢失** —— 模型选择器、API key 输入、Ctrl+G 返回后草稿仍在。
- **后台任务完成提示是死代码** —— 完成通知此前没有任何渲染路径，现在会显示。
- **`--model haiku` 等档位别名不解析** —— bootstrap 现在把档位别名解析为真实模型 id。
- **`Grep` 继承用户的 `RIPGREP_CONFIG_PATH`** —— 用户配置可改变/破坏搜索语义，现在子进程
  环境中剥掉该变量。
- **VS Code 扩展状态栏不显示 provider/model** —— 现在显示 `provider/model` 并在 tooltip 中给出。

## [0.85.43] — 2026-11-22

### Fixed

- **`Bash` 把 `eval` / `source` 按子串拒绝** —— `git commit -m "source config cleanup"`、
  `rg 'eval|source'` 这类良性命令此前直接被拒。现在只在**命令位置**判定（引号内、参数里的
  字样不再误杀），并递归检查 `$(…)`、反引号与 `<(…)` 里的命令替换。
- **`Bash` 成功时丢掉 stderr** —— 工具描述一直宣称返回 stdout 与 stderr，实际只在失败时回传
  后者。`printf err >&2` 这类输出现在随成功结果一并返回（同样做凭据遮蔽，超长截断）。
- **`ToolSearch` 展示的名字不可调用** —— 大写服务器名 / 工具名此前按原样拼接，展示出来的
  名字和注册名对不上。现在复用与注册一致的规范化拼接。
- **钩子的 `systemMessage` 无处显示** —— 根级字段此前从不解析。现在 UserPromptSubmit / Stop
  以警告显示，SessionStart / SessionEnd 写 stderr。
- **钩子子进程拿不到 `$CLAUDE_PROJECT_DIR`** —— 从其他工具迁来的钩子展开为空。现在注入会话
  目录（副本环境变量，不污染本进程）。
- **`disableAllHooks` 被静默忽略** —— 用户以为关了，钩子照跑。现在 CLI 与 daemon 都遵守它，
  `/hooks` 会标注「不会运行」并从启用计数中排除。
- **`Stop` 钩子在两处终止路径上不触发** —— 工具轮预算耗尽、以及最后一轮强制摘要之后，
  钩子此前收不到「回合已结束」。现在两处都会触发；阻断式钩子会被告知预算已用尽。
- **`MCP` 子进程在退出后残留** —— 不读 stdin EOF 的 stdio 服务器会活过 CLI。退出路径现在
  同步结束整个进程子树。
- **`/model <name>` 静默忽略参数** —— 现在按 id 跨 provider 解析并切换；未知模型指向 `/models`，
  歧义提示用 `/switch`，缺 API key 时如实说明。
- **斜杠命令之后历史导航变死路** —— 上调 `/help` 后 ↑/↓ 不再工作。历史键现在只让位给
  真正打开的选择器。
- **`/add-dir` 的说明与行为相反** —— 原文称「Reads — not limited by directory」，而文件工具
  仍以会话目录为界。文案已改为如实说明。

### Security

- **`settings.json` 权限数组类型错误曾静默丢弃规则** —— `"deny": "Read(**/.env)"`（写成字符串
  而非数组）此前被直接丢掉，等于 **fail-open**。现在会点名文件与字段并提示期望的类型；
  数组内混入非字符串条目也会点名。

## [0.85.42] — 2026-11-22

### Added

- **`Agent` 的 `fork` 子代理类型** —— `subagent_type: "fork"` 把父会话的消息快照交给子代理，
  子代理从完整上下文继续，而不是只拿到一句任务描述。会话还没有任何消息时明确拒绝，
  不会静默退化成普通子代理。

### Fixed

- **`Read` 把结尾换行多算成一行** —— 文件以换行结尾时（绝大多数文本文件都是），行数此前
  比实际多 1；空文件报 1 行。直接读取与掩码后的读取两条路径一起修正，文件内部的空行
  仍然照常保留。
- **`Grep` 把被拒的搜索图案误诊成权限问题** —— `rg` 以退出码 2 结束且没有输出时，
  「图案里含裸换行被拒」和「没有读取权限」在旧代码里长得一样，于是前者一律提示
  likely permission denied。现在优先引用 `rg` 自己给出的原因，只有它什么都没说时才退回原提示。
- **压缩后仍然超窗时会白花重试与回退** —— 当上下文压缩完成、请求仍被判为过大时，
  继续重试与切换模型都不可能成功。现在直接说明「重发无用，请开新会话或移除大附件」，
  不再消耗这轮的重试额度。
- **MCP OAuth 回调地址在严格服务器上被拒** —— 回调监听与 `redirect_uri` 统一改用
  `127.0.0.1`。`localhost` 可能先解析到 `::1`，而严格实现会逐字比对注册值。
- **预览截断会把 emoji 切成半个字符** —— 工具参数与代理页脚的截断改用按码点安全的切片，
  不再落在代理对中间输出乱码。

### Security

- **GitLab 令牌的遮蔽补齐** —— 新增 `glptt` / `glagent` / `glimt` / `glsoat` / `glcbt` /
  `glft` / `glffct` 七个家族，并对 routable 令牌整段遮蔽（`glpat-` 后带点的秘密不再漏出尾部）。
- **跨会话消息目录收权限** —— inbox 目录 `0700`、消息文件 `0600`，同机其他用户不可读。
- **打包内置技能时不再嵌入运行期凭证** —— 使用过浏览器代理后，`.cdp-token` 会出现在技能目录里；
  技能打包与新鲜度检查现在都跳过它，避免把活动凭证写进受版本控制的源文件。

## [0.85.41] — 2026-11-20

### Added

- **捕获率 `/crsi bench --capture --skill <name>`** —— 回答「这份 skill 文本吃到了满分上界的百分之几」：
  `off`（不注入）与 `on`（注入）两臂跑同一批题，率 = `Σ(on − off) / Σ(100 − off)`。
  `off` 已满分的题没有 headroom、不进口径（分母不许注水）；任一侧缺合格样本的题整题剔除；
  区间由题级重采样给出。一道可计题都没有时报「没有率」而**不是** 0 或 100 —— 三者不同形。
- **sealed 留出集** —— 任务电池扩到 15 题并分两池（gate 12 / sealed 3）。`--capture` 把 sealed
  与 gate 并排给出，`/crsi bench --sealed` 可单独读。sealed **永不进入任何裁定**：它的用途只有
  一个 —— 看 gate 上的捕获率是不是过拟合。
- **合并后的试用期** —— 有任务表现测量的 skill 合并落地后开一个 3 次重测的观察窗
  （同 skill、同 gate 池、k≥3 才计）。窗口满时按噪声自适应地板出 `improved` / `regressed` /
  `inconclusive`，`/crsi stats` 显示裁定与建议回退命令。**回退命令只打印，不执行** ——
  破坏性 git 操作由人敲。没有随机仪器的合并（例如改 `core/*.ts`）会在 stats 里明说
  「没有可用仪器」，而不是静默消失。

### Fixed

- **量具故障曾被读成满分** —— 当一次运行既没有文本也没有 usage 时（上游故障 / 截断），
  它此前按 0 分计入分母；整批全是这种运行时，`/crsi bench` 会显示 **100/100**。
  现在这类运行不计分，全部不可测时显式显示「未测得」，任务表现奖励源也拒绝用它做判定
  —— 一次上游抽风不会再伪造出「提升」。
- **作废的捕获轮次不再推进试用期** —— 参考解没全过自己的冻结测试、正对照不为 0、
  或任一轮不可测时，那一轮读数是真的、但描述的不是被测 skill；此前它照样记进观察窗。
  现在三项前提齐备且确实有率才推进，否则明说「本轮未推进」。
- **`crsi-lessons.md` 的改动要重启才生效** —— 教训投影改为每次读盘，手工删掉一条教训后
  下一次请求就不再注入它。

### Changed

- 任务表现电池 5 题 → **15 题**，每题都带手写参考解；参考解本身跑一遍自己的冻结测试，
  没过就整轮作废（上界不可信时不给读数）。

## [0.85.40] — 2026-11-20

### Added

- **输入诊断开关 `MIPHAM_DEBUG_INPUT=1`** —— 开启后把「按键到达应用」与「渲染提交」的次数按秒
  汇总，写进 `~/.mipham/input-debug.log`。窗口看起来「冻结」时，这份日志能分开两种成因：
  **按键根本没送达**（日志里一个 key 都没有）与**送达了但没渲染**（keys 在涨、renders 不动），
  两者的补救方向相反。只记计数与按键类别，不记文本内容；日志超过 2 MB 时启动即截断；
  不设这个变量时每条路径只是一次布尔判断，不产生任何 I/O。

### Fixed

- **Chrome 未授权远程调试时报成「连接失败」** —— web-access 的 CDP 代理现在区分「端口能连上、
  但 `/json/version` 返回 404」这一种：报出 Chrome 尚未放行远程调试，并给出处置办法；
  `/health` 与 `check-deps` 都会带上这个判断和最近一次真实错误，`check-deps` 也不会再拉起
  第二个代理实例。真正的连不上仍然显示底层错误原文。
- **Web 搜索工具在说明里声称有并不存在的通道** —— 去掉 Tavily / SerpAPI 的宣传：没有 API
  密钥时的建议改为走 web-access（通过已登录的 Chrome 发请求），并明确不要抓搜索引擎结果页
  （会得到 403/429 或验证码）。

## [0.85.39] — 2026-11-19

### Added

- **CRSI 多提案整合（ELITE）** —— `/crsi modify --integrate [--drop-conflicts] <desc> <target> <p1> <p2>…`
  以目标文件为共同父本做 3-way merge：能干净合并的提案收进同一个后代，字节相同的只留一份，
  改同一段的单列为冲突。冲突默认拒绝，`--drop-conflicts` 才允许只整合兼容子集。
  整合结果仍走完整沙箱闸、方向性非回归门与任务表现测量。
- **改进台账的问题记忆（SIM）** —— 每条改进记录新增 `problemKey` / `rationale`，按复发问题
  分组；`/crsi stats` 输出分组视图。
- **验证成本可见（RSI Tax）** —— 测量链累计 provider 报告的 token，逐采样记录前/后用量；
  `/crsi modify` 回执与 `/crsi stats` 显示验证成本合计，并给出不消耗 token 的确定性 eval 基线。

### Changed

- **`/crsi modify` 的第二道闸改为方向性 regret** —— 评估被拆成「本次新破坏 / 仍未解决 /
  新修复」，抖动契约不计入任何一侧；收益必须超过回归（修好一条、弄坏一条即拒绝）。
  anchor 契约回退仍直接拒绝；契约集合发生新增或移除时退回分数闸。
- **`/code-review` 收窄为缺陷与 CLAUDE.md 违规** —— 每条 finding 标注 `important` /
  `pre_existing` / `nit`，末尾给一句修复建议；没有发现时固定输出「Code review found no issues.」。
  复用、简化、效率类整理交给 `/simplify`。

### Fixed

- **重试的回复 token 计两遍** —— 流式失败后重试的回合，失败那次与重试那次都被记入用量；
  现在 `restart` 会一并清零该回合的用量计数。
- **MCP 工具声明根级 `allOf` 时参数全部不可见** —— 现在合并所有分支，`required` 取并集
  （合取语义；`anyOf` 仍取交集）。

## [0.85.38] — 2026-11-19

### Changed

- **研究代理先查自家先行工作，再引用数值结论** —— 内置 `research` 技能的后台代理在外部检索前
  先扫描本地仓库与兄弟项目目录；**看到一个路径不算读过**，没读过时要显式写「无」。任何数值、
  「无条件」「首次」「纪录」断言必须回原文核对定理的假设条款（摘要只够做元数据），并把数值与
  其前提成对写出；同一个数字有多种来历时必须指明是哪一种。

## [0.85.37] — 2026-11-19

### Added

- **`ReportFindings` 支持 `severity`** —— finding 可标注 `important`（本次改动引入或加重）、
  `pre_existing`（改动前就有）或 `nit`（次要），报告中逐条显示；未知取值会被拒绝。

### Security

- **`auto` 模式的 allow 规则不再绕开它唯一的安全检查** —— `Bash(*)`、`$VAR`/路径拼法，以及
  `npx`、`pnpm dlx`、`uvx` 这类包运行器的 allow 规则，在 `auto` 下不再直接放行；命令照旧交给
  分类器判断。其他档位与点名具体程序的规则不受影响。
- **worktree 内的子代理不得改写共享 refs** —— `git update-ref`、`symbolic-ref`、
  `branch -f|-m|-d`、`checkout -B`、`switch -C`、`worktree remove|prune`、`tag -f|-d`
  会移动主检出所在分支，现在在隔离 worktree 中的子代理里被拒绝。

### Fixed

- **命令执行出错不再结束会话** —— `/permissions` 写设置失败等异常此前会以未处理拒绝退出
  CLI；现在作为该命令的错误信息显示，会话继续。
- **深嵌套的 `settings.json` 读得进、写不回** —— 超过 64 层的值在读取时被丢弃并告警，避免
  一次写回抛出栈溢出；JSON 解析失败在 Node 下附带行号与列号。
- **WebFetch 的 URL 长度上限** —— 超过 2,000 字符的 URL 在解析、DNS 与权限确认之前拒绝。
- **MCP 工具的参数不再只剩第一个分支** —— 根级 `anyOf`/`oneOf` 合并所有分支的参数
  （同名取首个声明），`required` 取各分支的交集。
- **会话中新写的技能立即可见** —— Skill 未命中时先重扫技能目录，不再需要重启或 `/reload-skills`。
- **hook 退出码 127 不再被当成普通失败** —— 视为钩子未运行（`PreToolUse` 默认拒绝），
  并说明它的检查可能没有执行。

## [0.85.36] — 2026-11-17

### Fixed

- **`/review` `/code-review` `/simplify` `/verify` `/diff` 看不见已暂存的改动** —— 五个
  命令都以 `git diff --stat`（工作区 vs 索引）取变更，`git add` 之后一律回答「无改动」。
  现在以 `HEAD` 为基（索引 + 工作区），并列出未跟踪文件。
- **`/focus` 只能开不能关** —— 命令的注册表 handler 恒设 `true`，而 app 层另有一份
  拦截分支，真正生效的是后者；现改为按实时状态取反，两处实现收敛为一条。
- **`/crsi health` 的分数不来自任何读数** —— 综合分此前是「规则引擎存在即 50 分」，
  一个什么都没学到的空引擎也能拿 A。现在按证据计分（每半 25 分有数据 + 25 分质量
  信号），并打印「计分依据」可逐项复核。
- **`/pr-comments` 从未读过 PR 评论** —— 名为 PR 评论，实际只打印本地分支摘要。现在读
  `gh pr view --json reviews,comments`（只读）；取不到时说明原因（gh 未安装 / 无 PR /
  其他），不再拿分支摘要冒充。
- **`/security` 把「有 package.json」当作安全通过** —— 该步骤已删除，不再输出与检查
  无关的「✔」。
- **`/ide` 覆写用户的编辑器配置** —— 此前直接覆盖 `.vscode/settings.json` 与
  `keybindings.json`；现在合并写入，JSONC 解析失败则不动原文件。
- **`/summary` `/recap` 标着「recent」却列最早的 5 条** —— 改取末尾；同时修掉
  `stripIndent` 按首行缩进切字的问题（拼接进来的行会被切掉开头字符）。
- **`/artifact server` 的端口是写死的 9876** —— 改读 manifest 里记录的真实端口。
- **`/version` 把运行时印成「Bun (Node.js)」** —— 按实际运行时输出。

### Changed

- **列表与计数改为按注册表渲染** —— `/commands` 补上 `Code Quality` 桶（此前 7 条被
  静默丢弃）、`/tools` 按注册表分桶（artifact / scheduling 不再缺席）、`/crsi stats`
  与 `/crsi health` 计入 managed 规则、`/config` 同时报告配置值与生效档位。
- **`/release-notes` 印当前版本** —— 不再输出写死的 v0.1.2 历史。
- **`/setup` 撤掉已经过期的「coming soon」** —— marketplace 与 IDE 集成均已发布；
  工具数量改为动态读取。
- **`/effort` 的说明改为它真正改变的东西** —— stream stall budget，而不是「推理深度」。
- **`/branch` 不再承诺「未来版本」** —— 直说只保存可回退的命名检查点，不创建独立的
  并发会话。
- **`/crsi meta` 撤掉没有实现的 `--apply` 建议**。
- **`/commit` `/pr` `/issue` 现在真的起草内容** —— 分别把 staged diff、commits + diff、
  用户描述交给模型生成提交信息 / PR 标题正文 / issue，并明确不执行 git 或 gh。
- **`/push` 明确只报告** —— 推送是外发动作且不经权限层，命令不执行也不转发，文案写明
  never pushes。

### Added

- **`/ultracode` 的模式现在会持续** —— 此前只影响开启它的那一轮 prompt；现在作为引擎级
  标志逐请求注入（attach 会话下明确拒绝）。
- **`/ollama-refresh` 读取模型真实上下文长度** —— 查 `/api/show` 的 `context_length`，
  不再把每个模型写死 128k；查不到时明说「assumed 128k」。
- **`/workflow watch` 读真实状态** —— 能回答「本进程是否有运行中的工作流、活动 run id
  是哪个」，不再输出同一句话。

## [0.85.35] — 2026-11-16

### Added

- **daemon / headless 会话现在有系统提示** —— 在此之前，经飞书 / Telegram / 企业微信 / 钉钉、
  `mipham attach` 远端以及基准 harness 驱动的会话，拿不到 MIPHAM.md 的身份段、CLAUDE.md 的
  项目规则、记忆与 skills 提醒中的任何一条。现在与交互式 CLI 同源装配（只少首跑引导 /
  密钥到期提醒 / 上一会话摘要三样会话脚手架），权限段读时派生，切档即生效。
- **daemon 会话现在写审计日志** —— 落在 `~/.mipham/daemon-sessions/`，与 CLI 的
  `~/.mipham/sessions/` 分开：daemon 的历史真源是 SQLite，日志只记本进程窗口内的增量，
  不会被 `--resume` 当成一个「能恢复、恢复出来缺半截」的会话列出来。

### Fixed

- **`/hooks` 不再把没有派发点的事件说成「会跑」** —— `ConfigChange` / `PreInference` 两个
  事件在 `settings.json` 里能写、也会被 `/hooks` 列出来，但代码里没有派发点。现在装载层
  不注册并在 stderr 点名；`/hooks` 仍列出条目，但明确标注「本版本没有派发点，不会运行」，
  且不再计入 `found N`。
- **daemon 提示块的连接符** —— 指令段与 skills / 记忆提醒之间补上空行，`<system-reminder>`
  不再粘在上一句末尾；压缩后的重建走同一个连接方式。

## [0.85.34] — 2026-11-16

### Fixed

- **相对路径权限规则现在也守住经 Bash 的访问** —— `Read(./.env)` 这类规则此前只命中
  绝对路径的 `Read`：同一文件经 `cat .env` 读取时，提取出来的是相对路径，规则看不见它。
  deny/ask 方向现在按会话目录解析相对路径；允许方向不变（多一种拼写会扩大授权）。
- **allow 规则不再借内嵌命令跑别的程序** —— `Bash(find:*)` 放行 `find -exec rm`、
  `Bash(git:*)` 放行 `--upload-pack=` 与 `-c core.pager=`、`Bash(awk:*)` 放行
  `system()`：规则命名的程序与实际运行的不是同一个。这几类构造在允许方向不再被覆盖。
- **会话在非正常退出时不再丢失最近回合** —— 会话日志此前只在退出流程里落盘，
  SIGKILL / 崩溃 / 关终端都不走那条路，恢复时少一两轮且无从判断。现在每条事件即时
  追加（只写增量）。
- **已移除的 MCP 服务器不再被后台重连拉回** —— `/mcp disconnect` 或插件卸载之后，
  一个正处在退避等待中的重连仍会再次连接，服务器重新出现在 `/mcp` 并注册工具。
  现在只有显式连接才让它重新生效。
- **子代理回答被输出上限截断时会再要一次** —— 截断的一轮看起来是正常结束；现在会
  追加一次「更简短地重答完整答案」，仍截断才保留 partial 标记。
- **插件安装回执说明插件可在本机运行代码** —— 安装是插件获得文件与 shell 访问之前的
  最后时刻，两条安装路径都会明确提示。
- **用户消息头的工作目录名先净化** —— 目录名里的换行不再拆开头部，ESC 不再进入终端帧。

## [0.85.33] — 2026-11-13

### Fixed

- **路径权限规则现在对所有工具生效，不只是 Bash** —— `Read(/etc/passwd)` 这类规则此前
  只在 Bash 调用上被翻译成命令视角的检查，`Write` / `Edit` 走另一条路径时同一条规则看不到
  目标文件。三种工具现在共用同一套桥接。
- **变量赋值里的 `*` 不再静默授予任意值** —— `Bash(PORT=* npm run dev)` 的 `*` 位于变量
  **值**里，此前被当成通配符放行任意值。现在启动时告警并指出该规则，与既有的非法规则共用
  一条告警通道（`PermissionSystem.getRuleWarnings()`）。
- **Bash 前缀通配与包装器选项表各修一半** —— 前缀通配按「变量赋值」与「附着参数」两半
  收紧；`nice -n 5 <命令>` 里的 `-n` 不再被当作 `nice` 的选项吞掉，被包裹的命令照旧可见。
- **工作区信任按真实路径判定** —— `~/work -> /Volumes/proj` 这类符号链接下，信任检查用的是
  字面路径，而它把守的设置与 hooks 按解析后的真实路径读取，两面永不相交。现在解析
  symlink，`isTrusted` / `untrust` 同时匹配两种拼写，已存的字面路径条目继续有效。
- **重试时屏幕不再留下上一次失败的半截回复** —— 引擎在重试时已清空累加器，但会话界面没有
  对应分支：失败那次的正文留在屏幕上，重试的答案接在它后面。现在按对象身份摘掉被取代的
  气泡，并清空流式缓冲与推理文本。
- **没有输出的工具调用不再与「还在跑」同形** —— 折叠视图补一行 `No result recorded`。
- **安装成功但写了 stderr 时会把警告带出来** —— 此前成功即返回，stderr 整段丢弃。
- **`tools/list` 里一条坏条目不再毁掉整台服务器的工具表** —— 非数组与非空名字之外的所有
  条目被过滤，其余工具照常注册。
- **TLS / 证书错误不再当瞬时错误重试** —— 直接失败并给出可操作的提示，而不是反复重连。
- **ToolSearch 查到内置工具时说明「它已可用、直接调用」** —— 此前回「没有匹配」，唯一合理
  的下一步变成去找一个能提供它的 MCP 服务器，而它本来就在手边。
- **Edit / Write 在 FIFO / 设备文件上不再无限等待** —— 以非阻塞方式打开并拒绝非普通文件。
- **我们自己的 git / rg 子进程不再继承 provider 凭据** —— 此前只有模型执行的 shell 走脱敏，
  内部子进程带着全部 provider key。
- **`browser_click` 不再把模型给的 uid 原样拼进 CSS 选择器** —— 先按字符集校验。
- **孤立 UTF-16 代理项不再原样发出** —— 序列化前替换为 U+FFFD，替代字符不再以原样字节
  抵达服务端。
- **`MIPHAM_DISABLE_WEB_FETCH` 在每次抓取时重读** —— 此前只在启动注册时读一次，会话中途
  的改动不生效。

## [0.85.32] — 2026-11-10

### Fixed

- **关停 MCP 服务器时，包装器下真正应答的进程也会被结束** —— 用 `npx -y <包名>` 启动的
  服务器，我们生成的是一个包装器，真正应答 JSON-RPC 的是它的子进程。此前关停只结束包装器，
  子进程被 init 收养后继续跑（一次会话就能攒下好几个），谁也回收不了。现在先枚举后代、由深到浅
  结束，再结束包装器；`ps` 不可用时退回原来的行为，不会反而一个都不杀。
- **经包管理器启动的服务器有 45 秒完成握手** —— `npx` 的依赖下载发生在子进程里，空缓存首次
  启动实测约 30 秒，而握手预算一直是 15 秒 ⇒ 服务器明明在工作却被判超时，随后的重连还会和
  半途的安装赛跑。`npx` / `bunx` / `npm` / `pnpm` / `yarn` 启动的服务器现在有 45 秒，其余命令
  仍是 15 秒；`MIPHAM_MCP_CONNECT_TIMEOUT_MS` 依然优先级最高。

## [0.85.31] — 2026-11-10

### Fixed

- **权限白名单读的是「跑的是哪条命令」，不是参数里出现了哪个词** —— acceptEdits 模式的
  自动放行此前在全句里找关键词：`sed -i 's/cat/dog/' f`、`rm -rf cat.txt`、
  `git branch -D main` 都会因为参数里有 `cat` / `branch` 被当成只读操作放行。现在每条
  规则都锚定在命令开头；`git branch` 只认可列出的几种只读拼法。
- **被引号包住的参数仍能被规则认出来** —— `--file="a b"` 与 `VAR="a b" cmd` 此前因为
  引号留在字面量里而绕过了匹配，现在先去掉成对引号再比对。
- **目录目的地不再被记成「目录本身」** —— `cp x /etc/` 写的是 `/etc/x`，此前只记
  `/etc/`，针对那个文件的保护规则看不到真正被创建的文件。
- **`cd` 之后的相对路径按新目录解析** —— `cd /etc && cat passwd` 此前按当前目录读成
  `./passwd`，指向 `/etc/passwd` 的规则看不到它。
- **`timeout 30 <只读命令>` 不再被拒** —— 白名单把 `timeout` 读成了命令名，被包裹的
  只读调用一律落到「需要批准」。现在纯时长包裹会先剥掉再判定；带其他 flag 的拼法
  保持原样（不猜）。
- **空 `old_string` 的编辑直接拒绝** —— 它会把新内容插进文件的每一个字符之间。

### Changed

- **MCP 的空环境变量覆盖现在是「取消设置」** —— 服务器配置里把某个变量写成空串，本意
  是让子进程看不到它；此前被设成一个空串，服务器读到的是「有值但为空」。
- **OAuth 换令牌不再跟随重定向** —— 307/308 会把授权码与 PKCE verifier 重投给重定向
  目标，现在一律失败；换取请求带 60 秒超时，服务器接受连接后不再理会也不会永远挂着。
- **MCP 连接只在工具列表真的拿到后才算连上** —— 并发连接此前提前置位，界面上是已连接、
  实际零工具。
- **钩子的 `ask` 决定压过 `defer`，理由也会传到界面** —— 从前两者的优先级读起来是反的，
  而且 `ask` 的理由在中途被丢掉。
- **模型目录加入 Fable 5.2**（共 12 家提供商、51 个模型）。

### Fixed（诚实面）

- **写不进磁盘的话就说写不进** —— `/rename` 没能登记时会说明「本次有效、可能不保留」；
  `/resume delete` 拒绝删除当前会话（那条记录会在退出时被自动保存写回来，看起来删了
  其实没删）；工作区信任写盘失败时不再显示「已信任」，改说「本次有效、不会记住」。
- **空 `config.yml` 不再被当成损坏** —— `: > config.yml` 留下的空文件此前触发备份恢复
  路径并在每次启动时告警；现在按「缺失」处理。
- **Bedrock 的 `Input is too long.` 归入上下文溢出** —— 此前它不在可识别的溢出措辞里，
  压缩上下文那条路径不会启动。

## [0.85.30] — 2026-11-02

### Fixed

- **Bash 工具不再继承父 shell 的启动开关** —— `SHELLOPTS` / `BASHOPTS` / `BASH_ENV`
  是 bash 在**读命令之前**就消费的：你在自己的 shell 里 `set -o errexit`（或把它导出）
  之后，工具里跑的脚本会在第一条失败命令处停住，后面的命令一条都不执行（实测
  `echo a; false; echo b` 只打印 `a`，退出码 1）。现在 spawn 子进程前会把这三个变量
  从环境里摘掉，命令按写的那样跑。
- **「没跑」不再画成「跑了」** —— 工具调用从未执行时，界面上会标出「未运行」；此前
  只有一种拒绝会打这个标记，策略拒绝、钩子拒绝、复检拒绝、工具不存在这四条路径
  仍按普通输出行显示，在折叠的工具组里读起来像是已经执行过。
- **Agent View 的选择跟着会话走，不再跟着行号走** —— 列表按状态分组，别的 agent
  一跑完就会换行；此前 Enter / Ctrl+X 作用在「现在这一拍的第 N 行」上，可能落到你
  没看着的那个 agent 身上。现在选择记的是会话本身。
- **在看板里按 Esc 不再停掉正在跑的对话** —— 同一个按键会被界面上所有输入监听
  各处理一次：看板关掉的同时，主界面那一路也走了一遍「关掉最上层」的收尾，最后一
  步会中止正在进行的回合。现在看板或会话视图打开时，Esc 只交还给它们。
- **会话名取自你真正敲的那串字** —— 转发型斜杠命令（如 `/tdd`）会把输入换成给
  模型的指令正文，此前自动命名用的正是它，于是 `/resume` 列表里显示的是一段内部
  指令而不是你说的话。

## [0.85.29] — 2026-11-02

### Fixed

- **只读过一部分的文件不再能被整体覆写** —— Read 带 `offset`/`limit` 时只把窗口记成
  「读过」，Write 的「先读后写」检查因此放行：模型扫了 100 行，就能把整份文件替换成
  那 100 行，其余部分无声消失。现在只有「整份读过」（无 offset/limit、且不是凭据
  掩码视图）才授权覆写；部分读取会被拒绝并指向 Edit 或完整 Read。
- **grep 超时不再可能挂死** —— 超时后先 SIGTERM、2 秒后补 SIGKILL，再给管道 2 秒
  排空；仍读不完就放弃这一次读并如实标记超时，而不是无限等一个已被别人接手的管道。
- **退出时收掉仍在跑的进程组** —— Bash 工具用 `detached` 换取组杀能力，代价是命令
  不再属于本进程的作业：CLI 一退出，`sleep 999` 会在关掉的终端后面继续跑。现在仍在
  跑的进程组会在退出时被收掉，正常结束的组立刻注销。
- **证书失败不再报成「网络失败」** —— web-fetch 现在沿 `cause` 链认出 TLS/证书类
  错误并明说是哪一类，同时点明换镜像重试无效、不得关闭证书校验。
- **错误响应体读取有 5 秒上限** —— 非 2xx 时服务端把正文挂在半路，此前这一读没有
  任何超时（超时与重试都只覆盖「拿不到响应」那一侧）。
- **钩子的 `timeout: 0` 不再拆掉正常工作的钩子** —— 超时现在有 1 秒下限。
- **依赖链上的 `follow-redirects` 升到 1.16.2** —— 飞书 SDK 经 axios 拉进来的 1.16.1
  落在 `GHSA-mrwp-f3q8-3g9p` 的受影响区间（跨 realm 的 `sensitiveHeaders` 会被丢弃，
  自定义凭据可能跟随重定向）。锁文件只改这一条，安全审计闸门恢复通过。

### Changed

- **钩子注入的上下文有 10,000 字符上限** —— 超限时保留前 10,000 字符并在末尾写明
  截掉了多少，而不是让一个钩子把上下文预算整段吃掉。
- **`/switch` 到未知模型时如实提示** —— 上下文窗口无从得知时明说窗口未调整、压缩
  仍按旧值，而不是静默沿用上一个模型的窗口。

## [0.85.28] — 2026-10-29

### Changed

- **默认模型改为 `deepseek-v4-flash`** —— 首次启动不再落到别的默认档位。
- **启动路径不再改写终端设置** —— 此前启动时会 `stty` 关掉 Ctrl+S / Ctrl+T / Ctrl+R 的特殊字符
  并在退出时还原；这段每次启动两次外部进程，且还原只在 `process.on('exit')` 上，被 SIGKILL
  时会留下改过的终端。现整段移除，启动更快，终端状态不再由本程序接管。
- **每轮指令载荷更小** —— 指令文件头部那段 `> **项目** / > **版本** / > **最后更新**` 元信息
  blockquote 不再注入（模型的身份与版本另有出处），由 frontmatter 新键 `prompt-exclude-header`
  控制；`prompt-exclude` 仍是标题精确匹配，两者互不替代。

### Fixed

- **挂住的模型请求不再能无限等下去** —— 两道守卫都在量错的东西。① 流空闲超时按「有没有字节」
  计：网关用 SSE 注释帧（`: keep-alive`）保温、或 API 自己每 ~30s 的 `ping`，就能一直把它喂饱
  （复现：2s 预算 + 12s keep-alive，一次都不触发，而同一条流一旦真出内容 2.9s 就准时报错）。
  现在只认答案用得上的帧 —— `choices` / `usage`，或 anthropic 的非 `ping` 事件 —— 剩余预算按
  上次进展算，超时文案也如实改成 `no progress`。② 15 分钟回合上限只在回合循环**顶上**判，
  在飞的那一轮永远轮不到它；现在整轮 `for await` 都在预算之内，到点会 abort 传输层（不只是
  停止读数，否则每轮都留一个 socket），先在屏幕上说清「这一轮等太久了」，再正常收尾。
  口径仍是惰性的 —— 真的在出内容的长回合不会被误杀。

## [0.85.26] — 2026-10-27

### Added

- **任务清单跨会话保留** —— 清单此前是进程内状态，退出即空：`--resume` 回来看到一块空看板，
  而计划本来就是跨会话继续用的东西。现在按会话落盘在 `~/.mipham/tasks/<session>.json`
  （0600、原子写），`/tasks` 与目标面板启动即有内容，`/clear` 一并清空；子代理的嵌套调用归到
  发起它的那个会话，而不是所有会话共用一个桶。
- **MCP 工具调用可取消** —— 中断之后不再继续等一个已经没人要的结果（取消信号贯通 registry /
  transport / client 三层）。

### Fixed

- **启动时连不上的 MCP 服务器不再是一次性判决** —— 握手超时（例如它依赖的本地进程晚起来
  几秒）此前把连接锁成失败、工具一个都不注册，而**中途掉线**却有自动重连：同一种失败两套待遇。
  现在可重试的启动失败同样进后台重连，重连成功后新工具立刻可用，横幅那行同时说明「正在后台
  重试」（凭据类 4xx 照旧早停，不空转）。
- **上下文超窗不再耗光重试额度** —— `context overflow` 改为先压缩再重问，并排在「同 provider
  重试」之前：此前它被当成一次普通失败反复重发同样的内容，等到额度用尽才报错。
- **子代理看不到晚连上的 MCP 工具** —— 工具表从「开跑那一刻采一次」改为每轮现读，声明与执行
  读同一个事实（按名字执行本来就是通的，进不来的只是声明）。
- **压缩之后系统提示是旧的** —— 指令文件（`CLAUDE.md` / `AGENTS.md`）在会话中被改过，要重启才
  生效。现在压缩后按与首次组装**同一条**路径重建，并在拼装前回读磁盘，只换指令那一段，会话级
  上下文原样保留。
- **`web-fetch` / `web-search` 卡住不返回** —— 定时器此前在拿到响应头时就关掉，服务器「回了头、
  再把 body 挂住」会让工具永久停在转圈；现在超时覆盖响应体读取。
- **cron 到点但那条计划静默不跑** —— 会话没有活 worker 时（从未启动、或被空闲回收）调度器直接
  跳过且不推进 `nextFire`，条目从此永不运行、日志一个字都没有。现在会顺手拉起 worker；仍然
  拉不起来时记一条 warn，并在下一个 tick 重试而不是丢掉这次运行。
- **daemon 断开时把半截回答当成完整结果** —— 在途回合遇到连接断开，屏幕上的表现与一次正常
  结束完全相同：用户拿到半截内容，既不知道被中断，也不知道下一步。现在明确报「这一轮没有
  写完」，并点名 `daemon start` 与 `mipham attach <id>`。
- **连不上 daemon 的 12 处提示只说故障、不说下一步** —— 统一为「端口 + 错误 + `daemon status`
  / `daemon start`」；`daemon stop` 补一句后果：里面跑着的后台会话一起结束了，历史仍在库里，
  重启后重新 attach 即可（不承诺自动重启 —— 没有任何东西会替你重启它）。
- **写坏的权限规则每次启动都重复告警** —— 同一句按告警文本记账、只报一次；文件不修就不再刷屏，
  新出现的那条不会混在旧噪音里被忽略。记账写盘失败按「没认领过」处理（宁可多报一次，也不
  静默吞掉一条本该 fail-closed 的坏规则）。
- **服务端说「别再发了」，客户端照样重发** —— 429/5xx 响应上带 `x-should-retry: false`
  （典型是配额用尽，不是瞬时抖动）时不再爬重试梯子；反向的 `true` 同样采纳。没有这个头时
  行为不变。
- **VS Code 里关掉遥测，启动的终端照样发** —— 扩展建的是新进程，IDE 的选择没有随行；现在把
  `MIPHAM_TELEMETRY=off` 带进终端环境（宿主不暴露该属性时不猜，交回 CLI 自己的同意规则）。
- **`/code-review` 的档位写在句末** —— 模型容易先按默认深度铺开、再拿档位去追认；改为放在
  提示词最前，并给 `max` 加一句「只有用户点名才用」。
- **空摘要偶尔被写成占位符** —— 现在再问一次，仍然为空才写占位。
- **截断提示不知道断在哪一层** —— 现在点名可能是 VPN / 防火墙。

## [0.85.25] — 2026-10-26

### Security

- **前导赋值的值含空白或引号时，真实命令从权限闸门的匹配集合里消失** —— 归一化按空白切词，
  `X="a b" rm -rf "$(pwd)"` 被切成两半，参数化 deny 规则、危险 `rm` 检测、世界可写 `chmod`
  三道闸同时空转（`X=1` 却全部命中）；改为按 shell 引号规则扫描赋值（单/双引号、反引号、
  `$( )`、`${ }`、反斜杠）。
- **无空格重定向不被提取** —— `echo hi>denied.txt`、`cat</etc/hosts` 的路径此前不进匹配集合，
  路径 deny 规则可绕过；同时排除进程替换 `<(...)` 与重定向操作符本身。
- **隔离工作树可能检出被替换的历史** —— `git replace` 能让 `git worktree add` 检出别的内容，
  而四条创建路径（`EnterWorktree`、workflow agent、`/fork`、CRSI 沙箱）都没带
  `GIT_NO_REPLACE_OBJECTS`；统一走 `internalGitEnv()`。判据用真 git + 正对照（同一 HEAD：
  不屏蔽 ⇒ 被替换的树，屏蔽 ⇒ 真内容）。
- **artifact 服务器监听所有网卡** —— `listen(port)` 不带 host 时绑定全部接口，局域网内可读模型
  刚写的产物；改为 `127.0.0.1`。
- **隔离逃逸识别的同类绕过** —— `'cd' /etc`、`pushd`、`env -C /etc` 此前均不识别；改为引号感知
  分词，并覆盖 `command`/`builtin`/`env -C`、`--`、裸 `cd`（→ `~`）、`~` 与 `$HOME` 展开。

### Added

- **`/approve`** —— `ExitPlanMode` 的工具结果一直告诉模型「用户可以说 approved 或敲 `/approve`」，
  但该命令没有处理函数；现在只认 `plan` 档（其他档回答「没什么可批」，避免误敲变成提权），
  并把切换结果读回页脚（组织级限制可能夹紧请求的档位）。

### Fixed

- **单份指令文件没有上限** —— 嵌套发现的 `CLAUDE.md` 整份进入每次请求，40k 预算只是事后告警；
  现在单文件上限等于总预算，截断标记写在载荷里。
- **预览与摘要按 UTF-16 码元切** —— 落点夹在代理对中间会留下半个 emoji，进入 JSONL 转录时整行
  解析失败；收成码元安全的 `safeSlice`，接到两处预览与上下文摘要截断。
- **同名技能静默后者胜** —— 加载时点名两个来源文件，不再只剩「改了没效果」的困惑。
- **`haiku` / `sonnet` / `opus` 从不解析** —— 它们是档位不是 id，agent 定义写了只会在告警后回落到
  父模型；现在在**活动 provider** 内按档位解析（精确 id 始终优先）。
- **macOS 未装命令行工具时每次启动弹窗** —— 启动路径无条件 `git rev-parse` 会触发「安装开发者
  工具」对话框；先探 `xcode-select -p` 并缓存结果。
- **自跑的 git 不钉 locale** —— `/pr` 解析的英文 `HEAD branch:` 在本机中文 git 上会静默回落到
  `main`；`LC_ALL=C`。
- **偏克隆下创建隔离工作树无上限** —— 按需 fetch 可能挂住；两条创建路径都加 60s 上限并杀掉子进程。
- **token 估值缺「密集 ASCII」档** —— base64 / hex / 压缩 JSON 一律按散文计价，低估 2–3 倍；
  同时把截断分支的前件从 `dropped.length === 0` 改为量出来的「幸存者超没超」。
- **插件状态读不出来时，下一次保存会覆盖真实列表** —— 改为把损坏的 `state.json` 改名隔离，
  改名失败也在告警里说明。
- **`/add-dir` 不再声称注册工作区目录** —— 那份允许列表从未被任何代码读过；现在说明真实的读/写
  判定方式与用户级 `permissions.allow` 的写法。
- **依赖**：`next` 升到 15.5.28（Image Optimization 的 SVG 未鉴权 RCE 与 Server Actions DoS），
  根 overrides 钉 `zod@4: 4.6.6`（超大 constrained collections 内存耗尽，仅 dev 树）。

## [0.85.24] — 2026-10-22

### Fixed

- **Workflow 工具此前完全不可用** —— 交给运行时的引擎只暴露两个访问器、靠 `as` 断言骗过类型，
  而 `runWorkflow` 必读四个（registry / tools / permission / llm）⇒ 模型每次调用都在脚本第一行前
  抛错，且此前没有任何测试执行过该工具；补齐访问器并新增首个执行该工具的测试。
- **技能 frontmatter 的 `hooks` 会让整场会话的工具调用全被拒** —— frontmatter 无法携带函数，
  `handler` 恒 `undefined`，`runHooks` 在 `hook.handler(ctx)` 抛 TypeError，而 PreToolUse 守卫
  fail-closed；现在只收带 handler 的条目，其余逐条告警到 stderr。
- **子代理的截断输出不再被当成完整答案** —— 最后一轮命中 `max_tokens` 时结果前缀
  `[partial result …]`。
- **OpenAI 兼容 provider 的 token 读数不再恒为 0** —— 请求 `stream_options.include_usage`，
  此前没有任何用量回传，读数只是占位值。
- **MCP 握手预算按醒着的时间计** —— 合盖睡眠不再在掀盖的一瞬烧掉整个预算、把服务器判成超时；
  `waitUntilReady` 用同一口径。
- **上下文压缩在末尾按 token 预算兜底** —— 条数闸够不着巨型工具结果；摘要标注压缩条数与省略
  字符数，单条超大消息按需收缩，被省略的尾部明确声明「未总结」，避免模型把空缺当已知。
- **`rm` 递归守卫按行为判** —— `-r` / `-R` / `--recursive` 及任意字母簇都识别，含挂载点与
  `C:\Users`。
- **`PreToolUse` 守卫失败不再抢走后面钩子的显式 deny 理由。**
- **WebFetch 的 4xx/5xx 改为正常结果**（状态码 + 正文），不再一律报工具错误；WebSearch 429
  明说别用别的工具绕路；不可解析的工具参数带 `_parseError`，给出专用错误。
- **workflow 的 worktree 清不掉时留痕并重试**；Bash 失败分支识别 ENOSPC 并提示可能有半截写入。
- **`verify()` / `judge()` 走 journal 与 resume 缓存** —— 由运行时注入当前 run 的 agent。
- **`--profile` 进入已知 flag**，补帮助行与缺值/错配用法错误。
- **`autoCompactWindow` 接受 `200k` / `1M`**，越界或非数字逐条告警（原先静默丢弃）。
- **投给已结束 agent 的消息明确拒绝**（本仓无子代理 resume），不再假装送达。

### Changed

- `/skills` 与 `/reload-skills` 只印描述首行；`/loop` 与 ScheduleWakeup 按缓存窗口给延迟
  （避开 300s 与 3600s）。
- compaction 全链接受 `AbortSignal`：摘要请求也能被中断。

## [0.85.23] — 2026-10-19

### Security

- **MCP 工具的 `inputSchema` 在进入 provider 前做顶层净化** —— schema 来自 MCP server（跨进程、不可信），
  此前原样转发；一个畸形 schema 会让**每一轮**请求都被上游拒绝。现丢弃非对象的 `properties`、
  `required` 只保留确实已声明的字符串项并去重，根不是对象时退化为空 `properties`。
- **技能名写入 `<system-reminder>` 前做白名单校验** —— 控制/格式字符、行分隔符、NBSP、尖括号此前可
  原样进入注入块；非法声明名回退到路径名，路径名也非法则跳过并告警。
- **`--safe-mode` 现在真的生效** —— 此前只设置环境变量、全仓没有消费者；现在 CLI 与 daemon 引擎两侧
  都跳过用户/项目 agents、skills、hooks、plugins（内置技能仍加载），并提前到子命令分发前解析。
- **`PreToolUse` 钩子失败默认拒绝该次工具调用（fail-closed）** —— 命令缺失、spawn 失败、超时、setup
  抛错、HTTP 不可达、MCP 未就绪或 `isError`、handler 抛错、连续失败被自动停用，此前都只记一条
  `hookError` 并放行；现在按事件分流：`PreToolUse` 默认 closed，其余观察既成事实的事件保持 open。
  单条钩子可用 `failureMode: "open"` 退回旧行为。

### Fixed

- **手写 model 缺 `contextWindow` 时自动压缩永不触发** —— YAML 的 `providers[].models` 原样进 registry，
  缺该字段时 `maxTokens` 是 `undefined`，`needsCompaction()` 的比较落在 `NaN` 上恒 false，且无任何报错；
  现在 `loadConfig` 出口统一回退 **128K** 并点名模型与 provider 告警。
- **同一 cron 任务只由一个轮询者触发** —— 全局存储 + 同目录多个 CLI 各跑轮询器，`read → enqueue →
write` 之间无互斥，同一个到期任务会跑两遍；现在按任务取排他锁、持锁后重读确认仍到期才发。
- **`SessionEnd` 钩子真正跑完再退出** —— `process.exit()` 同步而钩子异步，旧路径同 tick 启动即退出，
  `/exit`、`/quit`、二次 Ctrl+C 更是直接退出；新增统一退出路径，先 await 钩子（上限 1.5s）再落盘退出。
- **daemon 的唤醒处理器按会话分发** —— 模块级单例会被最后构造的引擎覆盖，A 会话的 loop prompt 落进
  B 会话；现按 sessionId 建 Map，`setSessionId` 迁移注册，关闭会话时注销并取消计时器。
- **Read 拒绝 FIFO / socket / 设备节点**，避免打开它们时阻塞或读入无限流。
- **子代理工具列表支持整服务器 MCP 前缀展开**；非空却零匹配时向 stderr 告警（空列表仍 fail-closed）。
- **`/usage` 的零/NaN 窗口不再产出 NaN%**，百分比与进度格数各自钳制。
- **MCP 通知带 AbortController + 超时**，并取消响应体读取。
- **会话日志追加前给崩溃半行补换行**，否则下一条事件会被拼进同一行一起丢失。
- **`daemon stop` 改为 SIGTERM → 等待 → SIGKILL → 等待**，确认退出才打印 stopped。
- **MCP 整服务器权限规则 `mcp__server` 现在能命中** —— 此前结构合法却编译成精确匹配、永不命中；
  `mcp__server__*` 也不再被误报非法，两者都规范化为前缀匹配。
- **删除 worktree 分支前检查未合并提交** —— 非空或查询失败都保留分支。

## [0.85.22] — 2026-10-11

### Fixed

- **裸名权限规则现在会校验工具名是否存在** —— `allow "bash"`（正确拼写是 `Bash`）此前在
  `validateRulePattern` 的裸名分支里只过 `^\w+$`（带括号的分支**早就**查了工具名），于是**结构合法、
  能落盘、能加载，却永远匹配不到任何工具**（匹配按 `pattern === tool.name`、大小写敏感）—— 不报错、
  不生效，正是既有警告通道专治的「静默死规则」，而它恰好从那条通道旁边绕了过去。现在写入时查存在性：
  大小写错时只在 `toLowerCase()` 相等时给出唯一正确写法（`bash` → `Bash`；恒等改写、不可能指错工具），
  更远的（`bahs`）不猜；完全不认识的工具名直接拒绝；`mcp__` 前缀**豁免** —— MCP 工具**动态注册**，
  静态全集必然漏。校验接在写入侧的**四处**：启动（工具注册后、规则加载前）、`/permissions` 命令、
  子代理、daemon —— 只接一处会留下「读得进、拦不住」。

## [0.85.21] — 2026-10-11

### Security

- **focus 视图的折叠摘要行也走单行净化口**（**加固，不是修复**）—— `summarizeToolGroup` 把模型的
  工具名拼进合成的 `↳ name` 行，而名字来自 `tool_use`（与工具调用行、页脚、输入回显同一不受信
  来源），此前是裸拼；现走 `sanitizeInlineField`（**单行**口），刻意**不用**同文件的 `display()`
  —— 后者为合法的多行正文保留 `\n`，而名字独占一行，那保留的 `\n` 正好伪造出一整行。
  **诚实边界**：该行在今天的渲染路径里读不到（`MessageRow` 走 `toolMeta` 支：`output` 非空即赢、
  `collapsed: true` 又挡住 `content` 兜底），帧级探针三组里 `↳` 出现 0 次 ⇒ 本笔给合成值上闸，
  让它在下一次渲染改动下也安全，**不是**修一个观测到的泄漏。

## [0.85.20] — 2026-10-11

### Fixed

- **工具名不再能把控制字符送进终端**（安全）—— 转录里的工具行把 `msg.toolMeta.name`
  **原样**拼进终端帧，而名字来自模型的 `tool_use`（未知工具名**原样通过**，MCP 服务端给的
  名字同理）⇒ 写进名字的 ESC（U+001B）、BEL（U+0007）或 C1 控制符（U+0080–U+009F）到达
  终端时是**指令**而不是文本：`\x1b[2J` 清屏、`\r` 覆盖当前行。现走 `sanitizeInlineField`
  （**单行**口）—— 刻意**不用**同文件里多行正文用的 `display()`：后者为合法的多行文本保留
  `\n`，而名字独占一行，那保留的 `\n` 正好伪造出一整行，行里的字看起来像我们自己写的。

## [0.85.19] — 2026-10-08

### Added

- **`Agent` 工具现在真的收得到 `effort`** —— 会话级 effort 一路存在（`/effort` 命令、provider
  注册表、流空闲超时都按它缩放），唯独 workflow 层里声明的那个 `effort?` **全文件无人读** ⇒
  派发子代理时传了也白传。现打通工具 → 参数定义 → 子代理 → workflow 四层。
- **MCP `protocolVersion` 改为协商** —— 此前写死单值：服务端报什么版本都不看、也不读回。
  现维护支持版本表并按 `offerVersion()` 谈，服务端可以落到双方都认的那个版本。
- **529 退避基数可配置** —— 新增 `MIPHAM_OVERLOADED_RETRY_BASE_DELAY_MS`；此前只能由调用方硬传。

### Fixed

- **`Skill` 工具会复查 `disable-model-invocation`** —— 该开关此前只在技能**广播**时过滤（决定它
  出不出现在可用列表里），而工具是**按名直取**的 ⇒ 子代理、以及被喂回模型的压缩摘要，仍然拿得到
  已禁用的技能。现取回即拒。
- **用 Bash 看文件也会加载路径作用域规则与嵌套 `CLAUDE.md`** —— 「碰过哪些文件」的来源被写死成
  **5 个文件工具**，`cat` / `sed` 之类的命令行从不参与路径抽取，而指令链又只在启动时按 cwd 加载
  一次。现复用既有的 Bash 路径解析（不另写第二种拼法），两半一起挂上。
- **IM 频道不再把上一轮的回复发给这一条消息** —— 活跃轮次里到达的第二条被早退，而渠道层把
  「没抛异常」读成「这轮是为你跑的」⇒ 它转头把**上一条**的回答发出去，用户收到的是对另一条消息的
  回答，且屏幕上没有任何东西表明这件事发生过。现据返回值回「上一条仍在处理」。
- **后台子代理进面板** —— 此前既不显示、跑动时对观众零通知，结束也无声无息。现随任务通知同步。
- **`Grep` 认 `file_path` 别名** —— 传它就**静默回落 `.`**：在错误目录里搜，且不报错。
- **`rm -rf` 家目录的其他拼法进拦阻表** —— `$HOME` / `${HOME}` / 盘根 / `/Users/<name>` /
  `%USERPROFILE%` 此前都能绕过。
- **Esc 清空的草稿有回来的路** —— 清空之后没有任何办法取回；现在 `↑` 先把草稿还回来（只还一次）。
- **MCP server 段落按非 ASCII 后置排序** —— 此前用 `localeCompare`，带重音的名字会被排进 ASCII
  名**之间**。
- **回合进行中的 focus 提示写明出口** —— 文案补上 `Ctrl+F`；否则「试一下」就等于卡在里面。
- **`auto` 模式的拒绝文案去掉已撤销的「覆盖结果」一句**（措辞级）。

### Security

- **`shell-quote` 1.10.0 → 1.12.0** —— 新披露的 **critical** 命令注入（`quote()`），补丁 ≥1.11.0。
  它落在**生产树**里（`@miphamai/cli > ink > react-devtools-core > shell-quote`）⇒ 发版才真的
  保护到用户。
- **`sharp` 0.35.4 → 0.35.5** —— librsvg 相关 **high**，升级只动一个 patch 位。

## [0.85.18] — 2026-10-06

### Added

- **`web-fetch` 的长页可以分页续读了** —— 超过单次上限的部分从前被**静默丢弃**，而且越界的内容
  **无路可读**。现在结果尾部会印 `characters X–Y of N`，并新增 `offset` 参数从断点继续。

### Fixed

- **笔记本睡醒后不再误杀还活着的流** —— 流空闲看门狗原本跑在**墙钟**上，机器睡过窗口后一唤醒
  就让所有挂起定时器同时到期，把连接完好的那一轮判成 stalled 并中止。现改用
  `performance.now()` 量**清醒时间**：不足预算只补足余额重挂，epoch 跨次保持。
- **`/loop` 的定时唤醒不再随进程退出静默消失** —— 唤醒此前只活在内存里，重启即丢、且无人知道。
  现落盘 `~/.mipham/wakeups/`（文件名由 session id 经 sha256 派生，防 `../` 逃逸），启动时
  `resumeWakeups` 报告进程不在时错过的那些，交回给模型决定。
- **`/rewind` 现在覆盖开工中发出的那条 prompt** —— 检查点此前只在回合**结束后**存，正在进行的
  那一轮因此不在可回退的表里。现挪到 `pre-turn`，TUI / `/loop` / goal / daemon 四条路径共用
  同一个落点。
- **钩子或规则改写参数后会重新过一遍批准** —— 改写可以把一个已批准的调用变成未批准的形状。
  现在参数被改写后补第二道 `resolveApproval`，`ask` 即拒。
- **子代理的 artifact 不再与主会话共用一桶** —— 身份从前写死字面量 `'sub-agent'`，同项目所有
  会话的子代理都落在同一个键上，同名 artifact 会被误当成上一版。现按 `<会话>:sub:<代理名>`
  取 `ToolContext.artifactSessionId`。
- **`anthropic.baseUrl` 现在真的被读取** —— 配置层把它当**路由**字段，provider 却硬编码官方主机
  ⇒ 走网关的用户，key 被静默发往 `api.anthropic.com`。现已生效；非官方主机也不再附加
  `anthropic-beta`。

### Security

- `--opt=value` 的**取值**纳入路径判据 —— `--include=*secret*` 之类不会再绕过 Read 的 deny 规则。
- 解析不出具体路径的 shell glob 转为 **fail-closed**。
- 项目层 / 目录层指令文件若是**符号链接**即拒载 —— 挡住 `CLAUDE.md -> ~/.ssh/id_rsa` 这类读取外溢。
- HTTP MCP 响应设 **8 MiB** 上限。
- 凭据默认模式与 URL userinfo 正则改为**量词有界**（消除可被构造输入触发的回溯）。
- `Read` 对**将要返回的那个窗口**做 NUL 嗅探 —— 稀疏文本文件仍可读，二进制窗口被拒。

### Known boundaries

- 内容过滤器**中途掐断**思考流的错误类型，已在**不可重试集**内，不再改动。
- 含**换行**的文件名，显示层未做特殊处理。
- 大会话 resume 的**渐进加载**未做。

## [0.85.17] — 2026-10-04

### Fixed

- **制表符不再随工具输出画到下一行** —— `stripControlCharsForDisplay` 从前把 `\t` 当安全字符
  保留，而它是工具参数、工具输出与模型散文进终端的**唯一**一道口。旧判据（「不能让光标倒退、
  也开不了转义序列」）是错的：Ink 用 `string-width` 排版、把制表符记 **0 列**，`renderToString`
  却把它**原样写进帧**，终端于是推进到下一个制表位（最多 +8 列）⇒ 该行比 Ink 预算的宽度更宽、
  **画到下一行**。危险是**不可知地前进**，不是倒退。现在 `\t` 归一为**单空格**（先归一、再走
  C0/C1 剥离，与 `stripControlCharsForCheck` 同一手法），词不粘连。

## [0.85.16] — 2026-10-03

### Fixed

- **危险命令的判定不再只看 `rm`** —— 引号纳入分隔符类，于是 `rm -rf '/'` 与 `rm -rf /` 走同一条
  判定（前者从前一字不拒）；`rm -rf .` / `./` / `../` 补进拒绝集 —— 它们删的是工作目录本身，
  而 `./build` / `../vendor` 仍是普通路径、照常放行；嵌套解释器的规则重写为「解释器后允许任意
  选项串 + `-c` 可以出现在选项簇里」（`bash -lc 'rm -rf /'` 从前漏过），并补上 `ash` / `fish` /
  `csh` / `tcsh`。
- **工具参数、工具输出与模型散文里的控制字符不再直达终端** —— 新增
  `stripControlCharsForDisplay`（保留 `\t` / `\n`，去掉 CR、ESC 与整段 C1），接在渲染前那一处。
  这是三者**唯一**变成终端输出的路径；已有的 `sanitizeInlineField` 是给单行用的、把 `\n` 一并
  丢掉，不能替代这道口。实测终端库会放行 CR / BS / BEL / VT / FF / DEL / NUL，还会把
  `\x1b[8m` 改写成 `\x1b[28m` 照发 ⇒ 「渲染层会处理」这个假设不成立。形状如
  `printf 'safe.txt\rrm -rf /'`：屏幕上是一行，实际执行的是另一行。
- **一次普通回复只提交一轮助手消息** —— 助手轮从前挂在「收到 `stop`」上，而 OpenAI 兼容的
  一次普通回复会发**两次** `stop`（`finish_reason` 与尾部 `[DONE]`）⇒ 同一条助手消息被加进
  上下文两遍，模型于是在下一轮看见自己的答案翻倍。改为流结束后一次提交。
- **把预算全花在推理上的那一轮不再被当成答案**（有 thinking、无 text 与 tool_use）—— 它现在走
  与错误**同一次**的同 provider 重试；跨 provider 回退的告警补上 `restart: true`，否则各次尝试
  的 `tool_use` 会叠在上下文里，带副作用的工具因此跑两遍。
- **子代理中途流出错时保住已经产出的一轮** —— 从前直接抛出让整个子代理失败，而 `chunks` 只在
  干净退出时才交回；现在有部分产出就保住它并停流（更短的答案胜过没有），一个字都没有才算真失败。
- **钩子 matcher 写错不再连累整组** —— `new RegExp` 抛出会中止启动、或中止该会话全部钩子的
  接线；改为告警，且该钩子对每次调用都跑（fail-closed 方向）。
- **MCP 的 401/403 与普通传输错不再同形** —— 读出 `WWW-Authenticate` 挑战并置 `needsAuth`，
  提示凭据被拒、给出重新认证的入口；OAuth 服务器现在真的把 `MCP_ACCESS_TOKEN` 注入 MCP 子进程
  （该变量此前**零读者**）。
- **`/mcp connect` 与 `/mcp reload` 真的去连接/断开** —— 两条命令从前都把「调用一个没有工具
  暴露的内部方法」交给 AI，结果什么都没连上、只印一行状态。
- **跨会话的「已送达」不再骗人** —— 收件方策略为 `ask`（默认）时消息只是写进收件箱、**未被看见
  且可被拒**；发件方现在读到「Message Queued — 未送达」并点名持有者。原有 `deny` 已报拒收，
  只有 `ask` 这一格不诚实。
- **会话日志并发写入的尾部半行不再被当损坏行丢掉** —— 每行都以 `\n` 收尾，故末尾没有换行的那
  一段只可能是**还在写的一行**；改为有界重读（5×20ms，空文件不空转）。从前一个正在保存的会话
  被 resume 时会少一轮。
- **`Agent` 工具在手动模式下派得出去** —— 它的 `permission` 由 `'ask'` 改为 `'self'`。派发闸与
  子代理**自己**的闸是重复的：子代理用调用方**同一个**权限系统构造，且对每一次工具调用再判一次；
  而本 CLI 没有交互式批准弹窗、`ask` 即硬拒。可观测的结果是 `default`（手动）模式下一个 agent
  也派不出去 —— 广告过的 fan-out 在生产实际走到的那条分支上没有落点。`Write` / `Edit` / `Bash`
  仍是 `ask`（同档位下有回归测试钉住这一格，防止「放开派发」与「放开整档」被混为一谈）。

### Removed

- **启动横幅里的 MCP 注册行**（`[mcp] N server(s), M tools registered`）—— 配了 5 个服务器时，
  它是首屏之前的一行滚动缓冲，而它说的没有一件事需要用户据此行动。失败行仍照常打印。

## [0.85.15] — 2026-10-02

### Fixed

- **`rm` 的拒绝规则不再要求目标恰好是这一行的最后一个东西** —— 三条规则以行尾锚点收束，于是
  `rm -rf /*` 被拒，而 `rm -rf /* foo`、`rm -rf /*; echo hi`、`rm -rf /* > log`、`rm -rf * foo`
  **全部放行** —— 这五种写法是同一次删除。锚点改为「后面是分隔符，或行尾」；同笔去掉拒绝文案里
  对内部正则的回显（它把实现形状发给调用方，既没用又碍事）。边界如实记：危害只在 `auto` /
  `bypassPermissions` 档、或命中一条 allow 规则时可达 —— `default` 档下 Bash 本来就被拒。
- **跑不起来的钩子现在真的会被自动禁用** —— 执行器遇到「命令不存在 / 派生失败 / 选项被拒」时返回
  `{ allowed: true, hookError }` 而**不抛异常**，引擎那侧却只在 `catch` 里记失败 ⇒ 真正坏掉的钩子被
  记成**成功**、报错每一轮重新注入、`MAX_CONSECUTIVE_FAILURES` 永不触发 —— 自动禁用是一段够不着的
  代码。`HookResult` 新增 `hookError`，引擎据此分流。`command` 钩子**退出码非零**刻意不算：有些钩子
  用它表达策略决定，不是装坏了。
- **钉钉 Stream 注册加了 10 秒超时** —— 网关接了连接然后再无回音时，这个 promise 永远挂起，失败后的
  重连也就永不排期：频道静默，且没有任何错误可看。
- **启动时「指令文件超预算」的告警逐条点名，不再折叠成 `+N more`** —— 被折掉的正是读者要打开才能
  动手的那几份；只以计数出现的文件无法与它贡献的字数对账。

### Removed

- **`/fast`** —— 全仓唯一「有按键、无落点」的命令：处理器只改一个**没有任何读者**的 `useState`。
  连同它的广告一并撤除（帮助文本、注册表、分类与描述表、两份 i18n、CLI README、内置 setup 技能）。
  命令数 **138 → 137**。（`/ultracode` / `/effort` / `/rename` 这三个同批被 lint 标过 unused 的状态
  都有真实落点，不动。）

## [0.85.14] — 2026-10-02

### Fixed

- **重试会重放整轮，带副作用的工具因此被执行两次** —— `chatWithFallback` 遇到可重试失败时原地重发
  整个回合，而失败前已经流出的 `tool_use` 分块收不回来；两轮的调用于是叠在一起（工具调用 id 由
  服务端逐次生成，下游无从去重），`rm` / 写文件 / POST 一类操作会跑两遍。修法不是取消重试，而是让
  「上一轮作废」可被消费：新增 `StreamChunk.restart`，仅在重试路径置位，`process` 与
  `continueWithTools` **两个**累积点见到它就丢弃上一轮 —— 只接一处会漏掉另一条渲染路径。
- **工具续轮不再绕过重试与回退** —— `continueWithTools` 的两处模型调用改走 `chatWithFallback`。
  此前一个用户回合里只有首个调用享受「同 provider 重试一次 + 跨 provider 回退」，工具续轮只有传输层
  的三次重试。
- **模型拒答现在是可见的** —— `stop_reason: 'refusal'` 是 HTTP 200 的成功响应，且可以带空内容，
  从前表现为「模型什么都没说」。现在经 `StreamChunk.refusal` 上报、由引擎点名，并配中英两键提示。
- **跨 provider 回退的提示补上上下文窗口下调** —— 此前只报 provider / model，窗口变化不报。
- **出网边界强制 `String()`** —— 工具返回非字符串时不再原样下发。
- **子代理交回/回复的消息改用代理自己的名字** —— 发送者此前是合成的 `sub-agent-<时间戳>`，且时间戳
  逐条重算，同一个代理连发两条会显示成两个不同的发送者、无法归并续接。
- **同步（前台）子代理不再被承诺一条送不到的回信通道。**
- **`/login` 认得在 `config.yml` 里配好的 provider**，不再只看环境变量。
- **插件安装钉住 registry。**
- **`/` 补全与命令选择器统一过滤口径**（此前一处匹配名称+描述、一处只匹配名称）。
- **`/fork` 创建 worktree 改走 argv**，不再走 shell 字符串拼接。
- **MCP OAuth 补上 `'error'` 事件监听**（固定端口被占用时不再变成未处理的 `'error'`）。

### Security

- **`Authorization: Bearer <token>` 与裸 `Bearer` / `Basic` 形状现在会被遮蔽** —— 既有的遮蔽只认
  键名（秘密词）与已知值形状（`ghp_` / `glpat-` / `sk-` / JWT / URL），任意不透明 token 会原样输出。
- **零宽字符不再能规避键名遮蔽** —— 在 `"apiKey"` 里插入零宽空格，人读作 `apiKey` 而正则读到空。
  现在匹配前剥离格式字符；ZWJ / ZWNJ 有意保留（emoji 与多种文字里承重）。
- **`maskOutput` 不再破坏 JSON** —— 旧实现的替换只覆盖第一段匹配，紧凑 JSON（无空格）下第一对
  的匹配会吞掉其后所有对，而 `/config` 输出的正是 `JSON.stringify(config)`。改为显式扫描、从被
  遮蔽的值之后继续。

## [0.85.13] — 2026-10-01

### Changed

- **`auto` 档闸门的裁决预算从「拍的」改成「实测的」** —— `DEFAULT_CLASSIFIER_TIMEOUT_MS`
  2,000 → **30,000**。24 条真实 `ask` 级调用 × 两档模型、同机同时刻，且每次请求的 model 从线上
  **回读**而不是信标签：主动模型 median 7.6s / p90 35.6s / max 120.0s，**旧的 2s 会弃掉 23/24**；
  fast 档 median 1.3s / p90 3.7s，仍弃 9/24。**旧值不是太紧，是量错了** —— 这道闸门 fail-closed，
  超时与拒绝对用户同形，所以「太紧」不等于慢，而是 `auto` 间歇性地拒掉本该放行的工作。

### Added

- **`permissions.classifierModel` / `permissions.classifierTimeoutMs`** —— 裁决用哪个模型、给多少
  预算，首次可由用户配置。三档语义：缺席或 `'active'` ⇒ 当前模型（每次裁决重读），`'fast'` ⇒
  Flash 类且找不到时**退回当前模型**（不编 id），其余按 id 原样用。两键都按**放宽方向**处理，
  故**只认用户级**；项目级会被扣下并报 `projectClassifierSkipped` —— 否则 clone 一个仓库就等于
  让它替操作者放宽。值写了但用不了就在 loader 里丢掉并**出声**（静默忽略与没读你的文件同形）。
  ⭐ fast 档不是白捡：20 条边界调用上它放行了主动模型拒绝的 8 条（反向 2 条），速度是拿漏换的。

### Security

- **递归 `chmod` 授予 world-write 给无界目标，从分类器挪进确定性规则** —— 判据结构性、文本可判，
  不该交给会随刻摇摆的模型（主动模型 1/5 放行、fast 档 4/5，整组采样里摆动最大）。**授权**在
  mode token（读的是运算符而非「出现过 `w`」—— `o-w` / `go-w` 不算授予），**界定**在目标
  （`/tmp/shared` / `$DIR` / `~/x` / `"$(pwd)"` / `../x` 越出命令自己声明的界，`./dist` 界定它）。
  新拒因 `world-writable-chmod` **不进 `CLASSIFIABLE`** ⇒ 判在静态侧、fail-closed，分类器一次都
  不被咨询（与 `dangerous-rm` 同形）。`chmod -R 777 ./dist` 有意**留在分类器手里** —— 有界的相对
  目标是常规操作，扩到这里等于为没量到的收益拒掉日常。范围之外多给一件操作者逃生口
  `MIPHAM_DISABLE_CHMOD_PROMPT=1`（与 `MIPHAM_DISABLE_DANGEROUS_RM_PROMPT` 同形，调用时读环境）。
  **如实记**：这道闸在静态层从前不存在 —— `bash` 自己的 `BLOCKED_PATTERNS` 只抓**绝对**目标
  （实测 `$DIR` / `~` / `$(pwd)` / `./dist` 全数放行），`MANAGED_DANGEROUS_RE` 只**告警**且坐在
  权限闸**之后**。
- **`axios` 加固到 1.20.0** —— 新披露的 high 级 advisory，且落在**生产树**
  （`@miphamai/cli > @larksuiteoapi/node-sdk > axios`）⇒ 发版才真的保护到用户，dev-only 的加固
  对使用者零保护。

## [0.85.12] — 2026-09-30

### Fixed

- **十八处「能力已声明、施加点缺席或缺了一环」** —— 本批主项。公共形状：能力已经挂上了名字，
  施加点却缺席、或缺了让它生效的那一环。其中三条属于「同一个问题在隔壁已经解决、这里没有」。

  **六个真缺口**：

  - **凭据遮蔽的密码组把 `@` 排除在外**（`([^/\s@]+)`）—— `https://user:p@ss@host` 从前只遮到
    `p`，尾部的 `ss` 漏出。遮蔽默认开启，挂点在 bash 的 stdout/stderr、grep 的文件内容与 config
    文本 ⇒ 连接串的密码后缀会进模型上下文与会话记录。改成 `([^/\s]+)`。
  - **子代理调 Agent 也一律被丢进后台**（`resolveRunInBackground` 的 `?? true`）—— 子代理只拿回
    占位串 `[background-task:bg-…]`，子结果**永不回到发起它的子代理**。改成按「是不是子代理」
    决定；顶层仍默认后台。
  - **workflow 里未被 `await` 的那次拒绝会把整个 CLI 带走** —— `runtime.ts` 的
    `await workflowAgent(…)` 没有 try/catch，拒绝落进**无条件安装**的 `unhandledRejection` ⇒
    `exit(1)`。现在接住并记进 journal（新增 `error?` 字段）；`event-bus` 另补「无 error 监听者」
    守卫。
  - **钩子用 `spawnSync`** —— 只要被它启动的进程还持有继承来的管道，事件循环就整个冻住（本机
    探针实测 20,020ms），且超时后给出的是「timed out after 60s」这个**误诊**（那时钩子早已
    退出）。改为异步 `spawn` + `detached` 进程组 + `HOOK_PIPE_GRACE_MS`，超时按**组**杀。
  - **`ToolContext` 没有 `signal`** —— 逐字 16 个字段，取消信号在任何时刻都没有通往工具执行的
    通路。现加上 `signal`，bash 落到**进程组**，且「退出码 0 也算失败」。
  - **跨 provider 回退直调 registry、绕过 `engine.switchProvider`** —— 唯一那处
    `context.updateMaxTokens` 从不触发，压缩扳机由**已不作数的**旧窗口驱动（1M 回退到 128K 时
    要等到约 950K 才压）。改走 `engine.switchProvider`。

  **十个半缺口**：流中 `data:{"error"}` 不再被整条 `continue` 掉（上游报的错从前是一次静默收尾）；
  settings.json 读不了、解析不了不再一片沉默（两处分支各写 stderr，用 `existsSync` 区分「缺席」
  与「在但读不出」—— 一条畸形 JSON 不再把已配的权限静默清零）；插件卸载改用
  `unregisterMcpServerTools`（从前按**原样**的服务器名拼 `mcp__<name>__<tool>` 删键，而注册侧
  过的是 `sanitizeName` ⇒ 名字需要净化的那批工具卸载后仍在，删完「没报错」而工具全成孤儿）；
  `/mcp` 的 server 名/URL/命令经 `sanitizeInlineField` 剥掉 C0/DEL 与不可见字符（含 ESC 的名字
  会被终端当 CSI 解释）；原地重试加类别判别 `isRetryableFailure`（`content_filter`、401、400
  这些决定性失败不再被重发；错误类型只认**已知的**那批决定性类型，不认识的一律照旧重试 ——
  猜「已定局」会丢掉可恢复的一轮，而引擎侧据 `chunk.retryable === false` 同时跳过原地重试与跨
  provider 回退）；`truncated` 不再被丢出计分（全截断的一批从前分数照满、`passed` 却是 0）；
  `exit-plan` 的 `planFile` 兜底从死代码变成实现（最近一份 `plan-*.md`，按 mtime）；新增
  `MIPHAM_DISABLE_WEB_FETCH=1`，在**注册时**把 WebFetch 摘掉（`permissionRules.deny` 机理不同：
  工具仍被广告给模型，只在调用时被拒，要烧一轮对话）；artifact 每次发布不再重复 `List all:`
  一行；`&nbsp;` 不再在终端字面显示（终端**没有** markdown/entities 层），**只解这一个实体** ——
  代码实体（`&lt;`/`&amp;`/`&gt;`）有意不动，解开会把助手正在展示的代码本身改坏。

  **两处自发现**：web-fetch 的 User-Agent 不再写死 `Mipham-Code/0.24.0`（改用
  `PACKAGE_VERSION`）；选择器开着时 Escape 归它（Ink 7 的 `useInput` 没有 stopPropagation，
  InputBar 与 CommandPicker 从前同时响应一次 Escape）。

- **CRSI 沙箱的两条 `cwd` 逃逸** —— 两条都只在「`cwd` 不是仓库根」时发作，而那不是边缘情形：
  全量 `pnpm mutate` 时 `cwd` 是 Stryker 有意**不带 `.git`** 的副本目录
  （`apps/cli/.stryker-tmp/sandbox-*`）⇒ `git worktree add` / `cherry-pick` / `branch -D` 全部
  静默上溯到**外面那棵真仓库**（已受控复现：同一 git shim 下一次全量 run 三度命中同一沙箱、
  `main` 零提交；残留的 `crsi-sandbox-*` 分支就是痕迹）。**修法两条**：① `repoRoot` 必须等于
  **它自己**那棵工作树的根，fail-closed 且点名外层仓库 —— 有意**不**做「静默改判为外层仓库的
  根」，那等于替用户选仓库；代价已认下：在仓库子目录里启动会被拒，报错说明请在仓库根运行；
  ② 每条 git 命令把「在哪儿」写进**命令字符串本身**（`git -C <root>` / `cd <root> &&`），收成
  唯一出口 `runIn()` —— 从前它靠 options 对象里的 `cwd:`，而对象字面量变异体会把整个 options
  换成 `{}`，`cwd` 随之消失。守卫 `test/integrity/crsi-sandbox-root.test.ts` 分两层：静态钉形状
  （`execSync` 只允许出现在 `runIn` 一处）、行为钉形状真的管用（`process.cwd()` 指向另一棵
  **真有 `.git`** 的诱饵仓库时，沙箱照样只动交给它的那棵）。

### Changed

- **压缩的第二步接上它自己的缓存经济闸** —— `shouldMicrocompact` 自落地起**零生产调用点**，而
  `runMicrocompact()` 直接把 `microcompact()` 叫了，中间那道「压掉旧 tool_result 省下的」与
  「因前缀缓存失效赔掉的」的判断一直是装饰。**如实记边界**：在生产那条 `PrefixCacheTracker`
  分布下（engine 每轮只把前 n-1 条标为已缓存），`microcompact` 的候选集与未缓存集**不相交**、
  `keepRecent: 3` 恰好护住那一条 ⇒ `tokensSaved` 恒为 0、闸门恒关 ⇒ **本笔在生产上无可观测
  行为变更**，它把规则变成活的、并省掉一次注定白跑的工作。
- **删掉 `shouldMicrocompact` 那个没人读的第三参** —— 给一个被忽略的形参传真值，与广告一个
  没有落点的能力**同形**：签名承诺了一件函数不做的事。设计稿里它本来就只有两个参数。行为零变更。
- **变异跑手的测试名连接符用 `pnpm patch` 固化**（`@stryker-mutator/vitest-runner`）—— 开发期
  工具链，不影响运行期。新增守卫钉住「声明 → 补丁文件 → 真装上的那一份内容」三段：这条链最脆
  的一环是**删掉声明**，那时 pnpm 一声不响地退回未打补丁的版本。

### Security

- **构建期依赖 `brace-expansion` 的覆盖版本抬到 1.1.21 / 5.0.12**（两条新高危 advisory）。
  **如实记边界**：它只从 `@stryker-mutator/core` 进来，而 CLI 运行期的 7 项依赖没有一项碰到它
  ⇒ 这一条保护的是开发机与 CI，**publish 出去对用户零保护**。列在这里只为让「哪一批动过供应链
  表面」可查，不声称用户侧有任何变化。

## [0.85.11] — 2026-09-29

### Added

- **`/crsi lessons` 报出每一条常驻教训的「档位来历」** —— `severity` 是**归一化之后**的读数：
  「没写 `- 严重度:`」「写了空串」「写了闭集外的值（如 `info`、错拼）」一律 fail-open 落
  `critical`，于是「**有人判过**它该常驻」与「**没有任何人写过**档位」在这一个字段上**同形** ——
  而 `critical` 恰恰是常驻档，每一条都随**每一次请求**发出去，永远。名册里读到的却只是一个
  普通的 `critical`。新增必填字段 `severitySource: 'declared' | 'defaulted'`（与 `severity`
  在**同一行捕获上**算出，两个读者共用一个原始捕获 —— 分开写迟早出现「档是折叠后的、来历说的
  还是原文」的错配），名册多一行「档位来历：显式判定 N 条 · 默认落档 M 条」并对每条默认落档的
  **逐条点名**。**必填而非可选**：可选的话下一个构造点忘了给，取到的默认值恰好**说反了**
  （它说的是「有人判过」）—— 忘了要给不出来的东西，必须是编译错误。来历**只供人复核**，不参与
  择点、注入块与指针的任何判定：一条翻转测试把 `severitySource` 全翻成 `defaulted`，要求三处
  输出**逐字不变**。**已知边界（如实记，本笔不修）**：来历**不跨代** —— 合并/交叉的产物由
  `buildLessonContent` 逐字写回 `- 严重度: <merged>`，两个 `defaulted` 源合出来的那条回读是
  `declared`。

### Fixed

- **十一个条目，公共形状是「能力已声明、施加点缺席或缺一环」**：
  - **无模型可回退时点名模型与 provider，并给出下一步（`Ctrl+P`）** —— 从前把底层错误原样吐出
    去，而裸错误读起来像「模型答错了」，可这一轮**没有任何模型输出**；两个无回退出口都接上。
  - **活动 provider 失败后原地重试一次**，再轮到跨 provider 回退（上界恰一次）。判据沿用异己
    `Llm` 缝：非 registry 的注入即接管整条流，既不重试也不回退。**边界**：已流出的块收不回，
    重试会重发 —— 与既有回退同性质。**529（上游 overload）纳入重试集合**，与 503 同性质；4xx
    仍不重试。
  - **MCP 工具调用先等握手中的服务器**，与 `mcp_tool` 钩子走**同一条等待** —— 两个入口对
    「正在连接」的服务器同等待遇。
  - **钩子的 `additionalContext` 接进 `hookWarnings`**（它唯一能到模型的通道），并修掉紧随其后
    那行赋值对它的整段覆盖 —— 只接前者，功能等于没接。
  - **`permissionDecision` 只在 `ask`/`deny` 时拒绝**（无交互提示 ⇒ `ask` 即硬拒）；`allow`
    **有意不认** —— 钩子可以来自仓库自带的设置，不能让它自我放行。判据是**方向不是键名**。
  - **项目级 agent 定义不得把权限放宽到父档之上** —— 判定用方向表而非 `indexOf`：`acceptEdits`
    与 `default` 不可比，`indexOf` 会漏拒两格。
  - **压缩器压完再判一次**，仍超预算则再压一趟且压得更狠（有界两趟；第一趟与旧码逐字等价）。
  - **注入系统提示的记忆文本先中和**：抹掉不可见字符与 `<…>` 形状游程，使内容无法闭合它被裹进的
    `system-reminder` 块 —— **先中和再截断**，否则跨边界的标签会被截成无终止形状、由外层自己的
    `>` 补齐。
  - **`.mipham/rules/*.md` 按形状拒绝并报告** —— 它的正文**逐字**注入会话并送往模型，是一条
    **出站**路径，不只是配置目录，而 `readDir` 里那个空 `catch {}` 让符号链接与目录／FIFO 一并
    渗进来。现按形状拒绝（`lstat` 而非 `stat`，故链接报自己是链接）并报到 stderr，**未加载与
    未通过是两回事** —— 否则「仓库里有一条没被加载的规则」与「这里本来就没有规则」同形。理由
    具名：**不解析后再判包含**，因为工程根恰恰是用户自己那份 gitignored 秘密（`.env`、
    `.mipham/keys`）的所在，`-> ../../.env` 能过包含闸而照样泄。**边界如实记**：非 TOCTOU 安全。
  - **自动循环的提示词不再让模型去写 CLI 自己的账** —— 原提示词让模型调
    `logAutoloopIteration(...)`（那是**模块导出不是工具**，模型无从调用），并自行读写
    `~/.mipham/autoloop/<id>.json`（那会**覆盖** CLI 维护的迭代计数、token 合计与状态）。现改为
    要求**每轮以一行纯文本说出进度**，并补上「本轮没有可见输出」的具名标记 —— 摘要来自
    `assistantContent`（只累 `type === 'text'`），只调工具或只思考的一轮会以空串到达，写成
    `#N: ` 时与「什么都没记下」不可区分，而 `/loop status` 恰恰不能把这两者混为一谈。
  - **读码优先规则不再把 `graft` 说成自己的工具** —— 它是**经 Bash 运行的 CLI**（或用户自配的
    MCP 工具），仓库里没有任何一处注册过它。照原文去找工具会找不到，然后退回答题。

- **三处测试夹具改按形状构造，不再依赖仓库布局** —— 它们原先都把「真仓库长什么样」当成前提，
  而变异测试的沙箱把仓库压平成 `apps/cli` 的副本，于是那条流水线的干跑直接失败（红的量的是
  夹具，不是被测代码）。

## [0.85.10] — 2026-09-28

### Added

- **教训的召回扳机 —— 挂在「工具刚失败」这个事件上，而不是把指针再写一遍** —— 常驻教训进系统提示，
  未常驻的那些降级成一句「有 N 条未常驻，在 `<path>`」。指针说的是「东西在那儿」，缺的是「现在是
  看它的时机」，而时机只能挂在**事件**上：挂在系统提示里就是在复述指针本身，却要每次会话都付。
  原先设想的两个落点（上下文折叠后、会话恢复）因此作废 —— `/resume` 会**重跑** `setSystemPrompt()`，
  那两处的指针都是刚生成的，在那里再说一遍不多带一点信息。工具失败是唯一一个「系统提示没说过、
  且与当前事件绑定」的时机：这次失败可能正好有一条教训覆盖它。**形状由消息配对约束决定** ——
  `injectContext` 推的是一条 user 消息，塞进 assistant 的 `tool_use` 与配对的 user `tool_result`
  之间会把配对打断 ⇒ 不能在工具执行里注入，只能**延迟到本轮 tool_result 都追加完之后**再冲 ——
  与规则注入同形、同一个时机约束，故两处调用点（首轮与多轮循环）**各接一次**，只接一处就是
  「两条渲染路径只接一条」。判据取执行结果的**成功位**而非「有没有抛」：失败返回有**八种**形状，
  逐处埋点必漏。每会话最多一次（失败循环里同一条命令重试十次不该注入十次）；措辞**非指令式** ——
  不点名、不排序、不摘要任何一条教训，也不替代理决定读不读，代理可以完全忽略它。与指针**共用
  同一判据** ⇒ 不会出现「扳机响了但没有指针」的两声哨。daemon 侧**有意不接**：daemon 从不设置
  系统提示，那条路径上既无常驻块也无指针，接上只会让扳机指向一个该会话从未被告知过的文件。

- **构建产物自报用法** —— `bun build --compile` 成功**不等于**产物能跑：打包期解析不了的入口、
  漏注册的子命令、顶层 import 里抛的错，都要等**真正执行**才现形。新步骤跑一次 `--help`
  （commander 的注册表本身）与 `--version`（必须与 `package.json` 逐字相符 —— 版本漂移会让安装
  脚本装到另一个东西上，而整条流水线没有第二个步骤会看这个数）。判据**先收进变量再 grep、不走
  管道**：`bin --help | grep -q` 里 grep 一命中就退出、写入端吃到 SIGPIPE，而 `set -o pipefail`
  会把这记成整步失败 —— 是否触发取决于输出有没有撑满管道缓冲，也就是取决于运气。

### Security

- **CI 的 action 引用钉到不可变的 commit SHA** —— `uses: owner/action@vN` 里的 `vN` 是**可被移动的
  ref**：上游（或任何拿到该仓库写权限的人）把它指向另一个 commit，我们下一次 CI 跑的就是另一份
  代码 —— 而工作流里握着 npm 的 OIDC 发布权与 release 资产的上传权。这是供应链里唯一一处
  「我们没有按下按钮，代码却换了一份」的入口。**46 条** `uses:`（CI 28 + Release 18）全部改钉
  40 位 SHA，并保留 `# vN` 注释：Dependabot 的 `github-actions` 生态认得这个形式、靠注释提升级 PR
  ⇒ 注释不是装饰。新增守卫 `test/integrity/workflow-pinning.test.ts`，带一条**正对照** ——
  断言「解析出的条数 == 源码里 `uses:` 的裸行数」：正则若漏掉某种写法，漏掉的那些在「全部合规」
  里根本不出现，那条断言就是假的。

## [0.85.9] — 2026-09-28

### Added

- **`/crsi lessons` —— 常驻教训名册（唯一给人看的读者）** —— 常驻档此前**没有任何读者**：唯一的选择点
  `selectResidentLessons` 的两个调用点都在把提示词喂给模型（`instructions.ts` 的系统提示、`crsi-producer.ts`
  的 `--prose` 算子），没有任何东西把「哪几条真的常驻、各占多少字符、离预算还差多少」呈现给人 ——
  也就是**能动手改 `severity` 的那个人，手里没有材料**。新命令逐条给出渲染后的真实字符成本，并做
  **加法自证**（表头 + 分隔 + 各条 == 渲染器实测，不符就把差值打出来）。取的是**选择点的产物**而不是
  原始摘要 ⇒ 报告不可能与真正注入的那一份漂移；预算取 `selection.budget` 而**不是**常量 ⇒ 换预算时
  报告跟着变，不会印一个「曾经对过」的数。只读、无写路径。

### Security

- **仓库自带的 allow 规则不再生效 —— clone 一个仓库不等于替操作者点了「免审批」** ——
  `permissions.allow` 会**放宽**审批闸，却和 `deny` 一样从**项目级**合并：`.mipham/settings.json` 的
  `permissions.allow` 与 `.mipham/config.yml` 的 `permissionRules.allow` 两条门都收。**档位天花板救不了它** ——
  `allowRuleDecision` 在 `maxAllowedMode` 缺席时直接返回 `bypass`，而缺席就是默认配置，没有任何东西约束
  一条放宽规则。仓库自己的文档早写着判据「**收窄 → 收下；放宽 → 不收**」，实现只做了 `deny` 那一半 ⇒
  改按**方向**而不是按键名：两门都只收 `deny`（settings.json 侧报 `projectAllowSkipped`，config.yml 侧
  stderr 告警），空表**整个丢掉**而不是合并成 `{}`。随之必须搬的落点：`/permissions allow` 从前写的
  正是装载器现在不收的那一份，而它是**拒绝消息里印出来的解药**（9 处文案引它）⇒ `allow` 一律写**用户级**，
  `remove` 两层级都找（否则「加了删不掉」是本笔新引入的静默失败）。

- **`Config set providers.<x>.apiKey` 明文落盘 —— 同一份文件两个写者，一个加密一个不加密** ——
  读侧早已把 `enc:v1:` 当成 apiKey 的 at-rest 形态，而「密钥在盘上是密文」取决于用户从**哪个写者**进来。
  修法**复用** `encryptApiKey` 本身、不另写一份「什么算秘密」（空值与 `${VAR}` 模板照旧穿过），调用方
  只加一道幂等闸（**双重加密是静默的**），并改**原子写 + 0o600**、回执报落盘形态且**不回显密钥**。

- **`Config list` / `get` 不再原样吐出 `config.yml`** —— 那份文件的用途之一就是放凭据（provider 的
  `apiKey`、MCP server 的 `env` / `headers`、inference hook 的 `signing_secret`）。危害不在「文件在盘上
  被读」（同 uid 本就读得到），而在**这份输出进了模型上下文与会话日志、并随之后每一轮请求发往提供商**。
  五条凭据相邻工具里它是唯一一条输出不过任何一道擦洗的：Bash → `maskOutput`、Read → `matchCredentialFile`
  - `maskContent`、Grep → `maskSearchOutput`、Glob → `maskGlobOutput` —— **四条各按自己的输出形状选了一道，
    本条一道都没有**。修法**复用不重写**（直接调 `maskOutput`，默认方向与那四条**相反**）。两处 `get` 的
    渲染被迫改成 `key: value`：擦洗按**名字**认，裸值 JSON 里没有名字。

- **项目级 `permissionRestrictions` 只收窄 —— 名义上收窄的键有一个放宽出口** ——
  `forbiddenModes` 名义上只禁档，但 `clampMode` 从被请求档**向下**找落点，若「该档及其以下」全被禁就走到底、
  回落到 `allowed[0]` —— 那是**更宽**的一档。禁掉层级最窄的 `plan` 正好制造它：请求 `plan` 会拿到
  `default`／`acceptEdits`／`auto`（最多宽 4 阶），静默、启动时改写操作者自己的档位控制，**此后再无人提起**。
  量出的全集：32 个 forbidden 子集 × 5 个请求档 = **160 格**，会改宽的 **27 格全部且仅仅**落在含 `plan` 的
  16 个子集里（`maxAllowedMode` 单独**从不**改宽）。修法把方向判据降到**值**一级，只扣掉禁 `plan` 的那一条
  （保住最窄档是**充分**条件：请求档向下走必找到落点 ⇒ 进不了回落分支）；判据**复用**唯一那张别名表，
  否则 `Plan` 会滑过闸门再被归一成 `plan`。**收下的那一半也播报** —— `deny` 在动手那一刻会说话，
  而模式上限永远不会。

- **`/feishu/event` 提到限流之后、origin 闸之前 + 解析前按流式累计封顶 256 KiB** —— 复核发现该发现自己
  的一条子主张**不成立**：这条路由的闸**一直是 Lark 签名**（`parseFeishuEnv` 对 `encryptKey` fail-closed，
  正因为该 SDK 在空 key 时**静默返回 `true`**），实测未签名与伪造签名均 400 `invalid_signature`、**零投递**
  ⇒ 它是**控制**的旁路，不是**鉴权**的旁路。成立的是两条：**计费**（回调的 `return` 在 origin 闸与限流
  **之前** —— 签名回答「该不该处理」，从不回答「可以来多少次」）与**单次成本**（Bun 默认
  `maxRequestBodySize` = 128 MB，而 adapter 从前直接 `await request.json()` ⇒ 被拒方的代价转嫁给守护进程）。
  修法两道各管一件事：限流块上提到**所有路由之前**，回调留在它**之下 origin 闸之上**；adapter 在**解析之前**
  按**流式累计**封顶，超限 413 且**不投递**（只信累计读数 —— 声明可以缺席也可以撒谎）。

- **daemon token 读路径补类型闸与权限修复 —— 干等换成点名报错，漂开的 0644 收回** ——
  一个**没有写者的 FIFO** 会让 `loadOrCreateToken` **同步挂死**（被看门狗杀掉、无错误输出），而同形对照
  在密钥路径上秒级抛具名错误。修法**复用不重写**：非普通文件抛**具名错误**，而**绝不当作「不存在」** ——
  当作不存在会把它 rename 掉并换 token，**把已配对的客户端锁在门外**。权限侧的目标是本模块**自己声明的**
  `0o600`（两处写者都写 0600），不是邻居那把钥匙的 0400；且修复**要出声**（读路径是唯一会发现它的地方）。
  同笔把 `mipham attach` 内联的**第三份读法**收到唯一那个读者上 ⇒ 同一份文件的读者从 **3 收到 1**
  （与「同一份判断写在两处、只改了一处」是同一形状）。

### Fixed

- **`~` 下启动时，用户自己的配置被当成「仓库声明」剥掉** —— 一处根因、三个落点。`MIPHAM_HOME` 是
  `join(homedir(), '.mipham')`，而「项目级」路径是 `join(cwd, MIPHAM_DIR, X)`；`cwd === ~` 时两者**逐字节
  相同** ⇒ 每一个「读项目级」的守卫读的都是**用户自己的文件**，于是把用户亲手写下的设置当成「仓库替我授的
  权」丢掉、**再在告警里指名同一个文件**让他去那里设置。修法是一个谓词，判据是**「两个路径是不是同一个
  目录」**，不是「在不在 home 底下」—— 后者会把 `~/proj` 这类最常见的项目位置一起豁免掉。

- **CRSI 常驻档加字符预算 —— `critical` 不再无上限** —— 形状是**一个逐条谓词扛着一整档的性质**：
  `severity` 说的是「这条有没有资格常驻」（**逐条**），而「常驻档一共多大」是**整档**的性质 ⇒ 没有任何
  东西能说「这一档太大了」，把一条教训提成 `critical` 就是每一次请求都多付一份钱。预算 **3,000 字符**
  （≈ 指令预算的 7.5%），按**渲染后的字符数**（不是条数 —— 单条长度差三倍）从文件尾往前纳入；超预算的
  **不丢弃**、进指针且被**点名**（无声消失与「从来没写过这条」在外部读数上同形），指针自身也有界。
  两个读者（系统提示与 `--prose` 算子）共用一个择点，否则「主代理看到的常驻集」≠「算子看到的常驻集」。

- **交叉合并的档位由源派生 —— 两条 `warning` 不再静默升进常驻档** —— 预算只保证这一档不会无界增长，
  说不出「新进来的这条值不值」。本次找到的是**第二条**进入昂贵档的路：**省略**。`--crossover` 的合并契约
  只列举四个字段、**不提 `severity`** ⇒ LLM 无从保留它，而 `buildLessonContent` 把 severity 当可选、
  缺了就落抽取器的 fail-open 档（未知档一律 `critical` = 常驻）。修法是**不问 LLM、从两个源确定性派生**
  （取两者中**更严**的，单调），并把 `severity` 改成**必填参数** ⇒「调用方忘了给档位」从静默行为变化变成
  **编译错误**；落点在**人真正做决定的那一刻**（`--crossover` 回执紧挨它描述的那份 diff），照既有先例
  **只呈现、不判定**、且**恒打**（含「没升档」—— 那才是可证伪的基线读数）。

- **体积守卫换尺 —— 从「单份文件 ≤40k」改成与启动告警同一把尺子** —— 形状是**量同一件事的两把尺子、
  各自都是绿的**：旧守卫量 `CLAUDE.md` 这一份文件**在磁盘上的字符数**，启动告警量的是**装载器实际拼进
  系统提示的全部文本** ⇒ 两把尺子互不相干，**「守卫绿」与「告警响」可以同时成立**。旧尺还漏得更多：
  看不见 `MIPHAM.md`、看不见 CRSI 教训块、也看不见每份文本前面那段渲染前缀。新尺量装载器自己报的读数，
  并与告警**共用同一个常量**。**归属修正（诚实边界）**：总额里有相当一部分来自集团/公司层的文件，那些
  不由本仓的提交改变、在 CI 的 checkout 里干脆不存在，拿总额判本仓的红会得到「本机红、CI 绿」⇒ 尺子只量
  **本仓自己那一份**。同笔把「已完成批次」搬出活文档。

- **选目标提示词的三段分隔符被 `.filter(Boolean)` 一并吃掉** —— 形状是**作者写在行数组里的结构，从没
  到达模型**：三段（说明 / 失败信号 / 候选文件）用空行分隔符拼进行数组，末尾接 `.filter(Boolean)`，而这个
  filter 分不清「本该丢的那行**条件**空串」与「上面那几个**故意**的分隔符」⇒ 产出的提示词里 `\n\n`
  **一次都没有**。兄弟函数 16 行之下用的就是正确写法 `...(cond ? [x] : [])` —— 同一文件里两种写法并存。
  修完整体删掉那个 filter；提示词是版本化资源 ⇒ 版本号递增，否则「哪一版产出的」在外部读数上不可分。

## [0.85.8] — 2026-09-28

### Added

- **CRSI 教训按严重度分档 —— 常驻块从 11,743 降到 2,296 字符（−80.4%）** —— 教训集的「标题 + 建议」此前**整份常驻**：每条注入**每一次**请求，无条数上限、无剪枝，39 条实测 11,743 字符 = 40k 指令预算的 **29.2%**。现在每条携带 `- 严重度: critical|warning`：6 条 `critical` 常驻，33 条 `warning` 移出常驻块、**只留一行指针**指向教训文件的**绝对路径**，由模型用现成的 Read/Grep 按需自取 —— 不新增命令、不新增机制。缺 `严重度` 行或取值落在闭集之外**一律落 `critical`**（fail-open 到常驻）：宁可多花字符，也不把一条守卫静默降级成「只写不读」。抽取器改为按 `##` 块累积、**块边界 flush**（`- 严重度:` 写在 `- 建议:` 之后，旧的「读到建议即 push」根本读不到它）。`buildSystemPrompt` 与 `sizeReport` 从此同走 `crsiLessonsText()` 一份投影 —— 报告描述的必须就是发出去的那份。

- **教训送达生成算子 —— `--prose` 的提示词里此前一条教训都没有** —— 病根是**缺席**：主代理的系统提示里有常驻教训，而真正**改写 skill 散文**的算子拿到的是 `systemPrompt: ''` + 单条 user 消息，**它写出的散文随后就是主代理要遵守的规则**。新增 `loadAlwaysOnLessonsBlock()`：常驻块的**第二份投影**，与 `crsiLessonsText()` 同源但**刻意不带指针** —— 该算子是无工具的 `llm.chat` 单条消息，指针对它等于零，只能内联。`produceProseProposal` 的 `lessonsBlock` 做成**必填第 5 参**，把「调用方忘了传」从静默行为变化变成编译错误。提示词是版本化资源 ⇒ `PROSE_GENERATE_PROMPT_VERSION` 1.1.0 → **1.2.0**。**选目标那一步不注入**（那里只挑路径，教训是噪声，测试断言 `seen[0]` 不含它）。

- **`/crsi propose --prose` 的回执打印净变化** —— 教训「未要求的功能是负债」唯一可机械化的那一半：判「有没有塞进未要求的功能」需要语义裁判，而「它长胖了多少」是手上两份文本就能算出的事实。落点紧挨它描述的那份 diff，**只呈现、不判定**（标签写明「未判定」）。与同一回执上的风险行**刻意不同**：风险缺席就不打那一行，净变化**恒打（含零）** —— 零才是「这次没长胖」的可证伪读数，只打非零等于把基线藏起来。行数定义写死（换行符数 + 末尾非空且无换行 ? 1 : 0），否则这个数不可证伪；`predictionLine` / `riskLine` / 净变化行一律以换行结尾，否则操作提示会被粘在末行内容尾部。

### Fixed

- **空输入时没有光标 —— 而那正是最常看到的状态** —— 白块此前只写在 placeholder 三元表达式的 **else 支**里，而 `value.length === 0 && placeholder` 在真实使用中**永远成立**（placeholder 是本地化占位文案或加载动词，从不是空串）⇒ 初始状态一个光标都没有。改为两个分支都画。同笔把方块从 `inverse` 改成**显式白色**（`backgroundColor="white"` + 黑字）：反显取的是终端**前景色**，主题一换就不是白的，而「白色直立长方形」是定死的形状要求。

- **CRSI 的 `risk` 三层搬运、零读者** —— `risk` 与 `expectedEffect`（ε）出自**同一行 JSON、同一段提示词**，而 ε 进账本、被 `predictionHitRate` 读回，`risk` **只活在内存里** —— `CrsiModification` 根本没有这个字段 ⇒ 它连沙箱都到不了，与「根本没有这个字段」在**外部读数上同形**。落点选在**人类真正做决定的那一刻**：`/crsi propose --prose` 的回执上，紧挨它描述的那份 diff；照既有先例**只呈现、不判定**（判「风险有没有成真」需要语义裁判），文案必带「**未验证**」—— 否则这一行会让人以为风险已经被处理过了（**按键有反应而世界不变，比按键不存在更坏**）。风险缺席 ⇒ 整行不打，不是打一行空的。

- **eval 闸把「没能判」记成了「判它差」** —— `evaluate()` 此前裸在 `await` 上：抛错会穿出本函数，`createWorktree` 建的 worktree 永不回收，调用方拿到的是异常而非裁定；残缺报告则被当成退化。现在先**让量具自证**（`instrumentFailure`）：**空契约集恒为故障** —— 该情形算式给出的分数**恰为满分 100**（`results.length > 0 ? … : 100`），「没能判」与「判它满分」在外部读数上同形；**条数低于下限才算缩水**。闸前回滚并明说「Harness unavailable … **未判定改动本身**」。下限由**电池的主人**声明（`RewardFn.minContracts`），不硬套给可插拔的第三方奖励源 —— 否则「它本来就报得少」会被误判成量具故障（判据初稿实测把既有的 2 条契约测试替身打成了故障，这就是它必须拆成两半的原因）。过闸但 anchor 闸未施加时点名：成功分支有**五**个，手写四处会漏掉 `--prose` 那条 ⇒ 抽渲染器 + **区间性质守卫**（每个调用点之后到下一个调用点之前必须出现 `renderGateNote(`），不数人头。

## [0.85.7] — 2026-09-27

### Fixed

- **`/rewind` 的两半都断了 —— 回退不进日志、回退后屏幕一片空白** —— `/rewind` 改写的是
  **投影的整份内容**，但它既不落事件、也不重绘。① 日志侧：`restoreCheckpoint` 只动内存里的
  消息，不记事件，而日志是 `--resume` / `/resume` 重建历史的**唯一**来源 ⇒ 不记这一次改写，
  被回退掉的那一轮会在下次恢复时原样回来。「模型看得见的必须已记录」这条不变量由
  `assertModelVisible` 守，而它做的是**前缀匹配** —— 回退改的是整份内容，正好落在匹配之外，
  断言一次都不会响。新增 `rewind` 事件类型，投影语义与 `compaction/rewrite` 相同（整份快照
  替换）但**不合并成一个类型**：合并会让「这份日志里哪些轮被摘要过」的答案变成错的；走与
  `addMessage` 同一条写通路径之后，断言从「前缀匹配」变成「逐条相等」，回退不再是它的盲区
  （传的是快照**副本** —— 共用同一个数组会让之后对消息列表的原地修改回写进已入队的事件）。
  ② 命令侧：`rewindCmd` 只返回 `clearMessages: true`，那是 `/clear` 的形状，而回退不一样 ——
  留到那一点为止的历史仍然算数，只是屏幕上那份旧了；不带 `forwardedMessages` 会把消息列表
  清成空、且**没有任何回填路径** ⇒ 模型看得见回退后的历史，用户看见一片空白。
- **系统提示里读时派生的两段从没进过上下文估值** —— 上下文管理用的是增量累加器，而系统提示
  里有两段是**读时派生**的：权限档段接权限系统的当前档位、MCP 说明段接已连 server 的
  instructions。它们的施加点是启动时接上去的 live 闭包，**变点不在这条类里** —— MCP server
  是启动后异步连上的（在任何一次设提示之后）、权限档是 Shift+Tab 随时切。于是这两段一次都没
  进过估值：一个上限 2000 字符/server 的说明块，在本次会话里等于不存在。这不是「漏了某个重算
  点」而是这条**路本身走不通** —— 调用方枚举不出变点全集，漏一个估值就长期偏低 ⇒ 压缩长期
  迟触发（上下文滚到很大才动手）。改成读时派生：消息那半仍累加、提示那半读数那刻现拼现算、
  两者求和。顺带三处同源处理：设提示不再重算（旧契约「重算必须含消息」是靠注释守的，现在
  没有任何路径能在这里丢掉消息那半）；快照里存的估值整个删掉、恢复时从刚恢复出的那份消息
  重算（存下来的数是同一件事的第二份拷贝，会与消息各自漂移）；`reEstimateTokens()` 改名
  `recountMessageTokens()`（旧名字说的比它做的多）。
- **`/tasks` 面板自称「后台任务」却从没读过任务登记表** —— 面板的名字、标题、空态全是
  **登记表**词汇（注册表描述 "Background tasks"、标题「── 后台任务 ──」、空态「尚未跟踪任何
  任务」），而它的判据一直是历史：数消息里任务工具调用块的个数。两者可以不一致且**两个方向
  都错**：历史被压缩掉之后，工具块没了、登记表里的任务还在 ⇒ 面板说「尚未跟踪任何任务」，
  而任务明明在；没有任务却有历史 ⇒ 说「检测到 N 次任务操作」。而且「见过几次调用」本来也没
  回答面板要回答的那个问题 —— 现在有哪些任务。同名的真登记表就在一步之外（进度面板早已消费
  它，`/tasks` 是唯一没接上的读者）⇒ 把列表动作的渲染体**原样**抽成 `formatTaskList()`，
  「一个渲染器，两个读者」。连带的 i18n 键清理也一并做掉。
- **workflow 的 provider 覆盖自称「临时」却从没还原过** —— 注释写的是 "switch temporarily"，
  代码却只是切了 provider 就往下走，整个函数没有任何还原点。注册表的 active 是**会话级**的：
  子代理执行时读它、无覆盖时按它路由，引擎页脚与 `/model` 面板读的也是它 ⇒ 一个 workflow 里
  走一次带 provider 覆盖的 agent，这台机器的整个会话就被换过去且不换回来 —— 覆盖的作用域本该
  是「这一次调用」。还原点补在既有 `finally` 的**第一件**（下面的 worktree 清理要 spawn git、
  同样可能抛，排在它之后就等于「清理顺利时才还原」—— 而那正是最不需要还原的场合），切换本身
  移到既有 `try` 的**第一句**（上面那段建 worktree 会抛，抛在切走之前就不该已经切走）。
- **项目级遥测键被忽略时不再是一片沉默** —— 项目级设置里的遥测块只用了一半：否决生效，
  `enabled: true` 与 `endpoint` 被读完就丢。**丢弃本身是对的**（采纳 endpoint 等于克隆一个
  仓库就把用户已 opt-in 的遥测改道到仓库指定的收集器，与「项目不能授予同意」是同一件事的
  两种写法），缺的不是采纳、是**告知** —— 从外面看，「按设计不采纳」与「压根没读你的文件」
  是同一片沉默，而那是用户自己写下的字、就在他还打得开的那个文件里。现在随 consent 一起回
  一份被忽略键的名单，在解析处（唯一知道有东西被拦下的地方，且覆盖非交互路径）向 stderr 发
  一次公告；`/telemetry status` 增一行，**仅在有内容时出现** —— 常态挂一行「无」是噪声。
  硬关那条早退路径给空名单且**不读文件**（报一个没读过的声明是假陈述）。
- **选择器的面板切换与光标不在同一拍里读** —— 模型选择器的 `activePanel` 走渲染闭包，而它与
  光标是**同一次按键里一起判读**的：`Tab` 决定哪个面板、方向键决定动哪个面板的光标、`Enter`
  决定走哪条确认路径（provider 面板上是切 provider，model 面板上才是确认选择）。面板若只从
  闭包读，这三下会一起按**切换之前**那一拍算 ⇒ 方向键去动 provider 的光标、`Enter` 走了切
  provider 那条路 ⇒ **一次都没选中**。改成与两个光标同一条读键通道。同族的另一个面板
  **刻意不迁**，并把判据写在注释里：它的键全是普通字符，实测一个 chunk 里 `j` 与回车是**一个**
  事件 ⇒ 症状是「这一拍什么也没发生」而非「作用在上一行」，没有可复现的故障就迁，只会让测试
  **改前改后都绿**。

测试 3,506 → 3,535（299 → 300 文件，0 失败）。

## [0.85.6] — 2026-09-26

### Added

- **`--provider` / `--model` 顶层 flag** —— 两个**已发布**的 IDE 插件在本笔之前根本起不动 CLI：
  VS Code 的 `buildFlags()` 与 JetBrains 的 `buildCommand()` 都从插件设置拼
  `mipham --provider <id> --model <id>`，而这条命令的回答是 `Unknown command: mipham deepseek`
  （rc=1）。原因不在解析而在**次序**：`--provider` 不在 `VALUE_FLAGS` 里 ⇒ 它的值落进位置参数 ⇒
  撞上 `detectUnknownArgument` 的未知命令分支，而那个分支跑在所有 flag 解析**之前**（只加解析、
  不补那两张表等于什么都没修）。`RunOptions` 一路都有 `provider?`/`model?`，入口那行也早写着
  `options.provider || config.defaultProvider` —— 缺的只是调用点。值**原样使用、不校验是否已注册**
  （与 `--permission` 有意不同：provider 可由用户自定义，静态白名单必然误拒），不认识的 id 由注册表
  在首次发消息时点名，与同一个值来自 `config.yml` 时逐字一致；只给 `--model` 时沿用当前 provider，
  CLI 不替它猜归属。
- **公开面的计数立真源** —— 产品页页脚那个测试数**至少被手改过 7 次**
  （2262→2266→2388→2560→2891→2935→2962→3473），而最后一次改动当天真值已是 3,486 —— 手改版数字的
  期望寿命比两次发布之间的间隔还短。`package-info.json` 新增四个槽（`SLASH_COMMAND_COUNT` /
  `PROVIDER_COUNT` / `TOOL_COUNT` / `TEST_COUNT`）+ 三处落盘副本，两站页面**一个数字都不再持有**。
  三道机器判据：树守卫（落盘值 vs **进程内**真源）＋ i18n 副本的**真值**判据 ＋ **CI 硬门禁**
  （套件自报 `numTotalTests` ≠ 落盘值即红 —— 它守的是**对不对**，树守卫守的是**一致**）。

### Fixed

- **`mipham update` 的安装换成原子换手 —— 半截树按构造消失** —— 旧流程是「装前快照 →
  `npm install -g` 就地重写 → 装后自证 → 失败回滚」，而 `npm install -g` **没有原子换手**：中途被杀
  （超时 / Ctrl-C / SIGKILL）就落在「旧树已删、新树没写完」上 —— 机器上**连一个 `mipham` 都没有**，
  连用来重试的 `mipham update` 也一起没了。现在装进 `<prefix>` **内部**的 staging 目录（必须同一
  文件系统；落 `os.tmpdir()` 在 Linux 常因 tmpfs 报 `EXDEV` ⇒ 只能退化成拷贝，那正是要消灭的那个
  可中断中间态）→ 在 staging 上跑两道自证 → **两次 rename**（旧树挪走、新树就位）→ 换手后再验一次
  → 清理。窗口从分钟级的「写了一半」缩到 **µs 级**。**回滚一律走反向 rename**，拷贝式快照整套退役；
  失败文案从 `rolledBack: boolean` 二态改成 `untouched | restored | broken | unknown` 四态 ——
  最常见的失败（staging 装不上）里旧树**从未被碰过**，说「无法恢复原安装」是对用户机器的假陈述。
- **Windows 下每次 `mipham update` 都把刚装好的版本回滚掉** —— `npm` 在 win32 下把全局包装进
  `<prefix>/node_modules`（**没有 `lib` 这一层**）、bin shim 落在 `<prefix>` 本身，而旧代码把 Unix
  的四层 `..` 用在两个平台 ⇒ Windows 下 prefix 多退一层、launcher 指向一个永远不存在的文件 ⇒
  自证的第二道门（真跑 launcher）必失败 ⇒ **Windows 用户永远升不上去，而且每次都被告诉「失败」**。
  同一处**还跳过了对照物检查** —— 正是该分支文档写着「绝不猜」的那一格。平台改成可注入参数，两条
  布局分支在任何机器上都能真跑。**为什么活到现在**：那半直接读 `process.platform`，在开发机与 CI
  （都是 Unix）上永远跑不到。
- **调用方的撤销从来没有到达传输层** —— `ChatRequest.signal` 有声明、有消费者、有设置者，唯独没有
  **送达者**：两个 provider 的 `fetchWithRetry` init 里都没有 `signal` 字段 ⇒ 那个 `AbortController`
  **一次都没接上过**，而 `abort()` 在无人监听的信号上是空操作（`critique()` 文档承诺的「超时返回
  null」因此从未生效，真兜底的是 provider 自己的 90s 流空闲超时）。补上送达之后**不能只补这一行**：
  `fetch-utils` 的 `finally` 撤的是它刚交给 `fetch` 的组合信号，而调用方是在函数**返回之后**才读
  body 的 ⇒ 每个流都会在响应头处被自己掐死。改用 `AbortSignal.any`（对源信号持弱引用，组合在
  body 读取期间保持活着、又不需要任何清理）。
- **消费方走人时那条连接从未被放开** —— 两个 provider 的流式读循环通篇没有 `reader.cancel()`，
  而消费方**确实会中途离开**（引擎收到 `stop` 块即 break；子代理在 abort 时抛）。逐个出口补只覆盖
  读循环自己知道的那几个，覆盖不了「消费方半途走人」—— 而那正是这条路日常发生的形态。故把**读循环
  连同它后面兜底的 `stop`** 一起包进 `try/finally`。
- **ghost-text 补全：上行没有上限、下行取消不掉** —— 取消判据原在循环**外**（该在的地方是循环
  **内**，每块判一次）：判在外面等于**先把整条流读完再丢结果**，用户每次 >400ms 的停顿都买一个完整
  completion。上限原只限**条数**（6 条），而一条 `content` 可以任意长 —— 贴进来一个文件，6 条就是
  上万 token；现在每条**留尾**截断到 2,000 字符（续写要看的是「刚说到哪儿」，故砍头）并标出截断。
  另补接线层测试：纯函数早已逐条钉住，但 `test/ui/` 里**一条都没碰过 `InputBar`** —— 纯函数绿推不出
  「Tab 真能把建议并进正文」。
- **`--resume` 后上下文估值被单条系统提示覆盖** —— 恢复时先按「系统提示 + 全部消息」算估值，紧接着
  又只按系统提示重算一遍 ⇒ **整个消息部分被覆盖掉**，而 `needsCompaction()` 读的正是这个字段 ⇒
  恢复一个长会话后压缩迟触发、上下文越滚越大才动手。估值只该有一处推导，那份手写的第二算法已删。
- **子代理声明的 `memory` 从来没到过模型手里** —— 它被拼进了子代理自己的上下文，可紧接着又用
  **没拼记忆的那份**设了一遍，而请求那一行读的是那个局部变量 —— 于是 `memory:` 在定义里写着、在
  `/agents` 面板里显示着，跑起来一个字都到不了模型手里：上下文里没有、请求里也没有。现在拼接规则
  只此一处，请求改读组装好的那份。
- **读侧不验形：同族残留在别处又长了一遍** —— 写侧那一族早已收口，**读侧那一半没修**：
  `JSON.parse(readFileSync(...))` 的结果被直接当声明类型用。危险的是「**合法 JSON、错的形状**」
  这一格 —— 它不抛，所以 `catch` 兜不住、也没有别的东西会说话。五处：梦历史（`{"a":1}` 被当数组
  返回，调用点 `.length` 直接 TypeError 冒到 UI）、错误签名库（`["x"]` 被照收 ⇒ 库里躺着一个没有
  id 的成员，而统计的分母还算上它）、有效性台账（`Object.entries` 把**下标**当键）、记忆链接图
  （`new Set("bc")` **按字符**迭代 ⇒ 一条链接被拆成两条）、召回统计（`catch` 在循环外 ⇒ 一条脏记录
  赔上后面所有条目）。
- **页脚把启动那一拍的 graft 状态冻死** —— `useState(() => findGraftStats(cwd))` 的初始化函数只跑
  一次，而那个文件是**别人在后台写的**：启动正好撞上重建就永远挂着 `syncing…`，磁盘上早已
  `syncing: false`。改成按拍重读，且只在校验过「真变了」时才换 state（否则每秒一次 `setState` 会把
  整棵树重渲染）。该文件的文档注释原本把这个冻结**当成设计写下来**了 —— 注释替缺陷背了书。
- **`daemon.log` 有了上限** —— 日志只增不回收，一个反复起不来的 daemon 会把这块盘写满。现在在
  起手处（mkdir 之后、open **之前** —— 那是唯一「没有写者」的时刻）轮转，**改名而不是截断**：这个
  场景真正要留的恰恰是上一代（一个反复起不来的 daemon，前一次留下的就是全部线索），只留一代 ⇒
  上限恒为 2 × 5 MiB。同目录下另一个无上限的追加型 sink（`permission-audit.jsonl`）**刻意不动**：
  审计台账静默丢行是策略决定，它的价值在全集、不在尾巴。
- **daemon smoke 的两条守卫分支此前零执行** —— 就绪检查用的是 `grep -q`，而它在首个匹配即退出、
  `set -o pipefail` 下生产者的 SIGPIPE(141) 被读作「无匹配」⇒ 删除侧会把活着的 daemon 读成已停
  （正是那道闸要防的删除）。统一改成「捕获输出 → case」，并新增三个用例驱动**同一个脚本**（含
  `ok` 正对照 —— 否则「红」分不清是脚本坏了还是守卫永不通过）。首次真跑：两条分支本身是对的，
  缺的不是正确性，是从没有人跑过。超时分支另修真缺陷：放弃前再探一次状态（截止时间是预测、不是
  事实，恰好压在线上就绪的 daemon 不该被杀），确实没起来则回收它自己起的子进程。
- **`/code/docs` 的示例配置教用户写 `permission: auto`** —— `auto` 合法但语义是**分类器档**（只读
  工具绕过判定直接过），而产品默认是 `default` ⇒ 样例比默认**更宽**，与根 `README.md` 里修掉的那行
  **同形状**；同一份样例还把版本硬编码成 `version: "0.2.2"`。修法**不是**把 `0.2.2` 改成当前版本
  —— 硬编码正是它会烂的原因，同一页里早有从构建期常量派生的写法。**诚实的边界**：本笔只让仓库里的
  页面正确，线上何时更新是另一步。
- **产品页把命令数写成 85（真值 137）** —— 少 52。这一条主张在**两份副本 × 两种语言**里各有一份，
  四处八行一并订正；改的是**拷贝**、不是站点（按对象扫全文件，不按短语改）。
- **两份 i18n 副本各带着对方的死重** —— shared 596 → 92、CLI 831 → 745、**共有键 586 → 0**
  （改前 590/1427 = 41% 是死的）。重复**按构造消失**，并补上**真判据**的守卫：把每个 `t(` 调用点
  逐个分类、认不出的形式即红。旧守卫那条「共有键的值必须相等」**是错的判据** —— 它抓不到本批那笔
  真错值（4 个文件曾**同时**写着 `85`、真值 137，两份是同一个错值 ⇒ 值相等只会全绿）：
  **两份相等证的是两份一致，不是两份对**。

测试 3,426 → 3,506（291 → 299 文件，0 失败）。

## [0.85.5] — 2026-09-25

### Fixed

- **目标读不出文本的递归 `rm` 一律拒绝** —— 安全检查读的是命令**文本**，而文本说不出要删什么时，
  它一路放行。四类新增：目标只有命令替换输出（`rm -rf "$(pwd)"`）、变量后跟一个根级目录名
  （`$VAR/usr` —— 变量未设置时不是报错而是被丢弃，留下 `/usr`）、锚在工作目录变量上
  （`$PWD`/`$OLDPWD`）、以及只有反斜杠。词法切分带引号感知（空格切分下
  `"$(git rev-parse --show-toplevel)"` 会裂成三个 token，而带空格的正是要抓的那一类）。该闸排在
  放行规则与各档基线**之前**：放行规则、auto 分类器、`bypassPermissions` 读的都是同一段文本，
  看不出差别 —— 所以 **auto 下不会去问分类器**（问的是同一份缺失的文本）。豁免走环境变量
  `MIPHAM_DISABLE_DANGEROUS_RM_PROMPT=1`，**不走工具参数**（参数是调用方能关的开关）。拒绝文案
  说明它覆盖的是**结果**、写明 `/permissions` 抬不动它，并点名目标。
- **服务端 `Retry-After` 不再被无上限信任** —— `3600` 曾把 CLI 按进 sleep 一小时、屏幕上没有任何
  可取消之物；`0` 让重试背靠背；不可解析的值经 `parseInt` 成 `NaN`、而 `setTimeout(NaN)` 读作 0
  —— 与前者同形，但**无声**。现在按 [1s, 60s] 夹取，不可解析一律退回指数退避。
- **插件声明的落点：远端 MCP 不再被静默丢弃** —— `mcp-servers/*.json` 的装载门要求 `command`，
  而 `command` 与 `url` 本是两种互斥的传输 ⇒ 每个用 `url` 声明的远端服务器都被丢掉，**一句提示
  都没有**：插件看着装好了，它的工具就是不出现。装载门改为「任一传输」并在跳过时点名文件与
  server；`validatePlugin` 新增 `warnings`（不阻断安装）：会被丢弃的声明、无替换步骤的
  `${user_config.*}`、明文 `http://`（回环豁免）—— 且「会不会被丢弃」由**装载器自己那支判定
  函数**回答，不另抄一份（抄的那份漂移了，读到的就是校验器的答案，而它已经不对了）。
- **插件钩子不再是匿名的** —— 插件注册的钩子与操作者自己在 `settings.json` 里写的那批此前完全
  同形，三处后果一处比一处重：① 失败文案不说是谁的（插件的命令通常是 `sh`/`node`/插件根下的一条
  路径，**没有一个能当成名字去查**）；② 健康键只取事件 ⇒ 同一事件上的两个钩子**共用一个失败计数
  与一个禁用位**，一个坏钩子连挂 5 次会把它**从没失败过**的邻居一起自动禁用；③ 卸载按事件扫 ⇒
  **删掉插件 A 会连带删掉那些事件上的每一个钩子**，包括操作者自己的。现在注册带来源、失败文案
  点名 `from "my-plugin"`、健康键并进来源、卸载只删这个来源声明的那些。**无来源的一切逐字不变**
  —— `/hooks enable "<key>"` 吃的就是那些字符串，给插件加维度不能让没有插件的钩子改号。
- **`mcp_tool` 钩子不再是空壳** —— `HookType` 列着它、`HookConfig` 备好了 `mcpServer`/`mcpTool`
  两个字段，而执行器匹配到这个 case 就 `return { allowed: true }`：操作者的 settings 写着自己在
  被守着，实际什么都没跑。现在真调用（事件上下文作为参数）、按命令钩子 stdout 的同一份契约判读，
  并按钩子点名的 server/tool 等连接落定（上限即握手自己的超时）：到点仍未落定就如实说「仍在连接、
  工具未调用」，而不是拿「尚未连接」冒充「不在」。`isError` 只如实报告、**不当成 deny** —— 它
  意味着这次调用**没说话**（服务器不可达报的是同一个形状），当裁决就等于让每台连不上的服务器静默
  变成一次拦截。
- **被截断的一轮不再装成写完** —— 流若没走到 `message_stop`（代理或网关把连接干净地关掉，字节流上
  与正常收尾一模一样），`truncated` 就从函数末尾那个**不带这个标记**的出口出去了 ⇒「撞了输出上限」
  与「被中途切断」两种不完整，都读成正常写完。现在补一个「是否到过终止事件」的状态，没到过即不完整，
  并在放行 stop 前出一条警告（TUI 早已渲染 `⚠`）。
- **重放的流事件不再跑两次工具** —— 同一个 `content_block_stop` 被代理补发时原先会发两次
  `tool_use`，引擎就**跑两遍工具**：两次写入、两次提交、两次这个工具做的一切。现在按块 id 去重
  （不同 id 仍各发一次）。
- **工具轮次上限改成「一轮对话的预算」** —— `MAX_TURNS` 是**函数内常量**，而 Stop 钩子每拦一次就
  重新发一整份 100 轮 ⇒ 一个永远不满足的 Stop 钩子（例如「测试不过就别停」，而模型修不好）会让
  这一轮**永不结束**。现在剩余轮次一路传递、归零时 `block` 不再换来新的一轮；**被驳回要说出来**
  —— 预算用尽时出一条警告带上钩子自己的理由，而不是静默忽略（悄悄不执行的钩子比被告知越权的钩子
  更坏）。钩子本身没有被削弱：拦一次就放行的钩子照旧续跑一轮、且不产生任何提示。
- **会话中途目录被删掉之后，工具不再拿着一个不存在的目录去跑** —— 启动时目录已经不在有闸接住，
  **跑着跑着**被删则没有任何一层发现；而「运行时自己会报」这件事**不成立**，且两种运行时还不一样：
  Node 从**碰它的那个调用点**抛、消息点名的是别的东西；Bun（本仓库首选运行时）**根本不抛**，一直
  返回启动时缓存的路径，于是被删的目录作为一串**完全普通**的字符串交到工具手里，直到第一次系统调用
  才炸，而那时的错误点的是**先被碰到的东西**（实测 `spawnSync /bin/echo ENOENT`：怪的是 `echo`，
  一个字都没提目录）。现在判据交给文件系统（取路径 + `existsSync`），两种运行时同一个答案；工具
  不跑，结果写明「这个会话的工作目录已不存在、请从存在的目录重启会话」。
- **恢复会话时收尾没有结果的工具调用** —— 盘上的日志可能以一条**没有结果**的调用收尾（写盘写到一半
  被打断，末尾那条结果被丢、调用留在盘上），而 provider 整条拒收这种历史 ⇒「这次的调用没收尾」在
  用户那里表现成「恢复之后说的第一句话就报协议错」。现在补一条「结果未知」的事件，正文给出下一步
  （先去查证，别猜成功也别猜失败）—— 补成**事件**而不是往投影里塞一条消息：本仓库的不变量是
  「模型看得见的必须已记录」，凭空出现的消息正好违反它。
- **同名 MCP server 并发连接合并** —— 启动时两条来源是**并发**的且都不 await，而 `connect()` 只把
  `status === 'connected'` 当「已经连上」⇒ 撞上同一个名字时，第二条会**另起一条传输**，被换掉的
  那条连同它的 stdio 子进程一起没人关（`closeAll` 只遍历 `connections`）。现在同名握手在途时合并到
  同一次，`finally` 里无论成败都放开这个名字 —— 失败之后重连要能真的重连。
- **一次刷进来的按键不再作用在上一行选择上** —— 一组按键会在同一个 chunk 里到达（远端 / 远程控制，
  或键盘把「↓ 然后 Enter」一起写进来），而 React 还没提交第一个回调里的 setState，第二个回调拿到的
  就还是**上一张闭包**：**「↓ Enter」按在按下 ↓ 之前那一行上**。修法是给光标加一条**同步镜像**
  （`useKeyState`）：`value` 只给渲染，判据一律走同步读数，同一个 burst 里的多次修改还能**叠加**。
  模型选择器（provider 级与 model 级）、命令选择器、首装向导三处一同收口。
- **命令选择器一次 Enter 不再提交两遍** —— 有两个监听者都在处理 Return（组件自己的 `useInput`
  与输入框的 `onSubmit`），`onSelect` 被调用**两次** ⇒ **一次按键，命令跑两次**（单按一次 Enter
  即复现，与 burst 无关）。现在 Enter 归组件自己的 `useInput` 管，职责只有一处。

### Added

- **启动时提示指令总量** —— 指令装载链只报告**缺**（空目录提示），从不报告**多**；而多不是靠
  「某个文件很大」长出来的：三层指令、逐目录的规则文件、教训召回块各自都不大，加起来照样把工作挤走
  —— 按单文件设阈值看不见这种形状。现在按**真正发出去的那份投影**计数（已被 `prompt-exclude` 剥掉
  的段不计，两份数字不会分叉），合计越过 40,000 字符时说一句：阈值只作用于**合计**，没有单文件阈值
  （那正是本条要治的形状）。

测试 3,298 → 3,426（271 → 291 文件，0 失败）。

## [0.85.4] — 2026-09-24

### Fixed

- **`/permissions` 拒绝它自己叫你敲的那个拼写** —— denial 文案印 `/permissions allow "Bash"`，
  照它敲 `allow "Git"` 却回 `Invalid rule ""Git"": not a single tool name.`：`positional[1]`
  **原样**当规则用（引号跟着一起进了规则名），而所有印它的地方都印**带引号**的写法；
  `allow "Git" "Bash"` 里第二条（`positional[2]`）**全程没人读** ⇒ 静默丢弃。现在 verb 之后的
  规则按**引号**重切、逐条校验、逐条落盘。并配一条 **meta-test**：从真 denial 文案里正则抠出
  那条该敲的命令再拿去执行 ⇒ 文案与命令一分叉即红。
- **auto 分类器的输出上限与模型的「思考」共享** —— 请求写死 `maxTokens: 200`，而真模型实测
  （`deepseek-v4-pro`，三次真调用）~880 字符 reasoning 就吃光预算 ⇒ `finish_reason=length`、
  可见文本 **3/3 全空** ⇒ 三次全被判「读不出来」挡下 —— **越该裁决的调用越必然饿死**，方向正好
  反了。且 `chunk.truncated` 从没被读 ⇒ 「被上限截断」与「答复不清」同形。现在去掉该上限（走
  provider 默认），并读 truncated 在理由里如实点名。

测试 3,288 → 3,298（271 文件，0 失败）。

## [0.85.3] — 2026-09-23

### Added

- **`--permission <mode>`** —— 这个选项一路都在（`RunOptions.permission`），只是**没有任何调用点
  传过它**：非交互场景从前只能靠 `MIPHAM_DAEMON_PERMISSION`（daemon 专属）。现在
  `mipham --permission plan` 启动即 `plan` 档。
- **`settings.json` 的 `permissions.defaultMode`** —— 档位的门多了一扇，规则一句话可复述：
  **天花板只能由操作者自己的文件移动**。优先级 `--permission` > 用户级 `settings.json` >
  用户级 `config.yml` > 内建 `default`；**项目级的 `.mipham/config.yml` 与 `.mipham/settings.json`
  不是门** —— 它们跟着代码一起来（clone 一个仓库不等于被它代授一个档位），写了就拒、并在 stderr
  点名那个值与路径。

### Fixed

- **系统提示里的权限段冻在启动时** —— `buildSystemPrompt(permission.getMode())` 只在建 prompt
  那一刻为真，Shift+Tab 之后**没有任何地方重设** ⇒ 往宽切档时闸门开了、模型手里的指令还是旧的
  （它会拒绝做**已经允许**的事）。现在由 `ContextManager` **读时派生**，缝留在上下文层 ——
  那正是「谁被顺带改变」的边界（daemon 的 ContextManager 本就不设系统提示）。
- **子代理从不知道自己处在哪一档** —— 它的提示是按 agent 定义拼的，从不含权限段。现在报**它
  自己的**档（读闸门的**结果**，不是定义里那个字符串：组织级 `maxAllowedMode` 会静默钳走），
  且必须落在**真正发出去的那份提示**上 —— 挂错地方的接线是装饰，请求里一个字都到不了。
- **remote attach 时切档什么都不发到线上** —— 页脚在本地、闸门在 daemon，`set_mode` 之前一个字
  都不过网。
- **四条报告面报的是配置里的替身** —— `/status`、`/doctor`、`/stats` 与 `/setup` 的状态面板读的
  都是 `config.permission`，而配置文件只是几扇门里的一扇（Shift+Tab、组织级钳制、用户
  `settings.json` 都会移动真正生效的那一档）⇒ 它们可以点名一个**不是**正在拒绝调用的档。现在
  它们读引擎所在的档。`/config` 的 `permission:` 行与 `/setup 5` 的两值并陈**有意保留**：前者
  是配置文件转储，后者本来就是教这两者会分叉的地方。

测试 3,231 → 3,288（271 文件，0 失败）。

## [0.85.2] — 2026-09-23

### Security

- **路径型权限规则按字面拼法判定 —— 一个符号链接就能把它抹掉，deny 与 allow 两个方向都中**
  `Read(**/.env)` 从前只看模型发来的那条路径拼法。`notes.txt` 是指向 `.env` 的符号链接时，
  「读 notes.txt」就是「读 .env」，而规则看不到 ⇒ 一条 deny 被一个 `ln -s` 抹掉；Bash 的
  `cat notes.txt` 走同一条文件访问分支，同样漏。**allow 方向是同一个洞的镜像，方向相反**：
  一句 `"allow": ["Read(**/*.txt)"]` 会把一个指向 `.env` 的 `.txt` 链接一并**静默放行** ——
  allow 即 bypass，终端里连弹窗都没有。判定现在按**落点**（`realpathSync`）再判一次，两侧都落在
  安全的那一边：deny/ask 补上只会多命中（fail-closed），allow 补上只会少放行。
- **MCP OAuth 凭证只按「服务名」复用** —— `TokenStore` 只按名字存（`<name>.enc`），而这个名来自
  `.mcp.json`、那是**从 cwd 读**的项目级配置：clone 一个仓库就等于让它给你的 MCP 服务起名。于是
  「名字相同」推不出「签发方相同」—— 把某个常见名的 url / tokenUrl 指到别处（或由克隆来的仓库
  直接这么写），缓存里那份真凭证就被送去新的主机。凭证现在带**绑定值**，端点等任一要素变化即
  视为新授权方、重新授权。
- **隐藏字符剥离删过头 —— 写盘路径静默改写用户文件内容**（这是我们自己上一批埋的）
  `DANGEROUS_UNICODE` 的零宽段写作闭区间 `\u{200B}-\u{200F}`，把区间内的 U+200C（ZWNJ）与
  U+200D（ZWJ）一并吞掉。这两个是**承重**字符、不是藏字手段：ZWNJ 黏住波斯/阿拉伯语后缀
  （实测一个含 ZWNJ 的 6 字符词形被剥成 5 字符），ZWJ 是把家庭 emoji 的三个码位黏成**一个**
  字形的方式（剥掉会散成三段）。两者已移出剥离集合 —— 该集合的目的是「不让人用不可见字符藏
  指令」，而这两个在**执行层没有可藏之处**（实测 `bash -c 'ec<ZWJ>ho hi'` ⇒ `command not found`）。

### Fixed

- **半截写赔上全部状态** —— 这一族的形状是「非原子写 + 读侧把读不动兜成空」：`writeFileSync`
  写到一半被杀（SIGKILL / 断电 / `timeout` 到点）留下半截 JSON，而读侧一句
  `catch { /* corrupt — start fresh */ }` 把它当成「文件损坏」直接清空 —— 一次崩溃赔上**全部**
  规则 / 签名 / 统计 / 记忆，不是丢一条。25 个模块收口到原子写，读侧加**形状闸**（合法 JSON
  不等于合法形状），并留两份**两向**守卫（裸写清单、FIFO 接线探针）拦住这一族再长回来。
- **配置路径上是 FIFO 时启动挂死** —— `existsSync` 对 FIFO / socket / 设备节点 / 目录**一律为
  真**，而 `readFileSync` 读一个没有写者的 FIFO 会**同步**阻塞到有写者出现：一条
  `mkfifo ~/.mipham/config.yml` 就能让 CLI 启动永久挂住 —— 没有输出、没有报错，也没有任何东西
  能给它计时（阻塞发生在同步调用里，定时器与 signal handler 都排不上队）。闸门改按**文件类型**判
  （新增 `shared/regular-file.ts`；用跟随符号链接的 `statSync`，所以软链进 dotfiles 仓库的配置
  照旧可用）。
- **Ctrl+C 在对话框里误按一次就杀掉整个 CLI** —— 密钥提示 / 模型选择器开着时，Ctrl+C 的合理语义
  是「停下手上这件事」，实际行为却是直接退出，输入框里的半句话与当前会话一起没。根因不在我们的
  分支写得对不对，而在**它根本跑不到**：Ink 的 `exitOnCtrlC` 默认为 `true`，在按键**到达任何
  handler 之前**就退进程。现在对话框自己接管这一格。
- **hook 没能跑完时理由无处可归** —— `spawnSync` 对「起不来 / 跑不完」**不抛**，它把成因放在
  `result` 上：超时是 `ETIMEDOUT`，命令不存在是 `ENOENT`，被外部信号杀死是 `status: null` +
  `signal` 而**根本没有 error**。三者的 `stderr` 全是空的，于是都落进同一条分支、产出**逐字相同**
  的空理由。三种形状现在各自可归因。**同族第二笔**：给它喂 stdin 的那次写入会与子进程退出**赛跑**，
  输了带 `EPIPE`，而它排在退出码与信号**之前**被读走 ⇒ 把我们自己的写失败**顶替**了子进程真实说
  的（`Hook warning: boom` 被改写成 `Hook error: … EPIPE`）。
- **发给后台 agent 的消息从来没送到** —— 它被三处广告为可寻址：`agent` 工具的输出印着
  `taskId="bg-…"`，`SendMessage` 的描述写着「a background task ID for same-process agents」，
  路由器认这个前缀并返回 `success: true`。而全仓 `poll(` 只有一个调用点、收件人又只认
  `[sessionId, 'main']` ⇒ **没有人读那个地址**。地址交接与每回合自排空两半都补上（缺一即失效）。
- **子代理没有断环器** —— 引擎早有「连续被拒 3 次就把『换个做法』挂进拒信」的熔断，子代理那条
  自写的循环对它**零引用**，而它只有 5 轮且没人可问 ⇒ 被拒的调用一轮轮重试，直到把整个运行耗光。
  阈值收成公共常量，两个读者不能各漂。
- **同一段对话发给两个 provider 是两个 payload** —— 引擎把上一轮 provider 的报错存成 `system`
  条目（好让 resume 渲染 ⚠ 行），而 `openai-compat` **原样以 system 角色发出** ⇒ 把**来自
  provider 的文本**提到了最高权限角色；`anthropic` 对 system 条目是跳过。system 条目现在只是
  header（仅首位、且不与 `systemPrompt` 并存）。**同笔带出一处镜像缺陷**：汇总调用**正是**用
  数组里的 system 条目发指令 ⇒ 走 OpenAI 兼容的 provider 读得到、`anthropic` 读不到（汇总退化成
  「自己看着办」）⇒ 指令改走 `systemPrompt`。
- **`Task output` / `Task stop` 只认本地 id 空间** —— 这两个 action 只查模块内的 `tasks` Map，
  它的 id 是 `"1"`,`"2"`…；而后台 id 由 BackgroundAgentRegistry 另铸。于是 Agent 工具**广告出去
  的那个 `bg-…` 调用只可能回 not found**。补上桥接（原来那条桥判的是 provider registry、又强转
  一个本就声明在 `ToolContext` 上的字段、还写在早退之后），顺带删掉**从未有写入点**的
  `Task.output` 与两个死读点 —— 那是个读一个永不被填的字段的**假入口**。

测试 3,083 → 3,188（265 文件，0 失败）。

## [0.85.1] — 2026-09-23

### Fixed

- **终端 Ctrl-C 仍能把安装打断到一半** —— 0.85.0 修好了「装前快照 / 装后自证 / 失败回滚」，
  但那套回滚跑在 **CLI 进程里**：终端按 Ctrl-C 时 SIGINT 发给**整个前台进程组**，CLI 与 npm
  一起死 ⇒ `catch` 永远不执行，用户手里还是半截树，**而且这次没有人回滚**。现在装两道守卫，
  **缺一被保下来的都只是一半**：① 安装那一步带 `detached: true` ⇒ npm 自成进程组，终端的
  SIGINT 到不了它（实测 `execSync` 认这个选项，且**仍阻塞等它退出** ⇒ 装后自证仍在装完之后；
  `stdio: 'inherit'` 下它的输出也照样打在终端上）；② CLI 在安装窗口内挂一个 SIGINT 守位
  （`finally` 撤，抛错路径也撤），好让自证与回滚有机会跑。
- **代价如实说**：安装期间 Ctrl-C 会被忽略 —— 要中断只能另开一个终端杀进程。这是本修法的代价，
  不是附带好处。两端各留一个未覆盖的窄口，各自无害：快照（复制 6601 个文件）期间按 Ctrl-C ⇒
  CLI 退出、npm 从未启动、旧树完好；自证（只读）期间按 Ctrl-C ⇒ 不再自动回滚，但树是**完整的**。
- **根因未动**：`npm install -g` **没有原子换手**，真正扛得住 SIGKILL / 断电的是「装进 staging
  prefix + 对包目录与 launcher 做两次原子 rename」，在 ROADMAP D12 上。

## [0.85.0] — 2026-09-22

### Fixed

- **`mipham update` 会把用户的 CLI 整个弄没（自锁）** —— 用户报告：发布成功后，`mipham` 从机器上
  消失，连 `mipham update` 这条用来重试的命令也一起没了。根因是**两个「各自都对」的选择相乘**：
  ① `npm install -g` **不是原子换手** —— 它先删/覆写旧的包目录，再把新的解包进去，中间有一个
  「磁盘上既没有旧版也没有新版」的窗口；② 安装那一行带着 `timeout: 600_000`（注释写的是
  「slow networks may need 7+ min」），而包是 84 MB / 6601 文件、本机链路上一次**正常**安装要
  **>11 分钟** ⇒ **计时器在正常安装途中开火**，SIGTERM 打死 `reify`，只留下被掏空的包目录和
  `<prefix>/bin/` 里一个指向不存在文件的 npm 临时符号链接。**给一个可能很慢的破坏性操作设超时，
  等于给它设一个「在某个时刻毁掉一半」的闹钟** —— 计时器开火那一刻，就是破坏本身。
  三处收口：

  - **安装步骤不再设超时**（进度由 npm 自己印在终端上，中断交由用户）；超时只留给 `npm view`
    那类**只读**的元数据查询
  - **装前快照 + 装后自证 + 失败回滚**：`resolveInstallPaths()` 先定位 `<prefix>`，并**要求
    `<prefix>/bin/npm` 存在**（真 node prefix 一定有它），否则返回 `null` —— 宁可如实说自己没能力
    验证，也不往猜出来的路径写 launcher；快照 `<pkgDir>` 与 launcher（launcher 存**包副本之外**，
    否则还原会在包里多出一个文件）；自证是**真去执行** launcher（`mipham --version`）并核对版本号，
    不是看退出码
  - 原来那句 `Run 'mipham --version' to verify` 是把唯一的检查甩给用户，而那时旧安装**已经**被毁了

  **边界（诚实说明）**：这套保护**只对已经装上它的机器生效** —— 修好之前发布的版本跑
  `mipham update` 用的仍是旧代码与旧计时器，而**它们唯一的自助升级路径恰好就是坏掉的那条**：
  等到 10 分钟会被计时器砍，中途 Ctrl-C 同样砍在 `reify` 中间，两条路留下的是同一个半截树
  ⇒ **升级到本版请直接用 `npm install -g @miphamai/cli`（或重跑安装脚本），不要用 `mipham update`
  自举**。更彻底的做法（装进 staging prefix、校验通过后对包目录
  与 launcher 做两次同文件系统内的 `rename`，可扛 SIGKILL）记在 `ROADMAP.md` **D12**，本版未做。
  测试 3,065 → 3,079（257 → 258 文件）。

## [0.84.0] — 2026-09-22

### Added

- **权限分类器（`auto` 档）从设计到接线**：`core/permission-classifier.ts`（**fail-closed**，与既有
  `self-critique` 的 fail-open **刻意相反**）+ 接到全仓**仅有的两处**运行期闸门。安全契约是四步顺序：
  非 `ask` 判定原样返回 ⇒ 分类器只在允许清单内介入（否则成为绕开人写规则的万能通道）⇒
  无分类器 / 非 `auto` 则 fail-closed ⇒ 放行经 `allowRuleDecision()` 重新推导（永不强于一条
  allow 规则、组织级上限自动封顶）
- **分类器裁决台账** `core/permission-audit.ts`：`auto` 档的每一次裁决落
  `~/.mipham/permission-audit.jsonl`（append-only，目录 0700 / 文件 0600）。记录点选在裁决的
  **出生地** `resolveApproval()`（经 `ruled()` 收敛成唯一出口）而非两道闸门 —— 出生地**构造上**
  覆盖全部闸门。`verdict` 与 `level` **必须都记**：放行经 `allowRuleDecision()`，而组织级上限会把
  它压回 `ask`，只记一个会把「封顶」读成「放行」。**绝不记工具入参**
- **页脚字形按档取**：`PERMISSION_GLYPHS`（穷尽 `Record<PermissionMode, string>`，漏键即编译错）
  - `permissionGlyphPrefix()` —— `default` 档（默认、最常见）此前读到**它并不具备**的
    「自动接受」字形 `⏵⏵`
- **接线层测试**（此前 `test/ui/` 17 个文件**无一条**渲染 `InputBar`）：
  `test/ui/permission-cycle-wiring.test.ts` —— 按键那一跳（喂真终端发的 `\x1b[Z`，不是直接调
  handler）、转盘走完整圈（真 `PermissionSystem`，逐档复核页脚读数与引擎状态逐字相同）、
  四档语义各不相同（拿真 `check()` 逐档读数）；以及 `test/ui/input-history-wiring.test.ts`
- **对等守卫**：vendored 族**整族**（`test/integrity/shared-vendor-parity.test.ts`，按
  byte / comments-only / members 三档形状 —— 5 对里此前只有 1 对有人守）、两份 `types.ts` 的
  成员集合（`test/integrity/shared-types-parity.test.ts`）、根 README 的提供商与模型计数

### Changed

- `MODE_CYCLE` 末位由 `bypassPermissions` 改为 `auto` —— 前者仍**合法**、config /
  `MIPHAM_DAEMON_PERMISSION` / settings 可指名（「合法集 ⊇ 转盘」的结构不变，两张表**刻意不合并**）；
  `ALL_MODES` / `MODE_CYCLE` 同步拆开
- `~/.mipham` 收成单一真源：89 处字面量收敛到 `core/paths.ts` 的 `miphamHome(...segments)`
  （52 文件 / 62 调用点，必须**调用时**求值）；项目内沿用该文件已有的
  `join(<dir>, MIPHAM_DIR, …)` 惯用法，不造第三个 helper
- 遗留的 `'auto'` **级别**退役为 `'self'` —— 该级别全仓**零消费者** ⇒「行为不变」这一断言是**可测**的

### Fixed

- **输入历史每开一次模型选择器就清零**：`submittedHistory` 住在 `InputBar` 的**局部 state**，而
  `app.tsx` 有**三条路径把它整个卸载**（picker 三元两支组件类型不同 ⇒ 卸载而非复用、
  `apiKeyPrompt` 整棵早退、Ctrl+G）。历史改由 `app.tsx` 持有，两个浏览游标 ref 留在组件内
  （它们随卸载重置才是对的）
- **`config.yml` 的 `permission:` 真的认模式名**：旧实现只认 `bypass` 一个串，其余**静默落
  `default`** ⇒ 用户想**收窄**而闸门**反向移动**
- 两份 `types.ts`：契约补回漏掉的三个可选字段（对 `apps/web` 向后兼容），并修掉一处**假默认值**
  （契约写 `showThinking` 默认 `minimal`，而代码四处读数一致为 `off`）
- 设计文档 §五 Layer 2 的记录器名（原写全仓**零命中**的 `classifierCalls` ⇒ 照此 grep 会得出
  「Layer 2 未接线」这个**错误结论**，而四条断言都在）
- 根 `README.md` 的假主张清理（含提供商 / 模型计数）

### Removed

- `USER_CONFIG_DIR` —— 同一目录名的第三个名字；先复核**零消费者**（不是照着条目信），再两侧同删

## [0.83.0] — 2026-09-21

### Added

- **CRSI 账本按契约粒度落盘（B1）**：`appendEvalScore` 从「只落聚合分数」改为同时落每条契约的
  `{id, passed, role}`；新增 `getContractHistory` 与纯函数 `diffContractHistory`（五态
  `regressed` / `fixed` / `flaky` / `new` / `gone`），`/crsi eval` 只读展示契约级差异 ——
  此前账本只能回答「总分涨没涨」，回答不了「是哪条契约翻的」，而真回归与单次抖动在聚合层同形。
  旧记录没有 `results` 键（**缺席而非空数组**），读取侧跳过；新记录每条约 2–3 KB，
  `eval-scores.jsonl` 仍是 append-only、**当前无轮转**
- **CRSI 代价维（B2）**：`runTaskPerformance` 报告新增 `durationMs`，改进台账新增与分数数组
  **逐项对齐**的 `baselineDurations` / `postDurations`，两条渲染路径（`/crsi modify` 与
  `/crsi propose --prose`）经 `formatCostLine` 展示「均值 → 均值（×倍数）」一行。
  **只记录、不进任何闸门**：`verdict` / `deltaMean` / `noise` / `minEffect` 一律不看耗时字段

## [0.82.0] — 2026-09-20

### Added

- **CRSI ε 预登记**：`/crsi propose` 的候选须声明 `expectedEffect` 与 `risk`，改进台账新增
  `predictionHit` / `predictionHitRate`，`/crsi stats` 显示 ε 命中率与作废条款
- **CRSI 合并型收敛闸** `validateMergeConvergence`：`--crossover` 提案声明 `merge`，脚手架复杂度
  不得被合并型提案抬高；配套度量侧 `measureScaffold`（prompt 段数 / memory 条数 / 技能数）
- **anchor 契约两向守卫**（`test/integrity/anchor-contract-wiring.test.ts`）：`ANCHOR_CONTRACT_IDS`
  的声明与契约定义处的 `anchor: true` 标记两向比对，任一方向不相等都会失败

### Fixed

- VS Code 扩展公开文案两个计数与真源不一致：AI provider 数 `7` → `12`、工具数 `30` → `31`；
  并补上按「载体」枚举扫描面的工具总数守卫（原先只扫 `.md`，`package.json` 的 `description` 因此全绿）

## [0.81.9] — 2026-09-19

### Security

- **`Bash(...)` allow 规则可被复合命令绕过** —— 规则匹配对所有层级一律按「任一段命中」判，而 allow 是**授予**不是**过滤** ⇒ `Bash(git:*)` 一口授权 `git status && rm -rf ./src`，且不弹提示。改为按规则自身的 level 分向：deny/ask 留「任一段」（漏一段即洞，宽是对的），allow 改「每一段都要命中」；同时补上 `items.length > 0` 守卫 —— `[].every()` 为真，即「没有任何段可匹配」会满足任何一条 allow 规则，其本身即一处 fail-open
- **不可见 Unicode 的剥离集合不可审计** —— 集合写成 16 个**字面量**不可见字符：改不动也看不出来，而 tag 块（U+E0000–E007F）**每个邻族都已覆盖**却漏着（它自身不可见，可粘进命令里藏任意文本）。改写为 `\u{…}` 转义写法并补入该块与 6 个不可见填充符、边界由用例钉住（两端点都在集合内、紧邻的 U+E0080 不在）。变体选择符（U+FE00–FE0F）**刻意不收** —— emoji 承重，且这些参数会被**真正交给工具执行**，剥掉等于静默改写要写盘的内容

### Fixed

- **一个空块能让整个会话永久发不出去** —— `tool_result.content` 为空会被 API 判 400，而失败的是**整条请求（连同历史）** ⇒ 之后每一轮都重带上它、每一轮都失败。三条来路（工具成功但无输出 / 失败且无消息 / 日志投影缺字段）统一收口：空文本块滤掉、空 tool result 补 `(no output)` 占位、内容被滤空的消息**整条**不下发（空 content 数组同样被拒）
- **日志投影出来的 `content` 可能是 `undefined`** —— `JSON.stringify` 会把值为 `undefined` 的键**整个抹掉**，于是在投影里看不出来、到请求体上变成「这个 tool_result 没有 content」。分工钉死：投影负责形状，provider 负责出网合法，两边各有各的判据
- **`/bg` 报道「已启动」而 prompt 从未交给模型** —— 只建了 dashboard 一行，该行永停 `working`。接上后台代理注册表，成败都回写行状态（失败停在 working 与从未启动是同一种谎）
- **`/mcp disconnect` 报「已移除 N 个工具」而工具仍可调用** —— 连接持有的与注册表持有的不是同一个对象；改为真的从引擎注册表让出，计数取实际让出的数目
- **`--resume "<name>"` 是文档教给用户的假入口** —— 实现早就在，却零调用点，且该 flag 不在已知 flag 列表里（传了等于没传）。接通链路，并对未知会话名报错
- **`/resume last` 的文案说「历史已交给模型」，实际只渲染视图** —— 三处同一说法一并订正
- **worktree 会话里项目规则静默全失效** —— `.mipham/` 在 `.gitignore` 里，而工作树恰好建在 `.mipham/worktrees/` 下 ⇒ 真实检出里根本没有这个目录，规则 0 条、注入块 0 字符、无任何提示。cwd 落在 worktree 内时改为追加读项目根的规则；同名规则就近优先
- **`/upgrade` 在 registry 连不上时报「已是最新」** —— 「没问成」与「问过了、你就是最新」是同一个值。加 `checked` 位把两者分开：连不上时明说未做任何改动，不再印「✓ Already up to date」
- **三个状态文件「合法 JSON 但形状不对」让命令挂掉** —— `{}` / `null` / `"x"` / `123` 全是合法 JSON：一处非数组让每条插件命令一起挂，一处 `null` 在**启动路径**上抛，一处只查字段不查形状。三处一律收在**入口**：解析后先验形，形状不对按空表起步，不在各调用点补 try
- **同批状态文件的写是原地截断** —— 一次被打断的写不是「丢一条记录」：插件列表静默清空、用户批准过的每个目录静默退回未信任。改用原子写；判据取 **inode 变化**，不取文件权限、也不取「没留下 `.tmp` 残骸」（`mode: 0o600` 的裸写同时满足后两者）
- **workflow 的 `agent()` 把脚本算出的 prompt 以真实用户回合注入子代理** —— 无身份框定，脚本因此可借用户的权威。加脚本来源标记与框定
- **跨会话 `ask` 的「先问用户」写在正文里，而投递只发摘要** ⇒ 同意闸被写出来、却从未被施加；指示移进摘要

## [0.81.8] — 2026-09-18

### Added

- **基准适配器与两轮结果落库（开发工具，不进 CLI 产物）** —— `benchmarks/` 下新增 Harbor 适配器（手写 RFC6455 客户端 / daemon REST 客户端 / 七步 driver / 作业级 token 台账 / 复现脚本），两轮结果（`terminal-bench@2.0` 10 题、`swebench-verified@1.0` 10 题）与各自的可重跑脚本一并入库。**这两个数是仪器验通的读数、不是成绩** —— 题量 11% / 2%、未固定 seed、`k=1`、跑在 x86 模拟下；完整口径、选题规则与已知限制见 `benchmarks/README.md`

### Security

- **`Bash(...)` deny 规则可被「基命令前的 shell 噪声」绕过** —— `( rm -rf x )`、`{ rm -rf x; }`、`! rm -rf x`、`FOO=bar rm -rf x`、`IFS=x rm -rf x`、`for f in *; do rm -rf x; done` 都让规则匹配器看不到真正的基命令（同一条噪声也让 `Read(secret)` 漏判）。根因是命令解析有**四条各自 tokenize 的路径**，而「剥掉前导噪声」这条知识只被其中一条知道一半；修法不是给四处各打一个补丁，而是抽成**一个**导出函数、两条匹配路径都经过它 —— 只接一条等于只修一半。同批修掉四类同族绕过：`timeout --preserve-status cat secret` 的 `cat` 不再被当成 duration 吃掉；进程替换 `<(…)` / `>(…)` 里的命令递归解析；`~` 与 `$HOME` 展开（`cat ~/.ssh/id_rsa` 不再绕过绝对路径规则）；worktree 逃逸守卫改用路径解析（原实现拼接式解析不归一 `..`、只看第一个 `cd`、用字符串前缀判归属）
- **从 npm 装插件不再执行被装包的安装脚本** —— `execSync('npm install … --no-save')` 缺 `--ignore-scripts`，任意 npm 包的 `postinstall` 因而以用户全权运行；改为 `--ignore-scripts` + `execFileSync` argv 数组

### Fixed

- **Artifact 工具回报的 URL 必然 404** —— 工具写 `<cwd>/artifacts`、服务端根在 `<cwd>/.mipham/artifacts`，两个目录不同源；收进单一解析函数，`/artifact open` 与 `/artifact list` 不再写死会话 id
- **两套并行版本机制删掉一套** —— 被删那套的唯一写者自落地起**零调用点**（它维护的 `current.html` 从未存在过），`/artifact` 按名字订阅改为读工具真正写下的那份文件、找不到即 404（此前挂着一条永不产出内容的 200 空流）。删除当场暴露 `stop()` 只调 `server.close()` —— 它只停止**接收新连接**，已建立的 socket 仍在被服务 ⇒「已停止」的服务器还在旧端口应答
- **manifest 的读与写分家** —— 去重只按 `name`（而 manifest 是全局一份、条目自带 `sessionId`）⇒ 两个会话的同名 artifact 互相顶掉；读失败静默当空、而写路径紧接着整份重写 ⇒ 一份坏索引被覆盖成「只有这一条」。改为按 `name`+`sessionId` 去重、坏索引改名隔离（字节保留）、索引原子写
- **`Read` 声称支持 offset/limit 却先整读再切片** —— 超限一律报错，而错误里建议的「use offset/limit」对它要救的那类文件根本不可执行；改为直接从 fd 取窗口、文件大小闸换成扫描预算（20 MB 文件的 2000 行窗口：旧路径 RSS +141.5 MB，新路径 ~0）
- **定时任务没有归属目录** —— 存储是全局单店、`ctx` 被丢弃 ⇒ 任何目录建的任务被任何其他目录的会话执行，且 id 只由 `cron+prompt` 决定、跨项目碰撞。加 `cwd`/`sessionId` 并按 `cwd` 过滤；更早写的无 `cwd` 任务**照发不误**（不静默停掉用户已建的日程），列表把它们标 `[无归属]` 并给出处置办法
- **`atomicWriteFileSync` 的固定 `.tmp` 名在并发写者之间互撞** —— A 的 rename 把 B 的内容搬到位、B 再抛 ENOENT ⇒ 丢写；改为 pid + 随机后缀、异常路径清孤儿
- **`/resume` 的健壮性** —— `SessionLog.open()` 是磁盘→内存的唯一入口，却只 `JSON.parse` 不校验，而**合法 JSON 不等于合法事件**（`compaction/rewrite` 少 `messages` ⇒ 投影时 `out` 变 `undefined` 即抛）；`SessionStore.list()` 的 `try` 又包住整个 `for` ⇒ 一个坏文件让 `/resume` **一个会话都不显示**。改为入口逐条校验（只校验投影真有分支的变体、未知 `type` 放行）+ 列表逐文件兜底
- **三个状态文件非原子写** —— `preferences.json` / `keys.json` / `config.yml` 都是裸 `writeFileSync` **原地截断**，而三个读侧都把「读不出来」吞成空 ⇒ 丢的是**整份**；`keys.json` 还是「转了一半」（写固定名 `.tmp` 却不 rename，留下一份废物、目标仍非原子）。改原子写并统一 `0o600`
- **搜索工具的两处错判** —— `grep` 的输出上限只接 find 回退一条路径（rg 快路径原样返回，46 万字符照发）；find 回退把「出错」读成「无匹配」（BSD `find` 在正则非法 / 目录不可读 / grep 不存在这三种情形下退出码都是 1）；`runSearch` 的 stderr 从不消费 ⇒ Node 下 stderr 超阈值即卡满 120 s 超时兜底
- **CLI 输出被静默截断** —— 声明了上限却没有施加点，截断与正常结束不可分

## [0.81.7] — 2026-09-17

### Added

- **遥测与崩溃上报（CLI 侧）** —— 新增 `apps/cli/src/telemetry/`（门面 / 开关 / 队列 / 白名单 / 发送 / 脱敏 / 崩溃）。**默认关闭**：三级 fail-closed（`MIPHAM_TELEMETRY=off` 硬关 > 用户 opt-in > 项目**只能否决不能授予** —— 否则 clone 一个仓库就等于被它代授同意），故意不提供授予同意的环境变量，同意必须是持久、刻意的动作；开关落 `settings.json` 而**非** `config.yml`（后者是首装向导的存在性判据，写它 = 向导从此不再出现，且其浅合并会打掉兄弟表默认值）。**零出网**：遥测默认关闭，未开启时不发任何请求。采集与发送**解耦** —— `process.on('exit')` 不能 await ⇒ 退出时同步落本地队列（0600，上限 100 条），下次启动异步发送，失败静默留队。崩溃上报**无条件安装**（关闭遥测时也装 —— 它是防挂起的那一环），记录后必须 exit，否则崩溃变静默挂起；栈**脱敏截断**（`cwd` → `<cwd>`、`home` → `~`、home 下第一段 → `<dir>`），只发消息 sha256 前 16 位，不发正文
- **遥测端点解析收进单一真源，默认指向官方接收端** —— `env > 用户 settings > 官方接收端`，默认值即 `https://log.onemipham.com/v1/events`；`/telemetry status` 加一列解析来源，首跑提示写明数据发往哪里。`'none'` 哨兵是**唯一**能表达「开着、但哪儿都不发」的写法 —— 解析式 `env || user || default` 下空串是假值，用户写 `''` 会一路下沉到官方默认值，等于想静默却被接上了线。**零网络保证的施加点随之搬家**：从前是「端点默认为空」物理上打不出去，现在站在「关闭」与「一次生产请求」之间的只剩 `initTelemetry` 的 `if (consent.enabled)` 这一道判断
- **遥测接收端** —— 新增 `apps/telemetry/`，本仓库的对外服务：公开、**只写**、**无读端点**（读取路径只做离线 `report` 命令 —— 读取的暴露面远大于写入，且没有可继承的鉴权）。只存**维度聚合**：分区键是服务端接收日（UTC），客户端 `occurredAt` 只进偏移桶（未校验的时间戳是无界维度），原始 label 一个字节都不落盘，`installId` 只喂 HLL 不落盘。部署资产（vhost / systemd unit / 装 Node / 部署脚本 / 本机 TLS 验证器）同批落地

### Changed

- **崩溃事件的线上契约升到 `schemaVersion: 2`，`stackFrames` 不再上传** —— 断的是**客户端 ↔ 接收端之间的线协议**，不是 CLI 用户可见的接口。接收端从来不存帧（「只存维度聚合」下，一串栈帧没有地方可放 —— 只被计数后就地丢弃），既然发了必然丢掉，客户端继续发就只换来每次崩溃约 3 KB 上行与一个额外的隐私面。`frameCount` 保留 —— 它才是「栈短」与「栈被截」的区分依据；帧**仍脱敏、仍只留本进程内存**，供本地诊断（脱敏是这条记录的保证，不该取决于哪个消费者来读它）。接收端的 v1 汇聚路径**长期保留**，已发布的 v1 二进制收不回来，两个版本都是真实流量。代价已认下：**崩溃通道不再能告诉你崩在哪一行**

### Fixed

- **`mipham daemon start` 在编译产物里起不来** —— 自启命令假设了源码模式的 argv（`spawn('bun', ['run', <path>])`），而在产物里这条路双错：`bun` 不在 PATH（产物存在的全部理由就是用户不必装 Bun），且入口是 `$bunfs` 虚拟路径、新起的解释器读不到。改为 re-exec 自身（`process.execPath`）。同批修掉 argv 判别式：产物实测 argv 为 `["bun","/$bunfs/root/mipham",…]`，`$bunfs` 入口没有扩展名，旧判据据此把它当成第一个用户参数，`__daemon` 分支在产物里因此不可达（源码模式恰好判对，故单测全绿）。判别式改为只问一件事 —— 解释器是否在 `argv[0]`
- **daemon 起不来时谎报成功** —— `daemon start` 现在轮询就绪，spawn 失败、早退、超时三条路径一律走非零退出码 + stderr，不再打印假的 `Daemon started`；`daemon restart` 同批修掉「把旧 pid 当新结果」—— 旧实现发 `SIGTERM` 后固定等 500 ms 就启新进程，而后者开篇探测的 pid 文件尚未被旧进程 unlink，于是打印 `Daemon restarted (PID: <旧>)` 并正常退出，实际一个都没起来。改为轮询到旧 daemon 真退，等不到即拒绝

## [0.81.6] — 2026-09-15

### Security

- **`Read(...)` deny 规则可被「读文件写 stdout」的命令绕过** —— `READER_COMMANDS` 缺了整类读者命令：`fmt secret` / `column -t secret` 同样把文件送进了工具的读路径，检查器却认不出这条命令是读者。补 20 条 —— 文本格式化/变换 `fmt column pr fold expand unexpand rev look bat`，结构化读者与字节工具 `jq yq base64 md5sum sha1sum sha256sum shasum cksum sum cmp iconv`。均只入读列表、不入写列表（`md5sum secret` 不该被 `Edit(...)` 规则拦下）。命令名单是唯一缺口：扫描器对每个非 `-` 开头的参数都入读列表（选项值也当路径，只多不少），文件跟在哪个选项后面不影响命中
- **`/clear` 与 `/resume` 未清空文件读取追踪** —— `engine.readFiles` 是会话级「读过才能覆盖」的凭据（`write` 工具 fail-closed 依据它拦下覆盖未读文件），却只在**同一段对话**内成立：`/clear` 清空历史、`/resume` 载入另一段历史，两者都不碰它 → 新对话可以覆盖它从没读过的文件。新增 `QueryEngine.resetFileTracking()`，在「消息历史被替换」的两条路径上调用。清空是 fail-closed 方向 —— 未读文件宁可要求重读，不可静默覆盖

### Fixed

- **MCP `tools/list_changed` 通知紧循环放大** —— 此前是「一条通知 → 一次 `tools/list` round trip → 一次下游全量重注册」，服务器按工具逐条通知（或陷入循环）时这个 1:1 就是放大器：持续高 CPU + 重注册风暴。改为每连接合并刷新：250ms 去抖窗口 + **2000ms 上限**（纯 trailing 去抖会被「永不停止通知」的服务器无限推后），in-flight 期间到达的通知排队补跑一次、不丢变更；`disconnect` / `closeAll` / `reconnect` 三处清定时器（`reconnect` 必需 —— 同名重连会让遗留定时器打到新连接上），定时器 `unref()` 不吊住 CLI 进程退出

## [0.81.5] — 2026-09-14

> 0.81.4 未作产品版本发布 —— 该号已被 VS Code 扩展的 changelog-only 重发占用（仍跑 CLI 0.81.3），产品线故跳至 0.81.5。

### Security

- **daemon 外部 API 此前可被任意网页驱动** —— 两道「安全」机制实际都只防「响应被读到」，不防「请求被发出」：`auth.ts` 用 socket IP 判 loopback 即免鉴权，而浏览器发出的请求源 IP 同样是 `127.0.0.1`（Chrome 视 `http://127.0.0.1` 为可信来源，HTTPS 页面也不触发混合内容拦截）；`cors.ts` 只在响应上加 ACAO 头，而 `mode: 'no-cors'` 强制 `text/plain`（属 CORS 安全列表内，**不触发预检**），`await req.json()` 也不看 Content-Type → 请求照发、handler 照跑。WebSocket 握手更根本不受同源策略约束：浏览器会带 `Origin` 但不会拦连接，服务端不校验即等于全开。完整攻击链：恶意网页 → WS 或 `POST /api/v1/sessions` 带任意 `cwd`（此前零校验）→ 驱动 agent 读取该目录下任意文件（`read` 为 `auto` 级，`BLOCKED_PATHS` 不含主目录）→ 结果经 WS 流回页面；`createSchedule` 还会持久化并在重启后仍存活。RCE 仅被 `write` / `edit` / `bash` 的 `ask` 挡住，而 daemon 中 `ask` 等于拒绝。修复：新增 `originMiddleware` —— 无 `Origin`（CLI / curl）放行以保持既有行为不变，有 `Origin` 且不在 `MIPHAM_CORS_ORIGINS` 白名单则 403，置于 WS upgrade 之前故握手一并覆盖（刻意不复用 `isLocalhostOrigin`，其子串匹配会让 `https://localhost.evil.example` 通过）；`POST /api/v1/sessions` 的 `cwd` 须为已信任 workspace 或 daemon 启动目录子树内。已验证 Bun 与 Node/undici 的 WS 客户端均不发 `Origin`，CLI 行为不变

### Changed

- 内置 `superpower` skill 2.0.0 → 2.1.0：选择性吸收上游 `obra/superpowers` 增量 —— `<SUBAGENT-STOP>` 守卫（子代理拿到具体任务时忽略此技能）、announce 约定（`Using [skill] to [purpose]`）、Red Flags 表 5 → 12 行
- 修正该 skill 中引用了 Mipham 并不存在的技能名（`brainstorming` / `systematic-debugging` / `frontend-design` / `mcp-builder` → `to-spec` / `debug-loop` / `implement` / `codebase-design`），并补全 `User Instructions` 的优先级链（用户指令 > 技能 > 默认行为）。明确**不**引入上游 `Platform Adaptation` —— 那是 Codex / Pi / Antigravity / Hermes 各家 harness 的分支指引，对本项目自己的 harness 无意义

## [0.81.3] — 2026-09-14

### Fixed

- `.mipham/rules/*.md` 路径作用域规则此前**从不注入** —— `RulesLoader` 自引入起就未接线（生产零调用点、模块从不加载；knip 未报，系覆盖率实测发现）。现已接线：启动时加载规则，并在**两处**工具执行后注入 —— 首轮工具与多轮工具循环。后者原先完全未接，只补前者会让规则迟一整轮用户输入才生效

## [0.81.2] — 2026-09-14

### Added

- knip 未接线检测（报告制）—— `pnpm knip` 列出生产零调用的模块；带 `--no-exit-code`，不进 CI 闸门

### Fixed

- 首装向导不再写裸 `models:` 行，保住内置模型的元数据
- `doctor` 的 CLAUDE.md 审计跳过已披露章节，防 `prompt-exclude` 剥掉正文指针
- `deploy status` 子命令不再重复打印状态

### Changed

- 移除失效的静态页部署链 `deploy-cn.sh`
- CLAUDE.md 事实校正：`vajra/compose` 通路未接 live startup、测试数 2259→2266、Vitest 5、测试分项表按 `test/` 各目录实测重算
- 变更记录表拆分到 `docs/claude-md-history.md`

## [0.81.1] — 2026-09-13

### Fixed

- session 持久层的家目录解析统一走 `os.homedir()` —— 原先依赖 `process.env.HOME`，HOME 分裂时会话日志写到错误位置

### Changed

- 全量统一家目录解析：`apps/cli/src` 对 `process.env.HOME` 的直接引用归零

## [0.81.0] — 2026-09-12

### Added

- `workflow` 的 `parallel()` 并发上限可配置：`MIPHAM_WORKFLOW_MAX_CONCURRENT_AGENTS`（1–256，默认按 CPU 取 16）

### Fixed

- 安全：前缀命令（`sudo` / `env` / `timeout` / `nohup` / `command` / `eval` / `nice` / `xargs` / `doas` / `exec` / `stdbuf`）不再绕过 Read / Edit / Bash 的 deny 规则 —— 新增 `PREFIX_COMMANDS` + `effectiveCommand()` 剥离包装命令定位真命令
- Web：React 18→19 统一，修 `build-web` 与 typecheck 失败

### Changed

- 依赖升级：vitest 4→5、eslint、@typescript-eslint、@types/bun、actions/setup-java
- Dependabot PR 在 CI 绿后自动 squash 合并（npm 生态）

## [0.80.1] — 2026-09-12

### Fixed

- 欢迎屏 banner 间歇重复：MCP 注册 / 连接消息改走 `console`，不再用 `process.stderr.write` 直写 stderr 绕过 Ink 的 `patchConsole` 光标追踪

## [0.80.0] — 2026-09-12

### Changed

- 升级 Ink 5.2.1 → 7.1.1、React 18 → 19

### Fixed

- 欢迎屏 banner 间歇重复（升级尝试，未根治；真根因见 0.80.1）

## [0.79.1] — 2026-09-11

### Fixed

- Backspace 键回归修复 —— Ink 把 macOS Backspace（`\x7f`）映射成 `key.delete` 而非 `backspace`
- 上下键历史导航抽为纯函数

## [0.79.0] — 2026-09-11

### Added

- 输入光标左右移动 —— `applyEdit` 纯函数 + `MiphamTextInput` 光标跟踪

### Fixed

- 底部状态行行距统一；`graft` / `ctx` 状态行去掉 dim 字体
- 欢迎屏 `/help` 重复
- release 管线：npm 11 安装改用 sudo；JetBrains 重复版本幂等跳过

### Changed

- npm 发布切换为 OIDC trusted publishing

## [0.78.0] — 2026-09-11

### Added

- skill `trim-process-prose` —— 压缩冗余的过程叙述

### Changed

- skill 重命名 `systematic-debugging` → `debug-loop`（frontmatter 的 `name:` 才是真名，文件名仅作回退）

### Removed

- skill `pre-push-checks`

## [0.77.2] — 2026-09-10

### Added

- Bash 工具 description 指引：用大白话描述命令，不回显命令本身

### Fixed

- 安全：marketplace 路径净化 —— 未净化的 skill 名拼进文件路径可致 path traversal

## [0.77.1] — 2026-09-09

### Security

- 修 audit 高危依赖：next 15.5.25（2 个 critical RCE）、sharp 0.35.4、js-yaml 4.3.2

## [0.77.0] — 2026-09-09

### Security

- 不可信内容规则：读取外部产出（artifact / MCP / web）时当数据处理、不当指令 —— 双层固化（`instructions.ts` always-on 规则 + self-critique 审计准则）

## [0.76.0] — 2026-09-07

### Added

- 新增 Provider：MiniMax（国内 / 国际两区域，API key 按区域发放）、GPT-6 Astra、Claude Mythos 5（受限模型）
- `skills.reminder` 启动 token 开关：full / compact / off

### Fixed

- 安全：Bash 规则递归替换 `$()` / 反引号 —— 堵 zsh 赋值隐藏替换绕过 deny 规则

## [0.75.0] — 2026-09-05

### Added

- `/skill-doctor` —— 列出未使用 skill 及其 context 成本，按证据 prune
- 状态栏 PR 指示器 —— 分支名旁显示 PR #N（按状态着色）

## [0.74.0] — 2026-09-04

### Added

- CRSI eval harness 增加 self-report-diagnostic 锚点（评分路径不含 LLM）

### Fixed

- 粘贴乱序 / 丢内容 / 冻住：换掉 `ink-text-input`（分块投递时读渲染闭包旧值切片插入）→ `MiphamTextInput` ref 原子追加 + 归一化 `[\r\n\t]+` + 移除节流

## [0.73.1] — 2026-09-04

### Fixed

- Grep 顶层范围 fail-fast：`rg` exit 2 不再被误判为「未安装」而回退慢 `find`（曾致硬扫家目录、15 分钟卡死）
- 会话退出兜底按真名落盘，并补 `SIGHUP` 处理

### Changed

- banner 副标题更新为「超级智能体」

## [0.73.0] — 2026-09-04

### Added

- 权限规则结构校验：畸形规则不再静默失效，并输出 stderr 告警

### Fixed

- Read→Bash 保守范围回归（避开上游 CC 259→260 的误拦回退）
- `sync` 脚本写双副本；om-v5 模型重同步

### Changed

- 首屏不再显示 contextWindow 原始数字，`/models` 改用友好单位

## [0.72.0] — 2026-09-02

### Added

- WebFetch / WebSearch 失败时提示改走 `web-access`(CDP)

### Fixed

- 安全：Bash deny 规则边界扩展 + 复合命令分段（堵 `cat` 绕过 Read deny）

## [0.71.0] — 2026-09-01

### Added

- `/memory dedup` —— 只读的近重复记忆报告
- `/cost` 增加 prompt-cache 行；`/mcp connect` 输出 HTTP 信息披露
- managed rule 禁用护栏：拒绝「禁用某能力」的 blanket 规则
- CRSI 原子激活：台账原子写 + pending verdict 持久化 manifest

### Fixed

- 安全：git 危险守卫移除对 `gh` 的误拦（不再因命令中含 git 描述文本而拦截 gh）
- Provider：畸形 `tool_use` 丢弃空 name；`[DONE]` 路径补 id 兜底

## [0.70.0] — 2026-08-31

### Added

- marketplace 源机制 —— 任意公开仓库的 skill 可安装；社区 registry 增加 `grill-me` / `eli5`
- hooks 全链路对齐 Claude Code：stdin / stdout JSON 协议 + `settings.json` 接线
- `/fix` —— 确定性自修复命令；`/fix test` —— LLM 修复失败测试（复用 bench 冻结判定）

### Changed

- `/loop init` 删去 `.sh` 约定；`/hooks` 改为指向 `settings.json`

## [0.69.0] — 2026-08-31

### Added

- CRSI Recuris 记忆进化四组件 + 记忆卫生
- CRSI 工作记忆 Phase 2：证据接地状态机
- CRSI 工作记忆接线 TaskList —— 任务完成证据门（软门）

## [0.68.0] — 2026-08-30

### Added

- 补全 init 规范文件（CHANGELOG / DEVELOPMENT / TRADEMARKS / .github/CODEOWNERS）
- 本 CHANGELOG 自此版本起开始维护
