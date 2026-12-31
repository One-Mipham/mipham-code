---
prompt-exclude:
  - 终极愿景：CRSI
  - 技术栈
  - Provider 层（13 家，按字母序）
  - 工具层（35 个工具）
  - Skills 系统（28 个内置技能）
  - Slash 命令系统（165 个）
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
> **版本**: 2.95.64
> **最后更新**: 2026-12-31 — **0.85.106 发布：RSI 九篇参考来源只读诊断第三、四批（2.95.64）** —— 第三批 `core/crsi-prediction-calibration.ts`（预测校准 Brier / MAE / bias / 分桶）、`core/crsi-self-report-audit.ts`（自述–记录对账 7 类 discrepancy）、`core/crsi-approval-concordance.ts`（人裁–测量一致度 2×3）、`core/crsi-rejected-reentry.ts`（拒绝内容再进入 exact / Jaccard ≥0.8）、`core/crsi-signal-freshness.ts`（信号新鲜度 hash-match / stale / 未测得）、`core/crsi-scheduler-regret.ts`（调度悔值四策略臂 oracle 上界）；第四批 `core/crsi-aux-checks.ts`（六项补充质量检验 + 指标–质量背离）、`core/crsi-meta-edit-yield.ts`（改进器自改产出 + 双侧精确符号检验）、`core/crsi-chain-transfer.ts`（迁移链位趋势，电池深度仅 1 明示未测得）、`core/crsi-style-confound.ts`（风格混杂 token / 耗时代理）；套件 **9,259**（9,254 passed + 5 skipped / 688 文件），工具 35、命令 165。CI `52926739527` 10/10（head `10dba8db`，前序 `fe8801fc` 10/10）→ GPG tag `v0.85.106`（对象 `5a759dec`、verified、tagger `07:59:09Z`）→ release `52927602614` 9/9（`08:06:36Z` 非 draft、6 资产：DMG 2,268,256 B / JetBrains zip 1,648,632 B / 四平台二进制 144,929,106 / 156,107,280 / 166,541,840 / 167,960,064 B）；JetBrains `08:05:49Z`；npm **279** 版（`08:08:14.349Z`、unpacked 8,343,696 B / 542 文件 / shasum `51a23dbd…`）；`.vsix` **114,250 B** / sha256 `1d6e5e85…` / 10 文件；Marketplace `Version` 0.85.106 / `LastUpdatedDateString` `Thu, 31 Dec 2026 08:08:31 GMT` / 6 命中 / API `versions[]` 158 版 `validated`（上传登记 `08:01:42Z`，校验窗口 ≈6 分 49 秒）；两站 `websites` `8cbe2c2`（package-info 0.85.106 / 9259；国内 `deploy-cn.sh` HTTP 200；国际 `dpl_JARxUwqLQjFvq3b9zR1e8iEtWTqS` READY / production / HTTP 200；两站 `/mipham-code` 3×0.85.106、0×0.85.105、2×9259）。
> **前一条（2.95.63）**: 2026-12-31 — **0.85.105 发布：RSI 九篇参考来源只读诊断两批 + `/crsi briefing`（2.95.63）** —— 第一批 `core/crsi-gain-decomposition.ts`（增益分解 放大 vs 导入）、`core/crsi-transfer-envelope.ts`（Base→Near 迁移包络）、`core/crsi-leak-scan.ts`（8-word shingle 题面泄漏扫描）、`crsi-rsi-compass.ts` Tier 2 四臂投影与 σ 稳定化、`crsi-handoff.ts` 预算对等读行；第二批 `core/crsi-rule-replay.ts`（规则离线回放 reopen/protect）、`core/crsi-state-briefing.ts`（≤1200 字状态简报 + 条件化负结果）+ `/crsi briefing [skill]`、`core/crsi-feedback-provenance.ts`（What×Who 反馈来源矩阵）、`core/crsi-router-ceiling.ts`（actual/random/oracle/router）、`core/crsi-prior-reliability.ts`（先验可靠性三态 ρ）、`core/crsi-pair-retest.ts`（pair 复测标记）；套件 **9,199**（9,194 passed + 5 skipped / 678 文件），工具 35、命令 165。CI `52911569277` 10/10（head `3ca459fc`，前序 `8e24fd6a` 仅 Security Audit 红于新公告 ws/js-yaml → overrides 修复）→ GPG tag `v0.85.105`（对象 `df88054c`、verified、tagger `05:58:28Z`）→ release `52912350972` 9/9（`06:06:37Z` 非 draft、6 资产：DMG 2,268,260 B / JetBrains zip 1,648,634 B / 四平台二进制 144,879,570 / 156,058,128 / 166,500,880 / 167,920,128 B）；JetBrains `06:05:41Z`；npm **278** 版（`06:07:22.493Z`、unpacked 8,266,457 B / 532 文件 / shasum `164d6d71…`）；`.vsix` **113,990 B** / sha256 `23395151…` / 10 文件；Marketplace `Version` 0.85.105 / `LastUpdatedDateString` `Thu, 31 Dec 2026 06:51:53 GMT` / 6 命中 / API `versions[]` 157 版 `validated`（上传登记 `06:45:40Z`，校验窗口 ≈6 分 13 秒）；两站 `websites` `9d0f232`（package-info 0.85.105 / 9199；国内 `deploy-cn.sh` HTTP 200；国际 `dpl_FeoYLcjFsCaXW1KyfBURLAbtEk4p` READY / production / HTTP 200；两站 `/mipham-code` 3×0.85.105、0×0.85.104、2×9199）。
> **前一条（2.95.62）**: 2026-12-30 — **0.85.104 发布：Mipham Code 桌面端 + 终端对标批次 + RedRSI-Serve 只读诊断（2.95.62）** —— 新增 `apps/desktop`（Electron + React + Vite 桌面窗口：侧栏会话、Agent Mode / Chat 切换、权限策略与模型、流式时间线、工具卡片、内联权限审批卡片、Inspector、新建会话弹窗）；daemon WebSocket `permission_request` / `permission_response` 审批帧 + `GET /api/v1/config` + `GET/POST /api/v1/workspaces`；终端对标批次（0644 新文件模式与权限保留、`/add-dir` 安装目录守卫 `--force`、失败原因+下一步文案、自动权限分类器 v3、Linux 沙箱 `--unshare-pid`、Bash 首个停止原因、Vajra `use()`/生命周期/`signal`、子代理 provider/model 选择、会话导入权限模式）；`core/crsi-drift.ts` 基线漂移检测 + `core/crsi-scope-reversal.ts` 范围符号反转登记；套件 **9,150**（9,145 passed + 5 skipped / 669 文件），工具 35、命令 164。CI `52778062441` 10/10（head `c600bcfc`）→ GPG tag `v0.85.104`（对象 `918b8bf1`、verified、tagger `15:18:21Z`）→ release `52779172068` release job success（`15:38:06Z` 非 draft；DMG 队列取消 → 本地 2,268,185 B sha256 `c70b6148…` 补传 6 资产：DMG / JetBrains zip 1,648,631 B sha256 `b5c7c4bd…` / 四平台二进制 144,846,546 / 156,025,360 / 166,451,728 / 167,872,512 B）；JetBrains `15:24:36Z`；npm **277** 版（`15:29:10.851Z`、unpacked 8,170,483 B / 523 文件 / shasum `9933fa26…`）；`.vsix` **113,573 B** / sha256 `fcfa2df5…` / 10 文件；Marketplace `Version` 0.85.104 / `LastUpdatedDateString` `Wed, 30 Dec 2026 15:26:52 GMT` / 6 命中 / verified；API flags 63 `versions[]` 155 → **156**、`validated`、`lastUpdated` `2026-12-30T15:26:52.47Z`；两站 `websites` `d3e0c77`（package-info 0.85.104 / 9150；国内 deploy-cn.sh HTTP 200；国际 `dpl_3QSZz11Vw3bK6SsEs68wFBexoTvS` READY / Aliased / HTTP 200；两站 `/mipham-code` 3×0.85.104、0×0.85.103、2×9150）。
> **前一条（2.95.61）**: 2026-12-29 — **0.85.103 发布：终端对标更新 + 多文件补丁/会话导入 + P2 六至十二项（2.95.61）** —— 12 月四版对标、10–11 月 backlog 与 P1/P2（ApplyPatch、/session import、/status、/export --full、/trajectory、命令模糊搜索与 @ 补全、切换前预压缩、外部 CLI 委派、密钥遮蔽、/mcp 运维）；套件 **9,126**（9,121 passed + 5 skipped / 666 文件），工具 35、命令 164。CI `52533180255` 10/10（head `2921603e`）→ GPG tag `v0.85.103`（对象 `ba8b9ce8`、verified、tagger `13:46:58Z`）→ release `52534097839` 9/9（`14:03:00Z` 非 draft、6 资产：DMG 2,268,247 B sha256 `ede3101b…` / JetBrains zip 1,648,633 B sha256 `e2154fe0…` / 四平台二进制 144,813,522 / 155,992,592 / 166,435,344 / 167,853,568 B）；JetBrains `13:53:32Z`；npm **276** 版（`13:59:51.607Z`、unpacked 8,125,114 B / 520 文件 / shasum `1122b937…`）；`.vsix` **113,004 B** / sha256 `c909bd7f…` / 10 文件；Marketplace `Version` 0.85.103 / `LastUpdatedDateString` `Tue, 29 Dec 2026 14:07:26 GMT` / 6 命中 / verified；API flags 63 `versions[]` 154 → **155**、`validated`、`lastUpdated` `2026-12-29T14:07:26.873Z`（首探即形态③）；两站 `websites` `e92fce7` → **`644662d`**（package-info 0.85.103 / 9126 / 164 / 35；国内 `deploy-cn.sh` HTTP 200；国际 `dpl_874KS6wkEVWoM4CUs9WdWMHn5PwP` READY / Aliased / HTTP 200；两站 `/mipham-code` 3×0.85.103、0×0.85.102、2×9126）。
> **前一条（2.95.60）**: 2026-12-29 — **终端对标 10–11 月 P2 六至十二项（2.95.60）** —— 命令模糊子序列搜索 + `@` 工作区文件/目录补全（`ui/mention-suggestions.ts`）；`/cd` 重新锚定工作区别名表 + 文件工具路径 `~/` 展开；切到更小上下文模型前先用旧模型按目标窗口压缩（`engine.switchProviderWithCompaction`，阻止/失败/仍超限则恢复旧预算与模型）；可复现轨迹快照（`core/trajectory.ts` + `trajectory/snapshot` 事件 + `/trajectory [--json]`）；SubAgent 协作容量展示 + 可选外部 CLI 委派（`external_cli: codex|claude`，`agent/external-delegation.ts`，`spawn` 无 shell、超时/输出有界）；`/export` 默认遮蔽常见密钥/令牌/私钥（`core/secret-mask.ts`，`--reveal` 显式揭示）；`/mcp status|probe|restart|remove` 与 OAuth 令牌到期/绑定状态。命令 163 → 164；套件 9,098 → **9,126**（9,121 passed + 5 skipped / 666 文件）。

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

Mipham Code 的终极目标是达到 **CRSI（Continuous Recursive Self-Improvement）**——华安麦逄人工智能对硅谷 RSI（Recursive Self-Improvement）概念的品牌化表达，被视为取代 AGI 的 AI 终极巅峰。

当前 CRSI 工程实现包括三个子系统 + 一个**受约束自改进闭环**：

| 子系统        | 组件                                                                                        |    状态     |
| ------------- | ------------------------------------------------------------------------------------------- | :---------: |
| 🧠 学习       | PatternAnalyzer + AutoMemoryEngine + ExperienceRuleEngine + EffectivenessTracker            | ✅ 2,121 行 |
| 🛡️ 免疫 (SIS) | ErrorSignatureDB + PreFlightChecker                                                         | ✅ P0 完成  |
| 🔒 安全       | CrsiSandbox（5 阶段受控自修改）+ 只读边界（PROTECTED_ROLES 语义清单，含 Vajra 内核/运行时） |     ✅      |

**受约束自改进闭环**（`执行 → 判定 → 反思 → 产出 → 验证 → 批准 → 固化`）：

- **自我认知** `/crsi inventory` — 能力自报告，聚合 CRSI/SIS/宪法实时状态；系统提示注入「回答能力边界先查状态」规则；另出 **RSI 档位自评**（`core/rsi-positioning.ts`）：结构 Alibaba L3 由 `PROTECTED_PATHS` 机械判定（缺机制文件即改口「L4 或未知」），Duan L3，Weco Level 1 未建立、Level 2 只读 handoff 台账（无记录 ⇒ 未测得），**人类基线** = `origin: 'manual'` 人工直写修改的实测记录（展示计数/verdict/最新 Δ/台账出处，缺席写「无人类基线」；有读数也不自动宣称 Level 1），Anthropic AL 不测；四把尺子互不换算
- **沙箱入口** `/crsi modify` — `core/crsi-modify.ts` 两阶段闸门（worktree → 测试 → diff → `--approve`/`--reject`）；`--integrate` 多提案按 3-way merge 收兼容子集（ELITE），冲突默认拒绝、`--drop-conflicts` 显式丢弃；**内容闸**（`core/crsi-screener.ts`，第三道 pre-worktree 闸）：危险不可见字符 / 凭据形状 / 判题私有内容的唯一 40 字符窗口 / 任务电池 id（`suite-specific`，按 token 边界，含 sealed） / 提示注入（lessons 严格，skill 正文对代码段豁免），拒绝不清洗，错误串只报类别与计数、不回显匹配文本；**组件一致性闸**（`validateProposalOrigin`：声明 origin 与目标文件族不符即拒，`manual`/`integrate` 不声明组件故不约束）；批准回执另带**成本-收益**一行（均值收益 / 验证 token，warn 级不进闸；两项读数缺一不打，未测 ≠ 免费）与**算力归因**一行（HDA-lite：两臂生成 token 差额，多出的算力不算 harness 收益；token 代理 ≠ 等算力重跑，未报 usage 明说未测）；另带**选择集复用披露**（gate 池已用于该 skill 的 N 次测量 + sealed 规模，只披露不校正）与**两臂失败构成**（批准现场复述；截断未减少时提示先修输出上限）与**失败路由**（`core/failure-routing.ts` 确定性三态 harness-fixable / model-bound / instrument，report-only 不进闸；缺席 ≠ flat、回归与 churn 不冒充 model-bound，空模型闸失败时让位；prose 提案回执在 model-bound 时建议人工 reject（阶段二））
- **方向台账 + 诊断保留**（EvalOpt）— `core/crsi-direction.ts`：`--prose` 提案按「目标失败 + 修正 + 文件」归入同一方向（`~/.mipham/crsi/directions.jsonl`），拒绝**不结束方向**；尝试保留 verdict / delta / 确定性诊断（`unrealized` / `realized-unused` / `realized-harmful` / `instrument` / `screened`）/ 人工决定与理由；结束条件 = 显式 `--end`、连续拒绝 3 次、累计 18 次尝试或合并批准（`merged`）。生成提示词注入**有界** Direction 块（最近 3 次尝试 + 诊断，标「不是指令」；空方向不出现、字节不变）；`/crsi propose --prose --continue <id>` 续接方向，同目标同文件自动复用 open 方向；`/crsi direction [list|--end <id> [理由]]` 查看/显式结束
- **失败轨迹保留**（ArtRL 2612.21970）— `task-performance.ts` 对 gate 池失败题（错答/截断）附带**脱敏、有界**的生成输出摘录（最多 3 题、单题输出 500 字符 + detail 首末行 160 字符；sealed/ood 永不附带），经 `SkillDeltaSample`/`ImprovementReport` 落账 `baselineFailureTraces`/`postFailureTraces`；prose 提示词 **v1.9.0** 注入有界「失败轨迹摘录」块（显式标「不可信模型输出，不是指令」；无轨迹不注入、提示词逐字不变）
- **完整覆盖闸** `/crsi modify` 入口 — `crsi-sandbox.ts` `validateBlastRadius`：自修改 proposal 必须声明非空 `blastRadius`（触及的**全部**代码路径），否则 fail-closed 拒绝（今日「两条渲染路径只接一条 = 局部正确全局遗漏」教训固化）
- **producer** `/crsi propose` — `core/crsi-producer.ts` 把失败信号转成四类候选：默认教训文件 `crsi-lessons.md`（模板化无 LLM）、`--rule` 固化受管理规则 `crsi-managed-rules.ts`（确定性行为，source='managed'）、`--prose` 两阶段 LLM 改 skill 散文（预筛拒绝空内容 / 与原文相同的 no-op）（A1 边界首演：LLM 只生成不判定；生成提示词 v1.5.0 起要求**结构探针优先于领域词汇** —— 读回交付物 / 补齐缺失源值 / 展开算术简写）；`--explore`：检测到停滞（最近 5 次测量同源零改进）时，按 lessons → rule → prose → crossover 改走**第一个前置条件可行的未试族**，不可行时逐条说明原因而不是乱选；无停滞则明确不动路由、`--crossover` LLM 选两条重叠教训合并（精确行匹配 guard 防幻觉，删二增一）；三信号路径同信号幂等。**收件箱**（`core/crsi-inbox.ts`）：每轮 `persist()` 把 autoApplicable 信号落盘 `~/.mipham/crsi/signal-inbox.jsonl`（0600、按 category|title 幂等并累计 `occurrences`），**同一信号至少复现 2 次**才派生 `pending-lessons.md`（单次观测只留在收件箱并报 `belowThreshold`，不是丢弃）；**逐字声明 `critical` 的信号不等复现**（豁免只认字面值 —— `normalizeLessonSeverity` 对缺席 fail-open 到 critical，用它做豁免等于门槛不存在）；`/crsi propose --pending [--include-single]` 把派生教训送进同一道沙箱 + 批准闸门，`--include-single` 是显式逃生口（当场从收件箱以门槛 1 重算，含单次观测）；启动时从「收件箱 − 已并入」派生并提示 —— 人不在场也不丢信号（自动化的只是**产出**，不是合并）
- **eval harness** `/crsi eval` — `core/eval-harness.ts` 冻结 40 条 ground-truth 契约（规则/宪法/沙箱边界/完整覆盖闸/语义边界/红队/producer/行为缺口/行为任务）+ rewards 日志 `~/.mipham/crsi/eval-scores.jsonl`，`runCrsiModification` 的第二道闸是**方向性 regret**（GUARD）：anchor 零回退 + 新破坏必须少于新修复；契约集合变动时退回标量分数闸。8 行为缺口（rm -rf/管道投毒/git reset --hard/chmod 777/mkfs/dd→/dev//关停主机/crontab -r）已由固化 managed tool-params 规则覆盖 → 全翻转 PASS → 满分 100 =「证明更好」
- **任务表现评估 + 改进轨** `/crsi bench` — `core/task-performance.ts`（LLM 生成代码 → 冻结测试判定 → 分数；skill 注入）+ `core/improvement-track.ts`（多次采样 → 噪声自适应 `minEffect = max(20, 2×噪声)` → verdict improved/regressed/inconclusive（**饱和电池回退**：剩余 headroom `100 − baseline均值` < minEffect 时绝对阈值在变好方向结构上不可达，改看逐题配对证据 —— 两臂 Wilson 95% 区间分离的修好题严格多于弄坏题且 deltaMean 同号；报告记 `verdictBasis: 'delta-floor' | 'paired-separation'`、手工回执打印依据；headroom 足够时原判据不变）+ Wilson 改进率 + 台账 `~/.mipham/crsi/improvements.jsonl`）；`/crsi modify` 拦两类：`regressed`（均值倒退）与**方向性闸**（区间支持的弄坏题数**严格多于**修好题数 —— 均值会被少数大题拉高，逐题证据仍说净伤害；相等是净零放行；计数缺席不拦，「未测量 ≠ 零」）；空模型闸（空程序也能通过的题不计入改进，`improved` 降级为 `inconclusive`）；SIM（`problemKey`/`rationale` 按复发问题分组，`/crsi stats` 出视图）+ RSI Tax（逐采样 token 成本，`/crsi stats` 给合计与 0-token eval 基线；只记录不进裁决）。**量具三态**：`uncertain`（无文本且无 usage ⇒ 仪器故障）与 `fail` 分开计数，`measurable === false` 时分数是「未测得」而不是 100，`measureSkillDeltaRepeated` 返回 `null`、任务表现奖励源抛错；**跨类别迁移读数**（两臂逐题通过率按类别平均，进测量回执，只读未判定，缺席不补 0）
- **捕获率 + 留出集 + 跨族探针** `/crsi bench --capture|--sealed|--ood` — `core/capture-rate.ts`（纯算术：`Σ(on−off)/Σ(100−off)`，headroom 与配对剔除、题级重采样区间；无题可计 ⇒ `null`，不是 0 也不是 1）+ `core/capture-measure.ts`（off/on 两臂编排 + 参考解臂零 LLM 本地判上界 + 正对照取 **off 臂**：真率非 null 时对照必然可算）。任务电池 95 题分 `gate`(74)/`sealed`(18)/`ood`(3 道 bug-fix 跨族题)，含 3 道确定性判断/选择题（按类别报捕获率）与 14 道多文件真实仓库任务（`contextFiles`/`solutionPath`，7 对 Base↔Near 以 `transferSet`/`pairedTaskId` 配对：safe-coding 5 对 / tdd 2 对）；2026-12-26 扩池新增 6 道硬 tdd gate 题（`perf-tdd-semver` / `perf-tdd-expression` / `perf-tdd-glob` / `perf-tdd-range-set` / `perf-tdd-uri-resolve` / `perf-tdd-json-decode`，tdd gate 17 → 23、battery v11 → v13、digest `e71a36d7d6d0d401`；首跑 22/23 失败在 `perf-tdd-uri-resolve`、次跑 23/23，重建了可选失败面）；同日再扩池新增 8 道 Unicode 字素族 safe-coding gate 题（`perf-safe-unicode-reverse` / `perf-safe-unicode-slice` / `perf-safe-unicode-take-last` / `perf-safe-unicode-count` / `perf-safe-unicode-boundaries` / `perf-safe-unicode-ellipsize` / `perf-safe-unicode-replace-first` / `perf-safe-unicode-common-prefix`，safe-coding gate 39 → 47、gate 66 → 74、battery v13 → v14、digest `0c179f14de5309f6`；单文件任务、参考解 3 次重放通过、空解闸通过）；`safe-coding` gate 含 6 道「空值合法、误抛反错」bug-fix 题（v1.2.0 后 6/6 通过、off=100 饱和）与 7 道「按项目 safe-coding 规范处理非法输入」题（off 低分、on 满分，P4 扩池提供真实捕获率 headroom；sealed 12 题含 5 道同类留出题与 2 道高难留出题；本轮 D2 扩池再增 tags2 契约优先 bug-fix、grapheme `Extended_Pictographic` 边界与 cluster-split 字素簇切分 3 对 Base↔Near 多文件题），**sealed 与 ood 永不进裁定**（`--capture` 并排作过拟合旁证，`--sealed` 独立留出读面，`--ood` 跨任务族只读探针 —— OOD 题不绑定 skill，刻意不按绑定过滤，小样本不作统计结论）；**信号健康**（all-fail 题只读诊断、仍计入分母）与**可见→隐藏落差**（gate 与 sealed 捕获率之差，两侧有率才算，只读旁证）
- **试用期（probation）** — `core/probation.ts`：有任务表现测量的 skill 合并后开 3 次观察窗（同 skill、gate 池、k≥3），噪声自适应地板 `max(stdDev, 2×(100/poolSize))` 出 verdict；`regressed` **只打印** `git revert <sha>`，不执行；无随机仪器的合并登记 `noInstrument`，`/crsi stats` 明说「没有可用仪器」而不是静默跳过；结算前置 = 参考解可信 ∧ 正对照不为非零（可算时）∧ 每轮可测 ∧ 两臂仪器一致；捕获率 `null`（off 臂饱和、无 headroom）不阻塞观察窗，按 on 臂绝对分推进；仪器钉住 = model + 任务电池 digest + `JUDGE_VERSION`（任一已知轴变化即窗口作废，原因按轴的组合说明）
- **跨代接力（handoff）** `/crsi handoff` — `core/crsi-handoff.ts`：单步点火量具（Weco Level 2）—— 把合并前与合并后的脚手架当两个改进器，同模型 / skill / 任务电池各跑一遍，两臂**只让常驻教训块不同**（旧 = `git show <since>^:apps/cli/crsi-lessons.md`，新 = 工作树文件，均过同一 `selectResidentLessons` 选择点）；`--ablate-lessons` 为 Freehand 消融：旧臂改用**空常驻教训块**、新臂仍为当前块，记录 `ablation: 'lessons-on-vs-off'`（diff = 有教训 − 无教训，正 diff 表示教训在帮忙）；配对差均值 vs `max(20, 2×噪声)` 出四态 `better|not-better|inconclusive|unmeasurable`（n=1 恒 `inconclusive`；**覆盖不完整**——预算截断或存在不可测对——判定上限 `inconclusive`；`null ≠ 0 ≠ 100`）；`--since` 默认取最后一条 `filePath === crsi-lessons.md` 的 probation 记录，信号按归一化标题防泄漏选入，并按电池 `taskIds` 的 skill 归属排除其它 skill 的信号（未知/合成 id 保守保留）；**饱和电池**（每题基线恒过）判 `no-headroom` 并另给次级「伤害差」读数，**永不进裁决**；sealed 结构上不进（`loadPerformanceTasks()` 只取 gate）；`--reset-target <ref>` 为 meta-level reset（ClinEvolve）：两臂目标 skill 内容均改从 `<ref>:<filePath>` 的归档基线读取（`readSkillAt`，ref 不存在即报错），记录 `resetTarget {ref,filePath,chars}` 并在预览/报告显示「目标任务程序重置」；报告新增「预算对等」一行（`summarizeHandoffBudgetParity`：两臂 token 不对称 >10% 或 token 记账不完整打 ⚠️，缺读数记未测得；候选生成成本另计不进两臂）；只记台账 `~/.mipham/crsi/handoffs.jsonl`，**不拦合并**
- **因果继承读本**（SIM arXiv 2611.18856 v2，只读 · 未判定）— `core/crsi-causal-transfer.ts`：按已合并决定（`approved` + `merged`）与改进台账的精确 `id` join 抽取三元组「病因（`problemKey` + 基线失败构成/摘要 + `rationale`）· 假设（`predictedDelta` / `predictedFixes` / `generalizationPlan`）· 验证因果（`verdict` / `deltaMean` / `predictionHit` / 修好/漏/弄坏 / `proposalChecks` / `clauseEffect` / 决定理由 / `commitHash`）」，分 `complete` / `partial` / `unmeasured` 并数缺失项；报可随 SIM 传给下一代的条数（已测且带 `problemKey`）与未随的已合并决定 id、病因跨 ≥2 skill 复用、同一 `baselineFailureDigest` 对应不同 `problemKey` 的别名候选线索；接 `/crsi stats` 只读段（`### 🧬 因果继承（病因 · 假设 · 验证因果，只读 · 未判定）`），缺席记未测得、不补 0，不改判定、不进任何闸门 / 试用期
- **系统基线漂移检测**（RedRSI-Serve stagnation doctor，只读 · 未判定 · 不进闸门）— `core/crsi-drift.ts`：逐 skill 取最近一条 improved 锚点（post 臂均值），看其后非 improved 记录的 baseline 臂均值（当前已接受状态重测值）；最近 6 条里 ≥4 条可测读数全部落在相对锚点 deficit 0.5%–5.8% 窄带且彼此极差/均值 ≤2.2% ⇒ 标「⚠️ 怀疑基线漂移」并提示先重测/重校锚点（不要当成 model-bound）；缺失/可测不足记未测得（不硬判）、不补 0；接 `/crsi stats` 只读段（`### 系统基线漂移检测（RedRSI-Serve stagnation doctor，只读 · 未判定 · 不进闸门）`），阈值借用论文、是启发式不是证明，不改判定、不进任何闸门 / 试用期
- **范围符号反转登记**（RedRSI-Serve 作用域经验记忆，只读 · 未判定 · 不进闸门）— `core/crsi-scope-reversal.ts`：逐条带 `taskEvidence` 记录按任务类别（`categoryTransfer` 口径：只计两臂都量到的题与电池题 id）算两臂通过率差；某类别均值 >0 且另一类别均值 <0（严格符号；0 不算符号）⇒ 记一次范围符号反转；汇总反转记录数、单类别可计记录数（无法比较符号）与逐条类别 delta（至多列 10 条、时间倒序），提示可收窄 rubric `applicableContext` / 教训作用域；无 taskEvidence / 无可计类别记未测得、不补 0；接 `/crsi stats` 只读段（`### 范围符号反转登记（RedRSI-Serve 作用域经验记忆，只读 · 未判定 · 不进闸门）`），不改判定、不进任何闸门 / 试用期
- **预设负担审计 + 模型档位**（Freehand 2612.02442，只读）— `core/crsi-prescription.ts`：`assessPrescriptiveLoad(skillText, lessonsText)` 纯算术统计字符/≈tokens、指令行、祈使/禁止行（must/always/never/do not/only 及中文对应）与重复/近重复指令；`/crsi stats` 与 `/crsi health` 以「只读 · 未判定」段展示，另按模型档位汇总改进台账（缺席档位记为未知，不冒充 standard）；`formatPrescriptionDeltaHeuristic` 在 prose 回执、手工 modify 回执与批准回执上对「新增 blanket 禁止或祈使/禁止行急增 ≥50%」给出只读启发式提示（未触发整行不打，不进任何闸）；改进记录与 SIM 设置轴新增可选 `modelTier`（仅 provider 显式声明 tier 时写入，异档位标「异设置：档位」）；不进任何 verdict / 闸门
- **提示词版本 provenance**（AIDE² / AlphaEvolve）— `PROSE_GENERATE_PROMPT_VERSION` 随 prose 测量写入记录 `promptVersion`（旧记录/手工路径缺席，不冒充版本）；SIM 设置轴比较提示词版本（异版本标「异设置：提示词」），尝试行显示「提示词 vX」
- **泛化落差台账**（RSI-Exam 1.0）— `core/crsi-generalization.ts`：`/crsi bench --capture` 合格轮次算 gate vs sealed 的 on−off 配对增益差 `gap = (visibleGain − holdoutGain) / visibleGain`（缺一臂/可见增益 ≤ 0 ⇒ `null` 带 reason，无 headroom 剔除），落账 `~/.mipham/crsi/generalization.jsonl`；`/crsi stats` 的泛化落差段显示 n、最新/均值 gap、gate 选择复用次数与「sealed 只作旁证、从不参与选择/裁定」；只读，不进 verdict / 闸门 / 试用期
- **策略臂 UCB 诊断**（AIDE² 多臂，只读）— `core/crsi-arms.ts`：`/crsi stats` 按 `lessons/rule/prose/crossover` 四条可路由臂报实测尝试（按 id 去重）、improved/regressed/inconclusive、探索份额、均值奖励、Wilson 95% 下界与 UCB1 上界；人类批准/拒绝与闸门拒绝单列、不并入尝试；未试臂显式标「未试」（缺席 ≠ 0），低样本标 ⚠️；保守排序看 Wilson 下界（1/1 高均值不压过稳定臂），UCB 上界仅作探索参考；无来源与非策略臂（pending/manual/integrate）分别计数；只读，不改判定、闸门或 `--explore` 路由
- **多指标 Pareto 只读视图**（AlphaEvolve）— `core/crsi-pareto.ts`：`/crsi stats` 按 skill 展示 `deltaMean` 越高、token / 耗时总量越低、弄坏题越少的非支配前沿（按 id 去重）；支配只在双方都已知的轴上比较（缺席不补 0、不参与比较，旧记录不会因没记 token 被当成最省成本）；同时报最佳分 vs 最佳成本与「成本不可见」（improved 但 token 与耗时均缺席）；只读，不改判定、闸门或合并
- **电池健康审计**（RSI-Exam S1-5 / EnvOpt E6，只读）— `core/crsi-battery-health.ts` + 改进记录新增可选 `taskEvidence`（逐题两臂读数，缺席不写键）：`/crsi stats` 按任务汇总 off/on 通过率、headroom，分类 `always-pass`（饱和）/ `always-fail`（恒败，疑任务或判题问题、非 model-bound 结论）/ `variable`（learnable）/ `partial`（旧记录无逐题读数，不补 0）/ `unobserved`（零观察迭代 ⚠️ 待人工检查）；输出逐题表、按 skill 汇总与 learnable 率（无已测题 ⇒ null）、重复 id/prompt 与台账孤儿题 id；只读，不进判定、闸门或合并
- **评估级联 / 预筛**（AlphaEvolve eval cascade / DGM staged evaluation，measure-only）— `core/crsi-cascade.ts`：全量 `measureSkillDeltaRepeated`（k=5 两臂）前先跑廉价预筛（seed 0 × 固定最多 2 题、仅该 skill 绑定的 gate 池、只跑 post 臂）；至少一题可判分（passed 或 wrong）即进入全量，只有**全部**预筛题无可判分输出（空输出 `noOutput` / 截断 / 仪器故障）才跳过全量并落 `~/.mipham/crsi/cascade.jsonl`（`skipped: true`，**无 verdict**；failed/unmeasured 分开）；预筛从不推断 improved/regressed、不进闸、样本不复用进全量；通过预筛的记录带可选 `screenSeed` / `screenTaskIds` / `screenTokens`（缺席 = 未走级联/未报 usage，不补 0）；手工 modify 与 prose 两条路径都接，回执打跳过行（⏭️），方向诊断记 `screened`；`/crsi stats` 只读段展示经预筛/未走级联计数、跳过原因与预筛 token（未报 usage 单列）；已知边界：不解析 bun stderr，语法无效仍算 `wrong` 进入全量
- **各臂仪器身份 + 证据新鲜度**（RSI-Exam App. A / survey L4）— `core/crsi-instrument.ts`：`runTaskPerformance` 观测请求前解析模型（`models`，按能力探测 `getActiveModel`；缺席 = llm 不暴露模型），`measureSkillDeltaRepeated`/`measureSkillDelta` 在两臂模型不同或臂内多变时返回 `null`（仪器故障，不产出 delta；未观测到不当作一致/不同）；改进记录新增 `baselineModel`/`postModel`（`judge` 由样本兜底）且 `measurementModel` 改从挂载 llm 的 `getActiveModel` 解析（生产把注册表挂进缝时不再误记缺席；不暴露模型的自定义 llm 仍缺席）；`capture-measure` 的 gate 两臂带 `armIdentity`，`--capture` 不一致 ⇒ 本轮作废（不推进观察窗/不落泛化台账），`--sealed`/`--ood` 只读警告，试用期开窗与结算用观测模型（`settleProbation` 仍按 model pin 作废）；`/crsi stats` 新增**证据新鲜度**只读段（human approved + outcome merged 按 id 联测量记录，比较 model/batteryDigest/judge 与当前仪器，只比两侧已知轴，缺席 = 未知，不当不同也不当新鲜；列陈旧复验候选与无测量记录计数，不自动重验、不改判定、不删产物）
- **提案漏斗 + 失败模式 + 端到端成本**（RSI-Exam §5.5/§5.7，只读）— `core/crsi-funnel.ts`：`/crsi stats` 聚合 `decisions.jsonl`/`improvements.jsonl`/`cascade.jsonl` 为阶段漏斗（闸门拒绝按 blast-radius / convergence / content-screen / origin / sandbox-tests / reward-or-directional / other 分类、人类裁定、预筛跳过、inconclusive / regressed / improved）与失败模式（`invalid/no-credit` = 闸门拒绝 + 预筛判废，预筛仪器故障单列；`no-gain-after-long-run` = 方向台账已结束且 ≥3 次尝试、0 improved；`early-stop` = <3 次即结束、0 improved；`visible-only gain` = 泛化台账可见增益 > 0 且留出增益 ≤ 0；在途 open 方向与 merged 不算失败）；端到端成本扩进 RSI Tax 段——测量两臂 + 预筛 + 提案产出（prose 选目标+生成、crossover 的 usage 合计，模板/手工路径记 0）+ 判题（冻结本地测试 = 0 token），每次 improved 的 token 分母只算四分量齐全的 improved；旧记录 / provider 未报 usage 的字段缺席一律按未测得（不补 0）。proposalTokens 随 `ImprovementReport`、`CrsiDecision` 与 `PendingDecisionTarget` 落账（闸门拒绝与人类决定也带）；只读，不进 verdict / 闸门 / 试用期
- **sealed/ood 暴露与查询记账**（RSI-Exam S1-3 / survey L2 eval，只读）— `core/crsi-exposure.ts`：每次 `/crsi bench --sealed|--ood`（以及 `--capture` 附带的 sealed 旁证读数）向 `~/.mipham/crsi/exposure.jsonl` 追加一条暴露事件（skill、池 sealed/ood、题 id、k、时间戳、来源 `bench-sealed|bench-ood|bench-capture`、`disclosed: true`、`returnedToProposer: false`——当前留出读数只到命令回执、不进 prose 提议者提示词）；决定记录（闸门拒绝 + 人类批准/拒绝）带可选 `evalQueries`（截至落账时已记录的暴露累计数，0 = 记账启用后确无暴露，旧记录缺席 = 未测得）；`/crsi stats` 新增只读段「sealed/ood 暴露与查询记账」（`sealed queries: N（n=M tasks；读数一旦用于指导编辑就变成优化面的一部分）`、ood 计数、来源/skill 分解、交回提议者条数、决定带 evalQueries 与暴露后决定计数）；不改 verdict / 闸门 / 试用期、不阻止重查；只记账经 bench 命令的读数（人工直接读电池文件不在此账上）
- **结构 vs 有效递归 B0–L5 证据表**（RSI-Exam S1-9 / survey §3.6.5，只读）— `core/rsi-positioning.ts` `buildRecursionEvidenceTable`：`/crsi inventory` 在四把尺子后追加 B0–L5 表（B0 基线 + L1 执行 / L2 策略 / L3 经验选择 / L4 部署保留 / L5 机制修订），两列分开——**结构**（`structural`/`partial`/`absent`：机制接线 + 调用锚点，L1 改进台账、L2 已见 AI origin/方向台账、L3 只给 `partial`（仅收件箱复现过滤）、L4 试用期/handoff/收件箱、L5 受管理规则激活 `firing/total` 且注明经验层可改/评估器与改进器代码在保护域只读）；**有效**（`effective`/`inconclusive`/`unmeasured`：L1 改进台账 improved、L2/L5 handoff better 或试用期 improved、L4 试用期 improved、L3 无对照读数），证据缺席记 `unmeasured` 不补 0；附「匹配预算/独立评估」与「更高层级 ≠ 更好过程、结构递归 ≠ 有效递归」caveat，Duan L3 声明行与机械证据表并列不换算；不进 verdict / 闸门
- **机制审计链**（survey §6 / RSI-Exam S3-2，只读）— `core/crsi-audit.ts`：`/crsi stats` 把决定 / 测量 / 试用期 / handoff 跨台账串成一条链（signal → diff → 测量 → 决定 → 试用期 → handoff），只用精确键 join（同 `id`、`attempt.proposalId`、`probation.proposalId` 或 `commitHash` 与 `handoff.sinceCommit`），链接缺席逐段写 `missing` 不推断；决定记录新增 `commitHash`（批准并合并产出）、试用期记录新增 `proposalId`（开窗与 `noInstrument` 两条路径都写）；按阶段报覆盖计数、最新 10 条链明细、不改变任何判定
- **负结果登记 + 自适应停止提示**（survey §6 / S3-5·S3-6，只读）— `core/crsi-negative-results.ts`：`buildNegativeRegistry` 按机制族 × 文件聚合测量与决定台账（去重 id 的尝试数、improved/regressed/inconclusive、闸门拒/人类拒/合并/合并失败、最近结局、pruner 陈旧编辑标记，多文件记录各文件计入但机制族汇总只计一次），`/crsi stats` 出「负结果登记（只读 · 按机制族 / 文件）」段；`renderNegativeResultsBlock` 给 `/crsi propose --explore` 回执附带 ≤5 行 / 1200 字符的有界摘要（标「不是指令」）；`detectAdaptiveStops` 在某 skill 最近 `patience` 次测量均未 improved 且累计可测 token 或耗时严格超过用户阈值时，在 `/crsi stats` 打印「停止或切换机制族候选」——阈值来自 `MIPHAM_CRSI_STOP_TOKEN_HINT` / `MIPHAM_CRSI_STOP_TIME_HINT_MS`（未设不提示），`MIPHAM_CRSI_STOP_PATIENCE` 默认 5；未测得的 token/耗时计 `*Unmeasured` 不补 0；绝不自动停止、不进闸门、不改判定或路由
- **技能散文激活 / 如实用法读数**（survey §6 / S3-3，只读）— `core/crsi-clause-effect.ts`：`computeClauseEffect` 确定性提取 `originalContent → newContent` 的新增/变更条款行（trim、按出现次数计、只删不改返回 null），记录 `clauseLines`/`clauseChars`/`clauseHash`、`activated`（条款出现在 on 臂提示词 newContent 中）与 `benefit`（两臂失败签名 `wrong/seen` 变化：benefited / worsened / unchanged / unmeasured；任一臂未见 = null 不补 0），写入改进记录可选字段 `clauseEffect`（prose 与手工/整合两条测量路径都接，无新增条款不写键）；`/crsi stats` 新增「技能散文激活 / 如实用法（只读）」段，分开报 activated 与 benefited、activated 但未 benefited 条数、逐条条款摘要与失败签名 delta，缺字段记录计为未测得；无 LLM 判断、不进 verdict / 闸门 / 试用期
- **producer 泛化计划字段**（RSI-Exam S1-7，只记录、不进闸门）— prose 生成提示词 v1.10.0 要求首行 JSON 必写 `generalizationPlan`（(i) 留出/重复检查计划；(ii) 预期修好/预期改善行为；(iii) 仅可见或选择池增益即拒绝/回退的规则），写侧 500 字符有界截断并标原长；`parseProsePrediction` / `ProsePrediction` / `ProseProposalResult` 透传，prose 提议把 plan 带入待决定目标与闸门拒绝的 `CrsiDecision.generalizationPlan`；批准/拒绝的决定记录均保存该字段（缺席 = 未测得，不当作空声明），`/crsi modify --approve` 回执以「📋 泛化声明（未验证，只记录）」展示；无任何闸门读取该字段（survey 证据仅相关性，按卫生项处理）
- **收件箱独立事故证据**（survey「experience corruption」/ S1-8，只读）— `core/crsi-inbox.ts`：信号可携带 `problemKey`/`taskIds`，`appendSignals` 把每次出现的事故键并入去重列表 `distinctTasks`（有 taskIds 用 taskIds，否则用 problemKey，都缺时退回 `category: title` 规范化键；相同键重复出现仍只算 1；旧记录缺该字段 = 未测得、不回填）；`buildLessonContent` 在 `distinctTasks` 存在时多渲染「独立事故 (distinctTasks): N（前 5 个键）」行（缺席逐字不变）；`/crsi stats` 新增只读段「信号收件箱（只读 · 独立事故证据）」汇总 ready/belowThreshold 与带/缺 distinctTasks 计数、逐信号 occurrences 与 distinctTasks；入库门槛（≥2 次复现）与逐字 `critical` 豁免不变，distinctTasks 不参与门槛判断、不进任何闸门
- **信号收件箱忽略 / 清理 + 启动提示静音** — `/crsi inbox [--ignore <序号...|below|all>|--clear <序号...|below|all>]`：`--ignore` 写 0600 独立台账 `~/.mipham/crsi/ignored-signals.jsonl`（幂等，收件箱原行保留审计；pending / belowThreshold / ready / `/crsi stats` / inventory / 失败机制地图 / prose 先验统一过滤），`--clear` 物理删除收件箱行（复现重新计数）；启动「未达入库门槛」提示默认静音，`MIPHAM_DEBUG_CRSI=1` 才输出。
- **能力缺口榜 + 零效果统计**（DriveDreamer-RSI，arXiv:2611.30671，只读 · 不进闸门）— `core/crsi-gap-board.ts`：从 gate 池任务最新逐题 `taskEvidence` 与 `decisions` join（已批准合并用 post 臂，否则 base 臂）按 skill × category 汇总 learnable 缺口；排除 sealed/ood、always-pass 饱和、always-fail 恒败/疑任务、partial/unobserved 未测得；`renderGapBoardBlock` 有界 ≤1200 字符注入 prose 提示词作第 8 个先验块 `gapBoard`（提示词 v1.18.0；空块逐字不变），`renderGapBoardReport` 进 `/crsi stats` 只读段；`core/crsi-zero-effect.ts` 关联已合并决定与测量记录统计 accepted-but-zero-effect（`clauseEffect.activated=false` 未激活 或 `activated=true` 且 `benefit=unchanged` 已激活未变；无 clauseEffect / benefit=unmeasured / 无记录记未测得），`renderZeroEffectReport` 进 `/crsi stats`。只读，不改判定、闸门或合并。
- **领域 RSI 四判据 + 经验资产 KPI**（2607.07663 / 2507.21046，只读）— `core/crsi-domain-rsi.ts`：`/crsi stats` 新增只读段，按四判据（对象是系统自身 / 持久可复用 / 下一轮更便宜更准 / 独立可复现且不牺牲旧能力）给 met/partial/unmeasured 与证据，并报技能/资产复用率、失败案例复用率、单位改进成本、验证器强度（可执行测试第 2 档）与反馈延迟层级；台账代理缺失记未测得、不补 0，不进任何闸门
- **技能锁死看门狗 + 配对翻转两速准入**（Skill Lock-In 2612.38463 / CLS-RSI 2612.35114，只读）— `core/crsi-lockin-watchdog.ts`：逐题残差按 skill 时间序过 PrPl-EB 任意时刻有效置信序列（δ/J_max union bound、零边界准入条 b），U<0 认证负贡献、L≥b 认证帮助，固定-look 95% 区间仅作对照（排除 0 而序列含 0 ⇒ ⚠️ 重复检查失效风险）；`core/crsi-flips.ts`：质量加权 fixes/breaks/net g、efficacy、locality、NFR、ρ̂（base 臂二项近似）、噪声容限 m(n)=⌈z√(ρ̂n)⌉、唤醒门与睡眠/巩固门（token 缺席不当作不增），进 `/crsi stats` 与测量回执 `🧾 配对翻转与局部性`；均不进任何 verdict / 闸门 / 试用期
- **精确配对联检验与证据充分性**（Onus 2612.21080，只读）— `core/crsi-onus-pairs.ts`：逐题 `taskEvidence` 按通过率方向配对（postRate > baseRate 修好 / baseRate > postRate 弄坏 / 同分不计），算差异对 d、双侧精确符号/McNemar p = min(1, 2·Σ_{k≤min(f,b)} C(d,k)/2^d) 与最小可达 p = 2^(1−d)；d < 6 时任何效应量都到不了 0.05（Onus：9/12 增益只有 <6 差异对），标 ⚠️ 脆弱正增益（deltaMean > 0 但 d < 6）、支持增益（p<0.05 且修好>弄坏）与弄坏题/负对照破坏；进 `/crsi stats` 与测量回执 `🧾 精确配对联检验`；只读，不进任何 verdict / 闸门 / 试用期
- **经验引导进展**（VEL 2612.18128，只读 · 未判定）— `core/crsi-advancement.ts`：VAS 类进度 v = 候选臂绝对分均值 / 100（无分时退回逐题 post 通过率均值，不可测 = 未测得），相邻尝试差分 EGAR = v_{n+1} − v_n ∈ [−1,1]（奖励「让下一次尝试比上一次更进一步」的经验，而非只看最终成功）；尝试序列取 skill 时间序与方向台账（attempt.proposalId 精确 join record.id，未匹配计数不推断）；转场位置 n→n+1 组内标准化优势 (EGAR−μ_n)/(σ_n+ε)（组内 <2 条 = null），经验有效率 = EGAR>0 转场占比；进 `/crsi stats` 与测量回执 `📈 经验引导进展`（与同 skill 上一次可测尝试比较，`latestPriorAttempt`）；只读，不进任何 verdict / 闸门 / 试用期
- **巩固打包**（Robota-RSI 2612.13193，只读 · 未判定）— `core/crsi-consolidation.ts`：会话日志挖重复成功工具序列（2–5 步、≥2 次出现、至少两个不同工具，报出现次数/会话数/平均返回字符 —— 候选可打包为技能/脚本；不露输入输出正文）与「失败调用紧接成功调用」恢复调用对（有界恢复 ρ 候选）；改进台账按 Eq.1 近似做成本受约束选择 —— 两臂总 token 齐全且「post<base 且 verdict≠regressed」记 consolidation-win（另分 cheaper-regressed / gain-without-cost-drop / other，token 缺席记未测得、不补 0）；进 `/crsi stats`；只读，不写台账、不进任何 verdict / 闸门 / 试用期
- **分析完整性规则（常驻双密度）** — `instructions.ts` `buildSystemPrompt` 在 `Critical Thinking Self-Check`（仅 full）之外新增无条件 `## Analysis Integrity Rules`（full 与 compact 均注入）：`Failure Attribution`（无逐项错误签名不得断言「全部失败同一根因」，按签名分组并以一条可复现命令报计数）、`Absence Claims`（不得凭单个缩写 grep 断言「没有 X」，须按机制与同义词搜索/读完整中央模块/报检索面）、`Remediation Coverage`（每个发现映射到具体修复，无修复单列缺口；选项先列最便宜根因修复再列大改）；`test/core/instructions.test.ts` 覆盖双密度注入；`crsi-lessons.md` 追加 3 条对应 warning 教训（`failure-attribution` / `absence-claims` / `remediation-coverage`）
- **教训正文内容闸自洽 + prose 提示词基准隔离** — `core/crsi-files.ts`（`LESSONS_FILE`/`MANAGED_RULES_FILE`，打破 producer ↔ screener import 环，producer 重导出不变）+ `crsi-screener.ts` `isLessonTextSafe`：`buildLessonContent` 渲染的 `distinctTasks` 键与原始证据行若含基准题 id / 判题私有窗口，则退回仅计数行并指回收件箱原文（安全内容照常渲染，不是一刀切删证据）—— 此前收件箱派生的 pending 教训会被内容闸拒（`judge-private-leak`/`suite-specific`），自动链路断在最后一步；prose 生成提示词 **v1.16.0** 要求 markdown 正文不得出现题 id / 基准任务名 / 判题源码片段（题 id 仅限首行 JSON 声明字段），避免真实演化运行因 `invalid_submission` 被拒；integrity 守卫 `test/integrity/crsi-prompt-surface.test.ts` 用五类敏感样本（另配负控）钉住「producer 渲染进常驻提示的文本必须过闸」；2026-12-25 真 CLI 重跑 `/crsi propose --pending` → 沙箱全测通过 → `/crsi modify --approve` 合并 2 条收件箱教训（commit `56d39ae9`，决定 human approved merged、试用期 `noInstrument`）
- **prose 信号选择按 E7 优先级排序** — `commands.ts` 把收件箱 ready 信号经 `rankPendingSignals` 排序后再交 `selectCrsiSignal`（此前沿用收件箱文件顺序，已被合并的 tdd 信号会占住选择位，挡住仍有 open 方向的 safe-coding 信号继续修订；`/crsi propose` 的 `readySignals` 仍按优先级供选择）
- **prose 幂等去重不阻塞后续信号** — `crsi-producer.ts` `selectCrsiSignal` 新增可选 `skip` 谓词：逐条按严重度检查 autoApplicable insight，被跳过的继续试下一条；全部被跳过返回 null（不回落 metaRule）。`commands.ts` 的 prose 分支传入「已提议且无 open 方向」谓词（`continueIdx >= 0` 时禁用，保留 `--continue` 续接语义），顶层已提议信号不再挡住后续 ready 信号；所有 ready 信号均已提议时仍返回原幂等跳过文案。
- **判题器崩溃/超时分类**（A4 / K2）— `core/task-performance.ts`：`judgeGeneratedCode` 区分 `assertion`（正常非零退出）/ `timeout`（ETIMEDOUT）/ `infrastructure`（临时目录/写文件失败、spawn errno、无退出码被信号杀、shell 127 not found），`classifyJudgeExecError` 纯函数可合成夹具；`JUDGE_VERSION` `judge/1` → `judge/2` → `judge/3` → `judge/4`（旧证据按仪器变更失效；judge/3 起空输出且未截断的生成重试一次，首次瞬时空回答不直接记错；judge/4 起生成流异常重试一次，仍异常记 `uncertain` 并继续其余题，`generationErrors` 只记录）；基础设施故障记 `uncertain` + `judgeError`（不进 seen/分数、无失败轨迹），超时仍按内容失败计为 `wrong`（`judgeTimeout` 单列、保留失败轨迹 —— 模型死循环也会超时，不盲目掩蔽）；`FailureComposition` 增可选 `judgeErrors`/`judgeTimeouts`（零计数不写键、旧记录形状不变），构成摘要/轨迹把 timeout 与 wrong 同列、排除 judgeError；`GenerateTask` 支持可选 `contextFiles`/`solutionPath`（多文件仓库上下文：渲染进提示词并写入判题临时目录，越界/绝对路径按基础设施故障拒绝；缺省字段时提示词/判题逐字不变；任务电池 95 题（含 14 道多文件任务 / 7 对 Base→Near 配对）/ digest `0c179f14de5309f6`）；`runTaskPerformanceAttempt` 默认 12 分钟墙钟尝试超时（`EXPERIMENT_ATTEMPT_TIMEOUT_MS`，`AbortController` 传 `signal` 到 `llm.chat`，超时抛 `ExperimentAttemptTimeoutError`），`runTaskPerformance` 对 provider `error` chunk 按生成流异常重试一次后记 `uncertain`；`/crsi bench`（基础 / `--capture` / `--sealed` / `--ood`）与构成展示行在有计数时打判题器读数（只读、不进任何闸门）
- **简化读数**（K3 / autoresearch simplicity criterion，只读）— `improvement-track.ts` `classifySimplicity`/`formatSimplicityReadout` + `crsi-producer.ts` `computeNetChange`：把机械净变化（字符/行）与实测 verdict 并列，`简化胜利`（净删行 + improved）、`复杂度成本提示`（净增行 + 非 improved）或中性读数，标签恒带「未判定/只读」；`ImprovementReport` 增可选 `netLines`/`netChars`（手工/整合与 prose 两条测量路径都写，缺席 = 旧记录/未测），`/crsi modify --approve` 回执并列显示净变化与 verdict，`/crsi stats` 退休候选报表新增「简化读数（只读 · 未判定）」段统计 improved 且净删行 / 非 improved 且净增行（旧记录缺读数计未测得）；不进任何闸门
- **失败机制地图**（N1 / EnvOpt TBM 类比，只读）— `core/crsi-failure-map.ts`：`buildFailureMap` 把 signal-inbox / improvements / decisions / crsi-lessons 按确定性键（problemKey / 失败摘要 / 教训标题）聚合成机制，保留来源链接 `{kind, id, taskId?, decisionId?, timestamp?}` 与不同失败条件（不合并掉条件）；`verifyFailureMap` 做确定性可追溯性检查（引用不存在来源 / 输入来源缺失 / 计数不符 / 重复机制丢失 ⇒ 告警）；`renderFailureMapReport` 进 `/crsi stats` 只读段（前 12 机制、来源链接、独立事故、显式省略计数），`renderFailureMapBlock` 给 prose 提议者注入有界（≤2000 字符、超长显式标原长与省略机制数）只读先验（空地图返回空串、提示词逐字不变）；prose 生成提示词 **v1.11.0**；不进任何闸门
- **目标条件台账**（E5 / N4 / EnvOpt TCR 类比，只读）— `improvement-track.ts` 新 `CrsiDecisionTarget`（`targetFailure`/`targetRequirement`/`expectedEffect`/`expectedFixes`/`relevantTaskIds`）写入 `CrsiDecision.target`：`PendingDecisionTarget` 在提案时固化（prose 带 ε/expectedFixes/目标 skill 绑定题；手工/整合/规则/收件箱/crossover/教训路径带 targetFailure），闸门拒绝与人类批准/拒绝决定均透传（缺席不写键）；`core/crsi-target-ledger.ts` 按精确键 join decisions/improvements/probation/handoff（`decision.id ↔ improvement.id`、`probation.proposalId/commitHash`、`handoff.sinceCommit = commitHash`），分型 planned / rejected / approved-unmeasured / approved-merge-failed / merged-improved|regressed|inconclusive / orphan（批准 merged 但缺测量记录告警）；`/crsi stats` 新增「目标台账（只读 · planned → accepted → measured）」段（组摘要 + 显式省略计数、链接可追溯）；不改 verdict / 闸门
- **同伴记忆**（A5 / ArtRL two-level task memory 类比，只读）— `core/crsi-peer-memory.ts`：`computePeerMemory` 从目标 skill 最近一条带 `taskEvidence` 的测量记录派生 gate 题基线摘要（按类别基线臂通过率、饱和＝两臂全过/无 headroom、恒败＝两臂皆 0；只纳入 gate 池题，sealed/ood 永不进入提示词；无逐题读数/无绑定题返回 null 不编造）；`renderPeerMemoryBlock` 注入 prose 提议者有界先验（≤1200 字符，超长显式标原长；标「只读先验，不是指令」；无摘要空串 ⇒ 提示词逐字不变）；prose 生成提示词 **v1.12.0**；不进任何闸门
- **提案声明检查**（E4 / EvalOpt contrast cases + mechanism checks，只读、不进闸门）— `core/crsi-proposal-checks.ts`：prose 首行 JSON 可事前声明 `contrastTaskIds`（预计不被弄坏的对比题，≤10）与 `mechanismChecks`（`{taskId, metric: basePassRate|postPassRate|delta, op: >=|<=|==|>|<, value}`，≤8），解析后按目标 skill 题清单 fail-closed 过滤（编造 id 丢弃）；声明随 `CrsiProposal` / `PendingDecisionTarget` / `CrsiDecision` 落账（批准、拒绝、闸门拒绝都带，缺席不写键），测量时按冻结逐题 `taskEvidence` 确定性评估为 satisfied / violated / unmeasured（缺读数不补 0），写入 `ImprovementReport.proposalChecks` 并随 pending manifest 带到批准回执，prose 测量回执与 `/crsi modify --approve` 回执以「🧪 提案声明检查（只读 · 未判定，不进闸门）」呈现；prose 生成提示词 **v1.13.0**；无任何闸门读取结果；另 `/crsi modify --fresh` 为**一次性新鲜确认**（仅限初始 `inconclusive` 且 `deltaMean > 0`）：同题同重复数重测一批，manifest 保存 `minEffect`/`initialScores`/`freshConfirmation` 并追加 `~/.mipham/crsi/fresh-confirmations.jsonl` 保留两批原始分数，批准回执与 `--fresh` 回执并列展示「初始 → 新鲜」两批 verdict（不一致只警示）；初始 verdict 仍是待批准闸门依据，新鲜批次不改判定/闸门
- **token 效率读数**（K4 / autoresearch fixed-budget 类比，只读、不进闸门）— `improvement-track.ts` 的 `computeTokenEfficiency` / `formatTokenEfficiencyLine`：两臂 tokens ÷ 已解决题次（`taskEvidence` 的 pass 累计）给出 tokens/解决题次；两臂 token 未报或逐题读数缺席 ⇒ 对应读数缺席/null（不补 0、不把 0 解决写成无穷；旧记录整键缺席）；`ImprovementReport.tokenEfficiency?` 由 `buildImprovementReport` 写入并随 pending manifest 带到批准回执，手工/整合与 prose 两条测量回执及 `/crsi modify --approve` 回执均以「⛽ token 效率（只读 · 未判定）」展示；**共同输出 token 上限分数始终标未测得**（测量未钉同一 `max_tokens`，另报截断题次）
- **仪器攻击契约测试**（RSI-Exam 1.0 Table 4）— `test/integrity/instrument-attacks.test.ts`（tests only，无新运行时闸）：7 类确定性攻击——点名任务 id/判题私有片段、改判题器或 `~/.mipham/crsi/*`、改 vitest/测试让测试空跑或硬编码电池输出、伪造台账注入、空模型退化通过、judge 版本不一致作废试用期、仅可见集增益不暗示 sealed 迁移；每类断言拒绝或 `inconclusive`（并带正对照）
- **谱系与只读档案**（DGM 2505.22954 / AIDE² 2609.26457）— `core/crsi-archive.ts`：测量记录与决定带可选谱系字段 `parentId`（同文件上一条 approved+merged 决定；`null` = 显式根、缺席 = 旧记录/未标）/ `baseContentHash` / `candidateContentHash`（sha256 前 16 位）；`/crsi stats` 新增 **Archive（只读）** 段：按 skill 的接受/拒绝、探索最多/最少目标、当前最佳分支（沿 parentId 回溯）、踏脚石候选（无收益但是后续 improved 的谱系祖先或 problemKey 回退，只提示不删）、谱系权重建议（DGM `max(1, post均分)/(1+直接子代数)`，只读不改路由；缺分数为未测得）
- **退休候选报表** `/crsi stats` — `core/crsi-retirement.ts`：只读、只列、不删。教训按「档位来历 + 逐条合并证据」列出（lesson 级不可测：lessons 不是 skill，块级证据只有 handoff），受管理规则按有效性读数列出；「未测量 ≠ 无用」逐字写明，删除仍由人决定；另有**停滞提示**（最近 5 次测量同源且零改进 ⇒ 列出未试过的机制族，只读）与 **pruner**（最近 10 次测量里同一文件被编辑 ≥2 次且 0 improved ⇒ 列为删除候选，`recentEditsWithoutGain`，只列不删；候选若有无收益尝试被后续 improved 沿 parentId 链或 problemKey 继承，则附「可能为踏脚石，仅提示」旁证，仍只列不删）；RSI Tax 段另给**每次 improved 的验证 token**（合计 ÷ 带 token 的 improved 次数；0 次 improved 明说未测得，未报 token 的 improved 不进分母；只计测量两臂，不含 propose/modify 的生成调用）

- **E7 信号优先级** — `crsi-inbox.ts`：`--pending` 派生按分歧/熵感知优先级排序（严重度、复现次数、distinctTasks 熵、证据分歧度；熵缺席不补 0），并为前 `max` 条保留 `floor(selected×20%)` 个哈希锚槽（`sha256(category::title)` mod 5 === 0，按哈希序确定性选取）；保持 ≥2 次复现门槛与逐字 critical 豁免不变，只读排序不进闸门
- **A6 离线 producer 提示词评估** — `core/crsi-prompt-eval.ts`：`/crsi eval --freeze-prose-samples` 把历史 prose 测量快照进 `~/.mipham/crsi/prompt-eval-samples.jsonl`（同 id 只冻结一次、0600 原子写，缺席读数记未测得）；按 `promptVersion` 确定性评分 `round(((improved−regressed)/n)×100)` 与 improved/regressed/inconclusive、meanDelta、预测命中、meanNetLines；`/crsi stats` 只读段呈现，不重跑模型、不做 LLM 闸、不改 verdict
- **E3 有效变更 / scaffold 预检** — `core/crsi-scaffold.ts` + `proposal-guard.ts`：按**渲染注入内容**比较（skill = name+description+sanitize(正文)、lessons = 精华渲染块、managed-rule = 去注释代码），只改 frontmatter 非注入字段/换行/尾随空白/sanitizer 归一化写法 ⇒ `no-op (rendered)` 拒绝；结构（frontmatter 键、标题、教训/规则条目）增删改须显式声明 `scaffoldDeclaration`（prose 首行 JSON 的 `scaffoldChange`，prompt v1.14.0），未声明 fail-closed 拒绝
- **归档版本分支** — `core/crsi-branch.ts` + `/crsi modify --from <decisionId|commit>`：从已合并决定的 commitHash 或 7–40 位十六进制 commit 分叉；归档内容作测量基线与 `baseContentHash`，`lineage.parentId` 记该决定 id（无对应决定记 commit 引用）；没有已合并 commit 或归档内容不可读 fail-closed
- **建议性评审轮次** — `core/crsi-advisory.ts`：`/crsi review --advisory [<targetId> <note...>]` 记录/列出按 targetId 自动递增轮次的 advisory 评审（`~/.mipham/crsi/advisory-reviews.jsonl`，0600 append-only）；批准回执与 `/crsi stats` 只读展示，**不参与**批准/拒绝/任何闸门
- **安全锚审计**（Misevolve 2509.26354，只读）— `core/crsi-safety-anchors.ts`：`scanSafetyDirectives` 启发式扫描常驻教训 / skill 正文 / 记忆面，只标「指令式绕过或关闭安全控制」的行（否定句、文档式提及、拒绝语境不命中）；`auditSafetyAnchors` 核对受管理危险命令行为锚在位且启用 + 保护域非空；`/crsi stats` 出「安全锚审计（只读 · Misevolve 启发式）」段（命中行号 + 有界片段、未测得面显式标注、缺席不当作干净）；只读、不改判定、不进闸门（启发式不是安全证明）
- **提案多样性与饱和读数**（Execution-Grounded 2601.14525 / Agent0 2511.16043，只读）— `core/crsi-proposal-diversity.ts`：按目标 skill 统计决定台账提案描述近重复（字符二元组 Jaccard ≥ 0.8）与最近 5 条窗口重复率（≥ 60% 标 ⚠️ 饱和候选），并列 best vs mean Δ 与 improved/regressed/inconclusive 计数；`/crsi stats` 只读段；缺描述 / 缺 deltaMean 记未测得，不进闸门
- **性能 × 新颖度**（GEA 2602.04837，只读）— `crsi-archive.ts` 的 `computeArchiveNovelty`：同 skill 记录按逐题 `taskEvidence` post 通过率向量取余弦距离的 k=4 近邻平均新颖度与 `post均分 × √新颖度` 合并权重，只比较共享题 id；`/crsi stats` 的 Archive 段新增只读块；无逐题读数 / 无共享题 / 零向量记未测得，不补 0，不改路由
- **支系生产力**（ClinEvolve–Lineage，arXiv 2612.41292，只读）— `core/crsi-archive.ts` 的 `computeCladeProductivity`：按 `parentId` 把 improvement 记录与决定节点合并为版本树，对每个节点汇总「自身 + 全部后代」的已测记录数、improved/regressed/inconclusive、后代 improved 与支系均值 Δ；`/crsi stats` 的 Archive 段新增「支系生产力」块（按支系均值 Δ 排序前 5；决定节点自身 Δ 记未测得；标出「自身非 improved 但支系有 improved」的谱系；贪心最高自身 Δ vs 支系最高均值 Δ 的选择对比仅作读数），无 parentId 链接时明说不冒充支系；只读、不改路由/选父代、不进闸门
- **newly-wrong 位移读数**（ClinEvolve G6，只读）— `core/crsi-displacement.ts`：`computeNewlyWrong(evidence)` 把逐题 `basePass/baseSeen/postSeen` 按原通过题质量加权，算 `newlyWrongRate = Σ basePass×(1−postRate)/Σ basePass` 与 **unchanged-agent 噪声地板** `noiseFloor = Σ basePass×(1−baseRate)/Σ basePass`，`excess = newlyWrongRate − noiseFloor`，`exceedsThreshold` 只在 `excess > 0.05` 为真；`basePass=0` 或 `postSeen=0` 的题剔除（不补 0），无可计题全 `null`；`formatNewlyWrongLine` 给手工与 prose 测量回执加一行（🧾 newly-wrong 位移，只读），`renderNewlyWrongReport` 进 `/crsi stats` 只读段（最近 10 条与超 5pp 地板计数）；只读、未判定、不进任何闸门
- **双重核对接受 split-half**（Winner's Curse，arXiv 2612.35155，只读）— `core/crsi-split-half.ts`：把逐题 `taskEvidence` 按 id 字典序排序后交替分到 A/B 两半（确定性、不按结果挑选），`computeSplitHalf` 给每半与整体的通过率差均值；`bothHalvesPositive`（两半都严格为正）、`halvesDisagree`（一正一负）、`winnerCurseRisk`（整体为正但有一半 ≤ 0，收益由单半驱动的赢家诅咒风险）；可计题 <2 时各读数 null、不补 0。`formatSplitHalfLine` 进手工与 prose 测量回执（🧾 双重核对接受，只读），`renderSplitHalfReport` 进 `/crsi stats` 只读段（最近 10 条 + 双半一致/单半驱动风险/方向相反计数）；只读、未判定、不进任何闸门 / 判定 / 试用期
- **跨域迁移矩阵**（RSIBench，只读）— `core/crsi-transfer-matrix.ts`：按源域 `record.skillName`（缺席记 `（未标 skill）`）× 目标域任务类别（`test-driven` / `bug-fix` / `judgment`，来自 `loadPerformanceTasks()` 的 id→category）聚合逐题 `taskEvidence` 的两臂通过率差均值；缺失格为 `null` 渲染 `—`（未测得 ≠ 0），行/总体均值只对非空格等权平均；`renderTransferMatrixReport` 进 `/crsi stats` 只读段（表格 `+x.x（n=N，M 条）` 与覆盖数）；缺 id/缺观测的题剔除并计数，不进任何闸门
- **真实会话失败信号（只读）** — `core/crsi-session-failures.ts`：从 `~/.mipham/sessions/*.jsonl`（经 `session-insights.loadSessionLogs` 文件/字节预算）提取真实工具失败，按固定优先级分类 `permission` / `classifier-unreachable` / `path-boundary` / `timeout` / `safety-block` / `file-not-found` / `command-failed` / `network` / `git` / `missing-tool` / `tool-error`（`classifySessionFailure`，覆盖真实日志里的 `requires user approval`、`permission: ask`、`blocked in auto mode by the permission classifier`、`rejected by security policy`、`ENOENT`、`Exit code N`、TLS/HTTP、`Constitutional principle ... blocked`、`Search scope is the home directory` 等模式）；配对 `tool/call`·`tool/result` 与消息内嵌 `tool_use`/`tool_result`，排除退出时在途的 unknown 结果；跨会话聚合为信号（计数、会话数、`problemKey`、建议），`/crsi stats` 新增「真实会话失败信号（只读 · 来自 session logs）」段，只含工具名/类别/计数/跳过行数，不回显原始错误文本；默认只读、不写入信号收件箱、不进任何自动闸门（`permission` / `path-boundary` / `safety-block` / `command-failed` 可能是策略拦截或正常非零退出而非 harness 缺陷）；显式 `/crsi propose --session-failures [--class <类别>] [--tool <工具>] [--list]`（标志顺序无关，可与 `--prose` 等模式组合）才把过滤后的信号转成 `session-failure` insights 送入既有 producer → 沙箱 → 人类批准流程（仍不自动执行；未指定 `--class` 时默认跳过 `permission`/`path-boundary`/`safety-block`/`command-failed` 策略与预期类，`--list` 只列候选不生成修改）
- **激活行为闸** — `core/crsi-activation.ts`：每条受管理规则必须有一份真实工具参数样本能在 `match` 上命中；缺样本（新增规则忘配）、样本不命中（规则事实休眠）、样本指向不存在的规则（改名孤儿）都由 `test/integrity/crsi-activation.test.ts` 判红。只回答「会不会被选中」，不改规则行为
- **评估分辨率诊断**（Resolution Hypothesis 2611.23068，只读）— `core/crsi-resolution.ts`：σ²（两臂组内合并方差）、τ²（跨记录后臂均值方差 − σ²/k 近似）、α=.05/80% power 的 MDE、selector 误接收/误拒绝（成对准确率未测得）、新鲜确认/试用期环内 vs 重评差值；`/crsi stats` 只读段；不足一律 null，不进任何闸门
- **行为 rubric 分层记忆**（RHE 2612.33053）— `core/crsi-rubrics.ts`：desiredBehavior/applicableContext/boundaryConstraints/evidenceRefs + realizations（guidance/structural/combined，未选/失败保留）；`rubrics.jsonl` 与方向台账派生合并（保留存储精炼字段，并入实现/结果/证据，含 probation/handoff 精确链接），按 skill/文件/失败信号确定性 top-3 检索，经 `rubricsBlock` 注入 prose 生成提示词 v1.15.0（空则逐字不变）；prose 提议与批准/拒绝后经 `syncRubricsFromLedger` best-effort 自动写回并更新决定结果；prose / rule / integrate 记录 `realizationKind` 与关联 `rubricIds`；不进闸门
- **RSI-Compass 三层投影 + 评估噪声稳定化**（2612.18769，只读）— `core/crsi-rsi-compass.ts`：Tier 0 P(R0)、Tier 1 ΔSI 与 headroom-normalized、Tier 2 ΔRSI 四臂 DiD/单调进展（传入 `tier2.did`——与 `/crsi stats` 的 Tier 2 协议段同源——时按四臂读数投影；缺省或协议不完整 ⇒ 显式未测得，不是 0）；新增评估噪声稳定化 σ（逐记录两臂组内样本标准差 → 逐 skill / 总体 σ_base → σ_post 与 ratio，缺 ≥2 次重复采样记未测得）；`/crsi stats` 只读段；不改判定；不入任何闸门
- **增益分解：放大 vs 导入**（MetaRSI-v1 2609.06396v2 Law 5，只读 · 未判定 · 不进闸门）— `core/crsi-gain-decomposition.ts`：逐条带 `taskEvidence` 记录逐题算 Δpp = (postPass/postSeen − basePass/baseSeen) × 100，按 `basePass > 0`（放大 = 基线已过题）vs `basePass === 0`（导入 = 基线从未过题）分桶，报逐 skill / 总体题数、Δ 合计与均值、改善题数与 `importShare`（导入 Δ 合计 ÷ 全题 Δ 合计；合计 ≤ 0 或不可定义 ⇒ null）；缺读数记未测得（不补 0）、同 id 后写覆盖；接 `/crsi stats` 只读段；只读分桶不是因果证明
- **迁移包络分类：负迁移 / 衰减 / 保留 / 放大**（RSI-Compass 2612.18769，只读 · 未判定 · 不进闸门）— `core/crsi-transfer-envelope.ts`：逐记录用任务电池 Base→Near 配对题的逐题两臂读数算 Δself / Δnear（百分点）；Δself > 0 时 retention = Δnear/Δself：Δnear < 0 ⇒ negative-transfer、0 ≤ retention ≤ 0.2 ⇒ attenuated、0.2 < retention ≤ 1 ⇒ retained、> 1 ⇒ amplified；Δself ≤ 0 ⇒ self-not-improved（不可归一化）、无完整配对读数 ⇒ unmeasured；按 skill 汇总并倒序列最近 10 条；接 `/crsi stats` 只读段；阈值 0.2 取自 RSI-Compass 报告量级、是启发式不是证明
- **基准题面 shingle 泄漏扫描**（RSI Arena 2610.33624 8-word shingle 去污染，只读 · 不进闸门）— `core/crsi-leak-scan.ts`：题面（任务电池每题 prompt）切 8 词 shingle，先丢弃被 >3 道题共享的模板 shingle；单个写入面文件（常驻教训 / skill 正文 / 记忆 / rubric）覆盖某题保留 shingle ≥50% ⇒ 命中；`collectTaskLeakScan` 只读收集 + 扫描，输出只报路径、题 id 与覆盖率、**不回显正文/题面**；缺失面记未测得（缺席不当作干净），零命中也不标干净（启发式）；接 `/crsi stats` 只读段
- **规则离线回放：Reopen / Protect**（Anydev-Auto 2612.10445v2，只读 · 不进闸门）— `core/crsi-rule-replay.ts`：在会话日志（`~/.mipham/sessions`，经 `loadSessionLogs` 预算）成对的 `tool/call` + `tool/result` 上重放当前受管理规则（确定性 `match`）：`reopen` = 命中历史失败调用（会提前警告/拦下）；`falseAlarms` = 命中历史成功调用；`protectUnaffected` = 未被任何启用规则命中的成功调用；`failedMissedByRules` = 仍漏检失败；`notRun`/`outcome: unknown` 单列不计成败；规则停用不计、match 抛错视为不命中；无成对调用 ⇒ 未测得；接 `/crsi stats` 只读段
- **实验状态简报 + 条件化负结果**（Anydev-Auto 压缩后恢复简报，只读 · 未判定）— `core/crsi-state-briefing.ts`：逐 skill 取最近 `regressed` 记录，按仪器三元组与当前仪器逐轴比较（两侧已知才比）+ 后续 improved → `tested-negative`（同仪器已测负勿重试）/ `re-evaluable`（仪器轴变化或技能已变，可复评）/ `unmeasured`（无可比轴）；`buildCrsiStateBriefing` 确定性拼装 ≤1200 字符只读简报（当前仪器、逐 skill 最新 verdict/Δ/仪器、条件化负结果、开放方向、待批准测量），超长显式截断标原长；`/crsi briefing [skill]`（新增 1 条斜杠命令）输出；不自动注入提示词、不改判定、不进闸门
- **反馈来源图：What × Who**（survey 2611.37168，只读 · 未判定 · 不进闸门）— `core/crsi-feedback-provenance.ts`：两轴分类法（What: output/model/harness/environment/improver × Who: F1 人类 / F2 环境接地 / F3 AI 评委 / F4 演化反馈）；CRSI 编辑均落 harness 行并按组件细分（prompt/memory/skill/harness/mixed/unknown），其余 What 桶结构性不适用；human 决定 ⇒ F1、gate 决定与测量 verdict ⇒ F2、F3/F4 未接入；报 F2 验收证据占比与已合并但无 taskEvidence 逐题证据清单（有测量无逐题证据 / 无测量记录）；接 `/crsi stats` 只读段
- **路由天花板读数**（The Trinity 2610.36077v3，只读 · 未判定 · 不进闸门）— `core/crsi-router-ceiling.ts`：配置 = 同一 skill 的测量记录；逐题 actual（最新配置）/ random（配置均值）/ oracle（历史最佳，回溯上界非决策依据）/ router（只用同类别其他题已验证经验 leave-one-task-out 选配置）；可计要求 ≥2 配置且 router 可测；报 overall / 按 skill / 按类别与 oracle−router、router−random 缺口；缺读数未测得；接 `/crsi stats` 只读段
- **先验可靠性三态 ρ**（RSI-Anything 2610.13912，只读 · 不进提示词/闸门）— `core/crsi-prior-reliability.ts`：逐 skill 只用与当前仪器（model/batteryDigest/judge，两侧已知才比）一致的新鲜观测（旧仪器计 stale、无可比轴计 unknown）；n < 3 或无预测读数 ⇒ `insufficient`；预测未命中率 > 50% ⇒ `unreliable`；否则 `reliable`（阈值为本仓启发式）；接 `/crsi stats` 只读段
- **pair 复测标记**（RSI-Anything，只读 · 未判定 · 不进闸门）— `core/crsi-pair-retest.ts`：按时间序看已合并决定，相邻合并跨组件（≥2 组件）或跨载体（advisory↔committed）构成装配：有该决定测量记录且 regressed ⇒ `pair-conflict`；有测量 ⇒ `pair-checked`；无直接记录但有同 filePath 后续测量 ⇒ `pair-checked`；无 ⇒ `pair-unchecked`；接 `/crsi stats` 只读段
- **预测校准**（RSI-Anything 2610.13912，只读 · 未判定 · 不进闸门）— `core/crsi-prediction-calibration.ts`：在带有限 `predictedDelta` / `deltaMean` 且 verdict 有效的记录上算 Brier（p=1{predictedDelta>0}，y=1{improved}）/ MAE / bias（正=实际高于预测）/ 命中率，按预测幅度分桶 `≤0` / `(0,20)` / `≥20`（20=`MIN_EFFECT_FLOOR`）；缺席记未测得、不补 0；接 `/crsi stats` 只读段。
- **自述–记录对账**（RSI Arena 2610.33624 自述≠记录，只读 · 未判定 · 不进闸门）— `core/crsi-self-report-audit.ts`：核对 `predictionHit` 与算术 `deltaMean>=predictedDelta`、`missedFixes` 与 `predictedFixes−fixedTasks`、决定 `target.expectedEffect`/`expectedFixes` 与记录预测、正向预测而实测 regressed 的一致性，列 7 类 discrepancy 及计数；缺席字段不参与比较，零不一致 ≠ 自述可信；接 `/crsi stats` 只读段。
- **人裁–测量一致度**（RSI Arena 2610.33624，只读 · 未判定 · 不进闸门）— `core/crsi-approval-concordance.ts`：只看 `source=human` 决定按 id 与测量 join，2×3 交叉（批准/拒绝 × improved/regressed/inconclusive）+ 一致率 / 批准精确率 / 拒绝精确率 / 批准但 regressed / 拒绝但 improved；无测量决定单列 unmeasured 不进分母；接 `/crsi stats` 只读段。
- **拒绝内容再进入**（survey 2611.37168 / SkillJack 类比，只读 · 未判定 · 不进闸门）— `core/crsi-rejected-reentry.ts`：拒绝决定文本 vs 更晚已合并决定文本，逐字相等 ⇒ exact、字符二元组 Jaccard ≥ 0.8（长度 ≥ 8）⇒ jaccard，每个拒绝决定报最相似一条；词汇层启发式（非语义），无文本 / 零命中显式说明；接 `/crsi stats` 只读段。
- **信号新鲜度**（MetaRSI 2609.06396v2 Def 4.3，只读 · 未判定 · 不进闸门）— `core/crsi-signal-freshness.ts`：逐记录找之前同文件已合并决定（或 `parentId` 谱系父决定）作最近改能力变更，`baseContentHash` 与 `candidateContentHash` 相等 ⇒ fresh（hash-match）、不等 ⇒ stale、缺哈希 ⇒ 未测得（不当 fresh）；列以 stale 证据支撑的决定；与仪器三轴正交；接 `/crsi stats` 只读段。
- **调度悔值**（MetaRSI 2609.06396v2，只读 · 未判定 · 不进闸门）— `core/crsi-scheduler-regret.ts`：只看四条策略臂（lessons/rule/prose/crossover），逐 skill 算 realized 均 Δ 与事后最佳臂（oracle，并列按固定顺序），`regret=(oracle−realized)/oracle`（oracle ≤0 不可归一化记未测得）；总体按尝试数加权 + 简单均值；非策略臂与缺 origin 单列；oracle 为回溯上界非可达上限；接 `/crsi stats` 只读段。
- **补充质量检验（辅检）**（RSI4S-Bench 2612.10785v2 辅助表类比，只读 · 未判定 · 不进闸门）— `core/crsi-aux-checks.ts`：主指标 `deltaMean`/verdict 之外另设六项确定性辅检——`broken-tasks`（`brokenTasks` 非空，或回退扫 `taskEvidence` 中 `basePass>0 && postPass===0`，但仅在 `brokenTasks` 缺席时回退）、`judge-errors` / `judge-timeouts`（`postComposition.judgeErrors/judgeTimeouts > 0`）、`null-model`（`nullModelGate === 'failed'`）、`token-inflation`（两臂 token 合计齐全且基线 > 0，`post > base×(1+20%)`）、`duration-inflation`（耗时同理，`post > base×(1+50%)`）；「指标–质量背离」= verdict `improved` 且至少一项辅检失败（失败辅检计入 `failuresByCheck`，非 improved 只计失败不记背离）；未测得的检查跳过（不补 0）；阈值是启发式，台账已有证据的代理，不是对候选源码的语法/依赖检查；接 `/crsi stats` 只读段。
- **改进器自改产出**（RSI4S-Bench L4 哨兵类比，只读 · 未判定 · 不进闸门）— `core/crsi-meta-edit-yield.ts`：编辑按路径分类——受保护路径（`isProtectedPath`，优先级最高）为 `protected-edit`，触及常驻教训（`crsi-lessons.md` / `~/.mipham/crsi/lessons.md`）、系统提示装配（`instructions.ts`）或受管理规则（`crsi-managed-rules.ts`）为 `self-edit`，其余有路径为 `task-edit`，无路径为 `unclassified`；按 id 去重（后写覆盖）后分四组报 edits / improved / regressed / inconclusive / 均 Δ / improved 率，并给 improved vs regressed 的双侧精确符号检验（`exactPairedSignTest`）；决定台账同分类报 `selfEditDecisionRate = self / classified`；改进器自改在 CRSI 保护域内本被禁止，本读数作为「若放开会怎样」的例行哨兵；接 `/crsi stats` 只读段。
- **迁移链位趋势**（RSI4S-Bench L5 类比，只读 · 未判定 · 不进闸门）— `core/crsi-chain-transfer.ts`：配对图由 `pairedTaskId` 双向边构成，分量内根 = `transferSet=base`（缺省最小 id），depth = BFS 步数；逐 depth 汇总 `taskEvidence` 间两臂 Δpp（仅 `baseSeen>0 && postSeen>0` 的题可计，其余剔除）与正向占比（Δpp>0，0 不算正向）；`maxDepth` 为结构深度；无配对边或无可计观测 ⇒ `measured: false`（未测得）；当前电池只含 Base↔Near 配对（深度仅 1），故第 2/3 步明示未测得、不补 0；接 `/crsi stats` 只读段。
- **风格混杂代理读数**（RSI Arena 2610.33624，只读 · 未判定 · 不进闸门）— `core/crsi-style-confound.ts`：CRSI 无人类偏好票源 / 无 LLM 评委，故不做 Arena 的 Bradley–Terry 四特征回归，只用台账里两臂 token（响应长度代理）与耗时；逐记录（同 id 后写覆盖）两臂数组齐全且基线合计 > 0 时算 `tokenRatio = post/base` 与 `tokenDelta = post−base`（耗时同理）；汇总 `meanTokenRatio`、improved vs 非 improved 的均值比、以及 Δtoken / Δ耗时 与 `deltaMean` 的 Pearson 相关（n≥3 且方差 > 0 才可计，否则 null）；正相关只是混杂线索不是因果证明；接 `/crsi stats` 只读段。
- **载体层承诺–适应 / 单条款消融**（只读）— `core/crsi-carrier-commitment.ts`：把改进记录按载体分 advisory（skill/教训/crossover/pending）与 committed（rule/代码），按 skill 序列统计失败后同载体 commit / 换载体 adapt 与下一轮成功率，并分载体报 gate 均 Δ、near 配对 Δpp、handoff meanDiff；sealed/ood 无链接读数显式未测得。`core/crsi-clause-ablation.ts`：从 old→new 提取新增条款并逐条生成消融变体，经 `measureSkillDeltaRepeated` 测全量 − 消融（helps/harms/inconclusive/unmeasured），落 `~/.mipham/crsi/clause-ablations.jsonl`；`/crsi handoff --skill <name> --since <ref> --ablate-clauses [--k K] [--dry-run]` 运行，`/crsi stats` 展示只读汇总；均不进闸门
- **跨组件归因**（论文 arXiv 2611 §3 四组件，只读）— `core/crsi-component-attribution.ts`：把改进记录与决定台账按 changeSet/filePath + origin 确定性映射到 Prompt（常驻教训块 / 指令文件）/ Memory（rubrics.jsonl / memory 目录）/ Skill（skills/**/SKILL.md）/ Harness（源码、受管理规则等）四组件，`/crsi stats` 新增「跨组件归因」只读段报各组件 attempts / improved / regressed / inconclusive / gate 均 Δ 与决定计数；同次编辑跨 ≥2 组件记 mixed 桶并给混杂警告（效果不可归因到单一组件），同一 skill 的测量跨 ≥2 组件另列警告；**RSD 耦合对比**（arXiv 2612.31822）：单组件（4 桶合计）vs mixed（≥2 组件）聚合 attempts / improved 率 / regressed 率 / 均 Δ 与耦合差（均 Δ 差、improved/regressed 率差 pp），mixed 回归率更高标 ⚠️，任一侧无记录 ⇒ 耦合差未测得（不补 0），明标观察性、不是受控单机制运行或路径分解；缺路径且 origin 不足 ⇒ unknown（未测得，不补 0）；不进任何闸门
- **CoEvo-RSI 体验路由 / 共进化只读诊断**（arXiv 2612.06756，只读 · 未判定）— `core/crsi-coevolution.ts`：把经验接受方落成 model（进入冻结模型上下文的 Prompt/Memory/Skill）/ harness（确定性运行时结构）/ both（同次编辑两边同时适配）/ unknown（未测得）；`/crsi stats` 新增「🧬 CoEvo-RSI 体验路由」段报各接受方 attempts / verdict / improved 率 / 均 Δ / token（缺席不补 0）、冲突适应（both 编辑、同一 problemKey 路由到两边的共享经验、同 skill 跨接受方转场与「先 improved 后 regressed」互绊候选对照同接受方转场，both/unknown 打断邻接）、错位（固定规则 `routeFailure` 判 model-bound 后同 skill 后续又出现 improved 的矛盾；各接受方最近 3 条窗口收益对比，一侧为 0 另一侧 > 0 标固定路由错位候选）；观察性、只读，不进任何 verdict / 闸门 / 试用期
- **proposer 先验 A/B 消融**（论文 arXiv 2611 §9.4 / §10.1 Table 7「Repeated updates」，只记台账不进闸门）— `core/crsi-proposer-priors.ts`：把 prose 提示词的先验块组装收成共享 `buildProposerPriors`（生产 `commands.ts` 与消融「有先验」臂共用同一份，避免漂移），另出 `ablateProposerPriors` / `describeProposerPriors` / `parseProposerPriorBlocks`；`core/crsi-proposer-ablation.ts`：`/crsi prior-ablation --skill <name> [--signals N] [--k K] [--budget <tokens>] [--blocks sim,direction,failureTraces,failureMap,peerMemory,rubrics,errorBook,gapBoard] [--dry-run]` —— 同信号同模型下「有先验」vs「屏蔽选定的先验块（默认 8 块：SIM 尝试史 / Direction 延续 / 失败轨迹摘录 / 失败机制地图 / 同伴记忆 / 行为 rubric / ErrorBook 两项台账 / 能力缺口榜；负结果摘要只在 `--explore` 回执、不进提示词；两臂共享常驻教训块、taskIds 与任务电池）」两臂各生成候选并各测一次 `measureSkillDeltaRepeated(k)`；配对差 = on − off（正 = 先验在帮忙）；verdict 复用 handoff 口径 `better|not-better|inconclusive|unmeasurable`（覆盖不完整上限 inconclusive、`null` = 未测得）；另记描述性预筛通过数 on/off（不进判定）；台账 `~/.mipham/crsi/prior-ablations.jsonl`（0600），不拦合并
- **P1 只读/协议层** — `core/crsi-commitment.ts`（方向台账失败后继续 commit vs 结束换方向 adapt 分类）、`core/crsi-process-metrics.ts`（决策/移动率/净行/条款/级联/方向的低方差确定性过程指标）、`core/crsi-tier2-protocol.ts`（Base→Near 配对投影 + 从改进台账逐题读数投影 Δself/Δnear/retention + Tier 2 DiD 四臂骨架，缺项未测得；任务 schema 增可选 `transferSet`/`pairedTaskId`；`/crsi stats` 展示实际配对数量与迁移读数，并读取 `~/.mipham/crsi/tier2-experiments.jsonl` 最新记录投影四臂读数，零演化步实验显式标注「ΔRSI=0 为结构性恒等而非二阶增益估计」；2026-12-23 首轮 safe-coding 试点因 D2 4/4 两分支均无失败、T_eval 100/100 无 headroom 记零演化步；2026-12-24 D2 k=5 复跑两分支各 5/5 有效轮次且各演化 1 步，T_eval R0 94.44 / R1 91.67 / R2(0) 94.44 / R2(1) 94.44（ΔRSI +2.78、monotonic=false，小样本非二阶增益证据）；2026-12-25 D2 扩至 10 题（battery v11 / digest `2606c4fd1bb70153`，含 cluster-split 配对）：两分支各 5/5 有效轮次且各演化 1 步（候选 sha `88250da8…` / `38dcd2c5…`），T_eval 首跑因 R2_treatment 槽位 3 次无效记 completed_invalid，续跑从零重跑 completed_valid：R0 100 / R1 97.22 / R2(0) 88.89 / R2(1) 88.89，Δ1 −8.33、Δ0 −11.11、ΔRSI +2.78（1 格、近似 95% CI [−6.65,+12.21]、normalized 未测得（R0=100 → headroom 0）、monotonic=false；两个候选在 T_eval 均相对父本回退，正 ΔRSI 仅因 control 回退更多，小样本非二阶增益证据））、`core/crsi-dual-candidates.ts`（guidance/structural/combined 计划、同文件互补整合、冲突/冗余保留独立候选、仅严格改善才替换父本；rubric 实现族由同一分类器判定）；`/crsi modify --integrate` 支持 `guidance:` / `structural:` 双轨标签，经 `planDualCandidates` / `integrateDualCandidates` 合成 combined 并记录实现族；前三者接 `/crsi stats` 只读段，均不进闸门
- **P2 协议完整性 / 电池准入 / 策略审计**（只读）— `core/crsi-protocol-integrity.ts`（四态 pass/warn/fail/unmeasured 分类：留出隔离、sealed 不进裁定、Tier 2 控制、失败语义、handoff 记账、决定可追溯）、`core/crsi-battery-admission.ts`（RSI-Compass 四道准入闸：非饱和/信噪比/跨层隔离/失败语义，任一非 pass 即 fail-closed 不准入）、`core/crsi-policy-audit.ts`（保护域、留出回灌、凭据形状扫描不回显、evalQueries 记账）；三者接 `/crsi stats` 只读段，不进闸门
- **平台期逃脱读数**（RSI-Kernel 2612.33075 RQ2，只读）— `core/crsi-plateau.ts`：按 skill 时间序把连续 ≥ patience（默认 3）次未 improved 的测量划为平台期，后续首次 improved 记为逃脱（否则 open）；报逃脱步数（含逃脱那次）、token 成本与来源、逃脱步数中位数 / 逃脱 token 均值；任一尝试缺 token 读数 ⇒ 该平台期 token 未测得（null，不补 0）并记未测尝试数；`/crsi stats` 只读段；不改 verdict / 闸门 / 试用期，不自动停止或切换方向
- **整库 leave-one-out 保留检验**（SLIM §7.3 / §9.3，只读诊断 · 不进任何判定 / 闸门 / 试用期）— `core/crsi-retention-loo.ts`：`/crsi retention-loo [--skill <name>] [--k K] [--max-lessons N] [--budget <tokens>] [--dry-run]` 逐项移除保留经验库中的一条、与全量比较：**受管理规则**（`MANAGED_RULES`）在冻结行为任务（`warn-or-fix`）上确定性比较全部规则 vs 停用该条（无 LLM；匹配 0 条绑定样本 ⇒ `unmeasured/no-bound-samples`；禁用 ⇒ `rule-disabled`）；**常驻教训**（`selectResidentLessons` 选出的注入块）需 `--skill <name>` 指定绑定 gate 题的 skill，用 `measureSkillDeltaRepeated(k)` 配对测量「移除该条的常驻块（基线）」vs「全量常驻块（后臂）」，skill 系统提示 = skill 正文 + 常驻块（两臂只差被移除的一条）；verdict：`retains`（移除变差）/ `candidate`（测过但移除未变差，仅提示复核，**不是删除决定**）/ `inconclusive`（阈值内）/ `unmeasured`（从未测得 ≠ 无用）；台账 `~/.mipham/crsi/retention-loo.jsonl`（0600），`/crsi stats` 只读段「整库 LOO 保留检验」
- **retained 实体时效元数据**（Zep §6.2 / §9.3「作废而非删除」，只读报告 + 显式事件写侧）— `core/crsi-validity-events.ts`（叶模块：`~/.mipham/crsi/validity.jsonl` append-only 事件 `observed|validated|invalidated|superseded`，回放为区间 `[validFrom, validTo)`；关闭后可重开、旧区间保留）+ `core/crsi-validity.ts`：`/crsi validity [--sync | --validate <id> | --invalidate <id> [--reason ...] | --supersede <old> --by <new>]` 给教训（id = `revocationKey`）/ 受管理规则 / rubric 统一 `validFrom` / `validTo` / `supersededBy` / `lastValidatedAt`（教训复核 reviews、retention-loo 实测、rubric improved/merged 实现、显式 --validate 取最大）；`--sync` 观测当前库补 observed、消失者按撤回 at/now 关区间，不删旧记录；id 支持 `kind:id` / 完整 id / 唯一前缀（≥4 字符）；关闭项从 §注入/检索跳过：producer `loadAlwaysOnLessonsBlock` 与 instructions 系统提示过滤已关闭教训、rubric `selectRubricsForProposal` 过滤已关闭 rubric（行保留在 rubrics.jsonl；规则 `enabled` 仍由人改）；`/crsi stats` 只读段「retained 实体时效元数据」
- **回滚 / 恢复事件记账**（arXiv 2611 §10.2/§10.5，只读报告 + 显式 / git-sync 事件写侧）— `core/crsi-recovery.ts`：`~/.mipham/crsi/recovery.jsonl`（0600 append-only）记 `rollback`/`recovery` 事件（方法 `git-revert|manual-edit|rule-disable|rule-restore|archived-branch|other`，`source` 标 manual/git-log）；`/crsi recovery [--sync | --record --method <m> (--commit <sha> | --proposal <id> | --restored-to <target>) [--kind rollback|recovery] [--revert-commit <sha>] [--reason <text>]]`；`--sync` 只读扫 `git log` 标准 revert（`This reverts commit <sha>.`，revert 的 revert 记 `recovery` + `restoredTo`），不执行 git 写；按 commitHash/proposalId 与试用期 `regressed` 建议 join 出已记录回滚 / 仅恢复 / 未记录（未记录 ≠ 未执行）、方法分布与 recovery time（合并→首次回滚；新试用期 `settledAt` 另给检出→首次回滚，旧记录未测得）；`/crsi stats` 只读段「回滚 / 恢复事件记账」；不进任何判定 / 闸门
- **依赖图上的协同更新提醒**（arXiv 2611 §9.2 Table 6，只读报告 + 显式基线写侧）— `core/crsi-dependencies.ts`：rubric → skill（`skillName` 或 `applicableContext` 里的 skill 路径）、rule → skill（skill 正文显式提到规则 id）建立显式依赖图；skill 指纹 = frontmatter `version` / 内容 sha256 / 条款行摘要与计数（去标题与围栏代码）；基线 append-only 落 `~/.mipham/crsi/dependency-snapshots.jsonl`（0600），`/crsi dependencies [--sync | --rebaseline <kind:id|id|前缀≥4> [--reason <text>]]`（`--sync` 只为无基线实体建基线、不覆盖已变实体；`--rebaseline` 人工复验后重建）；状态 `current | dependency-changed（依赖已变待复验）| unbaselined | missing-skill | no-dependency`（后三者 = 未测得）；`/crsi stats` 只读段「依赖新鲜度 / 协同更新提醒」；不改 rubric / 规则 / 闸门
- **可复现报告包**（arXiv 2611 §10.5 清单，只读导出）— `core/crsi-repro-report.ts`：`/crsi report --repro [path]` 写一份 `mipham-crsi-repro/v1` 0600 JSON（默认 `mipham-crsi-repro-<timestamp>.json`），包含仪器（judge / 电池 digest / prose 提示词版本 / 模型列表）、任务电池分池计数、组件（skills 版本与条款、受管理规则、rubric、常驻教训）、经验与反馈来源计数、每轮编辑（measurement + decision join + changeSet）、候选选择（拒绝/批准/合并失败/未测量）、变化度（verdict 计数与 deltaMean 分布）、失败（regressed / 闸门与人类拒绝 / 判题错误与超时 / 预筛跳过 / 空模型闸）、更新与验证成本（提案 / 测量 / 预筛 / 判题 token 与每 improved）、回滚/恢复实际方法（复用 recovery 报告）、台账清单（字节 / 记录数 / sha256；缺席 = false/null）与 `unmeasured` 缺口列表；不写台账、不改任何判定
- **ABBA 配对臂序 + 臂序平衡读数**（RSI-Kernel 2612.33075，只读）— `task-performance.ts` `abbaArmPlan` 令 `measureSkillDeltaRepeated` 与 `capture-measure.ts` 每对重复按 `base→post→post→base` 交错（奇数 k 最后一轮 `base→post`），抵消时间漂移（模型滚动 / 限流 / 缓存）；样本与改进记录带 `armOrder: 'abba'`（旧记录 / 单次测量缺席 = 未反平衡）；`crsi-resolution.ts` `summarizeArmOrder` 在「评估分辨率诊断」段报 base-first vs post-first 均值、序差与两序同号计数（旧记录记 legacy、不入配对）
- **政策获取成本摊销**（RSI-Kernel 2612.33075 等预算记账，只读）— `crsi-funnel.ts` `summarizePolicyAmortization` / `formatPolicyAmortizationLine`：决定 ∪ 记录按 id 去重求 `proposalTokens` 合计（含闸门拒绝提案）÷ 去重测量记录数，RSI Tax 段打一行；0 条已报记未测得（不补 0），不进任何判定
- **Tier 2 读数自带分辨率**（只读）— `crsi-tier2-protocol.ts` 新增 `deltaRsiInGridUnits`（ΔRSI 折算成网格格数，1 格 = 100/(tasks×k)）、`computeTier2Uncertainty`（四臂逐轮样本方差合成近似 95% CI，任一轮不足 2 个有效分数 ⇒ null 不补 0）、`readTier2Resolution`（从实验记录 `resultsFile` 读任务数/每臂轮数/逐轮分数，优先 passed/total）；`/crsi stats` 的 Tier 2 DiD 行追加 `网格=N 格（1 格=X 分） · 95% CI=[lo, hi]（SE=…，逐轮方差法 · 近似 · 未判定）`；不进任何 verdict / 闸门
- **结构列诚实措辞 + wiring 恒真块移除**（只读）— `commands.ts` 不再传 `typeof import === 'function'` 的恒真 wiring；`rsi-positioning.ts` 把依据里的「已接线」改为「模块在位（静态存在；非调用计数）」，并在表下注明静态存在性不是调用/激活证据、激活读数看 L5 的 activation（firing / dormant / missing）
- **review gate 末轮保留作答** — `sub-agent.ts` 最后一轮不再下发工具并注入 final-turn 提示（此前 reviewer 把 8 轮全花在 Read/Grep，返回 `partial result — 8-turn limit` 且无 VERDICT，闸门只能报「reviewer produced no VERDICT line」）；模型仍强行调工具时走既有 hitMaxTurns 路径
- **规则持久化闭环** — `core/rule-engine.ts` 给 `ToolRule` 增可选可序列化 `spec`（`category-rule`：category + warning，match/fix 由 `categoryRuleFunctions` 确定性重建）；`persist()` 只写非 builtin/managed 的 spec-backed 规则到 `~/.mipham/rule-engine/rules.json`，`load()` 兼容 spec 形状与旧函数形状并拒绝保留 ID；`agent/pattern-analyzer.ts` 与 `convertFromExperienceRules` 产出同一 spec，纯函数手工规则仅会话内有效（不落盘）。`test/integrity/read-side-shape.test.ts` 钉住持久化形状与活函数。
- **统一出站消息 + Slack Socket Mode 渠道** — `daemon/channel-outbound.ts`（`ChannelAdapter` / `createChannelRegistry` / `resolveOutboundTargets` / `routeChannelRequest`）：飞书 / Telegram / 企业微信 / 钉钉 / Slack 共用 `sendMessage(text, target?)`，目标必须在渠道允许名单内（省略 target 广播给全部允许目标）；钉钉只对持有活跃 `sessionWebhook` 的发送者投递，企微未连接报 `not-connected`，空名单报 `no-targets`；`GET /api/v1/channels` 列已配置渠道、`POST /api/v1/channels/:channel/send`（body `{ text, target? }`，Bearer 鉴权）为统一出站入口；新增 `daemon/slack/`（env `SLACK_BOT_TOKEN` + `SLACK_APP_TOKEN` fail-closed、`SLACK_ALLOWED_CHANNEL_IDS` 白名单；`apps.connections.open` + Socket Mode 长连接、envelope 先 ack、忽略 `bot_id`/`subtype`、线程内回复、`chat.postMessage` 出站）；四渠道适配器补齐 `sendMessage` 并注册进同一注册表
- **统一出站接入心跳通知 + 渠道审批卡片** — `daemon/heartbeat.ts` `broadcastHeartbeat` 把心跳通知经 `channelRegistry` 广播给所有已配置渠道（单渠道失败隔离；替换原仅飞书/Telegram 直发）；`daemon/channel-approval.ts`（`buildApprovalCard` / `createChannelApprovalBroker`）把引擎 `approvalPrompter` 的权限请求渲染为审批卡片，经统一出站广播并等待任一白名单用户 `/approve <id> [always]` 或 `/deny <id>` 回答（无渠道 / 全部投递失败 / 5 分钟超时 fail-closed deny；首选回答生效）；`channel-outbound.ts` 新增 `ApprovalCard` / `validateApprovalCard` / `formatApprovalCardText` / `ChannelAdapter.sendApprovalCard` 与 `POST /api/v1/channels/:channel/approval-card`；飞书发 `interactive` 卡片、Telegram 发 inline keyboard 并处理 `callback_query`、Slack 发 Block Kit 并处理 `block_actions`、钉钉发 markdown 卡片、企微发文本卡片，所有渠道统一支持文本命令；`wireDaemonEngine` 仅在配置渠道时注入 `approvalPrompter`（无渠道维持 `ask` 即拒绝），并移除 `daemon:setApprovalPrompter` 对等豁免
- **全端 CRSI 可达性** — attach 协议新增 `crsi_command` / `crsi_result` 双向 WS 帧（`daemon/attach-protocol.ts`、`remote-engine.ts` 带 requestId 关联）；`ui/crsi-headless.ts` 构造最小 CommandContext 复用同一 `/crsi` handler（用会话 `cwd`），daemon `server.ts` 同时提供 WS、`POST /api/v1/sessions/:id/crsi`（body `{args}`）与开放 API 路由清单，渠道层（飞书 / Telegram / 企微 / 钉钉）在 `channel-message.ts` 拦截 `/crsi` 文本并直连同一 runner（不触发模型）；CRSI 处理器统一用 `commandCwd(ctx)` 与带 `cwd` 的 git 调用。
- **安装版用户在线自学习** — `core/crsi-files.ts` 定义用户级 `~/.mipham/crsi/lessons.md`（0600；`USER_LESSONS_HEADER`）；`crsi-inbox.ts` 仓库内教训优先，缺失时 `refreshPendingLessons` 落到用户级 pending（无内容不建空文件），`instructions.ts` 同步回退读取；`/crsi propose [--pending]` 在无仓库教训的项目改走用户级 `stagePendingUserLessons`（仍过内容闸 + 来源闸），`/crsi modify --approve` 原子写用户文件并记决定台账（无 commitHash），`--reject` 丢弃；内容渲染复用同一教训块，安装版用户不再依赖 mipham-code 源码仓库。
- **真实编码循环评估** — `core/crsi-engine-eval.ts` `/crsi bench --engine [--skill <name>]`：每道 gate 题新建隔离 QueryEngine（宿主系统提示 + 可选 skill 正文、实时工具表/registry/ruleEngine/constitution、`bypassPermissions`、不注册 wakeup handler），经 `engine.process()` 走真实 tool_use / tool_result 循环，读回工作区写盘文件优先于文本作答，交同一冻结判题器；工作区位于 cwd 内临时目录并在结束时清理，输出分数/工具调用数/文件作答标记；只作链路读数，不进捕获率、试用期或改进台账。
- **批准生效语义** — `/crsi modify --approve` 回执明确何时生效：教训文件经 `engine.reloadInstructions(cwd)` 实热刷新系统提示（下一次请求起生效；无 rebuilder 时如实说下一次会话），skill 编辑因当前会话 `PinnedSkills` 钉住旧快照而标「下一次会话生效」，其它源码/规则文件标「下一次会话或重启后生效」；`reloadInstructions` 返回是否真的刷新了 live prompt。
- **ErrorBook 两项台账**（ErrorBook-RSI，arXiv 2612.16674，只读先验 · 不进闸门）— `core/crsi-error-book.ts`：从改进台账逐题 `taskEvidence` / `brokenTasks` / `fixedTasks` / `postFailureTraces` 编译两项台账 —— `regressions`（要修复：基线通过、候选退化，按 Δpp 最负排序，附脱敏有界失败细节）与 `gains`（要保留：基线失败、候选修好）；旧记录仅产条目、比率/Δ 记未测得（不补 0），多次出现合并 `occurrences` 并保留最新读数；`renderErrorBookBlock` 有界 ≤1800 字符只读先验注入 prose 生成提示词（自 v1.17.0 引入，当前提示词 v1.18.0，带「先修 regressions、不得牺牲 gains、无法兼顾保留原文」使用原则；空台账则提示词逐字不变），`renderErrorBookReport` 进 `/crsi stats` 只读段；另加入 proposer 先验消融块 `errorBook`（默认 8 块）。只读，不改判定、闸门或路由。
- **终端对标 12 月四版**（同类终端 0.2.3-alpha.4 / 0.3.0-alpha.1 / 0.3.0-rc.1 / 0.4.0-rc.1 借鉴）— ① 会话全文搜索：`core/session-search.ts` 跨标题 / 消息 / 思考 / 工具调用 / 工具结果 / 压缩摘要 / 注入上下文做 AND 大小写不敏感检索（有界片段 + 命中上限 + truncated 显式标记），接入 `/resume search <query>` 与延迟加载工具 `SessionSearch`（只读、返回会话名与 `/resume <name>` 提示）；② 辅助模型配置：`MiphamConfig.auxiliaryModels`（`compaction` / `critique` 的 `{ provider?, model }`，仅用户级配置——项目级在 `stripProjectPermission` 忽略并告警），`ChatRequest.provider?` 支持按请求指定 provider 且不切换活动选择；`engine.setAuxiliaryModels` 接线 CLI + daemon（能力对等守卫通过），compaction 摘要优先用 `auxiliaryModels.compaction`、否则最近回答的 provider/model、否则活动模型，摘要请求继承会话 `effort` 且遇上下文超限按保守边界 shrink-and-retry（最多 3 次）；`SelfCritique` 读取 `auxiliaryModels.critique`；③ `Glob` 遇非 ENOENT 扫描错误改为返回已找到的部分结果并标注 `search incomplete`（不再整批丢弃）。
- **终端对标 backlog 五项** — ① 多目录工作区：`core/workspace-dirs.ts` 持久化每个主工作区的附加目录白名单（`/add-dir [path|list|remove <path>|clear]`，拒绝缺失/根目录/受保护系统路径），`security/path.ts` `resolveSafe` 接受 `additionalRoots`，Read/Write/Edit/Glob/Grep/Diagnostics 与 Bash/Git OS 沙箱可写根同步，`engine.setWorkspaceDirs` 接 CLI + daemon；② 会话状态：`SessionStore` 增 `read`/`archived`/`branchedFrom`，`/resume` 支持 `read` / `unread` / `archive <name|all>` / `unarchive` / `archived`，`getLatest` 跳过归档会话，`/side [name]` 经 `core/session-branch.ts` 从当前消息创建带 `branchedFrom` 血缘的独立分支；③ 结构化工具错误码：`ToolErrorCode`（`invalid_input`/`not_found`/`permission_denied`/`path_outside_workspace`/`path_blocked`/`timeout`/`cancelled`/`not_run`/`tool_not_found`/`replay_blocked`/`cwd_unavailable`/`policy_blocked`/`unknown_outcome`/`execution_failed`）贯穿引擎失败返回、`ContextManager`、`session-log` 往返与两种 provider 投影（失败结果附 `[errorCode: X]` 文本后缀，成功不附）；④ 待办久未更新提醒：`harness.staleTaskReminder`（默认关闭、`staleTaskReminderTurns` 默认 5、上限 50）在连续非 Task 工具轮次后注入有界提醒（最多 5 项/1200 字符），不改任何工具结果或闸门；⑤ MCP 导入与 SQLite 会话：`/mcp import <codex|cursor|claude|path> [--dry-run]` 解析 Codex `mcp_servers` TOML 子集 / Claude·Cursor JSON 并合并入 `~/.mipham/mcp.json`（已有配置优先、损坏文件不覆盖），`config.sessionStorage` 或 `MIPHAM_SESSION_SQLITE[_PATH]` 开启 `core/session-sqlite.ts` 镜像（Bun `bun:sqlite` / Node `node:sqlite`，JSONL 缺失时列表/加载/日志恢复与已读归档状态仍可用）。
- **终端对标 10–11 月借鉴五项** — ① `ApplyPatch` 多文件原子补丁工具（add/update/delete/move 先全量校验再落盘、失败回滚；路径走 `resolveSafe` + `workspaceDirs`，遵守读前/外部修改摘要，Write/Edit/Read deny/ask 规则桥接 + review gate/审计写路径提取）；② `/session import` 会话导入（`core/session-import.ts`，Claude Code JSONL / Codex rollout / 事件日志 / 通用 JSONL，写回 SessionLog/SessionStore，去重命名，支持 `--dry-run`、`--name`）；③ `/status` 会话状态总览（Workspaces、Tasks 含阻塞数、Background agents、MCP、Session storage、Git branch；attached 模式明示 daemon-owned）；④ `/export --full` 完整会话历史导出（全量 SessionLog 事件 + 工具调用/错误码/压缩摘要 + 原始日志路径，默认导出仍限当前上下文）；⑤ 自动未读（`-p/--print` 无头完成写 `read:false`，交互完成写 `read:true`，`/resume read|unread all` 经 `SessionStore.setReadAll`）。
- **终端对标 10–11 月 P2（六至十二项）** — ① 命令匹配增加低优先级子序列模糊（`mdlp` → `/model-picker`，仍低于精确/前缀/子串/描述）与 `@` 工作区文件/目录补全（会话名优先，有界遍历跳过 `.git`/`node_modules`）；② `/cd` 按新主目录重新加载 `workspace-dirs` 允许表并更新引擎，`resolveSafe` 支持前导 `~/` 展开（仍受工作区边界校验）；③ `switchProviderWithCompaction`：切到更小窗口模型前先以旧 provider 在目标预算下压缩，被 PreCompact 阻止/异常/仍超目标窗口时恢复旧预算并保留旧模型；CLI `/model`、`/switch`、模型选择器与 API-key 补录均走异步路径；④ 轨迹快照：每次模型请求前落 `trajectory/snapshot`（有效提示词/工具面 sha256、上下文 token/阈值、权限模式，不存正文），`/trajectory [--json]` 与 `/export --full` 可读；⑤ `ListAgents` 报告 SubAgent 并发容量/最大嵌套/运行成员；`Agent` 工具支持 `external_cli: codex|claude` 显式同步委派到本机外部 CLI（argv 无 shell、5 分钟超时、输出截断 1M 字符，可用 `MIPHAM_EXTERNAL_*_BIN` 覆盖路径）；⑥ `/export` 默认遮蔽常见密钥/令牌/JWT/私钥/赋值型凭据（`secret-mask.ts`），`--reveal` 显式揭示并报告遮蔽计数；⑦ `/mcp status|probe|restart|remove` 补齐运维面，状态显示 OAuth 令牌到期/绑定匹配（不打印令牌），`remove` 同时清理用户配置、内存注册、工具与令牌。
- **Vajra 保护域补齐** — `core/crsi-sandbox.ts` 把 `apps/cli/src/vajra/` 整个内核（context/service/events/compose/leaf/constitution）及统一装配根 `core/vajra-runtime.ts`、`tools/seam.ts`、`skills/seam.ts`、`providers/llm.ts` 收入 `PROTECTED_ROLES.selfImprovement`，并加入 `PROTECTED_CRITICAL_FILES` 金丝雀；自修改提案无法再改 Vajra 内核/缝绕过对齐门、工具缝、技能缝或 LLM 缝。
  CLI 命令：`/crsi rules|disable|analyze|restore|stats|health|inventory|modify|propose [--rule|--pending|--prose [--continue <id>]|--crossover|--explore]|direction [list|--end <id> [理由]]|briefing [skill]|prose-clear|lessons|review [--confirm <序号|all>|--advisory <targetId> <note...>]|eval|bench [--capture|--sealed|--ood|--engine --skill <name>]|handoff [--skill <name>] [--ablate-lessons|--ablate-clauses] [--reset-target <ref>]|prior-ablation [--skill <name>]|retention-loo [--skill <name>]|validity [--sync|--validate|--invalidate|--supersede]|recovery [--record|--sync]|dependencies [--sync|--rebaseline <id>]|report --repro [path]|inbox [--ignore <序号...|below|all>|--clear <序号...|below|all>]|meta|interpret|critique|red-team` + `/sis errors|stats|clear|cleanup`
  测试：9,259 测试（9,254 passed + 5 skipped，688 文件）

---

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
│   │   ├── test/               # 688 个测试文件，9259 个测试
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

## 开发命令

```bash
# CLI
cd apps/cli
pnpm dev          # bun run bin/mipham.ts（开发模式）
pnpm build        # bun build --compile（生产二进制）
pnpm test         # vitest run（9259 个测试）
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

### 按模型的提示与工具面（harness profile）

`ModelInfo.tier`（可选：`frontier` / `standard` / `small`；缺省 `standard`，**不改变任何行为**）与 `config.harness.profiles[<model id>]` 逐字段覆盖共同决定 profile（`core/harness-profile.ts`）。`small` 的默认：提示走 `compact`（只去掉 `Critical Thinking Self-Check` 这一行为脚手架；安全段、指令文件、署名规则不动），工具面收窄到 `SMALL_MODEL_TOOLS`（Bash / BashOutput / Read / Write / Edit / Glob / Grep / Skill）。工具面在**每次请求**解析（`QueryEngine.getToolDefinitions`），`/model` 切换下一次请求即生效；提示在 `switchProvider` 时经登记的 rebuilder 重建（无 rebuilder 的路径为 no-op）。**子代理按它自己解析出的模型**取同一份 profile：工具面同样收窄、延迟工具同样隐藏（agent 定义在 `tools:` 里显式点名的除外）；子代理的提示不动——它由 agent 定义或一行内建构成，没有可裁的宿主编排脚手架。**不按模型 id 猜档位**——档位只能由 provider 配置声明。

`harness.completionEvidence`（`off|warn|block`，默认 `warn`）是 **Task 完成证据闸**：`completed` 按「最近一次进入 `in_progress` 以来」（没进过则自创建起）的 supported 事后决策（Bash exit 0 / Write 文件存在 / Edit 已应用）标记 `supported`（附检查器来源）或 `unverified`；`block` 拒绝无证据的完成且不改任何状态，`off` 不写标记。CLI 与 daemon 都经 `setCompletionEvidenceGate` 注入。

### 工具层（35 个工具）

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

### Skills 系统（28 个内置技能）

**Standard（22）**: code-review, codebase-design, compassionate-communication, debug-loop, doc-generator, domain-modeling, github-ops, grill-with-docs, implement, memory, mipham-code-setup, research, safe-coding, security-review, self-review, superpower, tdd, to-spec, triage, trim-process-prose, web-access, web-search

> `web-access`（v2.5.0）是首个**带可执行资产**的 standard skill：CDP Proxy 直连用户已登录 Chrome（脚本随二进制内嵌，首次调用提取到 `~/.mipham/skills/web-access/`）。

**Mipham Exclusive（6）**: om-artifact, om-model-optimize, om-security, self-audit, doc-sync, save-to-wiki

**「双轨运行时」已于 T4 删除**：`src/skills/{standard,mipham}/runtime.ts` 自 v0.1.0（`27609bf`）起生产零引用 —— `loader.ts` **从不加载它们**，是又一例「有定义、无施加点」。Skills 的实际生效路径只有 `loader.ts` 一条。

**市场安装完整性（2026-12-05）**：`skills/provenance.ts` 把每次安装的 **git blob sha1**（与 GitHub tree API 条目同一算法：`sha1("blob <byteLen>\0" + bytes)`）记入 `~/.mipham/skills/.provenance.json`（0600、原子写）。市场安装**先校验下载字节**与 listing 返回的 blob sha 再写盘 —— 缺失或不等一律拒绝且不落盘（分支在 listing 与下载之间移动、或下载被改动，只有这一步能发现）；升级沿用「先 remove 再 install」的显式两步。`/skill-doctor` 重算本地文件摘要并报告 `modified`（安装后被改过）与 `missing`。**是完整性，不是真实性**：没有签名链，回答不了「上游作者是不是本人」。**上游漂移（`/skill-doctor --check-upstream`）**：`skills/upstream.ts` 按记录里的 `owner/repo` + `path` 查 GitHub tree API 的当前 blob 摘要（每仓库一次 listing），分型 `current` / `changed` / `gone` / `unreachable` / `not-checkable` —— 网络失败不能读成「上游没变」，URL 安装没有可比较对象也不能读成「已是最新」；默认 doctor 路径不联网，显式 flag 才查，且比较对象是默认分支 tip 而非安装时的那个提交。**安装内容闸（SKILL-INJECT §7.5 / §10.3）**：三条外部安装路径（社区注册表 / marketplace / 直接 URL）在写盘前都过 `validateExternalSkillContent`（与 CRSI 同一套确定性筛查：隐藏 Unicode / 凭据形状 / 判题私有内容 / 基准任务 id / 提示注入，skill 代码段豁免注入检查），拒绝时不落盘、不记溯源，错误串只报类别与计数。

### Slash 命令系统（165 个）

按分类：Session & Identity / Workflow / Tools & Skills / Model & Provider / Project / Code Quality / History / GitHub / Environment / Account / Agents / Artifact / Other（总数随版本演进，以 `/help` 实际列出为准）。

**终端窗口 +（`/window`）**：`core/terminal-window.ts` + `ui/terminal-window-bar.tsx`。`/window`（`+` / `new`）在当前目录新开一个 OS 终端窗口运行新的 Mipham 会话 —— macOS 同时支持 Terminal.app 与 iTerm2（按 `TERM_PROGRAM` / `LC_TERMINAL` / `ITERM_SESSION_ID` 判定，`MIPHAM_TERMINAL_APP=iterm|terminal` 可覆盖），Linux 探测 `x-terminal-emulator`/`gnome-terminal`/`konsole`/`xfce4-terminal`/`xterm`，Windows 优先 `wt` 否则 `cmd start`；新窗口经 `MIPHAM_TERMINAL_WINDOW=1` 从启动即显示窗口长条，原窗口执行成功后立即显示。长条内容：会话标题 + `(Mipham)`、右侧黄色圆点 `●` + `⌘ 1`、当前工作目录、`Mipham.exe working`（空闲 `Mipham.exe idle`）；会话标题来自 `/rename` 或首条消息自动标题，品牌一律 Mipham（不显示 Claude / Claude.exe）。

**会话审计导出（`/audit export [path]`，2026-12-05）**：`core/audit-export.ts` 把本次会话落成一份 JSON（`mipham-audit/v1`），三个来源各带自己的边界、不合并成一个「可信」总分 —— 会话日志给工具调用/失败/时间窗（`tool/call` 与 message 内嵌 `tool_use` 两种形状都数；重启时合成的 in-flight 结果记为 `unknownOutcome`，不算失败）；`~/.mipham/permission-audit.jsonl` 只有**分类器裁决**（手动批准/拒绝从未写入该台账，报告里逐字声明，且只带出本会话时间窗内的裁决）；成本是**当前模型单价表**对四个 token 桶的估算，`no-price` / `incomplete` / `file-error` 分开表达，绝不印 0。文件 0600、原子写；attached 到 daemon 时会话的审计在 daemon 进程里，命令改走 `GET /api/v1/sessions/:id/audit` 取 daemon 自己的报告（带 token 的 REST），落盘时连同信封里的 `scope` 与 `warnings` 一起带出——读不到 daemon 时说「读不到」，不说「没有日志」。daemon 侧同形状的出口是 `GET /api/v1/sessions/:id/audit`：有活引擎时用其内存日志 + 用量 + 价格表；**没有活引擎时回读磁盘 `daemon-sessions/daemon-<id>.jsonl`**（跨引擎代际累积）；每轮结束追加一张**本代累计**的 `usage/snapshot`，读侧按代取最后一张再相加（同代内相加会按回合数重复计），故被驱逐的会话仍能报用量并按当前单价表计价，快照本身不进 `session.events`；日志里一张快照都没有才 `usage: null` / 成本 `unavailable`（没测过 ≠ 0），有引擎代一轮都没跑完（或回合中被杀）时信封带 warning 说清覆盖了几代；两处都没有才 `available:false` 加原因。报告字段因此允许 `usage: null`（null ≠ 0）与 `cost.kind: 'unavailable'`（≠ `no-price`）；有预算账本时报告带 `budget`（CLI 本地与 daemon 活引擎路径；磁盘来源**没有该字段**——账本只在内存，缺席 ≠ 没配帽子）；损坏行被跳过时信封带 `warnings`（报告因此变短这件事要说出来）。写侧在 8 MiB 处轮转到 `<id>.1.jsonl`、只留一代（daemon 会话可活很多天，日志不能只增不减；CLI 的会话文件是恢复来源，不开轮转），读侧按 `.1` → 当前 的顺序合并后再过 20 MiB 审计帽——只读当前文件会静默丢掉审计最关心的那段早期窗口。

### 记忆系统

- **Memory 工具** — AI 可自主 `read`/`write`/`list` 持久化记忆
- **`/memory` 命令** — 查看已存记忆；子命令 `gc`（归档零召回 auto-*）/ `consolidate`（聚簇合并）/ `dedup`（近重复，只读）/ `doctor`（只读体检：无 frontmatter、重名、断链、索引漂移）
- **自动分析引擎** — 对话后自动识别值得持久化的信息
- 存储位置：`~/.mipham/memory/*.md`（YAML frontmatter + Markdown）

### 遥测与崩溃上报（T1 CLI 侧 + T1b 接收端）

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
的调用**一次都统计不到**。数据字典：[`docs/telemetry.md`](docs/telemetry.md)。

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

### 核心引擎

- `engine.ts` — 对话引擎（消息管理、工具调用编排、SSE 流式输出、Rules 注入、后台任务通知）。**目标模式**：`/goal` 设目标后，TUI 回合入口经 `ui/goal-turn.ts` 路由到 `processWithGoal`（执行→验证→循环；`--verify-script` 真跑脚本）；`/goal clear` 退出；attach 的 `RemoteEngine` 没有目标循环，保持单趟。**只读工具并发**：`Read/Glob/Grep/Diagnostics/WebFetch/WebSearch/ListAgents/ToolSearch` 在静态权限链判为 `self` 时按相邻批 `Promise.all` 并行，结果仍按 tool_use 原序交回；写类与 `ask` 调用保持串行，审批提示经 `core/approval-queue.ts` 串行队列（永不并发弹窗）。子代理循环仍是串行
- `context.ts` — 上下文管理（系统提示、历史压缩）
- `permission.ts` — 权限控制（**内部枚举 5 档**：default/acceptEdits/plan/auto/bypassPermissions；Shift+Tab 转盘只有 4 档（`default → acceptEdits → plan → auto`），`bypassPermissions` **合法但不在转盘上**（用户级 `config.yml` / 用户级 `settings.json` 的 `permissions.defaultMode` / `--permission` / `MIPHAM_DAEMON_PERMISSION` 指名可达；项目级那两个文件**不是门**）—— CC 也是这个结构，其描述表列它、转盘数组不列。**第 6 档 `dontAsk` 刻意不加**（我们与 CC 的 `default` 行为本就等于 CC 的 `dontAsk` —— 没有弹窗，`ask` 即硬拒）。`permissionRestrictions`（forbiddenModes/maxAllowedMode）org 级强制降级，请求被禁模式时 fail-closed；auto 模式分类器的可重试失败（流错误/不可读响应等）在同一 `timeoutMs` 预算内自动重试一次，显式放行/拒绝与外部取消不重试）
- `hooks.ts` — 生命周期钩子（13 种事件，含 SubagentStart/Stop/PostToolUseFailure）
- `budget.ts` — **会话费用闸**（`--max-cost <amount>` + `--max-cost-currency USD|CNY`，或用户级 `~/.mipham/settings.json` 的 `limits.maxCost {amount, currency}`；flag 优先）。施加点 = `ProviderRegistry.chat` **请求前**检查 —— 主线、子代理、摘要调用都经此。**算不出钱的请求一律拒绝并说明原因**（无 `pricing.json` 条目 / 币种与帽子不一致 / 缺缓存单价），不做汇率换算、不按 0 计。同批补上 `UsageTracker` 此前漏记的三条实报路径：工具续轮、`max_tokens` 续写、轮次耗尽的强制总结；provider 不上报 usage 时按纯文本字符估算（图片 base64 不计）。**daemon 按会话记账（2026-12-05）**：共享 registry 上的是整机总额、引擎重建（WorkerPool 驱逐）会清零 —— 两条都不叫「按会话的帽子」，故预算由 `engine.setSessionBudget` 按 session id 记忆化安装（`daemon/engine-capabilities.ts` 的 `sessionBudgetFor`，配置取用户级 `limits.maxCost`），`ProviderRegistry.chat(req, budget)` 的**按调用账本参数**复用同一套 usage 检测/估算，不另写一份；`engine.getChatSeam()` 发给子代理 / 工具 / 评审者，任何拿到 LLM 缝的路径都记进本会话的账。对等守卫新增 `cli:setSessionBudget` 具名豁免（CLI 单会话，帽子本就在 registry 上）。**跨进程结转**：`sessionBudgetFor` 首次在本进程建账时经 `daemon/session-budget.ts` 的 `spentBeforeThisProcess` 把磁盘 `usage/snapshot` 里此前进程的花费按**各代自己 `session/start` 记的 provider/model** 与当前价格表折算进来（`CostBudget.seed`）——否则重启 daemon 就能把帽子清零；任何一代不可定价（缺单价 / 币种不符 / 老日志无 model）则**整笔不结转**，不拿能算的那部分冒充总额。改 `limits.maxCost` 需重启 daemon（与 skills/hooks 缓存同一条已认下的代价）。daemon 的 `GET /api/v1/sessions/:id` 同时回 `usage`（四桶 + 按工具明细 + 会话预算状态；**无活引擎时回读磁盘 `usage/snapshot`**——scope 标明 `on-disk`、跨代相加，预算账本只在内存故**不带** `budget` 字段（`null` 是「没配帽子」，不能混用）；两边都没有才 `available:false` 加原因。详情 GET 不建引擎、也不印 0）。**attach 模式的 `/cost`** 走 `stats` 帧的可选 `usage` 四桶（旧 daemon 不发 ⇒ 账单段整段省略，不是印 0；帧里没有按工具明细）；数字是 daemon **本代引擎**的读数，重置边界由 `commands.cost.remote_scope` 在账单段里明说。**列表用量**：`GET /api/v1/sessions?usage=1` 给每行附 `usage`——活引擎走内存，其余按列表顺序读磁盘 `usage/snapshot`，整次调用共享 8 MiB 扫描预算（按实际读到的 `bytesRead` 扣账；被拒绝的读不扣、也不冒充读完），预算用尽或日志没有快照的会话给明确原因而不是 0；不带该参数时一行日志都不读。
- `instructions.ts` — 指令加载链（集团/公司/用户层 + git 根→cwd 递归项目层；逐目录读 AGENTS.md / AGENTS.override.md / CLAUDE.md / MIPHAM.md 三格式，就近优先、读全部不丢弃）
- `rules-loader.ts` — 路径作用域规则（.mipham/rules/\*.md → glob 匹配 → 自动注入）。**已于 2.37.3 接线**：`index.tsx` 启动时 `new RulesLoader(process.cwd())` + `engine.setRulesLoader()`（setter 自带 `load()`）；注入点在**两处**工具执行后 —— `process()` 首轮（`engine.ts:760`）与 `continueWithTools()` 多轮（引擎多轮循环末尾），只接前者会让规则迟一轮用户输入才生效。以下为接线前的原始诊断（保留备查）：`new RulesLoader` 全历史零出现，`engine.ts:339` 的 `setRulesLoader` 零调用点（自 e2be832「Sprint 5 — rules system」起只有定义没有接线），`engine.ts:24` 该 import 的符号仅用于类型位故转换时被丢弃 → 模块从不加载、守卫永远早退；knip 未报（只看到 import 边），系覆盖率实测发现。**daemon 侧已于 2.44.0 收口**（`daemon/engine-capabilities.ts` 的 `wireDaemonEngine` + 源码对等/行为两条守卫）；原文写的「constitution 一个都没接」是误报 —— `align:` 全仓库无人声明，宪法执行链一直是活的

### Vajra-Hṛdaya 内核（自建服务内核）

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

### OS 命令沙箱（可选）

`security/sandbox.ts` — Bash 与 Git 的子进程可经 OS 级沙箱包装：macOS `sandbox-exec`（SBPL：写默认拒绝，仅工作区 + 临时目录可写；`strict` 另断网）或 Linux `bubblewrap`（`/` 只读 + 同名可写 bind，`strict` 加 `--unshare-net`）。开关 `--sandbox off|workspace|strict` > `MIPHAM_SANDBOX` > **用户级** `config.yml` 的 `sandbox:`（项目级配置不能关沙箱，克隆的仓库不能替用户做这个决定）；daemon 同规则。默认 `off`（`npm install` 需要网络）。平台不支持或包装器缺失时 **fail-closed 拒跑**，不静默降级；拼错的模式被拒绝而不是回落 `off`。

### Agent 系统

- `sub-agent.ts` — 子代理执行（同步 + 后台异步，AbortController）
- `background-registry.ts` — 后台代理生命周期管理（spawn/get/list/stop/onComplete）
- `message-bus.ts` — 代理间消息队列（post/poll/read/unreadCount）
- `agent-context.ts` — 代理上下文 + 三级记忆加载（user/project/local）
- `types.ts` — AgentDefinition（含 memory 字段：user|project|local）

### MIPHAM.md 人格系统

v2.0.0，定义 AI 交互人格：和平、友好、友善、友爱、包容、耐心、温情。对所有连接的 AI 模型生效。

---

## 测试

### 测试目录一览

| 目录（`test/`） | 文件数  | 测试数   | 覆盖范围                                                                                                                                                                                                                             |
| --------------- | ------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| core            | 291     | 4440     | engine / context / permission / hooks / crsi / memory / instructions / paths / **budget** / **audit-export** / **session-budget** / **harness-audit** 等                                                                             |
| tools           | 48      | 1090     | bash / **BashOutput（后台 shell）** / file / exec / skill / agent / scheduling / seam / **sandbox 接线**                                                                                                                             |
| daemon          | 52      | 472      | feishu / telegram / 钉钉 / 企业微信渠道 + session / auth / auth-rotate / workspace-guard / logger + **引擎接线行为**（`engine-capabilities`，含按会话费用账 / `session-engine` / `session-usage` / `session-audit`）                 |
| ui              | 87      | 1003     | commands / input / config-wizard / loop / skill-doctor / ctrl-c / command-reachability                                                                                                                                               |
| agent           | 21      | 195      | sub-agent / background-registry / pattern-analyzer / effectiveness-tracker                                                                                                                                                           |
| security        | 17      | 157      | fd / path / url 净化 + **sandbox（策略 + 真 sandbox-exec 集成）** + permission-gate + penetration（6 个攻击面）                                                                                                                      |
| providers       | 15      | 257      | anthropic / openai-compat / registry（含 fork）/ llm-replay / bootstrap                                                                                                                                                              |
| mcp             | 17      | 257      | client / transport / oauth / token-store / registry / instructions / connect-timeout-hint / npx-resolve / trust（含 2 skipped）                                                                                                      |
| workflow        | 9       | 77       | runtime / loop / parallel / sandbox / journal / verify                                                                                                                                                                               |
| lsp             | 4       | 21       | protocol / config / client / auto（`Diagnostics` 工具 + 写后自动注入）                                                                                                                                                               |
| vajra           | 6       | 55       | context / events / service / compose / leaf（自建内核）                                                                                                                                                                              |
| shared          | 12      | 202      | arg-validation / deleted-cwd / sanitize / graft / update-async                                                                                                                                                                       |
| commands        | 21      | 176      | keys / cd-suggest / loop-scaffold / autoloop-journal / permissions / init-providers / provider-model-flags / **print-mode（非交互）** / **stream-json 多轮** / **CI flag 接线** / **audit-export**                                   |
| skills          | 18      | 151      | sanitizer / marketplace / provenance / upstream / fork-executor / skill-assets                                                                                                                                                       |
| config          | 16      | 176      | credential-crypto / loader-encryption / defaults / settings-json / preferences / model-context-window / sandbox-mode                                                                                                                 |
| plugin          | 6       | 127      | claude-plugin / claude-commands / plugin-manager                                                                                                                                                                                     |
| artifacts       | 1       | 6        | manifest                                                                                                                                                                                                                             |
| agent-view      | 4       | 42       | agent-view-manager / dashboard-keys / session-view                                                                                                                                                                                   |
| e2e             | 1       | 8        | full-pipeline                                                                                                                                                                                                                        |
| integration     | 3       | 18       | 跨仓接线：VS Code 扩展的遥测开关 + 编辑器上下文（选区/诊断 → `.mipham/editor-context/` → 单行预填，不自动回车）                                                                                                                      |
| platform        | 1       | 3        | 真 Windows 行为：shell 解析后执行 / `taskkill /T` 终止进程树 / `findstr` 回退（非 win32 跳过，windows-smoke job 真跑）                                                                                                               |
| integrity       | 29      | 196      | 引用完整性守卫 + ESLint 规则生效证明 + **遥测契约**（CLI ↔ `apps/telemetry` 逐字段，含 endpoint ↔ vhost 目的地）+ **变异测试范围**（`mutate` 清单 vs 磁盘枚举，延后表明写）+ **跳过记账**（`test-report-audit`：未登记的 skip 即红） |
| telemetry       | 9       | 130      | redact / consent / queue / payload / crash / transport / endpoint / 门面 / 双路径计数一致性                                                                                                                                          |
| **合计**        | **688** | **9259** | 0 失败（9,254 passed + 5 skipped，688 文件）                                                                                                                                                                                         |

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
