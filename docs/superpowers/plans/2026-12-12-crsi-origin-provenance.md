# CRSI 来源台账（origin）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给 CRSI 的两条台账记录（决定 / 测量）加可选 `origin`，并在 `/crsi stats` 输出按来源的批准率、闸门拒绝率与改进率（只读、不裁决）。

**Architecture:** 来源字段随既有记录写入（零新文件、零 join）；七个产出路径各标一次，闸门拒绝经 `runCrsiModification` 的 opts 传入；读取侧一个纯函数 `summarizeByOrigin` 做去重与分组，渲染层沿用弱链接纪律（n<5 照给读数、标注样本不足、永不排名）。

**Tech Stack:** TypeScript strict、Bun/Vitest、既有 `wilsonInterval` / `improvementRate`。

**Spec:** `docs/superpowers/specs/2026-12-12-crsi-origin-provenance-design.md`

## Global Constraints

- 台账路径、0600 权限、原子写、坏行跳过一律不动；`origin` 不参与 id 计算。
- 两字段可选；缺席 = 旧记录，**不得**从 id / 描述反推。
- 分母为 0 ⇒ `rate/lo/hi` 为 `null`，渲染 `—`，**不印 0%**。
- 计数单位：决定台账按 `id` 去重、同 id 取最新一条（`latestDecision` 同规则）；实测重跑生成的新 `randomUUID()` 各算一次尝试。
- 闸门拒绝不进人类批准率分母；`merge-failed` 仍算批准。
- n<5 按列各自判：批准率看 `human.total`，改进率看 `measured.total`；永不排名、不进任何裁决。
- 跑 `apps/cli` 测试必须先 `cd apps/cli`（MCP 子进程继承 cwd）。
- 提交信息用 Conventional Commits；每任务结束跑全量套件并同批回填计数。

## Review Focus

1. 重试的闸门拒绝（同一 `gate:<sha1>` 多行）必须只计一次 —— 任务 1 的去重测试。
2. 实测重跑（新 uuid）不得被内容合并 —— 任务 1 的「两次尝试」测试。
3. 某来源人类裁定为 0 时必须印 `—`，任何路径不得出现 `0.0%` —— 任务 1 与任务 4。
4. 测量失败的已测量路径，其**提议级**决定仍须带 origin（两段式都接）—— 任务 3。
5. 无 origin 的旧记录只进覆盖行，不冒充任何来源 —— 任务 1 与任务 4。

---

### Task 1: origin 类型、记录字段与 `summarizeByOrigin`

**Files:**

- Modify: `apps/cli/src/core/improvement-track.ts`（类型区 ~L14-116；纯函数区 ~L740-790）
- Test: `apps/cli/test/core/origin-summary.test.ts`（新建）

**Interfaces:**

- Produces（任务 3/4 消费）:
  - `export type CrsiProposalOrigin = 'lessons' | 'rule' | 'prose' | 'crossover' | 'pending' | 'manual' | 'integrate'`
  - `CrsiDecision.origin?: CrsiProposalOrigin`；`ImprovementReport.origin?: CrsiProposalOrigin`
  - `export function rateWithCI(hits: number, total: number): { rate: number | null; lo: number | null; hi: number | null }`（total 为 0 时三项皆 `null`）
  - `export interface OriginSummary { origin: CrsiProposalOrigin; human: { approved: number; rejected: number; total: number }; gateRejected: number; measured: { total: number; improved: number } }`
  - `export function summarizeByOrigin(decisions: CrsiDecision[], records: ImprovementRecord[]): { origins: OriginSummary[]; missing: { decisions: number; records: number } }`

- [ ] **Step 1: Write the failing tests**

`apps/cli/test/core/origin-summary.test.ts`：

```ts
import { describe, it, expect } from 'vitest'
import { summarizeByOrigin, rateWithCI } from '../../src/core/improvement-track'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

const dec = (over: Partial<CrsiDecision>): CrsiDecision => ({
  id: 'd1',
  source: 'human',
  decision: 'approved',
  timestamp: '2026-12-12T00:00:00.000Z',
  ...over,
})
const rec = (over: Partial<ImprovementRecord>): ImprovementRecord => ({
  id: 'r1',
  timestamp: '2026-12-12T00:00:00.000Z',
  skillName: 'research',
  changeSet: [],
  causal: true,
  baselineScores: [],
  postScores: [],
  deltaMean: 0,
  noise: 0,
  minEffect: 0,
  verdict: 'inconclusive',
  ...over,
})

describe('rateWithCI', () => {
  it('total 为 0 ⇒ null（不是 0）', () => {
    expect(rateWithCI(0, 0)).toEqual({ rate: null, lo: null, hi: null })
  })
  it('有样本 ⇒ 率与 Wilson 区间', () => {
    const r = rateWithCI(2, 4)
    expect(r.rate).toBeCloseTo(0.5, 6)
    expect(r.lo).toBeGreaterThan(0)
    expect(r.hi).toBeLessThan(1)
  })
})

describe('summarizeByOrigin', () => {
  it('按来源分组：人类批准/拒绝、闸门拒绝、测量改进各归各位', () => {
    const out = summarizeByOrigin(
      [
        dec({ id: 'a', origin: 'prose', decision: 'approved', outcome: 'merged' }),
        dec({ id: 'b', origin: 'prose', decision: 'rejected' }),
        dec({ id: 'c', origin: 'prose', source: 'gate', decision: 'rejected' }),
        dec({ id: 'd', origin: 'lessons', decision: 'approved', outcome: 'merge-failed' }),
      ],
      [
        rec({ id: 'm1', origin: 'prose', verdict: 'improved' }),
        rec({ id: 'm2', origin: 'prose', verdict: 'regressed' }),
      ],
    )
    const prose = out.origins.find((o) => o.origin === 'prose')!
    expect(prose.human).toEqual({ approved: 1, rejected: 1, total: 2 })
    expect(prose.gateRejected).toBe(1) // 闸门拒绝不进 human.total
    expect(prose.measured).toEqual({ total: 2, improved: 1 })
    const lessons = out.origins.find((o) => o.origin === 'lessons')!
    expect(lessons.human.approved).toBe(1) // merge-failed 仍算批准
    expect(lessons.gateRejected).toBe(0)
    expect(lessons.measured.total).toBe(0)
  })

  it('同一 id 多行取最新一条（重试的 gate:/proposal: 不重复计数）', () => {
    const out = summarizeByOrigin(
      [
        dec({ id: 'g', origin: 'rule', source: 'gate', decision: 'rejected' }),
        dec({ id: 'g', origin: 'rule', source: 'gate', decision: 'rejected' }),
      ],
      [],
    )
    expect(out.origins.find((o) => o.origin === 'rule')!.gateRejected).toBe(1)
  })

  it('实测重跑的新 id 各算一次尝试（不复用内容合并）', () => {
    const out = summarizeByOrigin(
      [
        dec({ id: 'u1', origin: 'prose', decision: 'approved' }),
        dec({ id: 'u2', origin: 'prose', decision: 'approved' }),
      ],
      [],
    )
    expect(out.origins.find((o) => o.origin === 'prose')!.human.total).toBe(2)
  })

  it('缺席 origin 只计入 missing，不产生来源行', () => {
    const out = summarizeByOrigin([dec({ id: 'old1' }), dec({ id: 'old2' })], [rec({ id: 'oldr' })])
    expect(out.origins).toEqual([])
    expect(out.missing).toEqual({ decisions: 2, records: 1 })
  })

  it('空台账 ⇒ 空 origins、missing 0/0', () => {
    expect(summarizeByOrigin([], [])).toEqual({
      origins: [],
      missing: { decisions: 0, records: 0 },
    })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run test/core/origin-summary.test.ts`
Expected: FAIL — `summarizeByOrigin` / `rateWithCI` 未定义（import 报错）。

- [ ] **Step 3: Implement in `improvement-track.ts`**

1. `export type CrsiProposalOrigin = ...` 七值，放在 `ImprovementReport` 定义之前。
2. `ImprovementReport` 加 `origin?: CrsiProposalOrigin`（docs 注释写明「提案产出者；缺席 = 旧记录或人类直写路径」——注意 `manual`/`integrate` 也算有来源）。
3. `CrsiDecision` 加 `origin?: CrsiProposalOrigin`。
4. `rateWithCI(hits, total)`：`total === 0` 返回三项 `null`；否则 `wilsonInterval` 包一层。
5. `summarizeByOrigin`：
   - 先 `dedupeLatestById<T extends { id: string }>(rows)`（Map，后写覆盖，保持后出现顺序）。
   - 人类：`source === 'human'`，`decision === 'approved'` 计 approved（不看 outcome），否则计 rejected。
   - 闸门：`source === 'gate' && decision === 'rejected'` 计 `gateRejected`。
   - 测量：按 `record.origin` 分组，`verdict === 'improved'` 计 improved。
   - `origins` 按 `CrsiProposalOrigin` 的声明顺序输出、只含至少一个计数非零的来源；`missing` = 去重后决定/记录里 `origin === undefined` 的条数。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run test/core/origin-summary.test.ts`
Expected: PASS（6 tests）。再跑 `pnpm exec vitest run test/core/improvement-track.test.ts` 确认既有断言未破。

- [ ] **Step 5: Commit**

```bash
git add apps/cli/src/core/improvement-track.ts apps/cli/test/core/origin-summary.test.ts
git commit -m "feat(crsi): add origin to ledgers and summarize rates by origin"
```

---

### Task 2: 闸门拒绝与人类裁定带 origin（crsi-modify）

**Files:**

- Modify: `apps/cli/src/core/crsi-modify.ts`（`PendingDecisionTarget` ~L98-107；`recordGateDecision` ~L122；`runCrsiModification` ~L149；`approvePending` ~L337；`rejectPending` ~L383）
- Test: `apps/cli/test/core/crsi-modify.test.ts`（扩展）

**Interfaces:**

- Consumes: `CrsiProposalOrigin`（任务 1）。
- Produces:
  - `runCrsiModification(proposal, sandbox?, opts?: { rewardFn?: RewardFn; origin?: CrsiProposalOrigin })` —— 所有 `recordGateDecision` 落账带 `origin`（缺席则不带键）。
  - `PendingDecisionTarget.origin?: CrsiProposalOrigin`；`approvePending` / `rejectPending` 写入的 `CrsiDecision` 透传 `origin`。

- [ ] **Step 1: Write the failing tests**

在 `crsi-modify.test.ts` 加一个 describe（沿用该文件临时 home 与真实台账读回）：

```ts
describe('决定台账的来源（origin）', () => {
  it('闸门拒绝记录 runCrsiModification 传入的 origin', async () => {
    const r = await runCrsiModification(
      { description: 'x', filePath: 'apps/cli/src/x.ts', newContent: 'x', blastRadius: [] },
      undefined,
      { origin: 'prose' },
    )
    expect(r.applied).toBe(false) // blastRadius 为空 ⇒ 闸门拒绝
    expect(readDecisions().at(-1)).toMatchObject({ source: 'gate', origin: 'prose' })
  })

  it('人类批准/拒绝透传 PendingDecisionTarget.origin；缺席则不写该键', () => {
    setPendingDecisionTarget({ id: 'p1', origin: 'crossover' })
    approvePending()
    setPendingDecisionTarget({ id: 'p2', origin: 'rule' })
    rejectPending('理由')
    setPendingDecisionTarget({ id: 'p3' })
    approvePending()
    const byId = new Map(readDecisions().map((d) => [d.id, d]))
    expect(byId.get('p1')!.origin).toBe('crossover')
    expect(byId.get('p2')!.origin).toBe('rule')
    expect('origin' in byId.get('p3')!).toBe(false)
  })
})
```

注意：第二条须先构造可批准/拒绝的 pending（该文件既有 helper 创建临时仓库与 sandbox；复用其建仓方式，给 `setPendingDecisionTarget` 一个不会因 `!pendingSandbox` 提前 return 的前置）。若既有 helper 只覆盖 `runCrsiModification`，则先跑一条真实 `runCrsiModification` 让 pending 存在，再 `setPendingDecisionTarget` + `approvePending`。

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm exec vitest run test/core/crsi-modify.test.ts -t origin`
Expected: FAIL —— `origin` 不存在（默认拒绝带原字段，但断言 mismatch）。

- [ ] **Step 3: Implement**

- `PendingDecisionTarget` 加 `origin?: CrsiProposalOrigin`。
- `recordGateDecision(proposal, reason, origin?)`：`...(origin ? { origin } : {})`。
- `runCrsiModification(proposal, sandbox?, opts?)`：`const origin = opts?.origin`，七处 `recordGateDecision(proposal, …, origin)` 全部传入。
- `approvePending` / `rejectPending` 的 `appendDecision` 加 `...(target.origin ? { origin: target.origin } : {})`。

- [ ] **Step 4: Run green**

Run: `pnpm exec vitest run test/core/crsi-modify.test.ts`
Expected: PASS（含既有用例）。

- [ ] **Step 5: Commit**

```bash
git add apps/cli/src/core/crsi-modify.ts apps/cli/test/core/crsi-modify.test.ts
git commit -m "feat(crsi): carry proposal origin through gate and human decisions"
```

---

### Task 3: 七个产出路径各标 origin（commands.ts）

**Files:**

- Modify: `apps/cli/src/ui/commands.ts`（`measureModification` ~L1437-1530；调用点 ~L1613 / L1684；`--pending` ~L1762/1772；`--prose` ~L1855/1867/1903；`--rule` ~L1995/1999；`--crossover` ~L2035/2039；默认教训 ~L2081/2085）
- Test: `apps/cli/test/ui/commands.test.ts`（扩展 harness + 新 describe）

**Interfaces:**

- Consumes: `CrsiProposalOrigin`、`setPendingDecisionTarget({ origin })`（任务 1/2）。
- Produces: 每个路径的 `runCrsiModification` 都带 `{ origin }`；每个 `setPendingDecisionTarget` 都带 `origin`（两条两段式路径**前后两段都带**）；`buildImprovementReport` 的 extras 带 `origin`（两条有测量的路径）。

- [ ] **Step 1: Write the failing tests**

在 `commands.test.ts` 的 `h` 里加 `setPendingDecisionTarget: vi.fn()`，并在 `crsi-modify` 的 mock 里覆盖该导出：

```ts
vi.mock('../../src/core/crsi-modify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/crsi-modify')>()),
  runCrsiModification: h.runCrsiModification,
  setPendingDecisionTarget: h.setPendingDecisionTarget,
}))
```

新 describe 至少四个用例（复用该文件既有的 propose 测试夹具：`h.runCrsiModification.mockResolvedValue({ applied: true, phase: 'applied', diff: 'D', fileDiff: 'D' })`）：

1. 默认教训路径 ⇒ `h.runCrsiModification` 收到 `{ origin: 'lessons' }`，target 收到 `{ origin: 'lessons' }`。
2. `--crossover` ⇒ `{ origin: 'crossover' }`（run + target）。
3. `--prose` ⇒ run 带 `'prose'`；`setPendingDecisionTarget` **两次调用都带** `'prose'`（提议级 + 测量后覆盖）；`h.appendImprovement` 收到的记录带 `origin: 'prose'`。
4. 手工路径（`/crsi modify <desc> <file> <提案文件>`）在测量返回 null 时 ⇒ target 仍带 `'manual'`（两段式只走前段的防线）。

断言的形状：

```ts
expect(h.runCrsiModification).toHaveBeenCalledWith(expect.anything(), undefined, {
  origin: 'lessons',
})
expect(h.setPendingDecisionTarget).toHaveBeenCalledWith(
  expect.objectContaining({ origin: 'prose' }),
)
expect(h.setPendingDecisionTarget.mock.calls.filter(([t]) => t.origin === 'prose')).toHaveLength(2)
```

（手工/整合路径的 run 第二参是否显式 `undefined` 取决于实现——若实现写成 `runCrsiModification(proposal, undefined, { origin })`，断言照写；若使用默认参数直接 `{ origin }` 第三参则调整 `toHaveBeenCalledWith` 形状。**统一实现为显式 `undefined, { origin }`**，以便断言稳定。）

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm exec vitest run test/ui/commands.test.ts -t "来源"`
Expected: FAIL —— 调用不带 origin。

- [ ] **Step 3: Implement**

- `measureModification` 参数加 `origin: CrsiProposalOrigin`；两处 `setPendingDecisionTarget` 与 `buildImprovementReport` extras 各带 `origin`。
- 手工路径调用 `measureModification(..., origin: 'manual')` 与 `runCrsiModification(proposal, undefined, { origin: 'manual' })`；`--integrate` 同形 `'integrate'`。
- `--pending`：run + target `'pending'`。
- `--prose`：run `'prose'`；两处 target `'prose'`；`buildImprovementReport` extras `origin: 'prose'`。
- `--rule` / `--crossover` / 默认教训：各自 run + target 对应值。

- [ ] **Step 4: Run green + 全量**

Run: `pnpm exec vitest run test/ui/commands.test.ts` → PASS
Run: `cd apps/cli && pnpm test` → 0 failed（记录新总数，供任务 5 回填）

- [ ] **Step 5: Commit**

```bash
git add apps/cli/src/ui/commands.ts apps/cli/test/ui/commands.test.ts
git commit -m "feat(crsi): tag every proposal path with its origin"
```

---

### Task 4: `/crsi stats` 按来源段

**Files:**

- Modify: `apps/cli/src/ui/commands.ts`（`crsiStatsCmd`，ε 段之后 ~L1290-1345）
- Test: `apps/cli/test/ui/commands.test.ts`（新 describe，扩 harness 的 `readDecisions` mock）

**Interfaces:**

- Consumes: `summarizeByOrigin`、`rateWithCI`（任务 1）；读取侧 `readDecisions()`（既有导出，harness 需 mock 防读真 home）。

- [ ] **Step 1: Write the failing tests**

harness 增加 `readDecisions: vi.fn((): unknown[] => [])` 并在 `improvement-track` mock 里覆盖 `readDecisions`。

用例：

1. 含 `prose`（human 2 批准 / 1 拒绝、gate 1、measured 2 改善 1）与 `lessons`（human 1 批准、无测量）⇒ 输出含 `### 按来源（产出者）`、`prose` 行、`2/3`、`1/2`，且 `lessons` 行的改进率单元格是 `—`（不出现 `0.0%`）。
2. 某来源 `human.total === 0` 而有测量 ⇒ 批准率单元格 `—`。
3. 全部分组任一侧 <5 ⇒ 输出含「样本不足，不比较来源」且指明列名（如 `批准率列`）；某列 n≥5 则该列名不出现。
4. 存在无 origin 的决定/记录 ⇒ 输出含 `无来源记录：决定 1 条、测量 1 条`。

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm exec vitest run test/ui/commands.test.ts -t "按来源"`
Expected: FAIL —— 段不存在。

- [ ] **Step 3: Implement rendering**

在 ε 段之后：

```ts
const decisions = readDecisions()
const rollup = summarizeByOrigin(decisions, records)
lines.push('', '### 按来源（产出者）')
```

- 只输出有数据的来源（`human.total || gateRejected || measured.total` 任一非零）。
- 表格列：`来源 | 人类裁定 | 批准率 | 闸门拒绝 | 测量 | 改进率`。
  - 批准率：`approval = rateWithCI(human.approved, human.total)`；`—` 或 `a/t = p% [lo,hi]`（百分比保留一位小数）。
  - 闸门拒绝：分母 `human.total + gateRejected`，0 ⇒ `—`；否则 `g/d = p%`。
  - 改进率：`rateWithCI(measured.improved, measured.total)`。
- 聚合行：五个 AI 来源（不含 manual/integrate）合并计数后各用 `rateWithCI` 重算，前缀 `AI 产出（lessons/rule/prose/crossover/pending）：`；两个率分别可能为 `—`。
- `missing` 行：`无来源记录：决定 X 条、测量 Y 条（旧记录，不冒充任一类）`。
- 降级行：批准率列存在 `0 < human.total < 5` 的来源 ⇒ 列入「批准率列」；测量侧同理 ⇒ 「改进率列」；两者都无 ⇒ 不打该行。格式：`样本不足，不比较来源：批准率列（prose n=3）· 改进率列（…）`。
- 顺序、列宽按现有表格风格。

- [ ] **Step 4: Run green + 全量**

Run: `pnpm exec vitest run test/ui/commands.test.ts` → PASS
Run: `cd apps/cli && pnpm test` → 0 failed

- [ ] **Step 5: Commit**

```bash
git add apps/cli/src/ui/commands.ts apps/cli/test/ui/commands.test.ts
git commit -m "feat(crsi): show per-origin approval and improvement rates in /crsi stats"
```

---

### Task 5: 最终验证与计数

**Files:**

- Modify: `CLAUDE.md`、三处 `package-info`（经 `sync-counts`）——如有计数变化。
- 可选：`CLAUDE.md` CRSI 段加一句「decisions/improvements 记录 `origin`，`/crsi stats` 按来源读数（只读）」——若与既有段落自然衔接。

- [ ] **Step 1: Full verification**

```bash
cd apps/cli
pnpm test
pnpm typecheck
cd ../..
pnpm lint
pnpm exec prettier --check CLAUDE.md docs/superpowers/specs/2026-12-12-crsi-origin-provenance-design.md docs/superpowers/plans/2026-12-12-crsi-origin-provenance.md
pnpm exec vitest run --root apps/cli test/integrity/tool-reference-integrity.test.ts test/integrity/doc-version-refs.test.ts test/integrity/published-counts.test.ts
```

Expected: 0 failed；typecheck/lint/prettier/integrity exit 0。

- [ ] **Step 2: Sync counts**

```bash
cd apps/cli
pnpm exec vitest run --reporter=json --outputFile=coverage/vitest-report.json
bun run ./scripts/sync-counts.ts --test-report coverage/vitest-report.json
bun run ./scripts/sync-counts.ts --check-table --test-report coverage/vitest-report.json
```

修 `CLAUDE.md` 至 clean。

- [ ] **Step 3: Commit docs/counts if moved**

```bash
git commit -m "docs: refresh CRSI test counts"
```

---

## Self-Review

- **Spec coverage:** §五 类型/字段 → Task 1；去重与计数单位 → Task 1；§六 七个路径 + 两段式 → Tasks 2/3；§七 读数纪律（null、按列 n、missing）→ Tasks 1/4；§八 测试计划逐条落在 Tasks 1-4；§九 代价（分母边界文案）→ Task 4 渲染。
- **Step scan:** 每步一个动作、有命令与期望；测试步带断言；实现步给签名与钉死值；无「顺手处理边界」。
- **Type consistency:** `CrsiProposalOrigin`、`summarizeByOrigin`、`rateWithCI`、`PendingDecisionTarget.origin`、`runCrsiModification(..., { origin })` 在任务间同名同形。
- **Review Focus:** 五条各有指定任务与用例（1→Task1 去重用例；2→Task1 两次尝试；3→Task1/4 的 `—`；4→Task3 的 null-measurement 用例；5→Task1/4 的 missing）。
- **Proportion:** 计划以签名与断言为主，正文只有 `summarizeByOrigin` 的分组规则与渲染规则两处非显然算法。
