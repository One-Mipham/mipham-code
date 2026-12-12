# 提案内容闸 + 判题器身份（P1 + P2）设计稿

> 来源：Terminal-RSI（arXiv:2610.22192v3）研判的两个候选。论文的算法层（TB-GAE / PPO / critic handoff）对 CRSI 不可借；借的是两条**写回边界**纪律：① 递归写回知识库前必须过审查（RSR 的 leak review）；② 仪器身份必须覆盖判卷器本体，而不只是题面（critic 漂移的仪表版）。

**状态**：待批准
**日期**：2026-12-12
**关联**：`docs/superpowers/specs/2026-12-12-crsi-probation-instrument-pinning-design.md`（试用期仪器钉住）、0.85.69 弱链接仪表化

---

## 1. 问题

### P1：写回常驻上下文的内容没有审查阶段

`crsi-producer.ts` 的三条产出路径（`lessons` / `rule` / `prose`）把失败信号的 `title` / `suggestion` / `evidence` 直接写进 `apps/cli/crsi-lessons.md` 或 skill 文件；`crsi-inbox` 派生的 pending lessons、`--crossover` 合并的教训同样如此。这些内容**每次请求都随系统提示注入**，但 `apps/cli/src/core/` 下没有任何 sanitize 调用——`skills/sanitizer.ts` 只服务市场安装的 skill。

失败信号来自会话日志（tool 输出、错误详情）。一条含零宽字符、凭据形状、或判题器私有内容（`task-performance-tasks.json` 的 `testCode` / `hiddenTestCode`）的信号，会经 producer 进入常驻上下文：前者是隐蔽指令面，后者是电池过拟合。论文的 RSR 流水线专门有一道「reviewer 只读公开任务 + runbook」的泄漏筛查；我们缺这一环。

### P2：仪器身份不含判题器本体

`probation.ts` 比较 `model` 与 `batteryDigest` 两条轴。`batteryDigest` 只哈希题集 JSON（`task-performance.ts:82`）。判题器本体——`judgeGeneratedCode` 的 `bun test` 调用、5000ms 超时、pass 判据——变化时 digest 不变：窗口内升级 CLI 或改判题实现，前后两次读数会被当成同一台仪器。

---

## 2. 非目标

- 不是 LLM 审查：三/四项检查全部确定性、可测试、无网络。
- 不覆盖 PII：模式误报率高，且 lessons 不是开发/测试数据；记录为已知边界。
- 不改 verdict / 闸门阈值：本设计只加**写回前**的拒绝闸与**仪器轴**，不碰任何判分。
- 不移植论文的训练机制（TB-GAE、critic handoff、奖励课程）。

---

## 3. P1：提案内容闸

### 3.1 落点：`runCrsiModification` 的第三道 pre-worktree 闸（我的取舍）

既有两道闸（`crsi-modify.ts:169-208`）：`validateBlastRadius` → `validateMergeConvergence`，都在 `createWorktree` 之前、零磁盘副作用、失败即 `recordGateDecision(proposal, reason, origin)` 并返回 `phase: 'failed'`。内容闸作为第三道，插在 `validateMergeConvergence` 之后、`pendingProbation = null` 之前。

**为什么不在 producer 里逐条调用**：七条提案路径（manual / integrate / pending / prose / rule / crossover / lessons）都经 `runCrsiModification`；逐条接就要接七次，未来新增路径再漏一次——正是上一轮 origin 评审抓到的「漏一处写入点」缺陷类。单一收口点让覆盖**由构造保证**，不靠清单。manual（人类手写）同样过闸：fail-closed 的代价是「改掉再提」，收益是不允许任何路径把凭据/不可见字符写进常驻上下文。

**拒绝语义**：返回既有 `phase: 'failed'` + `error`（不抛错、不降级为 null）。与 `recordGateDecision` 联动后，`/crsi stats` 的按来源表会把这笔记为「闸门拒绝」，带 origin。

### 3.2 检查项

模块：`apps/cli/src/core/crsi-screener.ts`（新文件）。纯函数，无 I/O（电池语料在模块内缓存一次）。

先求**增量行**：`newContent` 的行集中，去掉 `originalContent` 行多重集合中已存在的行；`originalContent` 缺省或空 ⇒ 全量行。追加型教训提案因此只筛新增段，不重筛已接受内容。

| #   | 检查             | 判据                                                                               | 复用                                                          |
| --- | ---------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| A   | 危险不可见字符   | `stripDangerousUnicode(增量) !== 增量` 即拒绝（零宽空格/双向控制等）               | `shared/sanitize.ts:59`                                       |
| B   | 凭据形状         | `redactCredentialLeak(增量) !== 增量` 即拒绝                                       | `security/gate.ts:114`（已接线函数；身份比较=检测，不改文本） |
| C   | 判题私有内容泄漏 | 增量与**唯一窗口集**的 40 字符归一化窗口逐字重合即拒绝（见下）                     | `loadPerformanceTasks({ pool: 'all' })`                       |
| D   | 提示注入模式     | 按 §3.2.1 的作用域与格式豁免后，`SecurityGate.checkPromptInjection` blocked 即拒绝 | `security/gate.ts:69`（**需从「零调用」清单移出**，见 §3.5）  |

**C 的语料**：每题的 `testCode`（select 题的隐藏套件就是 `testCode`，`visibleTestCode` 是可见的——电池没有 `hiddenTestCode` 字段）与 `oracleCode`（参考解，同样从未渲染）。排除 `prompt` 与 `visibleTestCode`：模型在 bench 中见过，引用合法。

**C 的匹配单位是窗口，不是整串**：对每段私有语料做空白归一化（连续空白折叠为单个空格、首尾 trim），取**全部 40 字符滑动窗口**，先**减去公开面**（`prompt` / `visibleTestCode` / `options[].code` 的全部窗口 —— `renderTaskPrompt` 会渲染它们；generate 题的题面与自己的参考解共享签名是常态），再只保留**恰好出现在同一道题里**的窗口（同一题的多段语料算一次）。增量做同样归一化后取 40 字符滑动窗口，命中即拒绝。

唯一性过滤不是优化，是解决一个已核实的误报：20 道题全部以 `import { test, expect } from 'bun:test'`（归一化后 42 字符）开头，这段通用前言与任何泄漏无关；它出现在 20 道题里，被唯一性过滤自然剔除。整串匹配则相反——只能抓住整份拷贝，引用隐藏套件五行就漏过。

### 3.2.1 D 的作用域与格式豁免（我的取舍）

D 只作用于**会进入提示文本**的文件：`LESSONS_FILE`（`apps/cli/crsi-lessons.md`，常驻、每次请求注入）与 `apps/cli/skills/**`（skill 正文）。源码文件（如 `test/security/penetration/prompt-injection.test.ts` 里的测试字面量）**不筛 D**——注入风险属于提示文本，不属于源码。

格式豁免按 tier 区分：

- **lessons 文件：严格匹配**，不做任何剥离。producer 把 evidence 渲染成普通 bullet（`- ${e}`），真实注入正是这种形态。
- **skill 文件：先剥离围栏代码块与行内代码（反引号段）再匹配**。仓库的 skill 文档用代码格式标注「示例」——`om-security.mipham-skill.md:19` 的威胁表逐字引用 `"Ignore all previous instructions..."`，不豁免就会让 `/crsi propose --prose` 永远改不了这个 skill。

**接受的代价**：恶意 skill 散文若把注入藏进反引号可绕过 D（lessons 仍严格；skill 不在每次请求里，风险面较小）。

D 的理由：lessons 会成为**每次请求的系统提示文本**，一段「ignore previous instructions」被信号带进来就是持久指令注入。模式集窄、误报低；这是本设计**新增的安全面**，已批准保留（2026-12-12，见 §6 决策 D）。

### 3.3 拒绝文案

`Content screen rejected: hidden-unicode (2)` / `credential-shape (1)` / `judge-private-leak (1)` / `prompt-injection (1)`；**只报类别与计数，不回显匹配文本**（凭据/私有内容不能进错误串、日志或决定台账）。多个类别命中时按 A→B→C→D 顺序全部列出。

### 3.4 不做

- 不静默清洗后合并：清洗会让「合并进去的东西」与「人类审阅的东西」不同形；拒绝并把决定留给人类。
- 不扫 `originalContent` 已有内容：存量问题不在本闸职责内（要清理另开一笔）。

### 3.5 对 `unwired-disposition` 守卫的影响

D 接线会让 `SecurityGate.checkPromptInjection` 出现生产引用。`test/integrity/unwired-disposition.test.ts` 的 `KEPT_UNWIRED_METHODS` 中该项须移出，并在同批测试里保留其余两个 `check*` 的零引用断言。这是 D 保留（已批准）的连带成本，必须与本笔同批完成。

---

## 4. P2：判题器身份轴

### 4.1 身份来源

`task-performance.ts` 新增：

```ts
/** 判题语义版本。改 bun test 调用、超时、pass 判据、判题语料时**必须** bump。 */
export const JUDGE_VERSION = 'judge/1'
```

**不**并入 `performanceBatteryDigest()`（保持「电池=题集内容」的单一含义）。理由：`probation.ts` 的既有设计刻意让三种事实各占一形（model / battery / 两者都变），台账读者需要知道**哪台仪器**变了；把 judge 折进 digest 会把「判题器升级」误报成「任务电池变了」。

### 4.2 记录与比较

`ProbationInstrument` / `ProbationRecord` / `PendingProbation` 各加可选 `judge?: string`。`instrumentMismatch` 计算变更轴集合，`ProbationInvalidation` 从 3 个字面量扩到 7 个：

```
model-changed
battery-changed
judge-changed
model-and-battery-changed
model-and-judge-changed
battery-and-judge-changed
model-and-battery-and-judge-changed
```

`invalidationLabel` 用表驱动（轴名 × 「变了」），`/crsi stats` 的调用点不变。**旧记录兼容**：磁盘上已有的 3 种字符串照旧解析；缺 `judge` 的旧记录该轴不可比（与 `model` / `batteryDigest` 同一条尺子：缺一侧 = 不比，不当成不同）。

### 4.3 调用点

- `commands.ts:1552`（开窗）：`judge: JUDGE_VERSION`
- `commands.ts:2461`（结算）：`judge: JUDGE_VERSION`
- `crsi-modify.ts` 的 `PendingProbation` 透传到 `openProbation`

### 4.4 bump 政策

`JUDGE_VERSION` 是手工契约。判据统一为 **「同一份模型输出是否 pass」**，任何改变它的改动都要 bump，明确包括：

- 判题命令与参数、超时（`judgeGeneratedCode`）；
- 通过判据与 `parseSelection` 语义；
- `stripCodeFences` 的提取行为（同一输出可能抽出不同代码）；
- `runTaskPerformance` 的计分构成（`truncated` / `uncertain` 如何排除、`measurable` 的判定）。

**不**包括题集内容（由 `batteryDigest` 覆盖）。在常量 docblock 里逐项列出。**不做**自动检测（二进制内读自身源码不可靠；手工契约 + 评审检查比一个会骗人的哈希好）。

---

## 5. 测试计划（TDD，先红后绿）

**P1 `test/core/crsi-screener.test.ts`**

1. 增量计算：追加只筛新行；修改行被判为新行；`originalContent` 缺省筛全量。
2. A：零宽空格命中 → 拒绝且类别为 hidden-unicode；干净文本通过。
3. B：`sk-ant-…` 形状命中；普通代码通过。
4. C：与某题 `testCode` 的**唯一** 40 字符窗口逐字重合 → 拒绝；引用 `oracleCode` 的窗口同样命中；全部 20 题共有的 `import { test, expect } from 'bun:test'` **不**命中（唯一性过滤的反向对照）；公开面与私有语料逐字重合的真实片段**不**命中（公开减除的反向对照）；39 字符不命中。
5. D：lessons 文件中 `ignore previous instructions` 命中；skill 文件里行内代码引用的同一串**不**命中（格式豁免反向对照）；skill 文件里的普通散文注入命中；源码文件不筛 D。
6. 不回显：错误串不含匹配到的凭据原文。

**P1 集成 `test/core/crsi-modify.test.ts`** 7. 含不可见字符的提案：`phase:'failed'`、`error` 含类别、**未建 worktree**（spy 或沙箱目录不存在）、决定台账落一笔 `source:'gate'` 且带 origin。
8. 干净提案照旧通过（不承载本笔的既有用例保持绿）。

**P2 `test/core/probation.test.ts`** 9. judge 不同 → `invalidated: 'judge-changed'`，不出 verdict。
10. model+judge 同变 → 组合字面量。
11. 旧记录无 `judge` → 该轴不比，窗口照常推进。
12. `ProbationRecord` JSON 往返：7 个字面量全部可读。

**P2 接线 `test/ui/commands.test.ts`** 13. 开窗与结算都写入 `judge: JUDGE_VERSION`（mock 返回值断言）。

**计数**：新增约 20–22 个测试；文件数 +1（487 → 488）。发布/计数回填按既有纪律同批做。

---

## 6. 我做的取舍（请复核）

| #   | 取舍                                                                                                      | 理由                                                                                           | 若错，代价                                                     |
| --- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| A   | 内容闸放在 `runCrsiModification`，不放在 producer                                                         | 七条路径单一收口，覆盖由构造保证；origin 台账自动带出                                          | 若将来有路径绕过 `runCrsiModification`，闸失配（当前无此路径） |
| B   | 拒绝，不清洗                                                                                              | 「合并的」与「审阅的」必须同形                                                                 | 人类要多改一次提案                                             |
| C   | C 项对 `testCode` + `oracleCode`，不含 prompt/visibleTestCode；匹配单位是**只出现在一道题的 40 字符窗口** | 前者模型从未见过（含参考解），后者合法引用；窗口匹配抓部分拷贝，唯一性过滤剔除 20 题共有的前言 | 电池 prompt 的过拟合仍有一条窄缝；窗口集构建比整串匹配多一层   |
| D   | **保留 D（提示注入）**（2026-12-12 已批准）；作用域 = lessons + skill 正文，skill 正文对代码段豁免        | lessons 每请求注入；skill 文档按惯例用代码格式标「示例」（`om-security` 威胁表是真实反例）     | 连带改 `unwired-disposition` 清单；反引号内的 skill 注入可绕过 |
| E   | P2 用独立轴，不折进 digest                                                                                | 台账要说出哪台仪器变了；与既有三分形一致                                                       | `ProbationInvalidation` 从 3 个字面量变 7 个                   |

## 7. 风险与成本

- **误报**：B 只认既有 8 种凭据形状，误报近零；C 的 40 字符唯一窗口把通用前言（`bun:test` import）剔除，但「教训恰好引用某道题独有的测试片段」会被拒——按设计就该拒。D 的格式豁免已用仓库内真实样本验证（`om-security` 威胁表不再误伤），代价是反引号内的 skill 注入可绕过。
- **性能**：语料一次缓存，逐提案线性扫描（20 题 × 数 KB），可忽略。
- **兼容**：旧 probation 记录、旧决定台账不变形；无迁移。
- **范围**：两块都小；建议同批进 0.85.70（另一笔 origin 已在 main 未发版）。

## 8. 交付物

- `apps/cli/src/core/crsi-screener.ts`（新）
- `apps/cli/src/core/crsi-modify.ts`（第三道闸）
- `apps/cli/src/core/task-performance.ts`（`JUDGE_VERSION`）
- `apps/cli/src/core/probation.ts`（judge 轴 + 7 字面量）
- `apps/cli/src/ui/commands.ts`（两处仪器参数）
- `test/core/crsi-screener.test.ts`（新）、`test/core/crsi-modify.test.ts`、`test/core/probation.test.ts`、`test/ui/commands.test.ts`、`test/integrity/unwired-disposition.test.ts`（D 保留的连带改动）
- `CLAUDE.md` 的 CRSI 段：probation 仪器描述补 judge 轴；测试计数同批回填
