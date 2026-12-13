# CRSI 失败路由 Phase 2（prose 出口）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 prose 提案测量回执上，把 `model-bound` 变成"建议人工 reject"的明确出口（report-only）。

**Architecture:** 新增纯函数 `formatRoutingAdvice(routing)`（仅 `model-bound` 返回建议行）；在 `ui/commands.ts` 的 prose 测量块里用现有 `routeFailure` 算路由、用 `formatFailureRouting` 打事实行、用 `formatRoutingAdvice` 打行动建议。不改 verdict、不写台账、不接 lessons 路径。

**Tech Stack:** TypeScript（strict）、Vitest、现有 `FailureComposition` / `ImprovementReport`。

**Spec:** `docs/superpowers/specs/2026-12-13-crsi-failure-routing-design.md` §十

## Global Constraints

- **报告制**：不改 `verdict`、不进闸、不写新台账；`approvalBlockReason` 不读。
- **只接 prose**：lessons 路径无两臂测量，不接。
- **缺席 ≠ flat**：`report.baselineComposition` / `postComposition` 任一缺席时 `routeFailure` 返回 `null`，回执不得多出 `📍`/建议行。
- **旧回执逐字不变**：无 composition 的既有 prose 回执（SAMPLE 只有 scores）输出不变。

## Review Focus

1. **非 `model-bound` 的 route**：只打 `📍` 事实行，不打"建议 reject"。（Task 2）
2. **缺 composition**：无 `📍`、无建议行，旧回执不变。（Task 2）
3. **`nullModelGate === 'failed'`**：路由让位，不出现 `model-bound` 或建议行。（Task 2）

---

### Task 1: `formatRoutingAdvice`

**Files:**

- Modify: `apps/cli/src/core/failure-routing.ts`
- Test: `apps/cli/test/core/failure-routing.test.ts`

**Interfaces:**

- Consumes: `FailureRouting` from phase 1
- Produces: `function formatRoutingAdvice(routing: FailureRouting | null): string | null` — `model-bound` → 建议行；其余（含 `null`）→ `null`。

- [ ] **Step 1: Write the failing test** (append)

```ts
import { formatRoutingAdvice } from '../../src/core/failure-routing'

describe('formatRoutingAdvice', () => {
  const mk = (route: 'harness-fixable' | 'model-bound' | 'instrument') => ({
    route,
    behavioral: { wrongDelta: 0, truncatedDelta: 0, seenDelta: 0 },
    source: 'rule' as const,
    reason: 'r',
  })
  it('model-bound → 建议人工 reject', () => {
    expect(formatRoutingAdvice(mk('model-bound'))).toContain('建议人工 reject')
  })
  it('其他 route → null', () => {
    expect(formatRoutingAdvice(mk('harness-fixable'))).toBeNull()
    expect(formatRoutingAdvice(mk('instrument'))).toBeNull()
  })
  it('null → null', () => {
    expect(formatRoutingAdvice(null)).toBeNull()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/cli && pnpm vitest run test/core/failure-routing.test.ts`
Expected: FAIL — `formatRoutingAdvice` not exported.

- [ ] **Step 3: Implement** in `failure-routing.ts`

`return routing?.route === 'model-bound' ? '⚠️ 建议人工 reject：该改动未改变答错数，harness 杠杆预期有限' : null`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd apps/cli && pnpm vitest run test/core/failure-routing.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/cli/src/core/failure-routing.ts apps/cli/test/core/failure-routing.test.ts
git commit -m "feat(crsi): add rejection advice for model-bound routes"
```

---

### Task 2: Wire routing into the prose measurement receipt

**Files:**

- Modify: `apps/cli/src/ui/commands.ts` (prose measurement block, after `compositionHint`, ~line 2318)
- Test: `apps/cli/test/ui/commands.test.ts` (extend the `--prose` describe block)

**Interfaces:**

- Consumes: `routeFailure`, `formatFailureRouting` (phase 1), `formatRoutingAdvice` (Task 1); `report.baselineComposition` / `postComposition` / `fixedSeparated?: string[]` / `brokenSeparated?: string[]` / `nullModelGate?: 'passed'|'failed'`.
- Produces: prose `propose --prose` receipt gains `📍 路由:` and (only for model-bound) `⚠️ 建议人工 reject…` lines.

- [ ] **Step 1: Write the failing tests** — inside `describe('/crsi propose --prose 把 ε 送进判定侧')`, add:

```ts
it('model-bound 路由 → 回执打 📍 与建议人工 reject', async () => {
  h.measure.mockResolvedValue({
    ...SAMPLE,
    baselineComposition: { passed: 3, wrong: 2, truncated: 0, uncertain: 0, seen: 5 },
    postComposition: { passed: 3, wrong: 2, truncated: 0, uncertain: 0, seen: 5 },
  })
  const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
  expect(result.content).toContain('📍 路由: model-bound')
  expect(result.content).toContain('建议人工 reject')
})

it('harness-fixable 路由 → 📍 但不建议 reject', async () => {
  h.measure.mockResolvedValue({
    ...SAMPLE,
    baselineComposition: { passed: 3, wrong: 4, truncated: 0, uncertain: 0, seen: 7 },
    postComposition: { passed: 5, wrong: 2, truncated: 0, uncertain: 0, seen: 7 },
  })
  const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
  expect(result.content).toContain('📍 路由: harness-fixable')
  expect(result.content).not.toContain('建议人工 reject')
})

it('缺构成 → 无 📍、无建议（旧回执不变）', async () => {
  // SAMPLE 默认只有 scores，没有 composition
  const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
  expect(result.content).not.toContain('📍 路由')
  expect(result.content).not.toContain('建议人工 reject')
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/cli && pnpm vitest run test/ui/commands.test.ts -t "路由"`
Expected: FAIL — first two lack `📍`; third passes (negative control).

- [ ] **Step 3: Implement** in `ui/commands.ts` prose block, right after the `compositionHint` append:

```ts
const routing = routeFailure(report.baselineComposition, report.postComposition, {
  fixedSeparated: report.fixedSeparated?.length,
  brokenSeparated: report.brokenSeparated?.length,
  nullModelGateFailed: report.nullModelGate === 'failed',
})
if (routing) predictionLine += `\n${formatFailureRouting(routing)}`
const routingAdvice = formatRoutingAdvice(routing)
if (routingAdvice) predictionLine += `\n${routingAdvice}`
```

Add imports from `../../core/failure-routing`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/cli && pnpm vitest run test/ui/commands.test.ts -t "路由"`
Expected: PASS (3).

- [ ] **Step 5: Full suite + typecheck + commit**

```bash
cd apps/cli && pnpm typecheck && pnpm test
git add apps/cli/src/ui/commands.ts apps/cli/test/ui/commands.test.ts
git commit -m "feat(crsi): advise manual reject on model-bound prose proposals"
```

---

## Self-Review

- Spec coverage: §十 `formatRoutingAdvice` (Task 1), prose wiring + three tests (Task 2); non-goals (no verdict/ledger/lessons) hold by construction.
- Type consistency: `formatRoutingAdvice` name/signature same in Task 1 and Task 2.
- Review Focus 1–3 pinned in Task 2 tests.
- Proportion: 2 tasks, 3+3 tests, no bodies beyond the small wiring block.
