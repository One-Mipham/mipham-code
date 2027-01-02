---
prompt-exclude:
  - 终极愿景：CRSI
  - 技术栈
  - Provider 层（13 家，按字母序）
  - 工具层（35 个工具）
  - Skills 系统（28 个内置技能）
  - Slash 命令系统（168 个）
  - 记忆系统
  - 遥测与崩溃上报（T1 CLI 侧 + T1b 接收端）
  - 核心引擎
  - Vajra-Hṛdaya 内核（自建服务内核）
  - Agent 系统
  - MIPHAM.md 人格系统
  - 测试目录一览
  - 部署与分发
  - 页面路由（Web）
  - 最近提交
  - 🏗️ 邻居项目（跨项目操作必读）
  - 下一步计划
  - 修订历史
prompt-exclude-header: true
---

# CLAUDE.md

> **项目**: Mipham Code — AI 编程终端
> **仓库**: One-Mipham/mipham-code
> **公司**: One Mipham Corporation | 品牌: MiphamAI
> **产品**: 多模型开源智能编程终端
> **版本**: 2.95.68
> **最后更新**: 2027-01-02 — **0.85.110 发布：Vajra 对齐缝安全加固 + CRSI 启动提示去噪（2.95.68）** —— 保留内置 `enforce: block` 宪法安全底线（自定义 `ai-guardrails.yml` 可收紧不能静默删除/降级/缩小 scope；未知 `enforce` 回退默认并告警）、`Context.provide()` disposer 所有权校验、已挂载 `constitution` 缝禁止覆盖/遮蔽、`tool:` 键只能经受信 `toolService` 提供、`VajraToolRegistry.set()` / `seedMounted()` 拒绝注册键与 `tool.name` 不一致、`Context.dispose()` 递归释放子 scope；CRSI 启动只在 pending 教训新增时提示「N 条新教训待并入」。套件 **9,413**（9,408 passed + 5 skipped / 704 文件），工具 35、命令 168、Provider 13。CI `53266873639` 10/10（head `4c3b56f3`）→ GPG tag `v0.85.110`（对象 `aa60dc7e`、verified、tagger `15:40:40 +0800`）→ release `53267543045` 9/9（`07:48:50Z` 非 draft、6 资产：DMG 2,268,257 B / JetBrains zip 1,648,632 B / 四平台二进制 145,044,690 / 156,221,968 / 166,656,528 / 168,076,800 B）；JetBrains `07:48:06Z`；npm **283** 版（`07:50:11.227Z`、unpacked 8,540,506 B / 556 文件 / shasum `0af6a067…`）；`.vsix` **115,873 B** / sha256 `f42f5e92…` / 10 文件；Marketplace `Version` 0.85.110 / `LastUpdatedDateString` `Sat, 02 Jan 2027 07:44:47 GMT` / 6 命中 / API `versions[]` 162 版 `validated`（上传时刻未捕获，不记校验窗口）；两站未部署。
> **前一条（2.95.67）**: 2027-01-02 — **0.85.109 发布：Vajra 一体化验收 + CRSI 闭环 P0/P1 + Anthropic 1M context beta 头 + 变异测试关键文件棘轮（2.95.67）** —— VajraToolRegistry 将 MCP/插件动态工具挂为对齐、可注销的 Vajra 服务（对齐失败 fail-closed，替换/删除/清空先释放旧挂载）；CRSI 学习改由 `core/crsi-vajra-service.ts` 的 `turn/complete` / `tool/after` / `session/end` 事件驱动，引擎与子代理不再直接回调，CLI/daemon 共用 Vajra 上下文；新增 `scripts/agent-system-audit.ts`（`pnpm agent-system-audit`，10 项统一智能体系统验收）；CRSI 闭环 P0（基准/会话失败回灌收件箱、engine 读数入改进台账、structural 候选臂、显式 `/crsi rollback`、有界 `/crsi cycle` + `MIPHAM_CRSI_CYCLE_CRON` 定时预置）与 P1（批准前多维警告 + `--force <理由>`、`/crsi explore` Wilson 排序 + 调度悔值、`/crsi retire`、`--parent best|stepstone|champion|<id>`、自动规则降级候选台账、远端写子命令交互批准）；Anthropic 默认主机 >200K 模型发送 `context-1m-2025-08-07` + prompt caching；26 个剩余内置 skill 补 gate 题（电池 v15，121 题 / 100 gate）；安全锚补 Vajra 覆盖与保护路径/对齐门/`../` 三条集成测试；变异测试关键文件棘轮（4 文件 2,245 变异体 / 84.86%，`break: 83`，全量 114 文件清单改 `stryker.full.config.json` 手动）并补 `runTests()` / `approvePending` 分支测试；桌面端排版/色彩收口。套件 **9,405**（9,400 passed + 5 skipped / 704 文件），工具 35、命令 168、Provider 13。CI `53259858376` 10/10（head `6ef0851a`）→ GPG tag `v0.85.109`（对象 `472a94a6`、verified、tagger `14:31:08 +0800`）→ release `53260576601` 9/9（`06:39:07Z` 非 draft、6 资产：DMG 2,268,259 B / JetBrains zip 1,648,641 B / 四平台二进制 145,044,690 / 156,221,968 / 166,656,528 / 168,074,752 B）；JetBrains `06:38:13Z`；npm **282** 版（`06:42:13.819Z`、unpacked 8,536,399 B / 556 文件 / shasum `0f9d207c…`）；`.vsix` **115,409 B** / sha256 `19611dad…` / 10 文件；Marketplace `Version` 0.85.109 / `LastUpdatedDateString` `Sat, 02 Jan 2027 06:12:11 GMT` / 6 命中 / API `versions[]` 161 版 `validated`（上传登记 `06:06:32Z`，校验窗口 ≈5 分 39 秒）；两站 `websites` `4dab3d7`（package-info 0.85.109 / 9405；国内 `deploy-cn.sh` HTTP 200；国际 `dpl_6uLLkvZfByEbMvqbtzH4HXjwGJxE` READY / production / HTTP 200；两站 `/mipham-code` 3×0.85.109、0×0.85.108、2×9405）。
> **前一条（2.95.66）**: 2027-01-01 — **0.85.108 发布：CRSI 层级演化空间 + 多维选择护栏回放 + 会话删除级联清理（2.95.66）** —— 新增只读诊断 `core/crsi-evolution-space.ts`（按改动路径把每次 CRSI 修订归到 instruction / tool / workflow 层，报各层 attempts / improved / regressed / inconclusive / 均值 Δ、多层级联合修订数、覆盖层级与 instruction-only 占比；全部可判层修订都停在 instruction 层时给「演化空间单一」只读提示）与 `core/crsi-selection-guard.ts`（回放四维选择护栏：pass 通过率 Δpp / duration·tokens 相对变化 % / severe-failure 弄坏题数，ε = 通过率跌超 3pp、耗时或 token 涨超 3%、弄坏题 > 0；分类 passes / masked / not-improved / unmeasured，按维度至多保留一条维度冠军作备选父本），均接入 `/crsi stats` 只读段、不改判定、不进任何闸门；修复：`/resume delete` 级联清理侧边对话（`branchedFrom` 传递分支）与归属定时任务（`~/.mipham/cron/*.json` 中 `sessionId` 归属被删会话的 job）并报告清理数量；套件 **9,306**（9,301 passed + 5 skipped / 692 文件），工具 35、命令 165。CI `53158771496` 10/10（head `4bff5ffc`）→ GPG tag `v0.85.108`（对象 `9e5c3e43`、verified、tagger `15:33:48Z`）→ release `53159521556` 9/9（`15:41:16Z` 非 draft、6 资产：DMG 2,269,182 B / JetBrains zip 1,648,644 B / 四平台二进制 144,945,618 / 156,123,664 / 166,554,128 / 167,974,400 B）；JetBrains `15:40:28Z`；npm **281** 版（`15:44:27.359Z`、unpacked 8,379,532 B / 546 文件 / shasum `59ee1449…`）；`.vsix` **115,009 B** / sha256 `0542a94a…` / 10 文件；Marketplace `Version` 0.85.108 / `LastUpdatedDateString` `Fri, 01 Jan 2027 15:40:52 GMT` / 6 命中 / API `versions[]` 160 版 `validated`（上传登记 `15:35:34Z`，校验窗口 ≈5 分 18 秒）；两站 `websites` `9c132ef`（package-info 0.85.108 / 9306；国内 `deploy-cn.sh` HTTP 200；国际 `dpl_6KFaDxFnsnxonPV1qymXWx4o8rsC` READY / production / HTTP 200；两站 `/mipham-code` 3×0.85.108、0×0.85.107、2×9306）。
> **前一条（2.95.65）**: 2026-12-31 — **0.85.107 发布：审阅闸/自动模式/转录降噪修复 + CLAUDE.md 文档搬迁（2.95.65）** —— 修复只读 Bash 误触发 review gate（`extractBashFileAccess` 引号感知重定向扫描、`changedFiles` 仅认真实文件）、无限制裸 `Bash` allow 规则在 auto 模式跳过分类器（分类器提示词 `mipham-auto-classifier/4`）、`--dump-config` 隐式 profile 缺失静默空串、`__MIPHAM_CREDENTIAL_MASKED__` 占位符被读取时去重 stderr 告警、review gate 无 `VERDICT` 时附 reviewer 摘录；转录降噪：≥3 连续工具行折叠 `tools (N)` + Ctrl+O 展开、`/focus` 与 Ctrl+F 偏好持久化 `~/.mipham/preferences.json`、Bash 非零退出去悬空冒号；文档搬迁：`prompt-exclude` 大章节从 mipham-code `CLAUDE.md` 与父仓 `CLAUDE.md` 迁入 `docs/crsi-overview.md` / `docs/cli-reference.md` / `docs/testing-overview.md` / `docs/project-overview.md`（Claude Code 五文件指令载荷 166,652 → 32,058 字符，<40,000）；套件 **9,288**（9,283 passed + 5 skipped / 689 文件），工具 35、命令 165。CI `52941711745` 10/10（head `57821a13`，前序 `f8786ac9` Test 红于新迁文档 doc-version-refs → 归入 `FROZEN_FILES` 修复）→ GPG tag `v0.85.107`（对象 `4ff91f67`、verified、tagger `09:47:52Z`）→ release `52942536334` 9/9（`09:55:33Z` 非 draft、6 资产：DMG 2,268,266 B / JetBrains zip 1,648,632 B / 四平台二进制 144,929,106 / 156,107,280 / 166,545,936 / 167,963,136 B）；JetBrains `09:54:44Z`；npm **280** 版（`09:57:08.581Z`、unpacked 8,355,068 B / 543 文件 / shasum `c3f6806f…`）；`.vsix` **114,661 B** / sha256 `a2c3bc93…` / 10 文件；Marketplace `Version` 0.85.107 / `LastUpdatedDateString` `Thu, 31 Dec 2026 10:29:22 GMT` / 6 命中 / API `versions[]` 159 版 `validated`（上传登记 `10:22:33Z`，校验窗口 ≈6 分 49 秒）；两站 `websites` `5e16526`（package-info 0.85.107 / 9288；国内 `deploy-cn.sh` HTTP 200；国际 `dpl_AFi5rs25SbSDUzPegrmBQ6ci3me8` READY / production / HTTP 200；两站 `/mipham-code` 3×0.85.107、0×0.85.106、2×9288）。
> **前一条（2.95.63）**: 2026-12-31 — **0.85.105 发布：RSI 九篇参考来源只读诊断两批 + `/crsi briefing`（2.95.63）** —— 第一批 `core/crsi-gain-decomposition.ts`（增益分解 放大 vs 导入）、`core/crsi-transfer-envelope.ts`（Base→Near 迁移包络）、`core/crsi-leak-scan.ts`（8-word shingle 题面泄漏扫描）、`crsi-rsi-compass.ts` Tier 2 四臂投影与 σ 稳定化、`crsi-handoff.ts` 预算对等读行；第二批 `core/crsi-rule-replay.ts`（规则离线回放 reopen/protect）、`core/crsi-state-briefing.ts`（≤1200 字状态简报 + 条件化负结果）+ `/crsi briefing [skill]`、`core/crsi-feedback-provenance.ts`（What×Who 反馈来源矩阵）、`core/crsi-router-ceiling.ts`（actual/random/oracle/router）、`core/crsi-prior-reliability.ts`（先验可靠性三态 ρ）、`core/crsi-pair-retest.ts`（pair 复测标记）；套件 **9,199**（9,194 passed + 5 skipped / 678 文件），工具 35、命令 165。CI `52911569277` 10/10（head `3ca459fc`，前序 `8e24fd6a` 仅 Security Audit 红于新公告 ws/js-yaml → overrides 修复）→ GPG tag `v0.85.105`（对象 `df88054c`、verified、tagger `05:58:28Z`）→ release `52912350972` 9/9（`06:06:37Z` 非 draft、6 资产：DMG 2,268,260 B / JetBrains zip 1,648,634 B / 四平台二进制 144,879,570 / 156,058,128 / 166,500,880 / 167,920,128 B）；JetBrains `06:05:41Z`；npm **278** 版（`06:07:22.493Z`、unpacked 8,266,457 B / 532 文件 / shasum `164d6d71…`）；`.vsix` **113,990 B** / sha256 `23395151…` / 10 文件；Marketplace `Version` 0.85.105 / `LastUpdatedDateString` `Thu, 31 Dec 2026 06:51:53 GMT` / 6 命中 / API `versions[]` 157 版 `validated`（上传登记 `06:45:40Z`，校验窗口 ≈6 分 13 秒）；两站 `websites` `9d0f232`（package-info 0.85.105 / 9199；国内 `deploy-cn.sh` HTTP 200；国际 `dpl_FeoYLcjFsCaXW1KyfBURLAbtEk4p` READY / production / HTTP 200；两站 `/mipham-code` 3×0.85.105、0×0.85.104、2×9199）。
> **前一条（2.95.62）**: 2026-12-30 — **0.85.104 发布：Mipham Code 桌面端 + 终端对标批次 + RedRSI-Serve 只读诊断（2.95.62）** —— 新增 `apps/desktop`（Electron + React + Vite 桌面窗口：侧栏会话、Agent Mode / Chat 切换、权限策略与模型、流式时间线、工具卡片、内联权限审批卡片、Inspector、新建会话弹窗）；daemon WebSocket `permission_request` / `permission_response` 审批帧 + `GET /api/v1/config` + `GET/POST /api/v1/workspaces`；终端对标批次（0644 新文件模式与权限保留、`/add-dir` 安装目录守卫 `--force`、失败原因+下一步文案、自动权限分类器 v3、Linux 沙箱 `--unshare-pid`、Bash 首个停止原因、Vajra `use()`/生命周期/`signal`、子代理 provider/model 选择、会话导入权限模式）；`core/crsi-drift.ts` 基线漂移检测 + `core/crsi-scope-reversal.ts` 范围符号反转登记；套件 **9,150**（9,145 passed + 5 skipped / 669 文件），工具 35、命令 164。CI `52778062441` 10/10（head `c600bcfc`）→ GPG tag `v0.85.104`（对象 `918b8bf1`、verified、tagger `15:18:21Z`）→ release `52779172068` release job success（`15:38:06Z` 非 draft；DMG 队列取消 → 本地 2,268,185 B sha256 `c70b6148…` 补传 6 资产：DMG / JetBrains zip 1,648,631 B sha256 `b5c7c4bd…` / 四平台二进制 144,846,546 / 156,025,360 / 166,451,728 / 167,872,512 B）；JetBrains `15:24:36Z`；npm **277** 版（`15:29:10.851Z`、unpacked 8,170,483 B / 523 文件 / shasum `9933fa26…`）；`.vsix` **113,573 B** / sha256 `fcfa2df5…` / 10 文件；Marketplace `Version` 0.85.104 / `LastUpdatedDateString` `Wed, 30 Dec 2026 15:26:52 GMT` / 6 命中 / verified；API flags 63 `versions[]` 155 → **156**、`validated`、`lastUpdated` `2026-12-30T15:26:52.47Z`；两站 `websites` `d3e0c77`（package-info 0.85.104 / 9150；国内 deploy-cn.sh HTTP 200；国际 `dpl_3QSZz11Vw3bK6SsEs68wFBexoTvS` READY / Aliased / HTTP 200；两站 `/mipham-code` 3×0.85.104、0×0.85.103、2×9150）。

> **维护人**: One Mipham Corporation 技术委员会

---

## 项目概述

Mipham Code 是开源（Apache 2.0）的多模型智能编程终端，基于 Bun + React/Ink（CLI）和 Next.js（Web）构建。通过统一接口支持 Anthropic Claude、OpenAI GPT、DeepSeek、Qwen、ByteDance Doubao、Tencent Hunyuan 以及 MiphamAI 自有模型，提供 SSE 流式响应、工具执行和可扩展技能系统。

### 品牌定位

- **产品名**: Mipham Code
- **品牌**: MiphamAI（One Mipham Corporation 旗下）
- **许可**: Apache 2.0（开源核心）
- **产品页**: https://mipham.ai/code
- **安装**: `curl -fsSL https://mipham.ai/install.sh | bash`

### 终极愿景：CRSI

> 完整内容已迁至 [docs/crsi-overview.md](docs/crsi-overview.md)。

## 技术栈

> 完整内容已迁至 [docs/cli-reference.md](docs/cli-reference.md)。

## 开发命令

```bash
# CLI
cd apps/cli
pnpm dev          # bun run bin/mipham.ts（开发模式）
pnpm build        # bun build --compile（生产二进制）
pnpm test         # vitest run（9413 个测试）
pnpm typecheck    # tsc --noEmit
pnpm mutate       # stryker run（变异测试；18 文件 / 9 workers，2026-09-30 实测 33m25s、2026-12-11 本地 7m19s（未独立复核）；CI 全量 run 48738377427 成功 —— 5,439 变异体 / 72.35%（covered 77.54%），**必须在本目录下跑**，见 ROADMAP T3c）

# Telemetry（接收端）
cd apps/telemetry
pnpm test         # vitest run（179 个测试）
pnpm build        # tsc -p tsconfig.build.json && cp src/allowlist.json dist/
pnpm start        # node dist/server.js（默认 127.0.0.1:9099）
pnpm report       # node dist/report.js --since 7d [--json] [--raw]

# Web
cd apps/web
pnpm dev          # next dev
pnpm build        # next build
pnpm typecheck    # tsc --noEmit

# 根目录
pnpm -r typecheck # 全量类型检查
pnpm -r test      # 全量测试
pnpm lint         # ESLint
pnpm format       # Prettier
```

---

## 架构设计

### Provider 层（13 家，按字母序）

> 完整内容已迁至 [docs/cli-reference.md](docs/cli-reference.md)。

### 按模型的提示与工具面（harness profile）

`ModelInfo.tier`（可选：`frontier` / `standard` / `small`；缺省 `standard`，**不改变任何行为**）与 `config.harness.profiles[<model id>]` 逐字段覆盖共同决定 profile（`core/harness-profile.ts`）。`small` 的默认：提示走 `compact`（只去掉 `Critical Thinking Self-Check` 这一行为脚手架；安全段、指令文件、署名规则不动），工具面收窄到 `SMALL_MODEL_TOOLS`（Bash / BashOutput / Read / Write / Edit / Glob / Grep / Skill）。工具面在**每次请求**解析（`QueryEngine.getToolDefinitions`），`/model` 切换下一次请求即生效；提示在 `switchProvider` 时经登记的 rebuilder 重建（无 rebuilder 的路径为 no-op）。**子代理按它自己解析出的模型**取同一份 profile：工具面同样收窄、延迟工具同样隐藏（agent 定义在 `tools:` 里显式点名的除外）；子代理的提示不动——它由 agent 定义或一行内建构成，没有可裁的宿主编排脚手架。**不按模型 id 猜档位**——档位只能由 provider 配置声明。

`harness.completionEvidence`（`off|warn|block`，默认 `warn`）是 **Task 完成证据闸**：`completed` 按「最近一次进入 `in_progress` 以来」（没进过则自创建起）的 supported 事后决策（Bash exit 0 / Write 文件存在 / Edit 已应用）标记 `supported`（附检查器来源）或 `unverified`；`block` 拒绝无证据的完成且不改任何状态，`off` 不写标记。CLI 与 daemon 都经 `setCompletionEvidenceGate` 注入。

### 工具层（35 个工具）

> 完整内容已迁至 [docs/cli-reference.md](docs/cli-reference.md)。

### Skills 系统（28 个内置技能）

> 完整内容已迁至 [docs/cli-reference.md](docs/cli-reference.md)。

### Slash 命令系统（168 个）

> 完整内容已迁至 [docs/cli-reference.md](docs/cli-reference.md)。

### 记忆系统

> 完整内容已迁至 [docs/cli-reference.md](docs/cli-reference.md)。

### 遥测与崩溃上报（T1 CLI 侧 + T1b 接收端）

> 完整内容已迁至 [docs/cli-reference.md](docs/cli-reference.md)。

### 核心引擎

> 完整内容已迁至 [docs/cli-reference.md](docs/cli-reference.md)。

### Vajra-Hṛdaya 内核（自建服务内核）

> 完整内容已迁至 [docs/cli-reference.md](docs/cli-reference.md)。

### OS 命令沙箱（可选）

`security/sandbox.ts` — Bash 与 Git 的子进程可经 OS 级沙箱包装：macOS `sandbox-exec`（SBPL：写默认拒绝，仅工作区 + 临时目录可写；`strict` 另断网）或 Linux `bubblewrap`（`/` 只读 + 同名可写 bind，`strict` 加 `--unshare-net`）。开关 `--sandbox off|workspace|strict` > `MIPHAM_SANDBOX` > **用户级** `config.yml` 的 `sandbox:`（项目级配置不能关沙箱，克隆的仓库不能替用户做这个决定）；daemon 同规则。默认 `off`（`npm install` 需要网络）。平台不支持或包装器缺失时 **fail-closed 拒跑**，不静默降级；拼错的模式被拒绝而不是回落 `off`。

### Agent 系统

> 完整内容已迁至 [docs/cli-reference.md](docs/cli-reference.md)。

### MIPHAM.md 人格系统

> 完整内容已迁至 [docs/cli-reference.md](docs/cli-reference.md)。

## 测试

### 测试目录一览

> 完整内容已迁至 [docs/testing-overview.md](docs/testing-overview.md)。

### 测试注意事项

> **本表只统计 `apps/cli/test/`。** `apps/telemetry` 是独立工作区（12 文件 / 179 测试，自带
> `vitest.config.ts` 与阈值），**不在上表内**，全量跑用 `pnpm -r coverage`。
> `integrity` 行的 20 个守卫文件含 **daemon 能力对等**（`daemon-capability-parity.test.ts`：15 个注入点
> 全集 − 具名豁免表 = daemon 实接集，两向相等）与 **T4 未接线处置**（`unwired-disposition.test.ts`：
> 删的必须不存在、留的必须仍零引用，陈旧豁免为红），外加 **状态写侧族守卫**（`state-write-integrity.test.ts`：
> 裸写清单两向相等 —— 新成员不在清单里为红、清单陈旧也为红，且已收口模块必须仍见得到助手调用）
> 与它的**读侧姊妹件** `read-side-shape.test.ts`（往真 store 写毒化负载、经真加载器读回；每个成员都配
> 良构正向对照——没有它，畸形那半全绿可能只是因为探针压根没读到那个文件），外加 **工作流钉 SHA**
> （`workflow-pinning.test.ts`：每条 `uses:` 必须钉 40 位 commit SHA 且带 `# vN` 注释 —— Dependabot
> 与人都靠那个注释；配一条「解析条数 == 源码里 `uses:` 裸行数」的正对照，否则漏解析的那些在
> 「全部合规」里根本不出现）。
> **注意别把这类
> 说明写进上表单元格** —— 该列宽由最宽一行决定，加长一行 prettier 会重排全表 23 行（本批实测
> +2,662 字符，正是 `CLAUDE.md` 越过 40k 的那一次）。
> **跑 `apps/cli` 全量必须 `cd apps/cli` 再跑**，`--root apps/cli` **不够** —— MCP 测试
> spawn 子进程（`bun run test/mcp/mock-server.ts`）且 `StdioTransport.start` 不传 `cwd`，
> 子进程继承 `process.cwd()`；从仓库根跑会 **31 个假红**（`mcp/*` 28 + `crsi-sandbox` 3），
> 全是路径问题，别去查 MCP 代码。

> **若本机 `git` 报 Xcode 许可证未接受**：`core/crsi-*` 与 `core/instructions` 中 21 个测试会 shell 调真
> `git`，会被一并挡住而**假红**（极易误判为回归 —— 曾实际发生）。判定方法：把这些文件单独跑一遍，
> 看报错是否为 `You have not agreed to the Xcode license agreements`；或直接 `/usr/bin/git --version`。
> 一次解决：`sudo xcodebuild -license accept`（**保持 Xcode 为活动开发者目录**，不影响 §十六 的打包公证；
> 换 `xcode-select -s` 到 CommandLineTools 则会连带把 `productbuild` / `xcrun notarytool` 切走，勿用）。
> 2026-09-15 已在本机执行，全量 **2510 passed + 2 skipped / 0 失败**。

测试框架: Vitest 5，mock: `test/__mocks__/bun.ts`

---

## CI/CD

GitHub Actions 10 个 job 流水线：`typecheck → lint → format → build-cli → build-web → test → security-audit → penetration-test → install-scripts → windows-smoke`

触发: push/PR to master/main

另有独立工作流 `mutation.yml`：**每周日 18:00 UTC** 全量跑 Stryker（`apps/cli/stryker.config.json`），报告进 artifact 与 job summary。监控性质 —— `thresholds.break` 为 null，分数不阻塞任何流程；它看的是「变异体还杀不杀得死」，覆盖率读数看不见这一层。手动可 `workflow_dispatch` 触发。

---

## 部署与分发

> 完整内容已迁至 [docs/cli-reference.md](docs/cli-reference.md)。

## 页面路由（Web）

> 完整内容已迁至 [docs/cli-reference.md](docs/cli-reference.md)。

## 关键约束

- CLI 运行时优先 Bun，兼容 Node.js 22+
- 所有 Provider 保持字母序排列
- MIPHAM.md 为 AI 人格权威来源，修改需记录版本变更
- 工具实现必须通过 permission 层审核
- Skills 文件后缀：standard 为 `.SKILL.md`，mipham 为 `.mipham-skill.md`
- 代码风格：ESLint（flat config）+ Prettier，CI 强制执行
- **Windows 原生**：`Bash` 按平台解析 shell（POSIX `bash -c`；Windows `pwsh` → `powershell` → `cmd`，见 `tools/exec/shell.ts`）；`Bash` 静态守卫同时覆盖 PowerShell/`cmd` 的递归删除写法（`Remove-Item -Recurse`、`rd /s`，目标集合与 POSIX `rm` 对齐）；`Grep` 在 rg 缺失时 Windows 走 `findstr`（模式经 `/G:` 临时文件，避开命令行二次解析）；进程树清理 Windows 用 `taskkill /T`（`security/process-kill.ts`）；系统提示含 Platform/Shell 段。CI 的 `windows-smoke` job 在 windows-latest 真跑 PowerShell / taskkill / findstr。OS 沙箱在 win32 **fail-closed**（`--sandbox` 会被拒绝，不假装有沙箱）
- **ESLint 已开 type-checked**：`@typescript-eslint/no-floating-promises` 钉在 **`error`**（根 lint 脚本是裸 `eslint .`、**无 `--max-warnings`** ⇒ 写成 `warn` 等于零强制）；type-aware 规则依赖 `parserOptions.projectService`，`scripts/`、`vitest.config.ts` 等不在任何 tsconfig 里的入口须列进 `allowDefaultProject`（否则该文件抛解析错、**所有规则对它静默失效**）。仓库绿证明不了规则能触发（fixture 被 `eslint .` 忽略），生效证明在 `test/integrity/lint-rules.test.ts`
- 提交信息遵循 Conventional Commits
- **评审策略（solo 例外，经批准）**：本仓库当前只有一名常规贡献者，因此**不启用**集团 `CLAUDE.md` §三 的「PR + 至少一名资深工程师审批」门禁，变更直接提交 main。这是**显式例外**，不是遗忘。补偿控制：Conventional Commits + 本地门禁（typecheck / lint / 全量测试 / 覆盖率阈值 / integrity 守卫）+ pre-push 钩子 + CI 10 个 job 全跑。**例外失效条件**：第二位常规贡献者加入，或一次事故复盘指向「缺少评审」，即恢复 PR + 审批流程
- **安全拒绝**: 拒绝编写恶意代码、恶意软件相关文件；授权安全测试（渗透测试、CTF）例外
- **任务执行流程**: 搜索理解代码库 → 实现方案 → 验证测试 → lint/typecheck，每步有明确验证点
- **高效调用**: 多个独立工具调用应在同一批次并行发出，减少往返延迟
- **禁止自动提交**: 用户未明确要求时，不得自动执行 `git commit` 或 `git push`

---

## 最近提交

> **变更记录不放在本文件里** → [`docs/claude-md-history.md`](docs/claude-md-history.md)：最近提交全表 +
> v1.0.0 起全部修订。查「某次改动属于哪次提交 / 哪一版 / 当时为什么改」时读它。
>
> **为什么不留表（2.66.0 起的硬约定）**：本文件每次会话整份加载，且与本仓其余指令文件**共用**
> 40,000 字符预算，而这两张表
> **每次改动都必须增长** —— 只要表住在文件里，就必然反复「超限 → 压缩 → 又超限」。收紧窗口治不了本：
> prettier 把 markdown 表的列宽设成**最宽那一行**、全表按它补齐，故新增一行的边际成本 ≈
> **最宽行宽 × 行数**，不是该行自身的长度（实测：一行写成 1,023 字符 ⇒ 整表 3,432 → 9,383 字符）。
> 两段合计曾占全文 **21.9%**（8,230 字符）。移出后本文件不再随每次改动增长；当前版本的要点写在
> 文件头的 `最后更新` / `前一条` 两行（散文，1:1 成本、无 padding），旧的逐字落进 history.md 的
> 「窗口行存档」。由 `apps/cli/test/integrity/tool-reference-integrity.test.ts` 机器强制：两段
> **零数据行** + 指针在位 + **存档在位且两张全表都还在**，连同**本仓指令载荷 ≤ 40,000 字符**的体积预算
> （2026-09-28 换向：旧尺量的是单份 `CLAUDE.md` 在盘上的字符数，与启动告警量的**装载总额**互不相干
> ⇒「守卫绿」与「告警响」可以并立；现量装载器自己那一份读数，且与告警用**同一个常量**）——
> 40k 是当初触发拆分的红线（拆分 17 小时后曾二次越过：21,193 → 56,001）。

---

## 🏗️ 邻居项目（跨项目操作必读）

> 完整内容已迁至 [docs/cli-reference.md](docs/cli-reference.md)。

## 下一步计划

> **已完成的批次不放在本文件里** → [`docs/claude-md-history.md`](docs/claude-md-history.md)：2026-08-16 起
> 四个「已完成」批次的**逐字原文**（19 条）。查「某个已收口的计划属于哪一批、当时做到哪」时读它。
>
> **为什么搬（2026-09-28）**：这一段与「最近提交 / 修订历史」是**同一物种** —— 每次收口都必然增长，
> 而它对每一次会话的载荷毫无贡献（只有**回看**时才需要）。搬走的 19 条正文实测 1,767 字符
> （`CLAUDE.md` 32,114 → 30,633）。留下的**待办**是活的，故留原位。

**待办**：

1. **Bot 远程控制扩展** — Feishu（v0.47.0）+ Telegram（长轮询）+ 企业微信（长连接 WebSocket，v2.7.2）+ 钉钉（Stream Mode 长连接，v2.10.0）四频道已全部落地
2. **桌面 App** — macOS/Windows 桌面版（大工程，暂不排期）
3. **Obsidian MCP `get_vault_info` 第三方 bug** — `@zethictech/obsidian-mcp` 调了不存在的 `obsidian vault` 命令（1/34 工具），不影响写 note（save-to-wiki skill 已注明绕开）；等上游修复

---

### 修订历史

> **完整修订历史** → [`docs/claude-md-history.md`](docs/claude-md-history.md)：v1.0.0 起全部条目，
> 查「某条规则是哪一版引入的、当时为什么改、谁审的」时读它。
>
> **本文件不再保留任何条目**（同上方约定，2.66.0 起）：表住在 40k 预算的文件里就必然随每次改动
> 增长。被挤出的窗口行**逐字**存进 history.md 的「窗口行存档」。
