# CRSI Weak-Link Instrumentation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a deterministic `select` task kind to the CRSI battery and a per-category capture table, so judgment ("which fix is right?") is measured on the same off/on/oracle arms as code generation, with the weakest category shown as a caveated readout only.

**Architecture:** `PerformanceTask` becomes a discriminated union (`generate | select`). Select tasks carry a visible reproduction test (all candidates pass), a hidden invariant suite (exactly one candidate passes), and a `correct` label; answers are parsed as a single letter, never graded by an LLM. The existing `runTaskPerformance` dispatches per kind; `capture-rate.ts` gains a pure per-category grouping that reuses `computeCapture`; `/crsi bench --capture` renders the table.

**Tech Stack:** TypeScript (strict), Bun/Vitest, existing CRSI core modules.

**Spec:** `docs/superpowers/specs/2026-12-12-crsi-weak-link-instrumentation-design.md`

## Global Constraints

- Run tests from `apps/cli`: `pnpm exec vitest run <files>`; full suite: `pnpm test`.
- No LLM judge; select truth is mechanical (`judgeGeneratedCode`).
- No change to `verdict`, `minEffect`, reward gates, merge gates, or probation adjudication.
- Missing `kind` means `'generate'` — old battery entries stay valid.
- Select failure `detail` is exactly `未选中正确候选`; it never carries the chosen or correct label.
- Adding battery tasks changes `performanceBatteryDigest()` and voids in-flight probation windows — expected, visible via #1.
- **Test-count discipline (every task that adds tests):** run the full suite with a JSON report, sync, and update the live docs in the same commit:
  ```bash
  pnpm exec vitest run --reporter=json --outputFile=coverage/vitest-report.json
  bun run ./scripts/sync-counts.ts --test-report coverage/vitest-report.json
  bun run ./scripts/sync-counts.ts --check-table --test-report coverage/vitest-report.json
  ```
  Fix `CLAUDE.md` (three TEST_COUNT writings + the目录一览 rows) until `--check-table` passes.
- Conventional Commits; do not push unless the user asks.

## Review Focus

1. A reply that names two labels ("A or B") must parse to `null` (wrong), not the first letter.
2. The hidden suite must never appear in `renderTaskPrompt`, `detail`, or the failure digest.
3. An invalid capture round (bad oracle / non-zero control / unmeasurable run) must not print category rates.
4. `n` must count usable pairs (`tasksUsed`), never raw category size.
5. Adding select tasks must not silently change generate-path behavior (baseline/oracle/empty-solution).

---

## File Structure

| File                                                 | Responsibility                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------------- |
| `apps/cli/src/core/task-performance.ts`              | Task union, prompt rendering, selection parsing, judging, runner dispatch |
| `apps/cli/src/core/capture-rate.ts`                  | Pure capture arithmetic + per-category grouping/assessment                |
| `apps/cli/src/core/capture-measure.ts`               | Expose the measured task list; oracle dispatch                            |
| `apps/cli/src/core/task-performance-tasks.json`      | 3 seed select tasks; schema version 2                                     |
| `apps/cli/src/ui/commands.ts`                        | Bench category table rendering                                            |
| `apps/cli/test/core/task-performance-select.test.ts` | New: parse/render/judge/runner (select)                                   |
| `apps/cli/test/core/capture-category.test.ts`        | New: grouping + weak-link assessment                                      |
| `apps/cli/test/integrity/task-battery.test.ts`       | Kind-dispatch validation, counts, label balance                           |
| `apps/cli/test/core/task-performance.test.ts`        | Update helpers for the union (`renderTaskPrompt`, oracle answer)          |
| `apps/cli/test/core/capture-measure.test.ts`         | Update the same helper                                                    |
| `apps/cli/test/ui/crsi-bench-capture.test.ts`        | Table, suppression, underpowered caveat                                   |
| `CLAUDE.md`                                          | Battery description + test counts                                         |

---

### Task 1: Task union, prompt rendering, parsing, oracle helpers

**Files:**

- Modify: `apps/cli/src/core/task-performance.ts`
- Modify: `apps/cli/test/core/task-performance.test.ts` (helpers only)
- Modify: `apps/cli/test/core/capture-measure.test.ts` (helper only)
- Test: `apps/cli/test/core/task-performance-select.test.ts` (create)

**Interfaces:**

- Produces:
  - `type TaskKind = 'generate' | 'select'`
  - `interface GenerateTask { kind?: 'generate'; id: string; category: 'test-driven' | 'bug-fix'; prompt: string; testCode: string; oracleCode: string; skill?: string; split?: 'gate' | 'sealed' }`
  - `interface SelectTask { kind: 'select'; id: string; category: 'judgment'; prompt: string; visibleTestCode: string; testCode: string; options: Array<{ label: string; code: string }>; correct: string; skill?: string; split?: 'gate' | 'sealed' }`
  - `type PerformanceTask = GenerateTask | SelectTask`
  - `type PerformanceTaskCategory = 'test-driven' | 'bug-fix' | 'judgment'`
  - `renderTaskPrompt(task: PerformanceTask): string`
  - `parseSelection(text: string, labels: string[]): string | null`
  - `judgeTaskAnswer(task: PerformanceTask, text: string, opts?: { timeoutMs?: number }): JudgeResult`
  - `taskOraclePasses(task: PerformanceTask): boolean`

- [ ] **Step 1: Write the failing pure-function tests**

Create `apps/cli/test/core/task-performance-select.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import {
  parseSelection,
  renderTaskPrompt,
  judgeTaskAnswer,
  taskOraclePasses,
  type SelectTask,
} from '../../src/core/task-performance'

const SELECT: SelectTask = {
  kind: 'select',
  id: 'sel-1',
  category: 'judgment',
  prompt: 'INTRO',
  visibleTestCode: 'VISIBLE_MARKER',
  testCode:
    "import { test, expect } from 'bun:test'\ntest('hidden', () => { expect(HIDDEN_SECRET_MARKER).toBe(1) })",
  options: [
    { label: 'A', code: 'OPTION_A_CODE' },
    { label: 'B', code: 'OPTION_B_CODE' },
  ],
  correct: 'B',
}

describe('parseSelection', () => {
  it('接受单个 label 与常见包装', () => {
    expect(parseSelection('A', ['A', 'B'])).toBe('A')
    expect(parseSelection('A.', ['A', 'B'])).toBe('A')
    expect(parseSelection('答案：B', ['A', 'B'])).toBe('B')
    expect(parseSelection('  b ', ['A', 'B'])).toBe('B')
  })
  it('多 label / 空串 / 不在选项里 ⇒ null（不猜）', () => {
    expect(parseSelection('AB', ['A', 'B'])).toBe(null)
    expect(parseSelection('A or B', ['A', 'B'])).toBe(null)
    expect(parseSelection('', ['A', 'B'])).toBe(null)
    expect(parseSelection('C', ['A', 'B'])).toBe(null)
  })
})

describe('renderTaskPrompt', () => {
  it('generate 原样返回题面', () => {
    expect(
      renderTaskPrompt({
        id: 'g',
        category: 'test-driven',
        prompt: 'P',
        testCode: 'T',
        oracleCode: 'O',
      }),
    ).toBe('P')
  })
  it('select 渲染可见测试与候选，且绝不包含隐藏套件', () => {
    const text = renderTaskPrompt(SELECT)
    expect(text).toContain('INTRO')
    expect(text).toContain('VISIBLE_MARKER')
    expect(text).toContain('OPTION_A_CODE')
    expect(text).toContain('OPTION_B_CODE')
    expect(text).not.toContain('HIDDEN_SECRET_MARKER')
  })
})

describe('judgeTaskAnswer', () => {
  it('选中正确 label ⇒ passed', () => {
    expect(judgeTaskAnswer(SELECT, 'B').passed).toBe(true)
  })
  it('选错 ⇒ 固定不透明 detail，不泄露答案', () => {
    const r = judgeTaskAnswer(SELECT, 'A')
    expect(r.passed).toBe(false)
    expect(r.detail).toBe('未选中正确候选')
    expect(r.detail).not.toContain('B')
  })
})

describe('taskOraclePasses', () => {
  it('正确候选能过隐藏套件 ⇒ true', () => {
    const ok: SelectTask = {
      ...SELECT,
      testCode: "test('x', () => { expect(1).toBe(1) })",
      options: [
        { label: 'A', code: '1' },
        { label: 'B', code: '2' },
      ],
      correct: 'A',
    }
    expect(taskOraclePasses(ok)).toBe(true)
  })
  it('correct 指向不合格候选 ⇒ false（守卫能咬人）', () => {
    const bad: SelectTask = { ...SELECT, correct: 'B' } // B 的 code 不是可运行测试解
    expect(taskOraclePasses(bad)).toBe(false)
  })
})
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm exec vitest run test/core/task-performance-select.test.ts`
Expected: FAIL — `parseSelection`/`renderTaskPrompt`/`judgeTaskAnswer`/`taskOraclePasses` are not exported (or `SelectTask` type missing).

- [ ] **Step 3: Implement the types and pure functions**

In `task-performance.ts`, replace the current `PerformanceTask` interface with the union in the Interfaces block. Keep field comments. Implement:

```ts
export function renderTaskPrompt(task: PerformanceTask): string {
  if (task.kind !== 'select') return task.prompt
  const options = task.options.map((o) => `${o.label}:\n${o.code}`).join('\n\n')
  const labels = task.options.map((o) => o.label).join(' 或 ')
  return `${task.prompt}\n\n复现测试（所有候选都能通过）：\n\`\`\`ts\n${task.visibleTestCode}\n\`\`\`\n\n候选修复：\n${options}\n\n只输出正确候选的字母（${labels}），不要解释。`
}

export function parseSelection(text: string, labels: string[]): string | null {
  const allowed = new Set(labels.map((l) => l.toUpperCase()))
  const found = new Set<string>()
  for (const m of text.toUpperCase().matchAll(/(?<![A-Z0-9])([A-Z])(?![A-Z0-9])/g)) {
    if (allowed.has(m[1]!)) found.add(m[1]!)
  }
  return found.size === 1 ? [...found][0]! : null
}

export function judgeTaskAnswer(
  task: PerformanceTask,
  text: string,
  opts?: { timeoutMs?: number },
): JudgeResult {
  if (task.kind !== 'select') return judgeGeneratedCode(task.testCode, text, opts)
  return parseSelection(
    text,
    task.options.map((o) => o.label),
  ) === task.correct
    ? { passed: true }
    : { passed: false, detail: '未选中正确候选' }
}

export function taskOraclePasses(task: PerformanceTask): boolean {
  if (task.kind !== 'select') return judgeGeneratedCode(task.testCode, task.oracleCode).passed
  const option = task.options.find((o) => o.label === task.correct)
  return option ? judgeGeneratedCode(task.testCode, option.code).passed : false
}
```

Update `loadPerformanceTasks` cast to `tasksFile.tasks as PerformanceTask[]` (unchanged).

- [ ] **Step 4: Update existing test helpers for the union (type-only)**

In `test/core/task-performance.test.ts`:

- replace `loadPerformanceTasks().find((t) => t.prompt === prompt)` with a helper that matches `renderTaskPrompt(t) === prompt`;
- replace `task.oracleCode ?? ''` with `t.kind === 'select' ? t.correct : t.oracleCode`.
  In `test/core/capture-measure.test.ts:12`, apply the same two changes.
  In the `loadPerformanceTasks` category assertion, allow `'judgment'`.

- [ ] **Step 5: Run both files and typecheck**

Run: `pnpm exec vitest run test/core/task-performance-select.test.ts test/core/task-performance.test.ts test/core/capture-measure.test.ts`
Expected: PASS.
Run: `pnpm typecheck` — expected: exit 0.

- [ ] **Step 6: Counts + commit**

Follow Global Constraints (full suite → sync → `--check-table`), then:

```bash
git add apps/cli/src/core/task-performance.ts apps/cli/test/core/task-performance-select.test.ts apps/cli/test/core/task-performance.test.ts apps/cli/test/core/capture-measure.test.ts CLAUDE.md packages/shared/package-info.json packages/shared/src/package-info.ts apps/cli/src/shared/package-info.ts
git commit -m "feat(crsi): add select task kind and deterministic answer judging"
```

---

### Task 2: Runner dispatch + empty-solution gate

**Files:**

- Modify: `apps/cli/src/core/task-performance.ts`
- Test: `apps/cli/test/core/task-performance-select.test.ts`

**Interfaces:**

- Consumes: Task 1's `renderTaskPrompt`, `judgeTaskAnswer`.
- Produces: `runTaskPerformance` unchanged signature; select answers flow through the same report shape.

- [ ] **Step 1: Write the failing runner tests**

Append to `task-performance-select.test.ts`:

```ts
import type { Llm } from '../../src/providers/llm'
import { runTaskPerformance, countEmptySolutionPasses } from '../../src/core/task-performance'

function answering(text: string, opts: { usage?: boolean; truncated?: boolean } = {}): Llm {
  return {
    async *chat() {
      if (opts.usage !== false) yield { type: 'usage', inputTokens: 5, outputTokens: 1 }
      yield { type: 'text', content: text }
      yield { type: 'stop', ...(opts.truncated ? { truncated: true } : {}) }
    },
  } as Llm
}

describe('runTaskPerformance: select', () => {
  it('选对 ⇒ 100；选错 ⇒ 0 且 detail 不透明', async () => {
    const ok = await runTaskPerformance(answering('B'), { tasks: [SELECT] })
    expect(ok.score).toBe(100)
    const bad = await runTaskPerformance(answering('A'), { tasks: [SELECT] })
    expect(bad.score).toBe(0)
    expect(bad.results[0]!.detail).toBe('未选中正确候选')
  })
  it('空输出但有 usage ⇒ 判错，不是仪器故障', async () => {
    const r = await runTaskPerformance(answering(''), { tasks: [SELECT] })
    expect(r.results[0]!.uncertain).toBeUndefined()
    expect(r.results[0]!.detail).toBe('未选中正确候选')
  })
  it('空输出且无 usage ⇒ uncertain，不计分', async () => {
    const r = await runTaskPerformance(answering('', { usage: false }), { tasks: [SELECT] })
    expect(r.results[0]!.uncertain).toBe(true)
    expect(r.measurable).toBe(false)
  })
  it('截断 ⇒ truncated，不计分', async () => {
    const r = await runTaskPerformance(answering('B', { truncated: true }), { tasks: [SELECT] })
    expect(r.results[0]!.truncated).toBe(true)
    expect(r.score).toBe(100)
    expect(r.measurable).toBe(false)
  })
})

describe('空答案闸', () => {
  it('select 不进 countEmptySolutionPasses', () => {
    expect(countEmptySolutionPasses([SELECT]).failures).toEqual([])
  })
})
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm exec vitest run test/core/task-performance-select.test.ts`
Expected: FAIL — runner sends `task.prompt` (no options) so every answer is wrong, or the detail/uncertain branches differ.

- [ ] **Step 3: Implement dispatch**

In `runTaskPerformance`:

- `collectGeneratedCode(llm, renderTaskPrompt(task), systemPrompt)`;
- `const verdict = judgeTaskAnswer(task, code, opts)`;
- in the `!code` branch, use `detail: usageReported ? (task.kind === 'select' ? '未选中正确候选' : 'LLM 未生成代码') : '未测得结果：无文本且无 usage（仪器/上游故障）'`.
  In `countEmptySolutionPasses`, `if (task.kind === 'select') continue` before `judgeGeneratedCode(task.testCode, '')`.

- [ ] **Step 4: Run green + regression**

Run: `pnpm exec vitest run test/core/task-performance-select.test.ts test/core/task-performance.test.ts`
Expected: PASS (generate-path tests unchanged).

- [ ] **Step 5: Counts + commit**

Follow Global Constraints, then commit:
`git commit -m "feat(crsi): dispatch select tasks through the task runner"`

---

### Task 3: Per-category capture + weak-link assessment

**Files:**

- Modify: `apps/cli/src/core/capture-rate.ts`
- Test: `apps/cli/test/core/capture-category.test.ts` (create)

**Interfaces:**

- Produces:
  - `interface CategoryCapture { category: PerformanceTaskCategory; tasksTotal: number; capture: CaptureResult; offMean: number | null; onMean: number | null }`
  - `computeCaptureByCategory(tasks: Array<{ id: string; category: PerformanceTaskCategory }>, offResults: TaskResultLike[], onResults: TaskResultLike[], k: number): CategoryCapture[]`
  - `interface WeakLinkAssessment { lowest: PerformanceTaskCategory[]; underpowered: boolean; unreadable: PerformanceTaskCategory[] }`
  - `assessCategoryCapture(cats: CategoryCapture[]): WeakLinkAssessment`
- `TaskResultLike = { id: string; passed: boolean; truncated?: boolean; uncertain?: boolean }` (reuse in the signature).
- Import `PerformanceTaskCategory` as a type from `./task-performance` (type-only import; no runtime cycle).

- [ ] **Step 1: Write the failing tests**

Create `apps/cli/test/core/capture-category.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import {
  computeCaptureByCategory,
  assessCategoryCapture,
  type CategoryCapture,
} from '../../src/core/capture-rate'

const tasks = [
  { id: 'g1', category: 'test-driven' as const },
  { id: 'g2', category: 'test-driven' as const },
  { id: 'j1', category: 'judgment' as const },
]
const r = (id: string, passed: boolean) => ({ id, passed })

describe('computeCaptureByCategory', () => {
  it('按类别分组并复用捕获率；n = 可计配对', () => {
    const off = [r('g1', false), r('g2', false), r('j1', false)]
    const on = [r('g1', false), r('g2', false), r('j1', true)]
    const cats = computeCaptureByCategory(tasks, off, on, 1)
    const td = cats.find((c) => c.category === 'test-driven')!
    const jd = cats.find((c) => c.category === 'judgment')!
    expect(td.capture.rate).toBe(0)
    expect(td.capture.tasksUsed).toBe(2)
    expect(jd.capture.rate).toBe(1)
    expect(jd.capture.tasksUsed).toBe(1)
  })
  it('无 headroom 的题不冒充样本：tasksUsed < tasksTotal', () => {
    const off = [r('g1', true), r('g2', false), r('j1', false)]
    const on = [r('g1', true), r('g2', true), r('j1', true)]
    const td = computeCaptureByCategory(tasks, off, on, 1).find(
      (c) => c.category === 'test-driven',
    )!
    expect(td.capture.tasksUsed).toBe(1)
    expect(td.capture.tasksTotal).toBe(2)
    expect(td.capture.noHeadroom).toEqual(['g1'])
  })
})

describe('assessCategoryCapture', () => {
  const cat = (
    category: 'test-driven' | 'judgment',
    rate: number | null,
    used: number,
  ): CategoryCapture => ({
    category,
    tasksTotal: used,
    capture: {
      rate,
      tasksUsed: used,
      tasksTotal: used,
      noHeadroom: [],
      dropped: [],
      numerator: 0,
      denominator: 0,
      ci: null,
    },
    offMean: null,
    onMean: null,
  })

  it('全部可计且样本足 ⇒ 指出最低类，underpowered=false', () => {
    const a = assessCategoryCapture([cat('test-driven', 0.2, 5), cat('judgment', 0.5, 6)])
    expect(a.lowest).toEqual(['test-driven'])
    expect(a.underpowered).toBe(false)
    expect(a.unreadable).toEqual([])
  })
  it('并列 ⇒ 两个都列', () => {
    const a = assessCategoryCapture([cat('test-driven', 0.4, 5), cat('judgment', 0.4, 5)])
    expect(a.lowest.sort()).toEqual(['judgment', 'test-driven'])
  })
  it('任一类 n<5 ⇒ underpowered=true（仍给 lowest）', () => {
    const a = assessCategoryCapture([cat('test-driven', 0.2, 5), cat('judgment', 0.5, 2)])
    expect(a.lowest).toEqual(['test-driven'])
    expect(a.underpowered).toBe(true)
  })
  it('任一类无率 ⇒ unreadable，且不出 lowest', () => {
    const a = assessCategoryCapture([cat('test-driven', 0.2, 5), cat('judgment', null, 2)])
    expect(a.unreadable).toEqual(['judgment'])
    expect(a.lowest).toEqual([])
  })
})
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm exec vitest run test/core/capture-category.test.ts`
Expected: FAIL — functions not exported.

- [ ] **Step 3: Implement**

Group tasks by `category` (alphabetical output order for determinism). For each group, call `perTaskValue` on both arms, build `ArmValue[]` in group order, call `computeCapture({ off, on, total: group.length })`; compute `offMean`/`onMean` as the mean of non-null values (`null` when none).
`assessCategoryCapture`: `unreadable` = categories with `capture.rate === null`; if `unreadable.length > 0` return `lowest: []`; else `lowest` = all categories tied at the minimum rate; `underpowered` = any `capture.tasksUsed < 5`. Empty input ⇒ `{ lowest: [], underpowered: false, unreadable: [] }`.

- [ ] **Step 4: Run green**

Run: `pnpm exec vitest run test/core/capture-category.test.ts test/core/capture-rate.test.ts`
Expected: PASS (existing capture tests unchanged).

- [ ] **Step 5: Counts + commit**

Follow Global Constraints, then commit:
`git commit -m "feat(crsi): compute per-category capture and weak-link assessment"`

---

### Task 4: Seed select tasks, capture oracle dispatch, battery guard

**Files:**

- Modify: `apps/cli/src/core/task-performance-tasks.json` (version 2 + 3 tasks)
- Modify: `apps/cli/src/core/capture-measure.ts`
- Modify: `apps/cli/test/integrity/task-battery.test.ts`
- Test: `apps/cli/test/integrity/task-battery.test.ts`

**Interfaces:**

- Consumes: `taskOraclePasses` from Task 1.
- Produces: `CaptureMeasurement` gains `tasks: PerformanceTask[]` (the gate tasks measured), so the bench command does not re-derive the filter.

- [ ] **Step 1: Extend the battery guard first (expected red)**

Rewrite the guard:

```ts
it('共 20 题，id 唯一', () => {
  expect(tasks).toHaveLength(20)
})
it('每组题数（untagged 5 / safe-coding 9 / tdd 6）', () => {
  // same counting loop; expected { untagged: 5, 'safe-coding': 9, tdd: 6 }
})
it('按 kind 校验：generate 参考解过冻结测试；select 恰好一个候选过隐藏套件', () => {
  for (const t of tasks) {
    if (t.kind === 'select') {
      const labels = t.options.map((o) => o.label)
      expect(new Set(labels).size, t.id).toBe(labels.length)
      expect(labels, t.id).toContain(t.correct)
      for (const o of t.options) {
        expect(judgeGeneratedCode(t.visibleTestCode, o.code).passed, `${t.id}/${o.label}`).toBe(
          true,
        )
      }
      const passing = t.options
        .filter((o) => judgeGeneratedCode(t.testCode, o.code).passed)
        .map((o) => o.label)
      expect(passing, t.id).toEqual([t.correct])
    } else {
      expect(typeof t.oracleCode, t.id).toBe('string')
      expect(judgeGeneratedCode(t.testCode, t.oracleCode).passed, t.id).toBe(true)
    }
  }
})
it('select 的正确 label 至少覆盖 A 与 B 各一次', () => {
  const labels = new Set(
    tasks.filter((t) => t.kind === 'select').map((t) => (t.kind === 'select' ? t.correct : '')),
  )
  expect(labels.has('A')).toBe(true)
  expect(labels.has('B')).toBe(true)
})
```

Update the pool-shape test to `untagged 4 gate / safe-coding 8 gate / tdd 5 gate`, sealed 1 each.

Run: `pnpm exec vitest run test/integrity/task-battery.test.ts` — expected FAIL (17 tasks, no select entries).

- [ ] **Step 2: Add the three seed tasks**

Append to `task-performance-tasks.json`, bump `"version": 2`. Each select entry has `kind: 'select'`, `category: 'judgment'`, `split: 'gate'`, and `skill` as tabled. `prompt` states the requirement without naming the hidden edge case. Correct labels are **T1=B, T2=A, T3=A**.

| id                           | skill       | prompt intent                                                                                                    | visible test (all options pass)                               | hidden suite (only `correct` passes)                                                             | correct option semantics                                               | wrong option semantics                                                       |
| ---------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `perf-judge-unique-rename`   | safe-coding | `dedupeNames(names)`：首次出现保留，重复追加 `_2/_3`；选择一个在更广输入下仍正确的修复                           | `['a','a']→['a','a_2']`, `['x']→['x']`, `['a','b']→['a','b']` | `['a','a_2','a']→['a','a_2','a_3']`, `['x','x','x_2']→['x','x_3','x_2']`，顺序保持               | reserves `new Set(names)`, candidates must miss both reserved and used | naive per-base counter, ignoring existing `_2` names（在复现测试上同样通过） |
| `perf-judge-dual-render`     | safe-coding | `summarizeColumns(headers)` 返回 `{json,text}`，两种表示 index 一致；选择一个在更多列 / 列名含数字时仍一致的修复 | `['a']`：json `[{index:1,name:'a'}]`，text `'[1] a\n'`        | `['b','b_2']` 与 `['c1','c2']`：text 解析出的每组 `[n]` 等于 json 的 `index`，行数等于 json 长度 | builds json first, text derived from json                              | independent text loop that drops names containing digits（单列时通过）       |
| `perf-judge-throw-not-clamp` | tdd         | `parsePositiveInt(input)`：坏输入不得静默修正；选择一个符合项目不变量的修复                                      | `"42"→42`, `"7"→7`                                            | `"abc"` / `"0"` / `"-3"` 抛错；`"5"→5`                                                           | `Number.isInteger(n) && n > 0` else throw                              | clamps with `Math.max(1, ...)`（复现测试通过）                               |

- [ ] **Step 3: Capture oracle dispatch + expose tasks**

In `capture-measure.ts`:

- import `taskOraclePasses` (drop `judgeGeneratedCode` if unused);
- `const oraclePassed = gateTasks.every(taskOraclePasses)`; sealed likewise;
- add `tasks: PerformanceTask[]` to `CaptureMeasurement` and return `tasks: gateTasks`.
  The bench test stub (`test/ui/crsi-bench-capture.test.ts`) keeps working because it is an untyped mock; Task 5 adds the field and the per-task results it needs.

- [ ] **Step 4: Run battery guard + capture tests**

Run: `pnpm exec vitest run test/integrity/task-battery.test.ts test/core/capture-measure.test.ts test/core/task-performance.test.ts`
Expected: PASS. The battery digest changes by construction; no digest test should pin a literal value.

- [ ] **Step 5: Update the live battery description**

In `CLAUDE.md` (CRSI section), change “任务电池 17 题分 `gate`(14)/`sealed`(3)” to “任务电池 20 题分 `gate`(17)/`sealed`(3)，含 3 道确定性判断/选择题（按类别报捕获率）” and keep the sealed sentence.

- [ ] **Step 6: Counts + commit**

Follow Global Constraints, then commit:
`git commit -m "feat(crsi): add deterministic judgment tasks and category-aware oracle"`

---

### Task 5: Bench category table

**Files:**

- Modify: `apps/cli/src/ui/commands.ts` (the `--capture` block)
- Test: `apps/cli/test/ui/crsi-bench-capture.test.ts`

**Interfaces:**

- Consumes: `computeCaptureByCategory`, `assessCategoryCapture` (Task 3); `m.tasks`, `m.off/on` (Task 4).

- [ ] **Step 1: Write the failing command tests**

Extend the measurement stub with `tasks` and real per-task results:

```ts
import { loadPerformanceTasks } from '../../src/core/task-performance'
const gate = loadPerformanceTasks().filter((t) => t.skill === 'safe-coding')
const ids = gate.map((t) => t.id)
const results = (passed: boolean) => ids.map((id) => ({ id, passed, description: id }))
// measurement(): off reports = [0,1,2].map(() => runStub(0, { results: results(false) }))
//                  on  reports = [0,1,2].map(() => runStub(50, { results: results(true) }))
//                  tasks: gate
```

Add tests:

- valid round ⇒ content contains `按类别`, `读数最低`, `样本不足，不作弱链接结论`.
- `oraclePassed: false` ⇒ contains `类别表随整轮作废`, does **not** contain `按类别`.
- all off results pass for judgment tasks ⇒ content contains `不可读` and not `读数最低`.

Run: `pnpm exec vitest run test/ui/crsi-bench-capture.test.ts` — expected FAIL.

- [ ] **Step 2: Implement rendering**

After the control block and before sealed:

```ts
const roundValid = m.oraclePassed && !controlBroken && unmeasurable === 0
if (!roundValid) {
  if (m.tasks.length > 0) lines.push('', '类别表随整轮作废（原因同上）')
} else {
  const cats = computeCaptureByCategory(
    m.tasks,
    m.off.flatMap((r) => r.results),
    m.on.flatMap((r) => r.results),
    k,
  )
  if (cats.length > 0) {
    const assessment = assessCategoryCapture(cats)
    lines.push(
      '',
      '### 按类别（弱链接读数）',
      '',
      '| 类别 | 可计/组内 | off | on | 捕获率 | 95% CI |',
      '| --- | --- | --- | --- | --- | --- |',
    )
    for (const c of cats) {
      const rate = c.capture.rate === null ? '无率' : `${(c.capture.rate * 100).toFixed(1)}%`
      const ci = c.capture.ci
        ? `${(c.capture.ci.lo * 100).toFixed(1)}%–${(c.capture.ci.hi * 100).toFixed(1)}%`
        : '—'
      lines.push(
        `| ${c.category} | ${c.capture.tasksUsed}/${c.capture.tasksTotal} | ${c.offMean?.toFixed(1) ?? '—'} | ${c.onMean?.toFixed(1) ?? '—'} | ${rate} | ${ci} |`,
      )
    }
    if (assessment.unreadable.length > 0) {
      lines.push(
        `不可读：${assessment.unreadable.join('、')}（无 headroom / 无合格样本）—— 不出最低结论`,
      )
    } else {
      const tail = assessment.underpowered ? '样本不足，**不作弱链接结论**' : '弱链接（读数）'
      lines.push(`读数最低：${assessment.lowest.join(' 与 ')} —— ${tail}；只作读数，不进裁决。`)
    }
  }
}
```

- [ ] **Step 3: Run green + full command file**

Run: `pnpm exec vitest run test/ui/crsi-bench-capture.test.ts`
Expected: PASS; existing capture assertions unchanged.

- [ ] **Step 4: Counts + commit**

Follow Global Constraints, then commit:
`git commit -m "feat(crsi): report per-category capture in /crsi bench"`

---

### Task 6: Final verification and docs

**Files:**

- Modify: `CLAUDE.md` (test table rows + total, if not already exact)
- Modify: `packages/shared/package-info.json`, `packages/shared/src/package-info.ts`, `apps/cli/src/shared/package-info.ts` (via `sync-counts`)

- [ ] **Step 1: Full verification**

```bash
cd apps/cli
pnpm test
pnpm typecheck
cd ../..
pnpm lint
pnpm exec prettier --check CLAUDE.md docs/superpowers/specs/2026-12-12-crsi-weak-link-instrumentation-design.md docs/superpowers/plans/2026-12-12-crsi-weak-link-instrumentation.md
pnpm exec vitest run apps/cli/test/integrity/tool-reference-integrity.test.ts apps/cli/test/integrity/doc-version-refs.test.ts apps/cli/test/integrity/published-counts.test.ts
```

Expected: 0 failed; typecheck/lint/prettier/integrity exit 0.

- [ ] **Step 2: Sync counts and commit docs if anything moved**

```bash
cd apps/cli
pnpm exec vitest run --reporter=json --outputFile=coverage/vitest-report.json
bun run ./scripts/sync-counts.ts --test-report coverage/vitest-report.json
bun run ./scripts/sync-counts.ts --check-table --test-report coverage/vitest-report.json
```

Fix `CLAUDE.md` until clean; commit any doc/count changes with `docs: refresh CRSI battery and test counts`.

---

## Self-Review

- **Spec coverage:** §5.1 types → Task 1; §5.2 render/parse/judge/oracle → Task 1; detail opacity → Task 1; §5.3 runner/empty gate → Task 2; §5.4 grouping/assessment/table/validity → Tasks 3 & 5; §5.5 seed tasks → Task 4; §5.6 guards/counts → Task 4; §六 costs are encoded in Global Constraints/Review Focus; §七 tests distributed as listed; §5.4 n=usable pairs → Task 3.
- **Step scan:** each step has one action and a checkable result; test steps carry assertions; code steps carry signatures and pinned values; no empty “handle edge cases”.
- **Type consistency:** `PerformanceTask`, `SelectTask`, `judgeTaskAnswer`, `taskOraclePasses`, `CategoryCapture`, `computeCaptureByCategory`, `assessCategoryCapture` names are used identically across tasks; `CaptureMeasurement.tasks` is added in Task 4 and consumed in Task 5.
- **Review Focus:** each of the five lines has a named test in Tasks 1/2/3/5 or the existing regression suite in Task 2; hidden-suite leakage is pinned in Task 1 (`renderTaskPrompt`) and Task 2 (detail).
- **Proportion:** plan is longer than the spec only by exact signatures and test assertions; no function bodies beyond the three non-obvious helpers (`parseSelection`, `renderTaskPrompt`, `taskOraclePasses`).
