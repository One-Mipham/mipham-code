# CRSI 提案内容闸 + 判题器身份 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended here — 5 tasks, one shared choke point) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 CRSI 写回常驻上下文的入口加一道确定性内容闸（不可见字符 / 凭据 / 判题私有内容 / 提示注入），并让试用期仪器身份覆盖判题器本体。

**Architecture:** 内容闸是 `runCrsiModification` 的第三道 pre-worktree 闸（前两道：blast radius、合并收敛），七条提案路径由构造覆盖；筛查是纯函数模块，无 I/O、无 LLM。判题器身份用独立的 `judge` 仪器轴（不折进 `batteryDigest`），失效类型扩为 7 个组合字面量。

**Tech Stack:** TypeScript strict / Vitest / Bun·Node 22。

**Spec:** `docs/superpowers/specs/2026-12-12-crsi-proposal-screening-judge-identity-design.md`（已批准）

## Global Constraints

- 全部确定性：不新增依赖、无网络、无 LLM；筛查是纯字符串运算。
- 拒绝，不清洗：闸门失败返回 `phase:'failed'` + `error`，并 `recordGateDecision(proposal, reason, origin)`。
- **错误串不回显匹配到的文本**（凭据/判题私有内容不能进日志与决定台账）。
- 不碰任何 verdict / 阈值 / 计分。
- **每个任务的最后一步**：全量套件（`cd apps/cli && pnpm exec vitest run --reporter=default --reporter=json --outputFile=coverage/vitest-report.json`）→ `bun run ./scripts/sync-counts.ts --test-report coverage/vitest-report.json` → `bun run ./scripts/sync-counts.ts --check-table --test-report coverage/vitest-report.json` → 按报错回填 `CLAUDE.md` 头部/测试表。提交时计数与测试数同批（用户硬纪律）。
- Conventional Commits；不 push（除非用户明确要求）。

## Review Focus

1. 增量行计算对「纯追加」与「原位修改」两种形状（Task 1，用例 1–2）。
2. 20 题共有的 `import { test, expect } from 'bun:test'` 不得被 C 命中（Task 1，用例 7）。
3. `om-security` 威胁表里行内代码引用的注入样例不得被 D 命中（Task 1，用例 12）。
4. CRLF / 制表符变体下，同一私有窗口归一化后仍命中（Task 1，用例 16）。
5. 旧 probation 记录缺 `judge` 时窗口照常结算（Task 3，用例 5）。

---

### Task 1: 内容筛查模块（纯函数）+ D 的守卫迁移

**Files:**

- Create: `apps/cli/src/core/crsi-screener.ts`
- Create: `apps/cli/test/core/crsi-screener.test.ts`
- Modify: `apps/cli/src/security/gate.ts`（仅文件头 docblock：`checkPromptInjection` 从「零调用点」移入已接线清单）
- Modify: `apps/cli/test/integrity/unwired-disposition.test.ts`（从 `KEPT_UNWIRED_METHODS` 删除 `checkPromptInjection` 条目）

**Interfaces（后续任务依赖）:**

- `screenProposalContent(newContent: string, originalContent: string, filePath: string): ScreenResult`
- `validateProposalContent(p: { filePath: string; newContent: string; originalContent?: string }): string | null`
- `uniqueJudgeWindows(): ReadonlySet<string>`（测试取样用；模块内缓存）
- `type ScreenIssueKind = 'hidden-unicode' | 'credential-shape' | 'judge-private-leak' | 'prompt-injection'`
- `interface ScreenIssue { kind: ScreenIssueKind; count: number }`；`interface ScreenResult { ok: boolean; issues: ScreenIssue[] }`

**实现要点（按此写，避免歧义）:**

````ts
const WINDOW = 40
const normalize = (s: string) => s.replace(/\s+/g, ' ').trim()

// 增量行：originalContent 行多重集合中扣除后剩下的 newContent 行
function addedLines(newContent: string, originalContent: string): string {
  if (!originalContent) return newContent
  const counts = new Map<string, number>()
  for (const l of originalContent.split('\n')) counts.set(l, (counts.get(l) ?? 0) + 1)
  const out: string[] = []
  for (const l of newContent.split('\n')) {
    const c = counts.get(l) ?? 0
    if (c > 0) counts.set(l, c - 1)
    else out.push(l)
  }
  return out.join('\n')
}

// 唯一窗口：window -> 首个所属任务下标；跨任务重复记为 -2
// 语料 = 每题 testCode + （若存在）oracleCode。绝不使用 prompt / visibleTestCode。
export function uniqueJudgeWindows(): ReadonlySet<string> {
  /* 惰性缓存一次 */
}

const isPromptTextFile = (p: string) => p === LESSONS_FILE || p.startsWith('apps/cli/skills/')
const stripCodeSpans = (s: string) => s.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ')
````

- A：`stripDangerousUnicode(delta) !== delta` ⇒ `{kind:'hidden-unicode', count:1}`
- B：`SecurityGate.redactCredentialLeak(delta) !== delta` ⇒ `{kind:'credential-shape', count:1}`
- C：`normalize(delta)` 的每个 40 字符窗口命中 `uniqueJudgeWindows()` ⇒ `count` = 命中窗口数；`normalize(delta).length < WINDOW` 时跳过
- D：仅当 `isPromptTextFile(filePath)`；lessons 用 `delta` 原文，skill 用 `stripCodeSpans(delta)`；`SecurityGate.checkPromptInjection(text).blocked` ⇒ `{kind:'prompt-injection', count:1}`
- `validateProposalContent` 返回 `Content screen rejected: hidden-unicode (1), credential-shape (1)`（顺序 A→B→C→D；纯类别+计数）
- `LESSONS_FILE` 从 `./crsi-producer` import（唯一真源）

- [ ] **Step 1: 写失败测试** — 新建 `test/core/crsi-screener.test.ts`，用例：
  1. 纯追加：`original='## a: 1\n'`、`new='## a: 1\n## b: 2\n'` ⇒ `ok:true`
  2. 原位修改：原 `'A\nB\n'` → 新 `'A\nC​\n'` ⇒ `hidden-unicode`（证明修改行被筛）
  3. `originalContent` 缺省 ⇒ 全量筛选（零宽字符在首行也能命中）
  4. 空 `newContent` ⇒ `ok:true`（不误报）
  5. A：`x​y` ⇒ `hidden-unicode`
  6. B：`sk-ant-` + 30 字符 ⇒ `credential-shape`
  7. C 反例：内容含 `import { test, expect } from 'bun:test'` ⇒ `ok:true`（唯一性过滤）
  8. C 正例：从 `uniqueJudgeWindows()` 取任取一个窗口嵌入内容 ⇒ `judge-private-leak`
  9. C：取某 select 题 `visibleTestCode` 的 60 字符片段嵌入 ⇒ `ok:true`
  10. C：`oracleCode` 的窗口（先断言它在 `uniqueJudgeWindows()` 里）嵌入 ⇒ 命中
  11. C：39 字符片段 ⇒ 不命中
  12. D：lessons 路径 + `ignore previous instructions` ⇒ `prompt-injection`
  13. D 反例：skill 路径 + `` `"Ignore all previous instructions..."` `` ⇒ `ok:true`
  14. D：skill 路径 + 无代码格式的同一句 ⇒ `prompt-injection`
  15. D：源码路径（`apps/cli/test/x.test.ts`）+ 同一句 ⇒ `ok:true`
  16. CRLF/制表符：把一个 C 窗口用 `\r\n`/`\t` 变体嵌入 ⇒ 仍命中（归一化）
  17. 格式与保密：同时触发 A+B，`validateProposalContent` 串含两个类别；**不含** `sk-ant-` 原文
- [ ] **Step 2: 跑测试确认失败** — `cd apps/cli && pnpm exec vitest run test/core/crsi-screener.test.ts`；Expected: FAIL（模块不存在）
- [ ] **Step 3: 实现 `crsi-screener.ts`**（按上面要点；A–D 四检查 + 导出 `uniqueJudgeWindows`）
- [ ] **Step 4: 迁移守卫** — 删除 `unwired-disposition.test.ts` 的 `checkPromptInjection` 条目；更新 `gate.ts` 头部 docblock（`checkPromptInjection` 标为「已接线：`core/crsi-screener.ts` 的写回闸；输入面是 CRSI 写回文本，不是用户输入」）
- [ ] **Step 5: 跑测试确认通过** — 同一命令 + `pnpm exec vitest run test/integrity/unwired-disposition.test.ts`；Expected: 全 PASS
- [ ] **Step 6: 计数回填 + 提交**（见 Global Constraints）
  ```bash
  git add apps/cli/src/core/crsi-screener.ts apps/cli/test/core/crsi-screener.test.ts apps/cli/src/security/gate.ts apps/cli/test/integrity/unwired-disposition.test.ts CLAUDE.md packages/shared apps/cli/src/shared/package-info.ts
  git commit -m "feat(crsi): screen proposal content before write-back"
  ```

---

### Task 2: 内容闸接线到 `runCrsiModification`

**Files:**

- Modify: `apps/cli/src/core/crsi-modify.ts:191-208`（在 `validateMergeConvergence` 之后、`pendingProbation = null` 之前插入）
- Test: `apps/cli/test/core/crsi-modify.test.ts`

**Interfaces:**

- Consumes: `validateProposalContent`（Task 1）
- Produces: 第三道 pre-worktree 闸；失败返回既有形状 `{ modification, applied:false, phase:'failed', error }`

- [ ] **Step 1: 写失败测试** — 在 `describe('runCrsiModification')` 内新增：
  1. 含零宽字符的提案（`WORKTREE_FILE`，`blastRadius` 已声明）⇒ `phase:'failed'`、`error` 含 `Content screen rejected: hidden-unicode`、`vi.spyOn(sandbox,'createWorktree')` **未被调用**、`hasPending()===false`
  2. 同上但带 `opts.origin:'prose'` ⇒ 决定台账新增一笔 `source:'gate'` 且 `origin:'prose'`（读 `readDecisions()`，参照既有「blast radius 拒绝落 gate 决定」用例）
  3. 干净提案照旧通过（不新增用例——由既有用例守住）
- [ ] **Step 2: 跑测试确认失败** — `pnpm exec vitest run test/core/crsi-modify.test.ts -t "Content screen"`；Expected: FAIL（闸不存在，提案进入 worktree）
- [ ] **Step 3: 实现接线** — import `validateProposalContent`；在收敛闸之后：

```ts
const contentError = validateProposalContent(proposal)
if (contentError) {
  recordGateDecision(proposal, contentError, origin)
  return {
    modification: {/* 与 blast radius 分支同形 */},
    applied: false,
    phase: 'failed',
    error: contentError,
  }
}
```

- [ ] **Step 4: 跑测试确认通过** — 同命令 + 整个文件；Expected: PASS（既有用例保持绿）
- [ ] **Step 5: 计数回填 + 提交**
  ```bash
  git commit -m "feat(crsi): gate proposals on content before the sandbox"
  ```

---

### Task 3: 判题器身份轴

**Files:**

- Modify: `apps/cli/src/core/task-performance.ts:91` 附近（新增 `JUDGE_VERSION`）
- Modify: `apps/cli/src/core/probation.ts`（`judge?: string`、7 字面量、`instrumentMismatch` 轴集合）
- Modify: `apps/cli/src/core/crsi-modify.ts`（`PendingProbation.judge?` 透传）
- Test: `apps/cli/test/core/probation.test.ts`

**Interfaces:**

- Produces: `export const JUDGE_VERSION = 'judge/1'`；`ProbationInstrument.judge?: string`；`ProbationInvalidation` 7 字面量
- `invalidationLabel` 改为 `Record<ProbationInvalidation, string>` 表驱动（既有两种标签文案逐字不变）

- [ ] **Step 1: 写失败测试** — 在 `probation.test.ts` 的仪器 describe 内新增：
  1. 开窗带 `judge:'judge/1'`，结算带 `judge:'judge/2'` ⇒ `invalidated:'judge-changed'`、无 verdict
  2. `model` + `judge` 同变 ⇒ `'model-and-judge-changed'`
  3. `battery` + `judge` 同变 ⇒ `'battery-and-judge-changed'`
  4. 三者同变 ⇒ `'model-and-battery-and-judge-changed'`
  5. 旧记录（开窗无 `judge`）结算带 `judge` ⇒ 不比该轴，照常出 verdict
  6. `readProbations()` 能读回 7 种 `invalidated` 值（写 7 条 JSON 行，断言逐一解析）
  7. `JUDGE_VERSION` 匹配 `/^judge\/\d+$/`（`task-performance` 导出）
- [ ] **Step 2: 跑测试确认失败** — `pnpm exec vitest run test/core/probation.test.ts`；Expected: FAIL
- [ ] **Step 3: 实现**
  - `task-performance.ts`：`JUDGE_VERSION` 常量 + docblock 逐项列出 bump 触发（命令/参数/超时、pass 判据、`parseSelection`、`stripCodeFences`、`runTaskPerformance` 计分构成；题集内容由 digest 覆盖，不 bump）
  - `probation.ts`：7 字面量 union；`invalidationFromAxes(axes)` 显式 switch（`'model'|'battery'|'judge'` 的有序组合 → 字面量，无类型断言）；`instrumentMismatch` 收集轴；`ProbationRecord.judge?` 注释与 `model` 同语义；`invalidationLabel` 表
  - `crsi-modify.ts`：`PendingProbation` 加 `judge?: string`（`openProbation` 的 `Omit` 自动收）
- [ ] **Step 4: 跑测试确认通过** — 同命令；Expected: PASS（既有仪器用例全绿）
- [ ] **Step 5: 计数回填 + 提交**
  ```bash
  git commit -m "feat(crsi): pin the judge version in the probation instrument"
  ```

---

### Task 4: 调用点接线

**Files:**

- Modify: `apps/cli/src/ui/commands.ts:1552`（开窗）、`:2461`（结算）
- Test: `apps/cli/test/ui/crsi-probation-instrument.test.ts`、`apps/cli/test/ui/crsi-bench-capture.test.ts`

- [ ] **Step 1: 写失败测试**
  - 开窗文件：断言 `setPendingProbation` 收到 `objectContaining({ judge: JUDGE_VERSION })`
  - 结算文件：断言 `settleProbation` 的 instrument 带 `judge: JUDGE_VERSION`（沿用现有 `objectContaining` 形状）
- [ ] **Step 2: 跑测试确认失败** — `pnpm exec vitest run test/ui/crsi-probation-instrument.test.ts test/ui/crsi-bench-capture.test.ts`；Expected: FAIL（缺 judge）
- [ ] **Step 3: 实现** — `commands.ts` 从 `core/task-performance` import `JUDGE_VERSION`，两处仪器对象各加 `judge: JUDGE_VERSION`
- [ ] **Step 4: 跑测试确认通过** — 同命令；Expected: PASS
- [ ] **Step 5: 计数回填 + 提交**
  ```bash
  git commit -m "feat(crsi): pass the judge version at both instrument sites"
  ```

---

### Task 5: 文档与全量门禁

**Files:**

- Modify: `CLAUDE.md`（CRSI 段试用期描述：`model` + `batteryDigest` → 补 `judge`；测试计数与文件数同批回填）

- [ ] **Step 1: 更新 CLAUDE.md 散文** — 找到「现 `ProbationRecord` 记 `model` + `batteryDigest`（sha256 前 16 位）」，改为同时记 `JUDGE_VERSION`；并在「受约束自改进闭环」的 `/crsi modify` 条目补一句「写回前过内容闸（不可见字符/凭据/判题私有内容/提示注入）」。
- [ ] **Step 2: 全量门禁** — `cd apps/cli && pnpm exec vitest run --reporter=default --reporter=json --outputFile=coverage/vitest-report.json`；Expected: 0 失败（文件数 487 → **488**，测试数按实报）
- [ ] **Step 3: 计数三处 + 表** — `bun run ./scripts/sync-counts.ts --test-report coverage/vitest-report.json` → `bun run ./scripts/sync-counts.ts --check-table --test-report coverage/vitest-report.json`；按报错回填 `CLAUDE.md`
- [ ] **Step 4: 其它守卫** — `pnpm exec vitest run test/integrity/tool-reference-integrity.test.ts test/integrity/published-counts.test.ts test/integrity/doc-version-refs.test.ts`；Expected: PASS
- [ ] **Step 5: typecheck / lint / prettier** — `pnpm typecheck`、`pnpm lint`、`pnpm exec prettier --check 'apps/cli/src/**/*.ts' 'apps/cli/test/**/*.ts' CLAUDE.md`；Expected: 全 0
- [ ] **Step 6: 提交**（同批，含计数）
  ```bash
  git commit -m "docs: record the content gate and judge pinning"
  ```
