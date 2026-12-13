# CRSI 失败路由（阶段一）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把两臂失败构成升级为确定性三态路由（`harness-fixable` / `model-bound` / `instrument`），在批准回执上 report-only 展示。

**Architecture:** 新增一个纯函数模块 `failure-routing.ts`（无 IO、无 LLM）：`routeFailure` 按固定优先级把两臂 `FailureComposition`（可带 separated 计数）判成三态或 `null`；`formatFailureRouting` 渲染一行。`formatPendingComposition` 在现有 🧩 行后追加一行，旧输出不变。**不接 producer**（阶段二单独批准）。

**Tech Stack:** TypeScript（strict）、Vitest、现有 `FailureComposition`/`PendingMeasurement` 类型。

**Spec:** `docs/superpowers/specs/2026-12-13-crsi-failure-routing-design.md`

## Global Constraints

- **报告制**：路由不进任何闸；`approvalBlockReason` 不读路由字段。路由只用于展示与（阶段二）是否提案。
- **缺席 = 不路由**：`baselineComposition` / `postComposition` 任一缺席 → `routeFailure` 返回 `null`；旧 manifest 回执逐字不变（必须有回归测试钉住）。
- **类目口径**：沿用 `classifyTaskResult` 的优先级 `passed > uncertain > truncated > wrong`；`truncated`/`uncertain` 不进 `seen`，不得另造分母。
- **不回显题目内容**：`reason` 只写类目与计数。
- **commit 信息**用 Conventional Commits。

## Review Focus

每条都是 spec 隐含、且最容易被实现写错的输入类；对应测试写在标注的任务里。

1. **两臂同为 0 失败（干净测量）**：必须 `null`，不得因 `0 >= 0` 落 `model-bound`。（Task 1）
2. **回归（`post.wrong > baseline.wrong`）**：`null`，交给方向闸，不得标 `model-bound`。（Task 1）
3. **全截断 / `seen=0`**：绝不得标 `model-bound`；按 spec §4.2 规则 3，截断未减少 → `instrument`，减少 → `null`。（Task 1）
4. **修 3 坏 3（`wrong` 相等但 `brokenSeparated>0`）**：`null`，聚合计数看不见的 churn 不能冒充 `model-bound`。（Task 1）
5. **缺臂（旧 manifest）**：`null` 且 `formatPendingComposition` 输出与改动前逐字相同。（Task 3）

---

### Task 1: `failure-routing.ts` 类型 + `routeFailure`

**Files:**

- Create: `apps/cli/src/core/failure-routing.ts`
- Test: `apps/cli/test/core/failure-routing.test.ts`

**Interfaces:**

- Consumes: `FailureComposition` from `apps/cli/src/core/task-performance.ts`
- Produces:
  - `type FailureRoute = 'harness-fixable' | 'model-bound' | 'instrument'`
  - `interface FailureRouting { route: FailureRoute; behavioral: { wrongDelta: number; truncatedDelta: number; seenDelta: number }; source: 'rule' | 'self-judgment'; reason: string }`
  - `interface RouteOptions { fixedSeparated?: number; brokenSeparated?: number; nullModelGateFailed?: boolean }`
  - `function routeFailure(baseline: FailureComposition | undefined, post: FailureComposition | undefined, opts?: RouteOptions): FailureRouting | null`

- [ ] **Step 1: Write the failing test** in `apps/cli/test/core/failure-routing.test.ts`

```ts
import { describe, it, expect } from 'vitest'
import { routeFailure } from '../../src/core/failure-routing'
import type { FailureComposition } from '../../src/core/task-performance'

const c = (passed: number, wrong: number, truncated = 0, uncertain = 0): FailureComposition => ({
  passed,
  wrong,
  truncated,
  uncertain,
  seen: passed + wrong,
})

describe('routeFailure', () => {
  it('returns null when either arm is absent (absent ≠ flat)', () => {
    expect(routeFailure(undefined, c(3, 1))).toBeNull()
    expect(routeFailure(c(3, 1), undefined)).toBeNull()
  })

  it('routes instrument when any uncertain present', () => {
    expect(routeFailure(c(3, 1), c(3, 1, 0, 1))?.route).toBe('instrument')
  })

  it('routes instrument when truncation did not decrease', () => {
    expect(routeFailure(c(3, 1, 2), c(3, 1, 2))?.route).toBe('instrument')
    expect(routeFailure(c(3, 1, 2), c(3, 1, 3))?.route).toBe('instrument')
  })

  it('routes harness-fixable when wrong decreased without shrinking the pool', () => {
    const r = routeFailure(c(3, 4), c(5, 2))
    expect(r?.route).toBe('harness-fixable')
    expect(r?.source).toBe('rule')
    expect(r?.behavioral.wrongDelta).toBe(-2)
  })

  it('does NOT call harness-fixable when the pool shrank', () => {
    // seen 12 → 9（分母缩水），wrong 5 → 4 不算「修好」
    expect(routeFailure(c(4, 5), c(5, 3))?.route).not.toBe('harness-fixable')
  })

  it('clean arm (0/0) is null — must not fall into model-bound', () => {
    expect(routeFailure(c(5, 0), c(5, 0))).toBeNull()
  })

  it('regression is null — must not be labeled model-bound', () => {
    expect(routeFailure(c(3, 1), c(3, 3))).toBeNull()
  })

  it('seen=0 (all truncated) is null', () => {
    expect(routeFailure(c(0, 0, 4), c(0, 0, 4))).toBeNull()
  })

  it('churn (wrong equal but separated counts) is null', () => {
    expect(routeFailure(c(3, 2), c(3, 2), { brokenSeparated: 1 })).toBeNull()
    expect(routeFailure(c(3, 2), c(3, 2), { fixedSeparated: 1 })).toBeNull()
  })

  it('routes model-bound only for strict equal wrong > 0 with measured pool', () => {
    const r = routeFailure(c(3, 2), c(3, 2))
    expect(r?.route).toBe('model-bound')
    expect(r?.behavioral.wrongDelta).toBe(0)
  })

  it('null-model gate failure suppresses routing', () => {
    expect(routeFailure(c(3, 2), c(3, 2), { nullModelGateFailed: true })).toBeNull()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/cli && pnpm vitest run test/core/failure-routing.test.ts`
Expected: FAIL — cannot resolve `../../src/core/failure-routing`.

- [ ] **Step 3: Implement** `apps/cli/src/core/failure-routing.ts`

Implement the exact priority order from spec §4.2. Signatures as in Interfaces. Body algorithm:

```ts
// 1. absent → null
// 2. baseline.uncertain>0 || post.uncertain>0 → instrument
// 3. post.truncated>0 && post.truncated>=baseline.truncated → instrument
// 4. baseline.wrong>0 && post.wrong<baseline.wrong && post.seen>=baseline.seen → harness-fixable
// 5. opts.brokenSeparated>0 || opts.fixedSeparated>0 → null
// 6. post.wrong>baseline.wrong → null
// 7. post.wrong===baseline.wrong && baseline.wrong>0 && post.seen>0 → model-bound
// 8. else → null
// 9. opts.nullModelGateFailed → null (checked first, before 2)
```

`behavioral` is always computed from the two arms (`wrongDelta = post.wrong - baseline.wrong`, etc.) when a routing is returned.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd apps/cli && pnpm vitest run test/core/failure-routing.test.ts`
Expected: PASS (11 tests).

- [ ] **Step 5: Typecheck + commit**

```bash
cd apps/cli && pnpm typecheck
cd .. && cd .. && git add apps/cli/src/core/failure-routing.ts apps/cli/test/core/failure-routing.test.ts
git commit -m "feat(crsi): add deterministic failure-routing classifier"
```

---

### Task 2: `formatFailureRouting`

**Files:**

- Modify: `apps/cli/src/core/failure-routing.ts`
- Test: `apps/cli/test/core/failure-routing.test.ts`

**Interfaces:**

- Consumes: `FailureRouting` from Task 1
- Produces: `function formatFailureRouting(routing: FailureRouting | null): string | null` — `null` in → `null` out.

- [ ] **Step 1: Write the failing test** (append to same test file)

```ts
import { formatFailureRouting } from '../../src/core/failure-routing'

describe('formatFailureRouting', () => {
  it('returns null for null routing', () => {
    expect(formatFailureRouting(null)).toBeNull()
  })
  it('renders each route with a distinct marker', () => {
    const mk = (route: 'harness-fixable' | 'model-bound' | 'instrument') => ({
      route,
      behavioral: { wrongDelta: 0, truncatedDelta: 0, seenDelta: 0 },
      source: 'rule' as const,
      reason: 'r',
    })
    expect(formatFailureRouting(mk('harness-fixable'))).toContain('harness')
    expect(formatFailureRouting(mk('model-bound'))).toContain('model')
    expect(formatFailureRouting(mk('instrument'))).toContain('instrument')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/cli && pnpm vitest run test/core/failure-routing.test.ts`
Expected: FAIL — `formatFailureRouting` not exported.

- [ ] **Step 3: Implement** `formatFailureRouting` in `failure-routing.ts`

One line, e.g. `📍 路由: ${routing.route}（${routing.reason}）`; return `null` for `null` input.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd apps/cli && pnpm vitest run test/core/failure-routing.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/cli/src/core/failure-routing.ts apps/cli/test/core/failure-routing.test.ts
git commit -m "feat(crsi): render failure-routing line"
```

---

### Task 3: Wire routing into `formatPendingComposition` (report-only)

**Files:**

- Modify: `apps/cli/src/core/improvement-track.ts:1394-1401` (`formatPendingComposition`)
- Test: `apps/cli/test/core/improvement-track.test.ts`

**Interfaces:**

- Consumes: `routeFailure` + `formatFailureRouting` from Task 1/2; `PendingMeasurement` (`baselineComposition`, `postComposition`, `fixedSeparated`, `brokenSeparated`).
- Produces: `formatPendingComposition` keeps its signature `(m: PendingMeasurement | null) => string | null`; output gains one `📍 路由:` line when routing is non-null.

- [ ] **Step 1: Write the failing tests** in `improvement-track.test.ts`

Add: (a) a measurement with `baselineComposition`/`postComposition` that routes `model-bound` → output contains `📍 路由: model-bound`; (b) a `PendingMeasurement` with no compositions (old manifest) → output is exactly what it was before (no `📍` line); (c) churn case (`brokenSeparated: 1`) → no `model-bound` line.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/cli && pnpm vitest run test/core/improvement-track.test.ts -t "formatPendingComposition"`
Expected: FAIL — no `📍` line yet.

- [ ] **Step 3: Implement** inside `formatPendingComposition`

After computing `line`/`hint`, compute
`const routing = formatFailureRouting(routeFailure(m.baselineComposition, m.postComposition, { fixedSeparated: m.fixedSeparated, brokenSeparated: m.brokenSeparated }))`;
if `routing` non-null append it after the 🧩 segment (newline, `📍` already prefixed). When `line`/`hint` are both absent but `routing` is present, return the routing line alone.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/cli && pnpm vitest run test/core/improvement-track.test.ts -t "formatPendingComposition"`
Expected: PASS.

- [ ] **Step 5: Full suite + commit**

```bash
cd apps/cli && pnpm test && pnpm typecheck
cd .. && cd .. && git add apps/cli/src/core/improvement-track.ts apps/cli/test/core/improvement-track.test.ts
git commit -m "feat(crsi): show failure routing on approval receipt"
```

---

## Self-Review

- Spec coverage: §4.1 (Task 1), §4.2 rules 1–9 (Task 1 tests, including Review Focus 1–4), §4.3 `formatFailureRouting` (Task 2) + "阶段一不接 producer" (no producer task), §4.3 展示 (Task 3), 约束"旧输出逐字不变" (Task 3 test b).
- Type consistency: `FailureRouting.behavioral` / `source` / `reason` names fixed in Task 1 and reused in Task 2.
- Review Focus 1–4 pinned in Task 1; Review Focus 5 pinned in Task 3 test (b).
- Proportion: tasks are 11 + 2 + 3 tests; no function bodies transcribed beyond the priority-order skeleton.
