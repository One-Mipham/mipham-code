# CRSI Handoff 点火量具 — 设计

- **日期**: 2026-12-10
- **状态**: 待批准
- **仓库**: One-Mipham/mipham-code
- **背景文献**: Weco AI《4 Levels of Recursive Self-Improvement》(2026-07-10)；AIDE² (arXiv:2609.26457) §3.6 ignition test；Dream-RSI (arXiv:2609.14858)

## 1. 意图

Weco 四级把 RSI 的关键门槛放在 **Level 2「点火」**：v1 改进出 v2，让 v2 接管改进器；在同一预算下，v2 产出的 v3 要打赢 v1 能产出的。AIDE² 的 ignition test 是它的首个实验形态，结论是 inconclusive。

CRSI 目前有两个读数：probation（合并后别退化）与 improvement-track（这次改动涨没涨分）。**没有任何读数回答「新脚手架是不是更好的改进者」**。本设计补这一格：一个只记录证据、不拦合并的 handoff 量具。

## 2. 术语与定义

- **改进器（improver）**：固定模型 + 固定目标 skill + 固定目标上下文（SIM 块 / 可测题清单）+ 某一版常驻教训块（`lessonsBlock`）之下的散文提案管线（`produceProseProposal`）。
- **v1 / v2**：`--since <merge>` 的父提交与当前工作树的两版 `apps/cli/crsi-lessons.md`，经**同一个择点**（`extractCrsiLessonSummaries` → `selectResidentLessons` → `buildCrsiLessonsBlock`）渲染出的常驻块。
- **更强**：在同一组未被任一版教训覆盖的失败信号上，v2 提案经同一冻结任务电池测得的平均 delta，减去 v1 的平均 delta，≥ 预登记阈值 `max(20, 2×配对噪声)`。
- **固定预算**：两臂同模型、同目标 skill、同一批任务、同一 N 与 k；`--budget` 只是止损。
- **一对（pair）**：一个失败信号 × 两臂 = 两次提案生成 + 两次测量；这一对要么完整，要么记为不可测。

## 3. 目标

1. `/crsi handoff --skill <name> [--since <sha>] [--signals N] [--k K] [--budget <tokens>]` 可端到端跑通。
2. 两臂只差 `lessonsBlock`；模型、目标 skill、基线 skill 文本、SIM 块、任务电池、k 全部冻住。
3. 每对产出 `deltaOld / deltaNew / tokensOld / tokensNew`；聚合产出配对均值差、噪声、阈值、判定。
4. 判定四态：`better | not-better | inconclusive | unmeasurable`；**null ≠ 0 ≠ 100**。
5. 每次运行追加一行到 `~/.mipham/crsi/handoffs.jsonl`（0600），可回读。
6. 报告说清覆盖（requested / eligible / measured / pairs）与 token 记账完整度。

## 4. 非目标

- **不拦合并**：不调用 `runCrsiModification`，不写 pending verdict / probation，不改 `--approve` 行为。
- **不做多代 campaign**：只做 Weco L2 的单步交接（v2 产出下一代 vs v1 会产出的），不做 v1→v2→v3 链。
- **不自动调度**：不挂在每次 merge 后面；按需运行（成本见 §8.3）。
- **不评确定性 arm**：lesson / rule 提案是确定性文本，不产出可测 skill 改动；v1 只评 prose arm。
- **不动 sealed**：不使用 sealed 任务、不写入 sealed 读数（不变量 #2）。
- **不新建任务电池**：复用目标 skill 已绑定的 `loadPerformanceTasks()`。

## 5. 反目标（技术成立也算失败）

- 截断 / 量具故障的运行给出 `better`（必须是 `unmeasurable` 或按已测覆盖的 `inconclusive`）。
- 两臂的模型、目标 skill、基线文本、SIM 块、k 任一不同（比较被污染）。
- 信号已被任一版教训覆盖（v2 靠记忆赢，不是靠更会改进）。
- 把读数变成合并闸，或在 `/crsi inventory` 印「L2 已达成」徽章（广告的能力要有落点）。

## 6. 约束

### 6.1 四条既有不变量（改动前先读）

1. `null ≠ 0 ≠ 100` —— 无配对 / 无 token / 未测得各自成形态。
2. **sealed 永不进任何裁定** —— 本量具只用 gate 电池，不碰 sealed。
3. **回退建议只打印不执行** —— 本量具不产生回退建议，也不执行 git 破坏性操作。
4. **量具故障 ≠ 答错** —— `measureSkillDeltaRepeated` 返回 null 时该对记为不可测，不判 0。

### 6.2 受保护角色

新模块 `apps/cli/src/core/crsi-handoff.ts` 必须加入：

- `PROTECTED_ROLES.evaluator`（它是测量仪器，自改进循环不得 Goodhart 它）
- `PROTECTED_CRITICAL_FILES`（eval harness 的 `protection-completeness` 契约会逐条断言）

`apps/cli/test/` 前缀已整体受保护，新测试文件无需单列。

### 6.3 文档同步

本仓硬纪律：改被测数量的提交必须在**同一提交内**回填活文档数字。新增测试会改 `apps/cli/CLAUDE.md` 的测试表与头部数字；改动后必须跑 integrity 守卫（含 40k 指令预算读数）。

### 6.4 不变量：择点唯一

旧 / 新教训块都必须走 `selectResidentLessons` 这一个择点。另写一份选择逻辑 = 两把尺子各说各话，本仓已记过同类教训。

## 7. 方案选择

| 方案                        | 做法                                                          | 代价                                                | 结论                                             |
| --------------------------- | ------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------ |
| **A. 真任务 delta（选用）** | 每臂每信号产提案，沙箱应用后跑冻结任务电池，比 delta 与 token | 每对 2 次生成 + 4k 次测量；N=3,k=5 ≈ 66 次 LLM 调用 | 忠于 Weco L2，能进证据                           |
| B. 回放决策差               | 提案只在记录的历史失败上跑，看决策是否改变                    | 便宜约一个量级                                      | 只证明「改到了」，不证明「改好了」；留作后续预筛 |
| C. 两层                     | B 筛、A 判                                                    | v1 要同时建两层                                     | 复杂且两层都未验证                               |

用户已选 **A**；B 留作后续降成本手段，不作为本设计的结论层。

饱和电池的处理已选 **B（严格主判定 + 次级「伤害差」读数）**，定义见 §8.4。

## 8. 设计

### 8.1 模块与职责

新建 `apps/cli/src/core/crsi-handoff.ts`：

- `runHandoff(llm, opts)` —— 编排：解析输入 → 构建两版教训块 → 选信号 → 逐对实验 → 聚合 → 追加台账 → 返回报告对象。
- 纯函数（可单测）：`selectEligibleSignals`、`pairedStats`、`classifyHandoff`、`buildHandoffRecord`、`renderHandoffReport`。
- 依赖可注入，便于测试与将来复用：

```ts
interface HandoffDeps {
  produce?: typeof produceProseProposal
  measure?: typeof measureSkillDeltaRepeated
  readLessonsAt?: (root: string, commit: string) => { content: string | null; error?: string }
  readSignals?: () => CrsiSignal[]
  now?: () => string
}
```

CLI 接线在 `apps/cli/src/ui/commands.ts`，模块本身不依赖 Ink。

### 8.2 输入与资格

**参数**

- `--skill <name>`（必填）：用 `collectSkillFiles(root)` + `resolveSkillName(filePath, content)` 精确解析；0 个或多个同名 → 报错并列出候选。
- `--since <sha>`（可选）：缺省取 `readProbations()` 中**最后一条 `filePath === LESSONS_FILE`** 的记录（`approvePending` 对有无仪器两种情况都会登记），并校验 `git cat-file -e <sha>^{commit}` 在本仓成立。没有或不在本仓 → 报错并提示显式传 `--since`。取「最后一条 lessons 合并」而不是「最后一条任意合并」：skill 合并不改常驻块，默认会跑成一次注定 inconclusive 的空实验。
- `--signals N`（默认 3，≥1）：请求的配对上限。
- `--k K`（默认 5，≥1）：每臂每对的采样次数。K<3 时在报告里标注「统计功效不足」，不阻断（与既有 `k≥3 是下限不是默认` 的说明一致）。
- `--budget <tokens>`（可选）：测量 token 止损。
- `--dry-run`（可选）：只做输入解析、资格筛选、两版块比较、题数与调用估算；不调 LLM、不写台账。

**两版教训块**

- 旧：`git show <since>^:apps/cli/crsi-lessons.md`（仓库根执行）。
  - exit 0 → 内容。
  - 非 0 且 `git cat-file -e <since>^` 失败 → **错误**（坏 commit，不是空脚手架）。
  - 非 0 但 commit 存在 → 该提交尚无此文件 → 旧内容 = `''`（合法空态）。
- 新：工作树里的 `apps/cli/crsi-lessons.md`（主代理实际携带的那一份）。若 `git status --porcelain -- <path>` 显示已修改，报告标 `dirty: true`，仍然运行（因为实际生效的就是工作树）。
- 渲染：`extractCrsiLessonSummaries(content)` → `selectResidentLessons(summaries)` → `buildCrsiLessonsBlock(selection.resident)`。报告两版的条数与渲染字符数。
- **空实验短路**：两版渲染块逐字相同 → 不跑配对，判 `unmeasurable`，原因 `identical-scaffold`，仍追加台账行（这是一次读数：脚手架没变）。典型触发是默认锚到了 skill 合并，或新教训是 `warning` 级/被预算挤出、根本没进常驻块。

**信号资格（防记忆泄漏）**

- 来源：`readSignals()`（`~/.mipham/crsi/signal-inbox.jsonl`）。
- 排除条件：信号的**规范化标题**（小写、压缩空白、去常见标点）出现在**旧或新**任一版教训原文的规范化文本里；模板标题 `## category: title` 自然也命中。理由：inbox 不持久化时间戳，无法按「合并后」筛；内容比较是唯一精确的替代。比逐字标题宽一档，覆盖人工改写过标题的教训；残留风险（教训被完全重写、标题词全不剩）写进报告，不假装覆盖。规则对两臂对称。
- 顺序：文件倒序（新失败优先），取前 N 条。台账记录实际选中的 `signalKey` 列表，保证可复现。
- 不足 N 条：用现有的跑，报告 `requested / eligible / measured`；**不补造**。0 条 → `unmeasurable`。

### 8.3 单对实验

对每个信号 `s`：

1. 两臂各跑一次 `produceProseProposal(s, llm, [targetFile], readSkill, block_arm, targetOf)`。
   - `targetOf` 两臂**共用同一个闭包**，冻结当前的 SIM 块与可测题清单（`renderSimBlock` + `loadPerformanceTasks` 过滤）。
   - 返回 null → 该对 `unmeasurable`，原因 `proposal-null`。
2. 两臂各跑一次 `measureSkillDeltaRepeated(llm, { filePath: targetFile, originalContent: baseSkillText, newContent: proposal.newContent }, { k })`。
   - 两臂的 `originalContent` 是同一份基线 skill 文本（提案只改各自的新内容）。
   - 返回 null → 该对 `unmeasurable`，原因 `measure-null`。
3. 每臂调用 `buildImprovementReport(sample, [targetFile], undefined, { problemKey, rationale, model })` 取 `deltaMean` 与 `nullModelGate`。`problemKey` 用 `normalizeProblemKey('handoff: ' + lessonHeading(s))`，`rationale` 固定 `'handoff arm'`。
4. 可计对条件：两臂都可测 **且** 两臂 `nullModelGate !== 'failed'`。缺 `nullModel*` 字段视为「未测」，计入但标注 `nullModel: 'untested'`；`failed` 的对排除，原因 `null-model`。
5. `d = deltaNew − deltaOld`；记录两臂 token（`baselineTokens + postTokens` 全报才算数；少数没报 → 该臂 token 记 null，整体 `tokenAccounting: 'partial'`，绝不补 0）。

**成本**：每臂每相位跑 k 次 `runTaskPerformance`，而每次 `runTaskPerformance` 会跑该 skill 的**全部 gate 题**（safe-coding 6 题、tdd 4 题；`loadPerformanceTasks()` 默认只取 gate，sealed 不参与）。因此每对 ≈ `2 臂 × 2 相位 × k × 题数` 次调用：safe-coding、k=5、N=3 ⇒ 3 × 120 ≈ 360 次测量调用，另加 2×N 次生成。`--dry-run` 先打印 eligible 信号、两版块差、题数与调用估算；`--budget` 只对测量 token 止损（生成/选题 token 不被 `collectLlmText` 上报）。

### 8.4 聚合与判定

**Headroom 闸（判定之前）**：先看本次运行两臂基线的逐题读数（`taskEvidence`）。若所有 gate 题在基线里**每次都通过**，电池对本量具没有 headroom —— delta 只能 ≤ 0，`better` 会退化成「少弄坏」而不是「更会改」。此时判 `unmeasurable`，原因 `no-headroom`，并记录逐题基线通过率。口径与 `capture-rate.ts` 的 `noHeadroom` 一致：分母（100 − off）不为正的题不计。

**次级读数（已选 B）：伤害差**。每对每臂另记 `damage = Σ_tasks max(0, basePass − postPass)`，只算两臂都 `seen > 0` 的题；`damageDiff = damageOld − damageNew`（正 = 新臂少弄坏）。它**永远不进判定**，报告里单独一行并标注「非点火证据」；`taskEvidence` 缺席 → `damage` 记 null，不补 0。用途：在 `no-headroom` 的饱和电池上仍能回答「哪一版产出的提案破坏面更小」，但不得被引用为 Weco L2 证据。

- `n` = 可计对数。
- `n = 0` → `unmeasurable`；不产出 stats。
- `d̄ = mean(d)`；`s = 样本标准差(d)`（n−1）。`n = 1` ⇒ `s` 不可估，仍报 0 但标 `noiseUnestimated: true`。
- 阈值 `minEffect = max(20, 2×s)`（复用 `computeMinEffect`）。
- 判定：
  - `n ≥ 2` 且 `d̄ ≥ minEffect` → `better`
  - `n ≥ 2` 且 `d̄ ≤ −minEffect` → `not-better`
  - `n = 1` → `inconclusive`（原因 `single-pair`），即使单对差很大
  - 其余 → `inconclusive`
- token：两臂分别求和；两臂都完整才给比值；否则 `null`。

**为什么 n=1 不给 `better`**：AIDE² 用 3 个种子仍然 inconclusive。单对读数只能当方向性旁证，不能当点火证据。

### 8.5 预算（止损）

- 顺序：逐对执行，对是原子的（两臂 + 两次测量）。
- 每对开始前检查：若 `budget` 已设且累计测量 token ≥ budget → 停止。
- 报告 `pairsPlanned / pairsMeasured / budgetExhausted`。0 对 → `unmeasurable`。
- token 记账不完整时，止损是近似的；报告必须说明 `tokenAccounting`。

### 8.6 台账

`~/.mipham/crsi/handoffs.jsonl`，每行一条 JSON，`appendRegularFileSync(path, line, { mode: 0o600 })`：

```ts
type HandoffVerdict = 'better' | 'not-better' | 'inconclusive' | 'unmeasurable'

interface HandoffPairReading {
  signalKey: string
  measurable: boolean
  reason?: 'proposal-null' | 'measure-null' | 'null-model'
  deltaOld: number | null
  deltaNew: number | null
  diff: number | null
  tokensOld: number | null
  tokensNew: number | null
  nullModel: 'passed' | 'failed' | 'untested'
  /** 次级读数（B）：丢失的通过题数；正 diff = 新臂少弄坏。永不进判定。 */
  damageOld: number | null
  damageNew: number | null
  damageDiff: number | null
}

interface HandoffRecord {
  id: string
  timestamp: string
  skillName: string
  sinceCommit: string
  oldLessons: { count: number; chars: number }
  newLessons: { count: number; chars: number; dirty: boolean }
  requested: number
  eligible: number
  measured: number
  k: number
  model?: string
  budget?: number
  budgetExhausted: boolean
  pairs: HandoffPairReading[]
  aggregate: {
    meanDiff: number | null
    noise: number | null
    noiseUnestimated: boolean
    minEffect: number | null
    verdict: HandoffVerdict
    tokensOld: number | null
    tokensNew: number | null
    tokenAccounting: 'full' | 'partial' | 'none'
    /** 次级读数（B）：两臂伤害合计与差；null = 不可算。 */
    damageOld: number | null
    damageNew: number | null
    damageDiff: number | null
  }
}
```

每次运行都追加（每次都是一个读数）；`id` + `timestamp` 区分。

### 8.7 CLI

`/crsi handoff` 注册与 `/crsi bench` 同层：handler + `registry.set` + 分类映射 + 帮助行。子命令不改变 `/help` 的命令总数。

输出骨架：

```text
## 🔥 handoff 点火测试（skill: safe-coding, since: abc1234, k=5）
旧脚手架: 38 条常驻 / 1,842 字符 · 新脚手架: 39 条常驻 / 1,910 字符（+1）
配对: requested 3 · eligible 3 · measured 3
  #1 [platform: x] old +4.0 (tokens 12,340) | new +8.0 (tokens 11,980)
  …
均值差: +3.3 · 配对噪声: 4.1 · 阈值: 20.0 ⇒ inconclusive
伤害差（非点火证据）: old 丢失 0 题 · new 丢失 1 题（新臂多弄坏 1）
台账: ~/.mipham/crsi/handoffs.jsonl
说明: better 才构成点火证据；inconclusive 是读数，不是失败；伤害差不是点火证据；本读数不拦合并。
```

**错误**（发生在实验之前，不追加台账）：缺 `--skill`、skill 不存在/重名、该 skill 无绑定 gate 题（列出可测 skill：`safe-coding`、`tdd`）、无 `--since` 且 probation 无合格记录、旧版读取 git 失败、LLM 不可用 —— 各自给明确原因，不抛裸异常。

**读数**（跑成一次运行，追加台账）：`eligible=0`（`no-eligible-signals`）、两版常驻块相同（`identical-scaffold`）、无 headroom（`no-headroom`）、全部对不可测（`unmeasurable`）。

### 8.8 保护与完整性

- 加保护角色（§6.2）。
- 不新增任务电池；`loadPerformanceTasks()` 已由 `task-performance-tasks.json` 保护；它默认只取 `split === 'gate'`，sealed 结构性不参与。
- `apps/cli/stryker.config.json` 的 `mutate` 加 `src/core/crsi-handoff.ts`（`mutation-wiring` 守卫要求新 core 文件不在延后表里就必须在 `mutate`）。
- 台账是数据，不保护。
- 运行 `eval-harness` 的 protection-completeness 契约确认新增文件在保护域。

### 8.8b 公开面计数（新注册键的机械成本）

`/crsi handoff` 是新注册键 ⇒ `getCommandNames().length` +1（当前活文档记 150）。必须：

1. 跑 `cd apps/cli && bun run scripts/sync-counts.ts` 更新三份落盘副本；
2. 同步 web i18n 文案与 `apps/telemetry/src/allowlist.json`（telemetry-contract 要求每个命令标签在 allowlist 里）；
3. 跑 integrity，直到 `published-counts`、`web-i18n-surface`、`telemetry-contract`、`mutation-wiring` 全绿。

若不希望推动公开计数，备选是把它做成 `/crsi bench --handoff` 模式；本设计选独立键（与 `/crsi eval`、`/crsi bench` 一致），代价就是上面三步。

### 8.9 测试（TDD，先写失败用例）

核心纯函数：

1. `selectEligibleSignals`：标题在旧版 / 新版 / 两版都出现 → 排除；都不在 → 入选；倒序取前 N；不补造。
2. 两版教训块：同一内容经 `selectResidentLessons` 渲染，与 `loadAlwaysOnLessonsBlock` 逐字一致（择点唯一）。
3. 旧版读取：文件存在 / 文件在该 commit 不存在（空、非错误）/ 坏 commit（错误）三态分开。
4. `pairedStats`：2 对 → 均值/噪声；1 对 → `noiseUnestimated`；0 对 → null。
5. `classifyHandoff`：`better` / `not-better` / `inconclusive`（含 n=1 大差仍 inconclusive）/ `unmeasurable`。
6. 单臂 null → 该对不可计；null-model failed → 排除；token 部分缺失 → `partial` 且不补 0。

编排（注入 fake deps）：

7. 2 对可计、新臂稳定更高 → `better`；两臂相同 → `inconclusive`。
8. 预算在第二对前用尽 → `pairsMeasured: 1`、`budgetExhausted: true`；0 对 → `unmeasurable`。
9. 运行后 `pendingVerdict`、`pendingProbation` 未被触碰（无副作用）。
10. 台账行是合法 JSON 且字段齐全。

CLI：

11. 缺 `--skill` / 未知 skill / 重名 / 该 skill 无绑定 gate 题 → 明确错误，且**不产生任何 LLM 调用**。
12. `--since` 缺省取最后一条 `filePath === LESSONS_FILE` 的 probation 记录；无记录或 commit 不在本仓 → 报错。
13. 成功输出包含判定、覆盖、台账路径与「不拦合并」。
14. `--dry-run`：不调 LLM、不写台账、打印 eligible / 块比较 / 题数与调用估算。
15. Headroom：两臂基线所有 gate 题每次全过 → `unmeasurable (no-headroom)`，并记录逐题通过率。
16. 两版常驻块逐字相同 → `identical-scaffold`，不跑配对（零 LLM 调用），仍追加一行台账。
17. 伤害差：饱和电池 → `no-headroom` 且记录 `damageOld/damageNew/damageDiff`；把 damage 值改成任意数，`better/not-better/inconclusive` 判定逐字不变（它不进判定）。

完整性：

18. 新增保护路径后 `protection-completeness` 契约通过；`mutation-wiring` 契约通过；`published-counts` / `telemetry-contract` / i18n 在计数同步后通过。

### 8.10 文档

- `apps/cli/CLAUDE.md`：
  - CRSI 段新增 handoff 一段（定义、四态、成本、不拦合并）。
  - `/crsi` 命令列表加 `handoff`。
  - 测试表与头部测试数按同一提交回填。
- 头部「最后更新」按仓规更新。
- 跑 integrity：命令可达性、保护完整性、文档计数、40k 指令预算。

## 9. 成功标准

- `apps/cli` 全量测试通过（含新增用例），0 失败。
- integrity 通过（protection-completeness、command reachability、文档计数、40k 预算）。
- 在真仓库上一次小规模运行（N=2、k=3）产出合法台账行与报告，且不改变任何 pending 状态。
- 合成测试：新臂可测更强 → `better`；两臂相同 → `inconclusive`；任一 null → `unmeasurable` / 覆盖下降。
- 饱和电池：主判定 `no-headroom`，次级伤害差可读，且改变伤害差不会改变主判定。

## 10. 留给实现者的决定

- 报告文案的措辞与列宽（只要包含判定、覆盖、成本、台账路径与「不拦合并」）。
- `HandoffDeps` 的具体注入形状（保持可测即可）。
- 是否把 `handoff` 也接进 `/crsi stats`（v1 不做，留给后续）。
- git 调用的超时与错误文案细节。

## 11. 风险与已知边界

- **当前可测面很窄**：只有 `safe-coding`（6 道 gate）与 `tdd`（4 道 gate）绑定了任务；其余 skill 预检即报错。本机 `safe-coding` 的最近一次 probation 基线是 `[100,100,100,100,100]`（已饱和），所以默认锚到那次合并时，严格判定会落在 `no-headroom`；`tdd` 没有历史基线，需跑一次才知道 headroom。这不是缺陷，是「电池分辨率」这一硬问题的直接读数。
- **统计功效**：N=3、k=5 很弱，`inconclusive` 会是常见且诚实的结果（AIDE² 同样 inconclusive）。量具的价值在于能说「未建立」，而不是假装建立。
- **只测 lessons 轴**：SIM 块、managed rules、skill 的演化不在本次 delta 内；两臂共用当前 SIM 块，故不混淆，但也不涵盖。
- **任务电池共用**：与 probation/bench 共用同一批 gate 任务。对本量具是对称的；但它不是 sealed 读数，不能外推为「skill 泛化更好」。
- **工作树脏**：实际生效的是工作树文件，仍运行并标 `dirty`；台账可追溯。
- **token 记账**：provider 不上报 usage 时无法精确止损；报告如实标注，不补 0。

```

```
