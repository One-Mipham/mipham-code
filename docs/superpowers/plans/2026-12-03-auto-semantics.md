# auto 模式产品语义 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让「auto = 自主 + 自检」在权限段提示与 `/status` 上如实可见，且反映引擎真实装配。

**Architecture:** `buildPermissionBlock` 的共享尾句追加一句自检说明（对所有模式成立）；`QueryEngine` 新增只读 `getSelfCheckStatus()`；`/status` 在引擎提供该方法时多印一行，缺席则整行省略。

**Tech Stack:** TypeScript strict、Vitest 5、React/Ink CLI、pnpm monorepo（`apps/cli`）。

**Spec:** `docs/superpowers/specs/2026-12-03-auto-semantics-design.md`（已批准 2026-12-03）

## Global Constraints

- 不改权限分类器行为、auto 的转盘位置或默认档；不改页脚。
- `/status` 的自检行只读**引擎状态**，不读配置文件冒充。
- 引擎未提供 getter（远程 attach stub）时省略该行，不显示 `off`。
- 提交遵循本仓固定规则：**用户未明确要求前不执行 commit/push**；计划里的 Commit 步骤暂缓。
- 新增测试后同批回填 `apps/cli/CLAUDE.md` 活数字与三份 `package-info`。

## Review Focus

1. **未知模式返回空串的既有契约** —— 追加尾句不能让 `buildPermissionBlock('bypass')` 从 `''` 变成非空。→ Task 1 保留既有测试并新增 auto 用例。
2. **`/status` 的 mock 引擎没有 getter** —— 必须整行省略而不是抛错或显示 off。→ Task 2 两条用例（有/无 getter）。
3. **getter 必须反映装配而非配置** —— 关掉闸门后应读 `false`。→ Task 2 禁用用例。
4. **子代理同样走 `buildPermissionBlock`** —— 尾句对它们也成立，不需要额外接线。→ Task 1 只测纯函数。

---

### Task 1: 权限段自检尾句

**Files:**

- Modify: `apps/cli/src/core/instructions.ts:238`（`buildPermissionBlock` 的返回串）
- Test: `apps/cli/test/core/instructions.test.ts`

**Interfaces:**

- Consumes: 无
- Produces: 无（纯提示词）

- [ ] **Step 1: 写失败测试**

在 `instructions.test.ts` 的权限段 describe 内追加：

```ts
it('tells the model the self-check gates run in every mode', () => {
  const block = new InstructionsLoader().buildPermissionBlock('auto')
  expect(block).toContain('review gate')
  expect(block).toContain('verification baseline')
})
```

- [ ] **Step 2: 跑测试确认红**

Run: `cd apps/cli && pnpm vitest run test/core/instructions.test.ts`
Expected: FAIL（当前权限段只描述分类器）

- [ ] **Step 3: 追加尾句**

`buildPermissionBlock` 的 `return` 模板串末尾追加：

```
 Independently of permissions, after a turn that writes files this session runs an independent review gate and a verification baseline: expect findings to fix, and report checks as Verified or Not verified.
```

未知模式仍在 `if (!description) return ''` 处早退，行为不变。

- [ ] **Step 4: 跑测试确认绿**

Run: `cd apps/cli && pnpm vitest run test/core/instructions.test.ts test/core/permission-prompt-live.test.ts`
Expected: PASS（含未知模式空串的既有用例）

- [ ] **Step 5: Commit（暂缓）**

```bash
git add apps/cli/src/core/instructions.ts apps/cli/test/core/instructions.test.ts
git commit -m "feat(cli): say the self-check gates apply in every permission mode"
```

---

### Task 2: 引擎自检状态 + `/status` 行

**Files:**

- Modify: `apps/cli/src/core/engine.ts`（`getSelfCheckStatus`）
- Modify: `apps/cli/src/ui/commands.ts:610-644`（`statusCmd`）
- Test: `apps/cli/test/core/engine-verification.test.ts`
- Test: `apps/cli/test/ui/commands.test.ts`

**Interfaces:**

- Consumes: `reviewGate?` / `verificationConfig?`（既有私有字段）
- Produces: `QueryEngine.getSelfCheckStatus(): { reviewGate: boolean; verification: boolean }`

- [ ] **Step 1: 写失败测试**

`engine-verification.test.ts` 追加（复用 `buildEngine`）：

```ts
it('reports both gates from the wired config', () => {
  const dir = tempProject()
  const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
  const { engine } = buildEngine([], runner, dir)
  expect(engine.getSelfCheckStatus()).toEqual({ reviewGate: true, verification: true })
})

it('reports a disabled gate as false', () => {
  const dir = tempProject()
  const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
  const { engine } = buildEngine([], runner, dir, { review: false, verification: false })
  expect(engine.getSelfCheckStatus()).toEqual({ reviewGate: false, verification: false })
})
```

`commands.test.ts` 追加：

```ts
describe('/status — self-check row', () => {
  it('shows both gates when the engine can report them', async () => {
    const ctx = mkCtx() as unknown as { engine: Record<string, unknown> }
    ctx.engine = {
      ...ctx.engine,
      getSelfCheckStatus: () => ({ reviewGate: true, verification: false }),
    }
    const { content } = await getCommand('/status')!(ctx as never, [])
    expect(content).toMatch(/Self-check\s+review=on\s+verification=off/)
  })

  it('omits the row when the engine cannot report (remote stub)', async () => {
    const { content } = await getCommand('/status')!(mkCtx(), [])
    expect(content).not.toContain('Self-check')
  })
})
```

- [ ] **Step 2: 跑测试确认红**

Run: `cd apps/cli && pnpm vitest run test/core/engine-verification.test.ts test/ui/commands.test.ts`
Expected: FAIL（getter 不存在；`/status` 无该行）

- [ ] **Step 3: 实现**

`engine.ts`（放在 `getSubAgentServices()` 附近）：

```ts
/** 只读读数：收尾评审闸门与验证基线是否真的接上了（不是重新读配置文件）。 */
getSelfCheckStatus(): { reviewGate: boolean; verification: boolean } {
  return {
    reviewGate: Boolean(this.reviewGate?.enabled),
    verification: Boolean(this.verificationConfig?.enabled),
  }
}
```

`statusCmd`：在 `liveMode(ctx)` 之后取

```ts
const selfCheck = (
  ctx.engine as QueryEngine & {
    getSelfCheckStatus?: () => { reviewGate: boolean; verification: boolean }
  }
).getSelfCheckStatus?.()
```

并在 `Permission:` 行后插入条件行：

```ts
${selfCheck ? `Self-check        review=${selfCheck.reviewGate ? 'on' : 'off'}  verification=${selfCheck.verification ? 'on' : 'off'}` : ''}
```

（`QueryEngine` 类型已在该文件可用；若未导入，按现有风格补 `import type`。）

- [ ] **Step 4: 跑测试确认绿**

Run: `cd apps/cli && pnpm vitest run test/core/engine-verification.test.ts test/ui/commands.test.ts`
Expected: PASS

- [ ] **Step 5: Commit（暂缓）**

```bash
git add apps/cli/src/core/engine.ts apps/cli/src/ui/commands.ts apps/cli/test/core/engine-verification.test.ts apps/cli/test/ui/commands.test.ts
git commit -m "feat(cli): report the self-check gates in /status"
```

---

### Task 3: 全量验证与计数回填

**Files:**

- Modify: `apps/cli/CLAUDE.md`、`apps/cli/src/shared/package-info.ts`、`packages/shared/src/package-info.ts`、`packages/shared/package-info.json`

**Interfaces:**

- Consumes: Task 1/2 的产出
- Produces: 无

- [ ] **Step 1: 全量套件与门禁**

Run: `cd apps/cli && pnpm test && pnpm typecheck`
Expected: 0 failed；typecheck 0

Run: `cd /Users/sarvadaya/Rismed_Ronxin_Capital/One_Mipham_Corporation/mipham-code && pnpm lint && pnpm exec prettier --check --ignore-unknown <本批改动文件与 docs>`
Expected: lint 0 errors；prettier clean

- [ ] **Step 2: 回填计数**

Run: `cd apps/cli && pnpm vitest run --reporter=json --outputFile=coverage/vitest-report.json && bun run scripts/sync-counts.ts --test-report coverage/vitest-report.json`
按真实读数改 `CLAUDE.md` 的测试计数四处（预期 +3：指令段 1、引擎 2、`/status` 2 —— 以实际输出为准）。

- [ ] **Step 3: 复跑 integrity**

Run: `cd apps/cli && pnpm vitest run test/integrity`
Expected: PASS

- [ ] **Step 4: Commit（暂缓）**

```bash
git add apps/cli/CLAUDE.md apps/cli/src/shared/package-info.ts packages/shared/src/package-info.ts packages/shared/package-info.json
git commit -m "test(cli): backfill suite counts"
```

---

## Self-Review

- **Spec coverage:** §2 表格四项 → Task 1（提示尾部）、Task 2（getter + `/status`）；页脚不动 → Global Constraints；§4 边界（远程省略、不解析、子代理同函数）→ Task 1/2 的用例与约束。
- **Type consistency:** `getSelfCheckStatus` 返回类型在引擎、`/status` 调用处、两条测试中一致。
- **Review Focus:** 三条均挂到 Task 1/2 具体用例。
- **Proportion:** 计划 ≈ 设计 2 倍，无实现转录。
