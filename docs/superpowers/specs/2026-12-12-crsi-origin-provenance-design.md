# CRSI 来源台账（origin）设计稿

> **状态**: 待批准
> **日期**: 2026-12-12
> **背景**: Anthropic 2026-04 工作论文《Recursive Self-Improvement and the Pace of AI Progress》的可落地③。论文的 `s_K`（理念存量对改进的贡献）与本设计只是**类比**：这里量的是「提案由谁产出、被谁以什么结果裁掉」，不是同一个参数，也不进任何闸门。

## 一、意图与为什么

CRSI 现在能回答「这次改动涨了多少」（改进率、ε 命中率、SIM、RSI Tax），但答不了：

- **AI 产出的提案，人类批准了多少？** 被确定性闸门拦下了多少？
- **不同产出者（模板教训 / 受管理规则 / prose / crossover / 收件箱）哪条路径的产出更常被批准、更常真的改进？**

`~/.mipham/crsi/decisions.jsonl` 的 `CrsiDecision` 已有 `source: 'human' | 'gate'`——但 `gate` 是**裁决者**（确定性闸门），不是产出者；`improvements.jsonl` 的 `ImprovementRecord` 完全没有来源。五个 propose 路径各产各的提案，台账里分不开。给两条记录各加一个可选 `origin`，就能在不新建文件、不反推哈希的前提下把这些读出来。

## 二、目标 / 非目标 / 反目标

**目标**

1. 两条记录类型各加可选 `origin: CrsiProposalOrigin`，七个产出路径各标一次（五个 AI 产出 + 两个人类直写；两段式路径的前后两段都带）。
2. `/crsi stats` 新增「按来源」只读段：每个来源的人类裁定数、批准率（Wilson 95%）、闸门拒绝率、测量记录数与改进率（Wilson 95%），外加 AI 产出总览与「无来源记录」覆盖数。
3. 沿用弱链接表纪律：每组 n<5 仍显示读数与 n，但整段标注「样本不足，不比较来源」；永不排名、永不进裁决。

**非目标**

- 不回溯旧记录（旧台账缺席 `origin`，如实计入「无来源」——不从 id/描述反推）。
- 不按来源改变任何闸门、试用期、奖励或批准逻辑；本项纯读数。
- 不做 AI 产出总量统计（proposal 在到达闸门/人类之前没有落点，产出量无法诚实计数）。
- 不把三个数字（批准率、闸门拒绝率、改进率）合成一个分数。

**反目标**（做了即失败）

- 闸门拒绝被算进人类批准率的分母——那是两个裁决者，混在一起会把「质检拦下」读成「人类不信任」。
- 缺席 `origin` 被当成一个来源类别或写成 0。
- 用描述前缀（`CRSI inbox:` 之类）猜来源。

## 三、约束

- TypeScript strict；两字段可选，JSON 序列化下缺席即缺键（与 `model` / `problemKey` 同一纪律）。
- 台账路径、权限（0600）、原子写、坏行跳过一律不动。
- `CrsiDecision.id` 三命名空间不变；`origin` 不参与 id 计算。
- 全部新逻辑是纯函数 + 读取侧渲染；`/crsi stats` 保持只读。
- 旧测试里钉死记录形状的断言需随之更新；计数回填与 integrity 守卫同批完成。

## 四、考虑过的方案

1. **来源字段落在两条既有记录上（选用）**：`origin?` 随记录写入，读取侧按来源分组。零新文件、零 join、原子性沿用既有 append。
2. **按 id / 描述前缀反推**：`proposal:<sha1>` 不可逆，描述是自由文本——只能猜。否决。
3. **独立 provenance 表按提案 id 关联**：多一个文件、读取侧要 join，两个文件可能撕裂；且本项只是给既有记录补一列，不值得。否决。

## 五、数据模型

**计数单位（builder check 后定）**：台账是 append-only 的尝试流，统计前先按 `id` 去重、同一 id 多行取时间最新一条（与既有 `latestDecision` / SIM 读侧 `Map(id→decision)` 同一规则）。这吸收两类重放：闸门拒绝（`gate:<sha1>`）与未测量提议（`proposal:<sha1>`）都是内容哈希，重试会重发同一 id。**实测重跑不受此影响**：每次测量生成新的 `randomUUID()` 记录 id，它是另一次尝试、各带自己的人类裁定，分别计数。`gate:<digest>` 与 `proposal:<digest>` 即使内容相同也被视为两条裁定事件（两个裁决者、两个 id 命名空间）——段内明写。

```ts
export type CrsiProposalOrigin =
  | 'lessons' // produceCrsiProposal：模板化教训（无 LLM）
  | 'rule' // produceManagedRule：受管理规则
  | 'prose' // produceProseProposal：LLM 改 skill 散文
  | 'crossover' // produceCrossoverProposal：LLM 合并两条教训
  | 'pending' // 收件箱派生的 pending-lessons
  | 'manual' // /crsi modify <description> <filePath> <提案文件>
  | 'integrate' // /crsi modify --integrate（人类多提案 3-way merge）
```

- `CrsiDecision` 增加 `origin?: CrsiProposalOrigin`。
- `ImprovementReport` 增加 `origin?: CrsiProposalOrigin`（`ImprovementRecord` 随之携带）。
- 语义：`origin` 回答「提案由谁产出」；`source` 回答「谁做了裁定」。`manual` / `integrate` 是**人类直写**，不是 AI 产出。

## 六、接线点（2026-12-12 的代码位置）

| 写入点             | 位置                                                | origin                                          |
| ------------------ | --------------------------------------------------- | ----------------------------------------------- |
| 闸门拒绝           | `crsi-modify.ts` `recordGateDecision`               | 由 `runCrsiModification(..., opts.origin)` 传入 |
| 人类批准 / 拒绝    | `crsi-modify.ts` `approvePending` / `rejectPending` | `PendingDecisionTarget.origin` → 记录           |
| 手工修改测量       | `commands.ts` `measureModification`                 | `manual`                                        |
| `--integrate` 测量 | `commands.ts` 同上                                  | `integrate`                                     |
| 收件箱路径         | `commands.ts` `crsiProposeCmd` `--pending`          | `pending`                                       |
| prose 路径         | `commands.ts` 提案 + 内联测量                       | `prose`                                         |
| `--rule` 路径      | `commands.ts`                                       | `rule`                                          |
| `--crossover` 路径 | `commands.ts`                                       | `crossover`                                     |
| 默认教训路径       | `commands.ts`                                       | `lessons`                                       |

- `runCrsiModification(proposal, sandbox?, opts?: { rewardFn?; origin? })`；
- `measureModification` 参数增加 `origin`；
- `PendingDecisionTarget` 增加 `origin?`。`setPendingDecisionTarget` 共 **8** 个调用点，两条已测量路径是**两段式**（`measureModification` 内先登记提议级 id、测到后覆盖为记录 id；prose 路径同一形状）——**两段都必须带 origin**：只带前段，测到后的覆盖会把它抹掉；只带后段，测量为 null/抛错时人类裁定就落进「无来源」。这是本仓库记过的「只接一条渲染路径 ⇒ 局部正确全局遗漏」的同型失败。

## 七、读数（`/crsi stats` 新段）

纯函数（`improvement-track.ts`）：

```ts
export interface OriginSummary {
  origin: CrsiProposalOrigin
  human: {
    approved: number
    rejected: number
    total: number
    rate: number | null
    lo: number | null
    hi: number | null
  }
  gateRejected: number
  measured: {
    total: number
    improved: number
    rate: number | null
    lo: number | null
    hi: number | null
  }
}
export function summarizeByOrigin(
  decisions: CrsiDecision[],
  records: ImprovementRecord[],
): { origins: OriginSummary[]; missing: { decisions: number; records: number } }
```

判定纪律（沿用弱链接表）：

- **人类批准率** = `approved / (approved + rejected)`，只含 `source === 'human'`；`merge-failed` 仍算批准（批准是人的事实，合并失败是另一条事实）。分母为 0 ⇒ `rate/lo/hi` 为 `null`、渲染为 `—`，**不印 0%**（null ≠ 0 是本仓库的常驻纪律；既有 `improvementRate` 的 0/0→0 行为由这里的包装层挡住）。
- **闸门拒绝率** = `gateRejected / (human.total + gateRejected)`，分母是「有裁定记录的提案」；分母为 0 同为 `null`。在途未裁定的提案不在台账里，段内明写这条边界。
- **改进率** 复用既有 `improvementRate`（Wilson）；只含测到样本的记录；分母为 0 同样由包装层改写为 `null`。
- **n<5 的判定按各自总体**：批准率列看 `human.total`，改进率列看 `measured.total`——两者不是同一个 n（`lessons/rule/crossover/pending` 没有测量记录，`measured` 永远到不了 5，若用测量 n 判整段，批准率一侧会永远被压成「样本不足」）。哪个列的子集 < 5，就在该列/该行标注「样本不足，不比较来源」；整段汇总句列出受影响的列。聚合的「AI 产出」行按它自己的总体判，`missing` 桶不参与比较也不触发降级。
- 读数照给（含 n 与区间）；**永不排名、不进任何裁决**。
- 无 `origin` 的决定/记录计入 `missing`，打印为「无来源记录：决定 X 条、测量 Y 条（旧记录，不冒充任一类）」。

渲染草图：

```text
### 按来源（产出者）
| 来源    | 人类裁定 | 批准率              | 闸门拒绝 | 测量 | 改进率              |
| lessons | 6        | 4/6 = 66.7% [30.0%, 90.3%] | 2/8 = 25.0% | 5 | 3/5 = 60.0% [...] |
| prose   | 3        | 2/3 = 66.7% [...]  | 0/3 = 0.0%  | 3 | 1/3 = 33.3% [...]  |
AI 产出（lessons/rule/prose/crossover/pending）：批准 6/9 = 66.7% [...] · 改进 4/8 = 50.0% [...]
无来源记录：决定 3 条、测量 2 条（旧记录，不冒充任一类）
样本不足，不比较来源：批准率列（lessons n=6 可读；prose n=3）· 改进率列（prose n=3）
```

（示例数字仅示意；各行两个 n 各自独立判定。）

## 八、测试计划

- `summarizeByOrigin` 纯函数：分组、缺席覆盖、闸门拒绝不进人类分母、`merge-failed` 算批准、n<5 按列标记、空台账、**同 id 多行取最新一条**（重试的 `gate:`/`proposal:` 不重复计数）、**实测重跑的新 uuid 各算一次尝试**、分母为 0 ⇒ `rate === null` 而非 0。
- 接线：七个路径各写一次 `origin`，两条两段式路径**前后两段都断言**（含测量为 null 时人类裁定仍带着 origin）；`crsi-modify` 测试断言闸门拒绝带 origin。
- `stats` 渲染：合成台账出表；每列各自的 n<5 触发；分母为 0 时印 `—` 不印 0%；无来源行在场。
- 守卫：既有记录形状断言更新；计数同批回填。

## 九、代价与边界

- 台账行变长（一行多 ~15 字节），旧读取器忽略未知键；旧记录缺席不补。
- 「AI 产出批准率」的分母是**有裁定记录的提案**，不是产出总量——被 prefilter/量具故障挡下且不留记录的提案不在里面；段内明写。
- 每个来源初期都远小于 5：本项首先是把此前完全看不见的维度**测出来**，不是证明哪条路径更好。
- 与论文的关系：`s_K` 只是「理念存量的改进贡献」，本设计量的是产出者-裁决者的对照，**不移植论文任何数字**。
