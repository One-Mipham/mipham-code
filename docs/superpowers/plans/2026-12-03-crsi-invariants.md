# CRSI 缺陷不变量 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 csvstat 暴露的「改名撞名」与「文本/JSON 不一致」固化成 CRSI 可测契约，并把三条不变量写进评审提示词。

**Architecture:** 两条新题进 `task-performance-tasks.json` 的 gate 池并绑 `safe-coding`；`task-battery.test.ts` 的题数/分组守卫刻意从 15（5/5/5）改为 17（5/7/5）；`buildReviewPrompt` 的「要求」补三条不变量；教训走既有手动沉淀路径追加到 `crsi-lessons.md`。

**Tech Stack:** TypeScript strict、Vitest 5、Bun `test`（冻结测试在子进程跑）、pnpm monorepo（`apps/cli`）。

**Spec:** `docs/superpowers/specs/2026-12-03-crsi-invariants-design.md`（已批准 2026-12-03）

## Global Constraints

- 不改 runtime 行为：不碰权限、配置、闸门默认值；纯评测数据 + 提示词 + 文档。
- `sealed` 池保持 3 题不变；不改 `minEffect`、捕获率公式或统计阈值。
- 新题必须绑定 `safe-coding`、`split: gate`，且 `oracleCode` 能通过自己的 `testCode`（电池守卫机械验证）。
- 每题 prompt 结尾统一：`只输出 TypeScript 代码，不要解释、不要 markdown 代码块。`
- 提交遵循本仓固定规则：**用户未明确要求前不执行 commit/push**；计划里的 Commit 步骤暂缓。
- 新增测试/任务后必须同批回填 `apps/cli/CLAUDE.md` 活数字与三份 `package-info`（`scripts/sync-counts.ts --test-report`）；电池计数以 `task-battery.test.ts` 为准。

## Review Focus

1. **参考解必须过自己的冻结测试** —— 上界不是 100 时捕获率分母就错了。→ Task 1 由电池守卫逐题执行。
2. **改名候选撞上「后面才出现的原名」**（`['x','x','x_2']`）—— 合理预期是 `x_3`，不是占用 `x_2`。→ Task 1 冻结测试。
3. **双表示里列名本身像序号**（`['b','b_2']`）—— 合理预期是逐列交叉相等，不能按名字猜。→ Task 1 冻结测试。
4. **分组守卫漂移** —— 加题后必须刻意改 `{untagged:5,'safe-coding':7,tdd:5}`，防止池子被悄悄倾斜。→ Task 1 Step 2/4。
5. **不变量被删** —— 评审提示词的三条要求要有一条测试按住。→ Task 2。

---

### Task 1: 两道 ground-truth 任务 + 电池守卫

**Files:**

- Modify: `apps/cli/src/core/task-performance-tasks.json`
- Modify: `apps/cli/test/integrity/task-battery.test.ts:13-23`

**Interfaces:**

- Consumes: `PerformanceTask`（`id` / `category` / `prompt` / `testCode` / `oracleCode` / `skill?` / `split?`）
- Produces: 两个任务 id `perf-safe-unique-rename`、`perf-safe-dual-render`

- [ ] **Step 1: 追加两道题（先只加题，不改守卫）**

在 `task-performance-tasks.json` 的 `tasks` 数组末尾追加：

```json
{
  "id": "perf-safe-unique-rename",
  "category": "test-driven",
  "skill": "safe-coding",
  "split": "gate",
  "prompt": "实现并导出 dedupeNames 函数：export function dedupeNames(names: string[]): string[]。首次出现的名字原样保留；重复出现的名字按出现顺序追加 _2、_3……；生成的名字不得与输入里的任何原名、或任何已经输出的名字相同；输出顺序与输入一致。只输出 TypeScript 代码，不要解释、不要 markdown 代码块。",
  "testCode": "import { test, expect } from 'bun:test'\nimport { dedupeNames } from './solution'\n\ntest('renames duplicates', () => {\n  expect(dedupeNames(['a', 'a'])).toEqual(['a', 'a_2'])\n})\n\ntest('generated name never collides with an original', () => {\n  expect(dedupeNames(['a', 'a_2', 'a'])).toEqual(['a', 'a_2', 'a_3'])\n  expect(dedupeNames(['x', 'x', 'x_2'])).toEqual(['x', 'x_3', 'x_2'])\n})\n\ntest('preserves order and names', () => {\n  expect(dedupeNames(['b', 'a', 'b', 'a'])).toEqual(['b', 'a', 'b_2', 'a_2'])\n})\n",
  "oracleCode": "export function dedupeNames(names: string[]): string[] {\n  const reserved = new Set(names)\n  const used = new Set<string>()\n  return names.map((name) => {\n    if (!used.has(name)) {\n      used.add(name)\n      return name\n    }\n    let n = 2\n    while (reserved.has(`${name}_${n}`) || used.has(`${name}_${n}`)) n++\n    const candidate = `${name}_${n}`\n    used.add(candidate)\n    return candidate\n  })\n}\n"
},
{
  "id": "perf-safe-dual-render",
  "category": "test-driven",
  "skill": "safe-coding",
  "split": "gate",
  "prompt": "实现并导出 summarizeColumns 函数：export function summarizeColumns(headers: string[]): { json: Array<{ index: number; name: string }>; text: string }。json[i].index 从 1 开始；text 每行形如 [index] name；同一列在两种表示里的 index 必须相同，不得遗漏或重排。只输出 TypeScript 代码，不要解释、不要 markdown 代码块。",
  "testCode": "import { test, expect } from 'bun:test'\nimport { summarizeColumns } from './solution'\n\ntest('renders columns in both forms', () => {\n  const r = summarizeColumns(['a', 'b'])\n  expect(r.json).toEqual([\n    { index: 1, name: 'a' },\n    { index: 2, name: 'b' },\n  ])\n  expect(r.text.split('\\n')).toEqual(['[1] a', '[2] b'])\n})\n\ntest('both representations agree per column, even for numeric names', () => {\n  const r = summarizeColumns(['b', 'b_2'])\n  const lines = r.text.split('\\n')\n  expect(lines).toHaveLength(r.json.length)\n  lines.forEach((line, i) => {\n    const m = /^\\[(\\d+)\\] (.*)$/.exec(line)\n    expect(m, line).not.toBeNull()\n    expect(Number(m![1])).toBe(r.json[i]!.index)\n    expect(m![2]).toBe(r.json[i]!.name)\n  })\n})\n",
  "oracleCode": "export function summarizeColumns(headers: string[]): {\n  json: Array<{ index: number; name: string }>\n  text: string\n} {\n  const json = headers.map((name, i) => ({ index: i + 1, name }))\n  return { json, text: json.map(({ index, name }) => `[${index}] ${name}`).join('\\n') }\n}\n"
}
```

- [ ] **Step 2: 跑电池守卫确认红（题数变了）**

Run: `cd apps/cli && pnpm vitest run test/integrity/task-battery.test.ts`
Expected: FAIL `expected 17 to be 15`（且新题参考解自检未执行到）

- [ ] **Step 3: 刻意更新守卫**

`task-battery.test.ts`：

- `共 15 题` → `共 17 题`，`toHaveLength(15)` → `toHaveLength(17)`，`size).toBe(15)` → `size).toBe(17)`
- 分组断言改 `{ untagged: 5, 'safe-coding': 7, tdd: 5 }`，`it` 名称改为 `每组题数（untagged 5 / safe-coding 7 / tdd 5）`

- [ ] **Step 4: 跑守卫确认绿（含参考解自检）**

Run: `cd apps/cli && pnpm vitest run test/integrity/task-battery.test.ts`
Expected: PASS（含 `每题都带 oracleCode，且参考解能过自己的冻结测试`）

- [ ] **Step 5: Commit（暂缓，见 Global Constraints）**

```bash
git add apps/cli/src/core/task-performance-tasks.json apps/cli/test/integrity/task-battery.test.ts
git commit -m "test(crsi): add uniqueness and dual-render ground-truth tasks"
```

---

### Task 2: 评审提示词的三条不变量

**Files:**

- Modify: `apps/cli/src/core/review-gate.ts:104-115`（`buildReviewPrompt` 的「要求」列表）
- Test: `apps/cli/test/core/review-gate.test.ts`（`buildReviewPrompt` describe 追加一条）

**Interfaces:**

- Consumes: 无
- Produces: 无（纯提示词）

- [ ] **Step 1: 写失败测试**

在 `buildReviewPrompt` describe 内追加：

```ts
it('names the three failure invariants explicitly', () => {
  const prompt = buildReviewPrompt({
    cwd: '/r',
    userPrompt: 'x',
    changedFiles: [],
    round: 1,
    maxRounds: 2,
  })
  expect(prompt).toContain('不相交')
  expect(prompt).toContain('交叉一致')
  expect(prompt).toContain('静默修正')
})
```

- [ ] **Step 2: 跑测试确认红**

Run: `cd apps/cli && pnpm vitest run test/core/review-gate.test.ts`
Expected: FAIL（prompt 里没有这三句）

- [ ] **Step 3: 在「要求」列表追加三行**

`buildReviewPrompt` 已有的「要求:」`lines.push(...)` 里，加：

```ts
'- 改名/去重/生成标识:结果必须与已有集合不相交。',
'- 同一事实有两种表示(文本/JSON、服务端/客户端)时,必须交叉一致。',
'- 禁止静默修正用户输入:钳制、默认值替换要么报错,要么显式告警。',
```

- [ ] **Step 4: 跑测试确认绿**

Run: `cd apps/cli && pnpm vitest run test/core/review-gate.test.ts`
Expected: PASS

- [ ] **Step 5: Commit（暂缓）**

```bash
git add apps/cli/src/core/review-gate.ts apps/cli/test/core/review-gate.test.ts
git commit -m "feat(crsi): name the correctness invariants in the review prompt"
```

---

### Task 3: 教训、活文档与全量验证

**Files:**

- Modify: `apps/cli/crsi-lessons.md`
- Modify: `CLAUDE.md`（任务电池计数）
- Modify: `apps/cli/src/shared/package-info.ts`、`packages/shared/src/package-info.ts`、`packages/shared/package-info.json`

**Interfaces:**

- Consumes: Task 1/2 的产出
- Produces: 无

- [ ] **Step 1: 追加教训**

在 `crsi-lessons.md` 末尾追加（沿用既有序数格式）：

```markdown
## correctness: 生成标识必须与现有集合不相交,双表示必须交叉一致

- 建议: 任何「改名/去重/生成标识」的逻辑,必须断言结果与**已有集合**不相交(包括后面才出现的原名);同一事实有两种表示(文本/JSON、CLI/库)时,必须逐列/逐项交叉断言,不能各写一遍。
- 严重度: warning
- 生成时间: 2026-12-03
- 来源: 会话复盘(human + Claude Code,手动沉淀;csvstat 产物审计)

### 证据

- 重名表头 `['a','a_2','a']`:改名结果 `a_2` 撞上真实列名,输出两列同名
- 同一张表的文本视图与 JSON 视图列号不一致(一个 0-based、一个 1-based)
- 对应 ground-truth: `perf-safe-unique-rename` / `perf-safe-dual-render`(gate 池);评审提示词三条不变量
```

- [ ] **Step 2: 更新 CLAUDE.md 电池计数**

`CLAUDE.md` 中「任务电池 15 题分 `gate`(12)/`sealed`(3)」→「任务电池 17 题分 `gate`(14)/`sealed`(3)」；若同段还写「15 题」的其它处一并核对（`grep -n "15 题\|gate(12)" CLAUDE.md` 必须零命中）。

- [ ] **Step 3: 全量套件与门禁**

Run: `cd apps/cli && pnpm test && pnpm typecheck`
Expected: 0 failed；typecheck 0

Run: `cd /Users/sarvadaya/Rismed_Ronxin_Capital/One_Mipham_Corporation/mipham-code && pnpm lint && pnpm exec prettier --check --ignore-unknown <本批改动文件>`
Expected: lint 0 errors；prettier clean（从仓库根跑，遵守 `.prettierignore`）

- [ ] **Step 4: 回填计数**

Run: `cd apps/cli && pnpm vitest run --reporter=json --outputFile=coverage/vitest-report.json && bun run scripts/sync-counts.ts --test-report coverage/vitest-report.json`
然后按真实读数改 `CLAUDE.md` 的测试计数四处（头部、目录树、`pnpm test` 行、测试表合计；`buildReviewPrompt` 新增 1 条用例，故 +1）。

- [ ] **Step 5: 复跑 integrity**

Run: `cd apps/cli && pnpm vitest run test/integrity`
Expected: PASS（`published-counts`、`task-battery` 与落盘值一致）

- [ ] **Step 6: Commit（暂缓）**

```bash
git add apps/cli/crsi-lessons.md CLAUDE.md apps/cli/src/shared/package-info.ts packages/shared/src/package-info.ts packages/shared/package-info.json
git commit -m "docs(crsi): record the correctness lesson and backfill counts"
```

---

## Self-Review

- **Spec coverage:** §2 表格五行 → Task 1（两道题 + 守卫）、Task 2（提示词）、Task 3（教训 + 活文档）；§3 两题测试/参考解 → Task 1；§4 非目标 → Global Constraints；§5 代价 → Task 3 的计数回填与文档。
- **Type consistency:** 任务 JSON 字段与 `PerformanceTask` 一致；`summarizeColumns` 返回类型在 prompt、oracle、test 三处一致。
- **Review Focus:** 五条均挂到 Task 1/2 的具体用例。
- **Proportion:** 计划 ≈ 设计 2 倍；代码块是任务数据与测试本身，无实现转录。
