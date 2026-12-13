# 设计：CRSI 失败路由（Failure Routing）

> **日期**：2026-12-13
> **主题**：把「失败构成只展示」升级为「失败归因三态路由」——决定一条失败该交给 harness 修、还是报告为模型能力问题、还是先修仪器
> **状态**：**已实现（阶段一 + 阶段二 prose 出口）** —— 阶段一 `b8e9c619..cfc294b2`；阶段二 prose 出口见 §十（2026-12-13）；lessons 路径无测量不接；套件 6,752
> **外部参照**（一手核实）：
>
> - _CoEvo-RSI: A Recursive Self-Improvement Framework for Long-Horizon Model–Harness Co-Evolution_（arXiv:**2612.06756**，Oxford/TUM/Stanford/MBZUAI/CMU）——双信号（Behavioral-Change + Self-Judgment + 匹配干预校准）、cross-checkpoint 组件失配、38/233 提案被安全闸拒
> - 前置设计：[`2026-12-11-crsi-attempt-memory-and-failure-composition-design.md`](./2026-12-11-crsi-attempt-memory-and-failure-composition-design.md)（失败构成已落地，但只做解释、不进决策面）
> - 同族纪律：[[rsi-four-rulers]]（结构 L3 / 效果 Level 0 证据 / Level 1 未建立）、[[rsi-proof-of-improvement]]（HDA / Winner's Curse：验证本身会骗人）

---

## 一、问题

### 1. 失败构成只展示、不决定交给谁（已核对源码）

| 事实                                                                                                              | 位置                                                                                 |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `FailureComposition` 只有 `passed/wrong/truncated/uncertain/seen` 五桶                                            | `apps/cli/src/core/task-performance.ts:209`                                          |
| 两臂构成在批准回执里**只读展示**                                                                                  | `improvement-track.ts:1110` `formatCompositionLine`、`:1124` `formatCompositionHint` |
| `CrsiSignal.component` 是「记忆组件」归因（experiential/working/invocation/checker），**不是 model/harness 分流** | `crsi-producer.ts:39`                                                                |
| producer 每条信号都产出；缺「可以什么都不改」的出口                                                               | `crsi-producer.ts:548` `produceCrsiProposal`（无 routing 入参）                      |

结果：一条 `wrong` 题到底是「harness 改得了」（该写教训/规则/skill）还是「harness 改不了」（模型能力问题），今天**没有任何机械判断**，只有批准回执上一行统计。

### 2. CoEvo-RSI 的实证：不路由，长周期会失配触顶

- 只改 harness、冻结模型 → 后期 harness 配旧模型**性能反降**（组件失配，cross-checkpoint 实验）。
- 它的药是**轨迹分配**：每个任务按双信号决定「更新 model 还是 harness」——
  - **Behavioral-Change**：对方更新后同一任务的成功率/token 变化；
  - **Self-Judgment**：让模型读失败轨迹多数投票出**任务级归因**（只用于分配，不进策略训练）；
  - **匹配干预校准**：抽样失败题分别做小规模干预，检验归因（~58%→74%，仍带噪声）。
- 消融：去掉 Self-Judgment → 29.0（完整 44.6）；固定归因权重 → 40.4。

### 3. 我们的位置：不可训模型，只能做「路由到改进载体」

CoEvo-RSI 能训权重（GRPO），我们**不能**——模型是外部 provider。所以论文的「model vs harness」
直译过来语义不对。本设计把它改成三态：

| 三态              | 含义                                                                        | 下游动作                                                                             |
| ----------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `harness-fixable` | 失败可能被 lessons / 规则 / skill 的局部改动修复                            | 允许 producer 往该方向提案                                                           |
| `model-bound`     | harness 改动后失败没变，且无过程/仪器/churn 因素 → **harness 杠杆预期有限** | **不产提案**，报告「这条 harness 改不了」（"no culprit is the correct answer" 出口） |
| `instrument`      | 截断（输出上限）/ 未测（仪器故障）主导                                      | 先修仪器，不进改进路由（已是现有不变量）                                             |

**必须说清的边界**：`model-bound` 不是「模型差」的定论，是「证据显示 harness 侧改动没动它」。
它**绝不删除任何教训/规则**（未测 ≠ 无用），只影响「这次要不要为它产提案」。

---

## 二、目标 / 非目标 / 反目标

**目标**

- **阶段一（本设计核心）**：把两臂失败构成升级为**确定性三态路由**（纯函数 + 展示，report-only）。
- **阶段二（需单独批准）**：把 `model-bound` 接成 producer 的「不产提案」机械出口——须先解 §六 的关联键与阻断语义问题。
- 保持既有四条不变量（未测 ≠ 0、截断 ≠ 答错、旧输出逐字不变、diff 只含本次尝试）。

**非目标**

- 不训模型权重（GRPO/PPO 不借）。
- 不做 held-out 校正（那是 Winner's Curse 披露的范畴，另条纪律）。
- 不把路由接进闸（`approvalBlockReason` 不读路由字段）。
- 不新增台账格式（复用 `pending-verdict.json` / `improvements.jsonl`）。

**反目标**（技术上成立但视为失败）

- 用 LLM judge 直接判定并进闸 → 自我服务偏差 + 成本 + 伪模型 id 400 类坑（见 [[crsi-attempt-memory-and-failure-composition]]）。
- `model-bound` 被读成「删掉这条教训」→ 未测 ≠ 无用。
- 路由读数跨对象搬运（拿 A 池的归因去判 B 池）。

---

## 三、约束

- **报告制**：路由只展示、只用于「这次要不要提案」的判断，**不进任何闸**；与 HDA-lite 算力归因、Winner's Curse 复用披露同纪律（只披露、不校正、不进裁决）。
- **缺席语义**：`baselineComposition` / `postComposition` 任一缺席 ⇒ **不路由**（`absent ≠ flat`），且旧 manifest 输出逐字不变（有测试钉住）。
- **类目已定**：`truncated`/`uncertain` 不进 `seen`（`task-performance.ts:250`），路由必须沿用同一把尺子，不得另造分母。
- **同池**：路由的两臂必须同任务电池、同 `JUDGE_VERSION`、同 `--k`；仪器轴变化即作废（复用 probation 的钉仪器逻辑）。

---

## 四、方案

### 4.1 数据类型（新增，纯函数域）

```ts
export type FailureRoute = 'harness-fixable' | 'model-bound' | 'instrument'

export interface FailureRouting {
  route: FailureRoute
  /** 行为变化读数（沿用两臂，不另算分母）。 */
  behavioral: { wrongDelta: number; truncatedDelta: number; seenDelta: number }
  /** 阶段一恒为 'rule'；阶段二才可能 'self-judgment'。 */
  source: 'rule' | 'self-judgment'
  /** 一行人类可读理由（已定位的类目，不回显题目内容）。 */
  reason: string
}
```

### 4.2 确定性路由规则（阶段一，本设计核心）

输入 `baseline`、`post` 两臂 `FailureComposition`，可选再带
`fixedSeparated` / `brokenSeparated` / `nullModelGateFailed`；按**固定优先级**判定（与
`classifyTaskResult` 同一把尺子）：

1. 任一臂缺席 → `null`（不路由）。
2. `post.uncertain > 0` 或 `baseline.uncertain > 0` → `instrument`（先修仪器，不归因失败）。
3. `post.truncated > 0` 且 `post.truncated >= baseline.truncated` → `instrument`
   （过程失败未减少；复用 `formatCompositionHint` 的判据，先修输出上限）。
4. `baseline.wrong > 0` 且 `post.wrong < baseline.wrong` 且 `post.seen >= baseline.seen` → `harness-fixable`
   （改动真的减少了答错，且不是靠缩小分母；`baseline.wrong = 0` 时不可能更小，必须排除，否则会滑进第 7 条的 0/0 陷阱）。
5. **churn 保护**：若提供 separated 计数且 `brokenSeparated > 0`（或 `fixedSeparated > 0`）
   → `null`（harness 明显把任务改好又改坏，聚合计数看不见；归因交给现有方向闸，不冒充 `model-bound`）。
6. **回归**（`post.wrong > baseline.wrong`）→ `null`（交给 verdict / 方向闸；回归不是「没动」，不能标 `model-bound`）。
7. `post.wrong === baseline.wrong` 且 `baseline.wrong > 0` 且 `post.seen > 0` → `model-bound`。
8. 其余（两臂 0 失败、`seen = 0`、空池）→ `null`（无路由结论，不冒充 flat）。
9. 若 `nullModelGateFailed` 为真 → `null`（该测量的改进不可归因，路由不得与之矛盾）。

**归一化说明（留给 builder 定阈值）**：`seen` 不同的两臂要用同池或比例读；
未定前不得宣称「显著」。

### 4.3 接口

- 新增纯函数 `routeFailure(baseline, post, opts?: { fixedSeparated?; brokenSeparated?; nullModelGateFailed? }): FailureRouting | null`
  （无 IO、无 LLM、可单测）。
- 新增 `formatFailureRouting(routing): string` 一行展示（report-only）。
- **阶段一不接 producer**：只做纯函数 + 展示。阶段二（单独批准）才把 `model-bound` 接成
  `produceCrsiProposal` / `produceProseProposal` 的出口；接线前须先解 §六 的关联键与阻断问题。

### 4.4 阶段二（可选，需单独批准）

- **Self-Judgment**：让模型读失败题陈述 + `detail` + 工具清单，判断「harness 修得了吗」。
  - 纪律：只用于路由，不进策略训练；先 report-only；成本上限固定；不得把字面量模型名当 id（记忆里的 400 坑）。
  - 消融对照：阶段一确定性规则先跑，LLM judge 只在「规则给 `model-bound`」的题上做二次确认，避免全量调用。
- **干预校准**：抽样 `model-bound` 失败题，做「小改 harness vs 不动」的 A/B，检验规则/自判准确率；
  校准读数只记录、不进裁决（同 `improvement-track` 的 `formatCostLine` 纪律）。

---

## 五、不借（成本/语义不可移植）

- GRPO 训权重、625,600 次 charged executions、2,440 GPU·h / 8×H100 ≈12.7 天——与 CRSI 的 token 级、
  单文件 diff 不在一个量级；照搬是 cargo cult（同 [[terminal-rsi-paper-2026-10]] 结论）。
- 跨域迁移增益、80 轮长跑——我们无对应训练管线。

---

## 六、留给 builder

- 第 4.2 条的归一化与阈值（用真实两臂数据定，不拍脑袋）。
- **阶段二前置：signal ↔ measurement 的关联键**——`problemKey` 在 prose 路径由
  `normalizeProblemKey(category: title)` 构造、在 lessons 路径由 `normalizeProblemKey(proposal.description)`
  构造（`ui/commands.ts:2276 / :2498`），两者不同；哪个键权威、哪条记录权威（最近一次？）必须先定。
- **阶段二前置：阻断语义**——`model-bound` 是否只挡该信号、允许 `freshInsights` 回退到下一候选；
  以及什么重新武装被挡信号（被挡不产生新测量，路由不会自己变）。
- 路由与 SIM 的接线点（`improvement-track.ts` 展示层 vs `crsi-producer.ts` 决策层）。
- 阶段二 prompt、成本上限、采样率。
- 测试：纯函数单测（含 0/0、回归、seen=0、churn、null-model 五条负控）+ 一条「旧 manifest 逐字不变」回归
  - 一条「缺席不路由」负控。

---

## 七、与既有机制的关系

- **复用**：`FailureComposition`、`mergeFailureCompositions`、probation 钉仪器、报告制披露纪律。
- **不替代**：方向性闸（`brokenSeparated > fixedSeparated`）、噪声地板、试用期、sealed/ood——路由只决定
  「这次要不要提案、往哪提案」，不改变「提案能不能过闸」。
- **定位不变**：结构 L3、效果 Level 0 证据、Weco Level 1 未建立。路由是**把已有的不可训现实说清楚**，
  不是把单臂变成双臂。

---

## 八、方案取舍记录

| 方案                                       | 结论               | 理由                                     |
| ------------------------------------------ | ------------------ | ---------------------------------------- |
| A. 纯设计提案（本文件）                    | **选**             | 机制级改动，设计先行；零代码即可评审排期 |
| B. 设计 + 确定性纯函数 spike               | 否（可作为下一步） | 设计批准后再做 spike 验证第 4.2 条       |
| C. 直接写成 `/crsi propose` 的 rule/lesson | 否                 | 路由是机制，塞进单条确定性规则会失真     |

---

## 九、builder-check 反馈处置（2026-12-13）

| 反馈                                                   | 处置                                                              |
| ------------------------------------------------------ | ----------------------------------------------------------------- |
| 规则 5 过度捕获 0/0、回归、seen=0                      | 已修：拆成 churn / 回归 / 严格相等三条；0 失败与 seen=0 落 `null` |
| 「goal 要给 producer 出口」与「§4.3 本设计不实现」矛盾 | 已修：阶段一 = 纯函数 + 展示；producer 出口 = 阶段二（单独批准）  |
| 关联键 / 阻断 / 重新武装                               | 列为阶段二前置（§六），不在阶段一假装解决                         |
| 聚合 `wrong` 相等掩盖任务 churn                        | 已修：`routeFailure` 接受可选 separated 计数，churn → `null`      |
| 与空模型闸（`inconclusive`）矛盾                       | 已修：`nullModelGateFailed` → `null`                              |

---

## 十、阶段二（已批准：prose 出口，A 语义）

> **状态**：已批准（2026-12-13）。范围经用户选择：只做 producer 出口、语义 A「测量后披露」。

**目标**：prose 提案测量回执上，`model-bound` 明确提示「建议人工 reject」（report-only）。

**非目标**：不改 verdict、不写台账、不跳过 propose 选择、不接 lessons 路径、不做 LLM 自判或干预校准。

**改动**：

- `failure-routing.ts` 新增 `formatRoutingAdvice(routing: FailureRouting | null): string | null` —— 仅 `model-bound` 返回建议行，其余 `null`。
- `ui/commands.ts` prose 测量块（`compositionHint` 之后）接线 `routeFailure` + `formatFailureRouting` + `formatRoutingAdvice`，输入取 `report.baselineComposition` / `postComposition` / `fixedSeparated?.length` / `brokenSeparated?.length` / `nullModelGate === 'failed'`。
- 测试：`formatRoutingAdvice` 三条单测（model-bound → 建议；其他 route → null；null → null）。

**为什么接 prose 而非 lessons**：prose 是唯一有两臂测量的路径（先生成 proposal、后测量）；lessons 路径无测量，拿不到 route。spec §4.3 原写的 `produceCrsiProposal` 出口按代码现实修正为 prose 路径。

**留给 builder**：`fixedSeparated?.length` 用可选链，缺席即不传（缺席 ≠ 0）。
