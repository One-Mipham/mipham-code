# 设计：CRSI 尝试记忆（A）+ 失败构成（B）

> **日期**：2026-12-11
> **主题**：让提议者看到「上次改了什么、为什么被拒」；让失败构成进入证据包与决策面
> **状态**：**已实现** —— `8487d9d2`（2026-12-11）；阶段 1–3 同笔落地，套件 6,234
> **外部参照**（已读摘要 + 与设计相关的全文节）：
>
> - _Meta-Harness: End-to-End Optimization of Model Harnesses_（arXiv:2603.28052）§3、§4、消融实验
> - _Harness Evolution Hits a Ceiling: When Weight Training Should Begin_（arXiv:2610.11655）§3.1、§6.2
> - _No Second Run: Does RSI Stop at Frontier Pre-training?_（arXiv:2611.10719）—— 摘要
> - _The Winner's Curse in LLM Self-Improvement Loops_（arXiv:2610.09239）—— 摘要
>
> **前置**：C（测试运行配置入保护域）已实现并提交（`3dc593b0`），与本设计互不冲突。

---

## 一、问题

### A. 提议者看不到「上一次到底改了什么、为什么被拒」

现状（均已核对源码）：

| 事实                                                          | 位置                                                 |
| ------------------------------------------------------------- | ---------------------------------------------------- |
| SIM 只喂 verdict、delta、ε 命中、逐题预测/实际修复            | `improvement-track.ts:339` `formatAttempt`           |
| `ImprovementRecord` 没有 diff 字段                            | `improvement-track.ts:14-83`                         |
| `--reject` 直接 `rollback()`，被拒的 diff 与人类理由一起消失  | `crsi-modify.ts:302`                                 |
| 预筛 / blast radius / 合并收敛 / 测试失败挡掉的提案不落任何账 | `commands.ts:1440-1500`、`crsi-modify.ts` 各失败分支 |

Meta-Harness 的信息量消融（在线文本分类，median / best）：

| 提议者可看到                             | 准确率          |
| ---------------------------------------- | --------------- |
| 只有分数                                 | 34.6 / 41.3     |
| 分数 + LLM 摘要                          | 34.9 / 38.7     |
| 源码 + 分数 + 原始执行 trace（文件系统） | **50.0 / 56.7** |

论文的结论是「摘要恢复不了被压掉的信息」。我们的 SIM 正是压缩摘要，而且连「改了什么」都没有。
如实说明差距：Meta-Harness 的提议者是**有工具、可 grep/cat 的 coding agent**（每轮中位读 82 个文件）；
我们的 producer 是**单条无工具 `llm.chat`**（`crsi-producer.ts` 生成提示词处的注释已明说）。
本设计只做**有界内联**的近似，不宣称复现论文的完整接口。

### B. 失败构成没有进入证据包，也没有进入决策面

现状：

- `TaskPerformanceResult` 已有 `truncated` / `uncertain`（`task-performance.ts:81-101`），
  `TaskPerformanceReport` 已计数（`task-performance.ts:131-154`）；
- 但 `measureSkillDeltaRepeated` 的逐题累计**刻意跳过**这两类（`task-performance.ts:451`），
  `ImprovementReport` 没有构成字段，展示行与 SIM 都不显示；
- 提议者只看到 `delta`，看不到「增益/退步落在哪一类失败上」。

Harness Ceiling 的核心发现：自进化环只能优化证据包让它看见的东西；该文的环**从不聚合评分器的
失败构成**，于是 F4（内容失败）始终没被减少（4B：F4 10% → 28%，成为剩余最大类；9B 停在 25%），
而 F3（循环/预算耗尽）从 64% 降到 37%、交付率 59% → 88%。论文给出的修法是**让证据包以失败构成为先**。

我们与论文的类目映射（单轮代码生成任务，没有多步轨迹）：

| 论文类目                           | 我们的对应                            | 处理                 |
| ---------------------------------- | ------------------------------------- | -------------------- |
| healthy                            | `passed`                              | 正常计分             |
| F3 过程失败（循环、步数/预算耗尽） | `truncated`（输出上限截断）           | 不计分；**过程类**   |
| F4 内容失败（交付了但差）          | 交付了代码但冻结测试失败              | 计分；**内容类**     |
| —（仪器故障，不属失败）            | `uncertain`（零文本且零 usage）       | 不计分、不计构成分母 |
| F2 harness friction                | 无对应（单轮任务没有工具调用/检查点） | 不虚构               |

**必须说清的边界**：我们没有权重杠杆，所以论文「过程失败→改 harness，内容失败→训权重」的
二分在本仓只剩前半句；内容失败占主导时，本仓能做的只是提示「harness 杠杆预期有限」，
不能假装能训权重。另外，`truncated` 的题**本来就不进分数**，所以截断减少**不会**按题数
直接抬高分数（分母变大，甚至可能压低分数）。构成只做解释与归因提醒，**不进 verdict**。

---

## 二、目标与非目标

**目标**

1. 每一次**测量过**的修改都留下可回放的尝试记录：diff（有界）、两臂失败构成、逐题失败摘要。
2. 人类的批准/拒绝（含理由）与闸门拒绝（含确定性错误串）都落账，按 id 与尝试关联。
3. 提议者的 SIM 块能看到：最近一次改动的 diff 摘要、逐题失败摘要、决定与理由。
4. `/crsi modify` 与 prose 两条渲染路径都显示失败构成；截断未减少时给确定性提醒。
5. 所有新增字段缺席时，旧记录的渲染与提示词**逐字不变**（纯增量）。

**非目标**

- 不把 producer 改成有工具/文件系统访问的 agent（Meta-Harness 的完整形态）——列为后续触发项。
- 不让失败构成参与 verdict、minEffect、Wilson 或批准闸（A1 边界：判定仍是确定性分数算术）。
- 不做权重训练、线上 A/B、自动批准。
- 不扩任务电池、不改 sealed 池（留出集太小的已知边界不在本批处理）。

---

## 三、方案取舍

### A（尝试记忆）

| 方案         | 内容                                                                                         | 取舍                                                                                                                                    |
| ------------ | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| A0           | 只给记录加字段，不渲染                                                                       | 信息落盘但提议者仍看不见，等于没做                                                                                                      |
| **A1（选）** | 记录加有界 diff / 失败摘要；决定与闸门拒绝独立台账；SIM 每组只渲染最近一次的 diff 摘要与决定 | 单条 `llm.chat` 仍可承受；提示词有硬上限；不需要给 producer 工具权限                                                                    |
| A2           | producer 改为带工具的 agent，直接读 `~/.mipham/crsi/attempts/`                               | 最贴近论文证据，但要新增工具沙箱、权限、成本与注入面；本轮不做。**回访触发**：A1 落地后改进率仍长期 inconclusive，且 SIM 块逼近预算上限 |

### B（失败构成）

| 方案         | 内容                                                    | 取舍                                                    |
| ------------ | ------------------------------------------------------- | ------------------------------------------------------- |
| B1           | 只在展示行打印构成                                      | 人看得到，提议者仍看不到（论文的 ceiling 原样保留）     |
| **B2（选）** | 构成写入记录 → 进展示行 + SIM；截断未减少时给确定性提醒 | 纯增量、不改判定；提醒只陈述事实                        |
| B3           | 把构成并入 verdict（如「过程失败减少」算 improved）     | 混入非分数维度，会产生假 improved/假 regressed；违反 A1 |

**推荐**：A1 + B2，分三个阶段落地（见 §七）。

---

## 四、设计

### 4.1 数据结构

```ts
/** 一次测量的失败构成（题次，不是去重题数；跨 k 次采样累加）。 */
export interface FailureComposition {
  /** 冻结测试通过。 */
  passed: number
  /** 交付了代码但测试失败（内容失败）。 */
  wrong: number
  /** 输出上限截断（过程失败）；不计分。 */
  truncated: number
  /** 仪器/上游故障；不计分，也不计入「真的量到」。 */
  uncertain: number
  /** 真的量到的题次 = passed + wrong。truncated/uncertain 不在此列。 */
  seen: number
}
```

- `SkillDeltaSample` 增加可选 `baselineComposition` / `postComposition`。
- `ImprovementRecord` 增加可选 `baselineComposition` / `postComposition`、`attemptDiff`、
  `baselineFailureDigest` / `postFailureDigest`。
- **同生同灭**（与 token 数组同一条纪律）：两臂都有才写；缺席 = 旧记录 / 未测，**不是 0**。
- `attemptDiff` 在写入侧截断到 **2,000 字符**，截断时追加
  `\n…（diff 已截断，原长 N 字符）`；不静默丢。
- `failureDigest`：每臂最多 3 道失败题，每题 `id: detail 首行（≤80 字符）`，总长 **≤ 240 字符**；
  只收 `passed === false && !truncated && !uncertain` 的题（内容失败优先），不足时再列截断题。

**决定台账**（新文件，与 `probation.jsonl`、`handoffs.jsonl` 同一风格）：

```ts
export interface CrsiDecision {
  /**
   * 三种命名空间：
   * - `<improvement record id>`：测量过的尝试；
   * - `gate:<sha1(filePath + newContent)>`：闸门拒绝（无测量记录）；
   * - `proposal:<sha1(filePath + newContent)>`：未测量的提议上的人类决定
   *   （`--pending` / `--rule` / `--crossover` / 默认 lessons / 非 skill 文件）。
   */
  id: string
  source: 'human' | 'gate'
  decision: 'approved' | 'rejected'
  /** 批准之后合并可能失败：`merge-failed` 与 `approved` 是两种事实（SIM 要分开说）。 */
  outcome?: 'merged' | 'merge-failed'
  /** 人类理由（`--reject` 可选参数）或闸门的确定性错误串；截断 200 字符。 */
  reason?: string
  /** SIM 的分组键（与 ImprovementRecord 同一把 `normalizeProblemKey`）；缺席即不分组。 */
  problemKey?: string
  filePath?: string
  description?: string
  timestamp: string
}
```

- 路径 `~/.mipham/crsi/decisions.jsonl`，0600、原子追加。
- 读侧 `readDecisions()` + `latestDecision(id)`：append-only，**同一 id 后写覆盖先写**。
- 人拒绝理由：`/crsi modify --reject [理由…]`，缺省不带理由（旧行为）。
- 闸门拒绝：`runCrsiModification` 的失败分支与 `prefilterProposal` 拒绝分支各记一条
  `source:'gate'`；`description` 取调用方已有文本，无则用 filePath。

### 4.2 写入点

| 位置                                                | 改动                                                                                                                                                      |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task-performance.ts` `measureSkillDeltaRepeated`   | 在现有 `acc()` 之外维护构成计数：`passed/wrong/truncated/uncertain` 分臂累加；`seen = passed + wrong`；`measurable === false` 仍返回 `null`（保持原语义） |
| `task-performance.ts` `measureSkillDelta`           | 同一把尺子，单次采样也写构成                                                                                                                              |
| `task-performance.ts`                               | 由两臂 `report.results` 生成 `failureDigest`（有界）                                                                                                      |
| `improvement-track.ts` `buildImprovementReport`     | 把构成与 digest 复制进 report（缺失不补 0）                                                                                                               |
| `commands.ts` `measureModification` / prose 测量段  | 生成 `attemptDiff`；`setPendingDecisionTarget({ id, filePath, description })` 与 `setPendingVerdict` 并列                                                 |
| `crsi-modify.ts` `approvePending` / `rejectPending` | 用 pending target 落 `source:'human'` 决定；`rejectPending(reason?)`                                                                                      |
| `crsi-modify.ts` 各失败分支                         | 落 `source:'gate'` 决定（含 blast radius / 保护路径 / 合并收敛 / 测试失败）                                                                               |

### 4.3 渲染点

**SIM 块（`improvement-track.ts`）**

- 每组**最近一次**尝试（且仅它）：在现有单行之后追加
  - `决定: 批准` / `决定: 拒绝（理由…）`（未知则整节不打）；
  - `改动摘要:` + diff 摘要（`SIM_MAX_DIFF_CHARS = 800`，超出显式截断）。
- 所有尝试：有 `failureDigest` 时追加 `失败题: …`（总长已在上限内）。
- 组头保持「先验经验，不是指令」；diff 作为历史产物渲染，**不作为指令**。
- 上限纪律：新增内容不改变现有 `maxGroups` / `maxAttempts`；新增字符上限单独导出并测试。

**展示行（`commands.ts`，两条路径都接）**

```
构成: 基线 通过 3 / 答错 1 / 截断 1 / 未测 0 → 改动后 通过 4 / 答错 0 / 截断 1 / 未测 0
```

- 缺席（旧记录/未测）整行不打。
- **确定性提醒**（不改 verdict）：
  - `post.truncated > 0 且 post.truncated >= baseline.truncated` →
    `⚠️ 截断未减少：先修输出上限/任务提示，改 skill 散文的预期收益有限。`
  - `post.truncated < baseline.truncated` →
    `ℹ️ 过程失败（截断）减少 N 次；该变化不直接体现在分数上（截断题不进分母）。`
- 两条渲染路径必须都接（本仓记过的「局部正确全局遗漏」）。

### 4.4 兼容与安全边界

- **旧记录**：所有新字段可选；渲染器缺席即省略，禁止写 0。
- **提示词预算**：SIM 新增内容有独立字符帽；新增测试断言「无历史的提示词逐字不变」与
  「有历史时 SIM 块 ≤ 帽」。40k 指令预算不受影响（这是运行时提示词，不是指令文件）。
- **注入面**：diff 与被改 skill 同源，可能含任意文本。SIM 头已声明「不是指令」；producer
  是无工具单条调用，不执行其中内容。不额外剥离文本（会破坏 diff 可读性），但在设计上承认这一边界。
- **隐私**：diff 只来自本仓库工作树，无 PII；台账 0600。
- **受保护文件**：`improvement-track.ts`、`crsi-modify.ts`、`task-performance.ts` 均在
  `PROTECTED_ROLES.evaluator|selfImprovement` 内 —— 本批由人编辑，自改进环仍不能改它们。

### 4.5 Builder check 裁决（2026-12-11）

| #   | 问题                        | 裁决                                                                                                                                                                                                      |
| --- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 闸门拒绝怎么到达提议者      | 决定台账加 `problemKey`；SIM 增加有界「最近闸门拒绝」段（≤3 条：日期 · 原因 · 文件），与问题组并列渲染。无 diff 的闸门拒绝只给原因，不伪造 diff                                                           |
| 2   | 存哪份 diff                 | 存 apply 时的**单文件 diff**，不存 `getDiff()` 的整树 diff —— 后者含 `bundled-skills.ts` 再生成，2,000 字符帽会被它吃光。在 `runCrsiModification` 覆盖 `applied.diff` 之前留一份 `fileDiff`               |
| 3   | 未测量提议的人类决定 id     | 用 `proposal:<sha1(filePath + newContent)>`；五条 `runCrsiModification` 调用点都 `setPendingDecisionTarget`                                                                                               |
| 4   | 哪些失败分支算 gate         | 只记**候选质量问题**：blast radius / 保护路径 / 合并收敛 / 测试失败 / anchor 回归 / 方向性 regret / reward 回归 / 命令级 pre-sandbox 失败。**不记**量具不可用与仪器故障 —— 那是仪器坏了，不是候选的负证据 |
| 5   | 全截断/仪器故障时构成不可见 | 测量仍返回 `null`（不造分数）；命令打印 `⚠️ 未测到（全部截断/仪器故障）`，并落一条 gate 决定 `reason: measurement-unavailable`。构成数字不伪造，保留「未测」语义                                          |
| 6   | 「最近一次」按什么序        | 按**时间**最近的一次测量尝试，强制进入渲染集（若被 `maxAttempts` 挤出，替换该组最旧一行）；不按 `priorityOrder` 首行，否则「上次改了什么」会指向更早的尝试                                                |
| 7   | `failureDigest` 跨 k 聚合   | 取 k 轮失败题的**并集**（去重题 id），每个 id 保留首个非空 detail；顺序按题 id；≤3 题。构成计数是**题次**（跨轮累加），digest 是**去重题**，两者刻意不同                                                  |
| 8   | 同时命中多类                | 优先级 `passed` > `uncertain` > `truncated` > `wrong`；`seen = passed + wrong` 恒成立。`passed && truncated` 记 passed；`!code && usageReported` 记 `wrong`（标签「答错/无效」，不冒充仪器故障）          |
| 9   | SIM 总预算                  | 新增 `SIM_MAX_BLOCK_CHARS = 6000`（整块渲染串）。超限丢弃序：① 第 2 组之后的 `failureDigest`；② 第 1 组之后的 diff；③ 退回现有 `maxGroups` / `maxAttempts`。决定行很小，不丢                              |
| 10  | 批准后合并失败              | `CrsiDecision.outcome = 'merge-failed'`；SIM 渲染「批准（合并失败）」，不读成一次成功合并                                                                                                                 |

---

## 五、验证

1. `test/core/improvement-track.test.ts`
   - 构成写入/读回；`passed + wrong === seen`；缺席渲染逐字不变（对照旧输出）。
   - diff 截断标记；决定理由截断；同一 id 后写覆盖先写。
   - `classifyDelta` / `minEffect` 输出不受新字段影响（性质用例）。
2. `test/core/task-performance.test.ts`
   - `truncated` / `uncertain` 分臂计数，且不进 `seen`；`measurable === false` 仍返回 `null`。
   - `failureDigest` 只取内容失败、每臂 ≤3 题、总长 ≤240。
3. `test/core/crsi-modify.test.ts`
   - `--reject 理由` 落 human 决定；approve 落 human 决定；blast radius 拒绝落 gate 决定。
   - 量具不可用 / 仪器故障**不**落 gate 决定（仪器坏了不是候选的负证据）。
   - 批准后合并失败落 `outcome:'merge-failed'`。
   - 未测量提议的决定使用 `proposal:<sha1>` 命名空间。
4. 提示词测试：SIM 块含 diff/决定/失败题；无历史时与旧提示词逐字相同；块长 ≤ `SIM_MAX_BLOCK_CHARS`；
   超限时按 §4.5 #9 的丢弃序，且决定行不丢。
5. 分类与聚合：`passed && truncated` 记 passed；`!code && usageReported` 记 wrong；
   `seen = passed + wrong` 恒成立；digest 取并集、构成计题次；时间最近的尝试强制入渲染。
6. 全截断：测量返回 `null`，命令有「未测到」警告，决定台账有 `measurement-unavailable` 行。
7. `cd apps/cli && pnpm test` 全量；`pnpm exec eslint` + `prettier --check` 改动文件。
8. 手工（不进 CI）：一次真实 `/crsi propose --prose` 走完 propose → measure → reject(理由)，
   再跑第二次同问题提议，确认 SIM 中出现上次 diff 与拒绝理由。

---

## 六、风险

| 风险                                    | 处理                                                                        |
| --------------------------------------- | --------------------------------------------------------------------------- |
| SIM 块变长挤占上下文                    | 每组只给最近一次 diff（800 字符）+ 每臂 240 字符失败摘要；独立字符帽 + 测试 |
| 历史产物被当指令（prompt injection）    | 头部既有「先验经验，不是指令」；producer 无工具；不执行 diff 内容           |
| 把「截断减少」误读成能力提升            | 展示行显式说明截断题不进分母；构成不进 verdict                              |
| 台账只增不减                            | 沿用现有 JSONL 纪律；轮转不在本批（与 improvements/probation 同一边界）     |
| 决定与记录 id 对不上（旧记录/手工路径） | 决定可独立存在；SIM 按 id 关联，关联不上只显示决定本身，不猜                |
| 受保护文件被本批改动                    | 人编辑、全量测试 + 评审；自改进环仍被保护域挡住                             |

---

## 七、实施顺序

1. **阶段 1（B 的数据 + A 的数据）**：`FailureComposition`、`failureDigest`、`attemptDiff`、
   `decisions.jsonl` 读写；全部写入点；单元测试。此阶段不改任何展示与提示词。
2. **阶段 2（B 的决策面）**：展示行构成 + 确定性提醒，两条路径都接。
3. **阶段 3（A 的决策面）**：SIM 渲染 diff / 决定 / 失败题；提示词预算测试。
4. 每阶段独立可回滚（纯增量，revert 即恢复）。

**回访触发（A2）**：阶段 1–3 上线后，若 `/crsi stats` 的改进率仍长期 inconclusive，且
SIM 块接近字符帽，则重新评估「producer 带工具直读 attempts 目录」的方案。
