# CRSI Handoff 点火量具 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现 `/crsi handoff`：在同一模型、同一目标 skill、同一冻结任务电池上，比较合并前后两版常驻教训块作为「改进器」的产出质量，按 Weco Level 2 的单步交接口径记录证据，只追加台账、不拦合并。

**Architecture:** 新增受保护的 core 模块 `crsi-handoff.ts`（纯函数 + 可注入依赖的编排），从 git 父提交取旧版 `crsi-lessons.md`、从工作树取新版，经 `selectResidentLessons` 同一择点渲染常驻块；信号按「规范化标题不在任一版教训里」筛；每对信号跑两臂（旧/新块）的 prose 提案，用 `measureSkillDeltaRepeated` 在 gate 电池上测 delta；配对差值的均值过 `max(20, 2×噪声)` 才判 `better`。CLI 在 `commands.ts` 接线，台账落 `~/.mipham/crsi/handoffs.jsonl`（0600）。

**Tech Stack:** TypeScript 5.5 strict / ESM；Bun 1.2+；Vitest 5；Ink CLI 命令层；Node fs/child_process。

**Spec:** `docs/superpowers/specs/2026-12-10-crsi-handoff-design.md`

## Global Constraints

- 四条不变量：`null ≠ 0 ≠ 100`；sealed 永不进裁定（`loadPerformanceTasks()` 默认只取 `split === 'gate'`）；回退建议只打印不执行（本量具不产生回退建议）；量具故障 ≠ 答错（`measureSkillDeltaRepeated` 返回 null ⇒ 该对记 `measure-null`，不判 0）。
- **只记录证据，不拦合并**：不调用 `runCrsiModification` / `approvePending`，不写 `setPendingVerdict` / `setPendingProbation`，不碰沙箱。
- 新文件必须同时在 `PROTECTED_ROLES.evaluator`、`PROTECTED_CRITICAL_FILES`、`apps/cli/stryker.config.json` 的 `mutate` 里（`protection-completeness` 与 `mutation-wiring` 守卫会红）。
- 新注册键 `/crsi handoff` ⇒ `getCommandNames().length` +1（当前活文档记 150）。必须跑 `sync-counts`，并把 `packages/shared/src/i18n/locales/{zh-CN,en-US}.json` 的 `web.features.slash_commands` 文案改成同一数字。
- 测试命令统一 `cd apps/cli && pnpm vitest run <path>`；全量 `cd apps/cli && pnpm test`。
- 测试总数只在 Task 8 回填；Task 8 完成前不 push。
- 所有新函数沿用仓库风格：显式返回类型、`null` 表达「未测得」、坏行跳过不抛。

## Review Focus

- 电池饱和（基线每题全过）时，`better` 必须不可能出现：主判定落在 `unmeasurable (no-headroom)`，伤害差只作次级读数。
- provider 不报 usage 时，token 必须是 `null`（不是 0），且 `tokenAccounting` 如实降级；`--budget` 因此只是近似止损。
- 两版常驻块逐字相同（新教训是 warning 或被预算挤出）时，不得烧 LLM 跑空实验：`identical-scaffold` 短路。
- 信号已被任一版教训覆盖（含人工改写标题）时不得入选；否则新臂靠记忆赢，正是反目标。
- 任一对的提案/测量失败时，该对排除并报覆盖；0 对可测 ⇒ `unmeasurable`，不是 0 分也不是满分。

---

### Task 1: 信号与教训块纯函数 + 保护注册

**Files:**

- Create: `apps/cli/src/core/crsi-handoff.ts`
- Create: `apps/cli/test/core/crsi-handoff.test.ts`
- Modify: `apps/cli/src/core/crsi-sandbox.ts`（`PROTECTED_ROLES.evaluator` 与 `PROTECTED_CRITICAL_FILES` 各加 `apps/cli/src/core/crsi-handoff.ts`）
- Modify: `apps/cli/stryker.config.json`（`mutate` 加 `src/core/crsi-handoff.ts`，按字母序放在 `crsi-inbox.ts` 后）

**Interfaces:**

- Consumes: `extractCrsiLessonSummaries`、`selectResidentLessons`、`buildCrsiLessonsBlock`、`loadAlwaysOnLessonsBlock`（`./crsi-producer`）；`CrsiSignal`（`./crsi-producer`）。
- Produces:
  - `export type HandoffVerdict = 'better' | 'not-better' | 'inconclusive' | 'unmeasurable'`
  - `export type Headroom = 'ok' | 'none' | 'unknown'`
  - `export function normalizeTitle(s: string): string`
  - `export function renderLessonsBlock(content: string): string`
  - `export function selectEligibleSignals(signals: CrsiSignal[], oldLessons: string, newLessons: string, limit: number): CrsiSignal[]`

- [ ] **Step 1: Write the failing tests**

```ts
// apps/cli/test/core/crsi-handoff.test.ts
import { describe, it, expect } from 'vitest'
import {
  normalizeTitle,
  renderLessonsBlock,
  selectEligibleSignals,
} from '../../src/core/crsi-handoff'
import { loadAlwaysOnLessonsBlock } from '../../src/core/crsi-producer'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const sig = (category: string, title: string) => ({
  category,
  title,
  suggestion: 's',
  evidence: ['e'],
})

describe('normalizeTitle', () => {
  it('小写、去标点、压缩空白，保留中英文与数字', () => {
    expect(normalizeTitle('  Platform: C:\\Users\\ME! ')).toBe('platform c users me')
    expect(normalizeTitle('平台：路径 / 顺序')).toBe('平台 路径 顺序')
  })
})

describe('selectEligibleSignals', () => {
  const oldLessons = '## platform: a\n- 建议: x\n'
  const newLessons = '## platform: a\n- 建议: x\n\n## platform: b\n- 建议: y\n'

  it('标题在旧版或新版出现即排除；都未出现才入选', () => {
    const got = selectEligibleSignals(
      [sig('platform', 'a'), sig('platform', 'b'), sig('platform', 'c')],
      oldLessons,
      newLessons,
      3,
    )
    expect(got.map((s) => s.title)).toEqual(['c'])
  })

  it('规范化后命中（人工改写过标点/大小写）也排除', () => {
    const got = selectEligibleSignals([sig('platform', 'A！')], oldLessons, newLessons, 3)
    expect(got).toEqual([])
  })

  it('按文件倒序（新失败优先）取前 N，不补造', () => {
    const signals = [sig('x', 'one'), sig('x', 'two'), sig('x', 'three')]
    const got = selectEligibleSignals(signals, '', '', 2)
    expect(got.map((s) => s.title)).toEqual(['three', 'two'])
  })

  it('不足 N 条就返回现有的，不重复也不补', () => {
    expect(selectEligibleSignals([sig('x', 'one')], '', '', 3)).toHaveLength(1)
  })
})

describe('renderLessonsBlock', () => {
  it('与 loadAlwaysOnLessonsBlock 对同一内容逐字一致（择点唯一）', () => {
    const content =
      '## critical: a\n- 严重度: critical\n- 建议: x\n\n' +
      '## warning: b\n- 严重度: warning\n- 建议: y\n'
    const dir = mkdtempSync(join(tmpdir(), 'handoff-'))
    const file = join(dir, 'crsi-lessons.md')
    writeFileSync(file, content)
    expect(renderLessonsBlock(content)).toBe(loadAlwaysOnLessonsBlock(file))
  })
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd apps/cli && pnpm vitest run test/core/crsi-handoff.test.ts`
Expected: FAIL — 模块或导出不存在。

- [ ] **Step 3: Implement the three functions**

`normalizeTitle`：`s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()`。
`renderLessonsBlock`：`buildCrsiLessonsBlock(selectResidentLessons(extractCrsiLessonSummaries(content)).resident)`。
`selectEligibleSignals`：先把两版教训与标题都过 `normalizeTitle`；从 `signals` 末尾向前遍历，标题是任一版规范化文本的子串则跳过，否则收到 `limit` 条为止。

- [ ] **Step 4: Register protections**

在 `crsi-sandbox.ts` 的 `PROTECTED_ROLES.evaluator` 数组与 `PROTECTED_CRITICAL_FILES` 各加 `'apps/cli/src/core/crsi-handoff.ts'`；在 `apps/cli/stryker.config.json` 的 `mutate` 加 `"src/core/crsi-handoff.ts"`。

- [ ] **Step 5: Run tests + integrity guards**

Run: `cd apps/cli && pnpm vitest run test/core/crsi-handoff.test.ts test/integrity/mutation-wiring.test.ts test/core/eval-harness.test.ts`
Expected: PASS（若 eval-harness 的 protection-completeness 因新文件在列而红，说明保护注册没做对）。

- [ ] **Step 6: Commit**

```bash
git add apps/cli/src/core/crsi-handoff.ts apps/cli/test/core/crsi-handoff.test.ts apps/cli/src/core/crsi-sandbox.ts apps/cli/stryker.config.json
git commit -m "feat(crsi): add handoff signal and lessons-block helpers"
```

---

### Task 2: 统计、伤害差与判定

**Files:**

- Modify: `apps/cli/src/core/crsi-handoff.ts`
- Modify: `apps/cli/test/core/crsi-handoff.test.ts`

**Interfaces:**

- Consumes: `computeMinEffect`（`./improvement-track`）；`TaskEvidence`（`./task-performance`）。
- Produces:
  - `export function computeDamage(evidence: TaskEvidence[] | undefined): number | null`
  - `export function pairedStats(diffs: number[]): { mean: number | null; noise: number | null; n: number; noiseUnestimated: boolean }`
  - `export function classifyHandoff(input: { meanDiff: number | null; noise: number | null; n: number; headroom: Headroom }): HandoffVerdict`

- [ ] **Step 1: Write the failing tests**

```ts
describe('computeDamage', () => {
  it('只算两臂都 seen>0 的题，累加丢失的通过数', () => {
    expect(
      computeDamage([
        { id: 'a', basePass: 5, baseSeen: 5, postPass: 3, postSeen: 5 }, // 2
        { id: 'b', basePass: 4, baseSeen: 5, postPass: 5, postSeen: 5 }, // 0
        { id: 'c', basePass: 5, baseSeen: 5, postPass: 5, postSeen: 0 }, // 排除
      ]),
    ).toBe(2)
  })

  it('缺席或没有可算的题 ⇒ null（不是 0）', () => {
    expect(computeDamage(undefined)).toBeNull()
    expect(
      computeDamage([{ id: 'c', basePass: 5, baseSeen: 5, postPass: 5, postSeen: 0 }]),
    ).toBeNull()
  })
})

describe('pairedStats', () => {
  it('n=2 给均值与样本标准差', () => {
    expect(pairedStats([2, 4])).toEqual({
      mean: 3,
      noise: Math.SQRT2,
      n: 2,
      noiseUnestimated: false,
    })
  })
  it('n=1 给均值、噪声 0 且标未估计', () => {
    expect(pairedStats([50])).toEqual({ mean: 50, noise: 0, n: 1, noiseUnestimated: true })
  })
  it('n=0 全 null', () => {
    expect(pairedStats([])).toEqual({ mean: null, noise: null, n: 0, noiseUnestimated: false })
  })
})

describe('classifyHandoff', () => {
  it('无 headroom ⇒ unmeasurable，即使差值很大', () => {
    expect(classifyHandoff({ meanDiff: 99, noise: 0, n: 3, headroom: 'none' })).toBe('unmeasurable')
  })
  it('n=0 ⇒ unmeasurable', () => {
    expect(classifyHandoff({ meanDiff: null, noise: null, n: 0, headroom: 'ok' })).toBe(
      'unmeasurable',
    )
  })
  it('n=1 ⇒ inconclusive，即使差值很大', () => {
    expect(classifyHandoff({ meanDiff: 99, noise: 0, n: 1, headroom: 'ok' })).toBe('inconclusive')
  })
  it('过阈值 ⇒ better；反向过阈值 ⇒ not-better；中间 ⇒ inconclusive', () => {
    expect(classifyHandoff({ meanDiff: 20, noise: 0, n: 2, headroom: 'ok' })).toBe('better')
    expect(classifyHandoff({ meanDiff: -20, noise: 0, n: 2, headroom: 'ok' })).toBe('not-better')
    expect(classifyHandoff({ meanDiff: 19.9, noise: 0, n: 2, headroom: 'ok' })).toBe('inconclusive')
  })
  it('阈值随噪声抬升：噪声 10 ⇒ 阈值 20；噪声 20 ⇒ 阈值 40', () => {
    expect(classifyHandoff({ meanDiff: 30, noise: 20, n: 2, headroom: 'ok' })).toBe('inconclusive')
    expect(classifyHandoff({ meanDiff: 40, noise: 20, n: 2, headroom: 'ok' })).toBe('better')
  })
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd apps/cli && pnpm vitest run test/core/crsi-handoff.test.ts`
Expected: FAIL — 三个导出不存在。

- [ ] **Step 3: Implement**

`computeDamage`：遍历 evidence，`baseSeen > 0 && postSeen > 0` 时累加 `Math.max(0, basePass - postPass)`；没有任何可算题返回 `null`。
`pairedStats`：n=0 全 null；n=1 noise=0 且 `noiseUnestimated: true`；n>1 用 n−1 作分母。
`classifyHandoff`：`headroom === 'none'` 或 `n === 0`/`meanDiff === null` ⇒ `unmeasurable`；`n === 1` ⇒ `inconclusive`；否则 `threshold = computeMinEffect(noise ?? 0)`，按 `meanDiff` 与 ±threshold 比较。

- [ ] **Step 4: Run tests**

Run: `cd apps/cli && pnpm vitest run test/core/crsi-handoff.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/cli/src/core/crsi-handoff.ts apps/cli/test/core/crsi-handoff.test.ts
git commit -m "feat(crsi): add handoff paired stats and verdict"
```

---

### Task 3: 台账

**Files:**

- Modify: `apps/cli/src/core/crsi-handoff.ts`
- Modify: `apps/cli/test/core/crsi-handoff.test.ts`

**Interfaces:**

- Consumes: `miphamHome`（`./paths`）；`appendRegularFileSync`、`readRegularFileSync`（`../shared/regular-file`）。
- Produces:
  - `export interface HandoffPairReading { signalKey: string; measurable: boolean; reason?: 'proposal-null' | 'measure-null' | 'null-model'; deltaOld: number | null; deltaNew: number | null; diff: number | null; tokensOld: number | null; tokensNew: number | null; nullModel: 'passed' | 'failed' | 'untested'; damageOld: number | null; damageNew: number | null; damageDiff: number | null }`
  - `export interface HandoffRecord { id: string; timestamp: string; skillName: string; sinceCommit: string; oldLessons: { count: number; chars: number }; newLessons: { count: number; chars: number; dirty: boolean }; requested: number; eligible: number; measured: number; k: number; model?: string; budget?: number; budgetExhausted: boolean; headroom: Headroom; reason?: HandoffUnmeasurableReason; pairs: HandoffPairReading[]; aggregate: { meanDiff: number | null; noise: number | null; noiseUnestimated: boolean; minEffect: number | null; verdict: HandoffVerdict; tokensOld: number | null; tokensNew: number | null; tokenAccounting: 'full' | 'partial' | 'none'; damageOld: number | null; damageNew: number | null; damageDiff: number | null } }`
  - `export type HandoffUnmeasurableReason = 'identical-scaffold' | 'no-eligible-signals' | 'no-headroom' | 'all-pairs-unmeasurable' | 'budget-exhausted'`
  - `export function handoffPath(): string`
  - `export function appendHandoffRecord(record: HandoffRecord, path?: string): void`
  - `export function readHandoffs(path?: string): HandoffRecord[]`

- [ ] **Step 1: Write the failing tests**

```ts
describe('handoff 台账', () => {
  it('追加后可读回，坏行跳过', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'handoff-ledger-')), 'handoffs.jsonl')
    const rec = {
      id: '1',
      timestamp: 't',
      skillName: 'safe-coding',
      sinceCommit: 'abc',
    } as HandoffRecord
    appendHandoffRecord(rec, file)
    writeFileSync(file, readFileSync(file, 'utf-8') + 'not json\n')
    expect(readHandoffs(file).map((r) => r.id)).toEqual(['1'])
  })
  it('默认路径落在 ~/.mipham/crsi/handoffs.jsonl', () => {
    expect(handoffPath()).toMatch(/crsi[\\/]handoffs\.jsonl$/)
  })
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd apps/cli && pnpm vitest run test/core/crsi-handoff.test.ts`
Expected: FAIL — 导出不存在。

- [ ] **Step 3: Implement**

`handoffPath()` = `miphamHome('crsi', 'handoffs.jsonl')`；`appendHandoffRecord` 先 `mkdirSync(dirname(path), {recursive:true})`，再 `appendRegularFileSync(path, JSON.stringify(record) + '\n', { mode: 0o600 })`；`readHandoffs` 用 `readRegularFileSync`，逐行 `JSON.parse`，坏行跳过。

- [ ] **Step 4: Run tests**

Run: `cd apps/cli && pnpm vitest run test/core/crsi-handoff.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/cli/src/core/crsi-handoff.ts apps/cli/test/core/crsi-handoff.test.ts
git commit -m "feat(crsi): add handoff ledger"
```

---

### Task 4: 准备阶段（git 旧版、信号、任务）

**Files:**

- Modify: `apps/cli/src/core/crsi-handoff.ts`
- Modify: `apps/cli/test/core/crsi-handoff.test.ts`

**Interfaces:**

- Consumes: `LESSONS_FILE`、`collectSkillFiles`（`./crsi-producer`）；`resolveSkillName`、`loadPerformanceTasks`、`PerformanceTask`（`./task-performance`）；`readSignals`（`./crsi-inbox`）；`execFileSync`（`node:child_process`）。
- Produces:
  - `export interface LessonsAtRef { content: string | null; error?: string }`
  - `export interface PreparedHandoff { root: string; skillName: string; sinceCommit: string; targetFile: string; oldContent: string | null; newContent: string; oldBlock: string; newBlock: string; identical: boolean; oldLessons: { count: number; chars: number }; newLessons: { count: number; chars: number; dirty: boolean }; eligible: CrsiSignal[]; requested: number; tasks: PerformanceTask[] }`
  - `export type PrepareResult = { ok: true; prepared: PreparedHandoff } | { ok: false; error: string }`
  - `export function resolveHandoffTarget(root: string, skillName: string): { ok: true; filePath: string; content: string } | { ok: false; error: string }`
  - `export function readLessonsAt(root: string, commit: string): LessonsAtRef`
  - `export function prepareHandoff(input: { root: string; skillName: string; targetFile: string; sinceCommit: string; requested: number; deps?: { readLessonsAt?: typeof readLessonsAt; readSignals?: typeof readSignals; isDirty?: (root: string, path: string) => boolean } }): PrepareResult`

- [ ] **Step 1: Write the failing tests**

```ts
describe('resolveHandoffTarget', () => {
  it('按 frontmatter name 精确匹配；找不到返回错误', () => {
    // 在临时 root 下造 apps/cli/skills/standard/safe-coding.SKILL.md（name: safe-coding）
    // 期望 ok:true 且 filePath 指向该文件；skillName='nope' ⇒ ok:false
  })
})

describe('prepareHandoff', () => {
  const base = {
    root: '/r',
    skillName: 'safe-coding',
    targetFile: 'apps/cli/skills/standard/safe-coding.SKILL.md',
    sinceCommit: 'abc',
    requested: 3,
  }

  it('旧版文件在父提交不存在 ⇒ 空块（合法），不是错误', () => {
    const got = prepareHandoff({
      ...base,
      deps: {
        readLessonsAt: () => ({ content: null }),
        readSignals: () => [],
        isDirty: () => false,
      },
    })
    expect(got.ok).toBe(true)
    if (got.ok) expect(got.prepared.oldBlock).toBe('')
  })

  it('git 读取报错 ⇒ ok:false，不静默当空', () => {
    const got = prepareHandoff({
      ...base,
      deps: { readLessonsAt: () => ({ content: null, error: 'bad commit' }) },
    })
    expect(got).toEqual({ ok: false, error: 'bad commit' })
  })

  it('两版常驻块逐字相同 ⇒ identical:true', () => {
    // 旧版与新版都是同一条 warning 教训（warning 不进常驻块）⇒ 两块都为空
    // 期望 prepared.identical === true
  })

  it('该 skill 没有绑定 gate 题 ⇒ ok:false，并列出可测 skill', () => {
    const got = prepareHandoff({
      ...base,
      skillName: 'code-review',
      deps: {
        readLessonsAt: () => ({ content: null }),
        readSignals: () => [],
        isDirty: () => false,
      },
    })
    expect(got.ok).toBe(false)
    if (!got.ok) expect(got.error).toContain('safe-coding')
  })
})

describe('readLessonsAt（默认 git 实现）', () => {
  it('坏 commit / 根提交 / 文件缺席 / 正常四种形态分开', () => {
    // 用 vi.mock('node:child_process') 控制 execFileSync：
    // cat-file -e <sha>^{commit} 抛 ⇒ error
    // rev-parse --verify <sha>^^{commit} 抛 ⇒ error
    // cat-file -e <sha>^:apps/cli/crsi-lessons.md 抛 ⇒ { content: null }（不是 error）
    // git show 成功 ⇒ { content: '...' }
  })
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd apps/cli && pnpm vitest run test/core/crsi-handoff.test.ts`
Expected: FAIL — 导出不存在。

- [ ] **Step 3: Implement**

`readLessonsAt` 按 §8.2 的四步 git 检查实现（`cat-file -e` 校验提交、`rev-parse --verify <sha>^^{commit}` 校验父提交、`cat-file -e <sha>^:path` 判断文件缺席、`git show` 取内容），每步 `execFileSync(..., { cwd: root, timeout: 5000, encoding: 'utf-8' })` 并捕获。
`resolveHandoffTarget`：`collectSkillFiles(root)` → 逐个读文件、`resolveSkillName(filePath, content) === skillName`；0 个或多个返回错误。
`prepareHandoff`：读旧版（错误则 `ok:false`）、读工作树新版（`readFileSync(join(root, LESSONS_FILE))`，缺失则 `ok:false`）、`renderLessonsBlock` 两版（`oldLessons/newLessons` 的 `count` = `selectResidentLessons(...).resident.length`，`chars` = 块长）、`identical = oldBlock === newBlock`、`selectEligibleSignals`、`loadPerformanceTasks().filter(t => t.skill === skillName)`（空则 `ok:false` 并列出 `[...new Set(all.map(t => t.skill))]`），`dirty` 走注入或默认 `git status --porcelain -- path`。

- [ ] **Step 4: Run tests**

Run: `cd apps/cli && pnpm vitest run test/core/crsi-handoff.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/cli/src/core/crsi-handoff.ts apps/cli/test/core/crsi-handoff.test.ts
git commit -m "feat(crsi): add handoff preparation"
```

---

### Task 5: 运行阶段（两臂、预算、headroom、聚合）

**Files:**

- Modify: `apps/cli/src/core/crsi-handoff.ts`
- Modify: `apps/cli/test/core/crsi-handoff.test.ts`

**Interfaces:**

- Consumes: `produceProseProposal`、`ProseTargetContextProvider`（`./crsi-producer`）；`measureSkillDeltaRepeated`、`SkillDeltaSample`（`./task-performance`）；`buildImprovementReport`、`normalizeProblemKey`、`renderSimBlock`、`readImprovements`（`./improvement-track`）；`randomUUID`（`node:crypto`）。
- Produces:
  - `export interface HandoffRunOptions { k: number; budget?: number; model?: string; now: string; deps?: { produce?: typeof produceProseProposal; measure?: typeof measureSkillDeltaRepeated } }`
  - `export async function runHandoff(prepared: PreparedHandoff, llm: Llm, opts: HandoffRunOptions): Promise<HandoffRecord>`

- [ ] **Step 1: Write the failing tests（用注入的 produce/measure，不调真 LLM）**

```ts
const sample = (
  base: number[],
  post: number[],
  evidence?: TaskEvidence[],
  tokens = 10,
): SkillDeltaSample => ({
  skillName: 'safe-coding',
  baselineScores: base,
  postScores: post,
  baselineTokens: base.map(() => tokens),
  postTokens: post.map(() => tokens),
  ...(evidence ? { taskEvidence: evidence } : {}),
})

const prepared = (over: Partial<PreparedHandoff> = {}): PreparedHandoff => ({
  root: '/r',
  skillName: 'safe-coding',
  sinceCommit: 'abc',
  targetFile: 'apps/cli/skills/standard/safe-coding.SKILL.md',
  oldContent: '## a: x\n- 严重度: critical\n- 建议: s\n',
  newContent: '## a: x\n- 严重度: critical\n- 建议: s\n\n## b: y\n- 严重度: critical\n- 建议: t\n',
  oldBlock: 'OLD',
  newBlock: 'NEW',
  identical: false,
  oldLessons: { count: 1, chars: 10 },
  newLessons: { count: 2, chars: 20, dirty: false },
  eligible: [{ category: 'p', title: 'c', suggestion: 's', evidence: [] }],
  requested: 1,
  tasks: [{ id: 't1' } as PerformanceTask],
  ...over,
})

it('两臂都更高、headroom 存在 ⇒ better', async () => {
  const measure = vi
    .fn()
    .mockResolvedValueOnce(
      sample([50], [50], [{ id: 't1', basePass: 0, baseSeen: 1, postPass: 0, postSeen: 1 }]),
    )
    .mockResolvedValueOnce(
      sample([50], [70], [{ id: 't1', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 }]),
    )
  const produce = vi
    .fn()
    .mockResolvedValue({ filePath: 'f', originalContent: 'o', newContent: 'n', description: 'd' })
  const rec = await runHandoff(prepared(), {} as Llm, {
    k: 1,
    now: 't',
    deps: { produce, measure },
  })
  expect(rec.aggregate.verdict).toBe('better')
})

const two = (): PreparedHandoff =>
  prepared({
    eligible: [
      { category: 'p', title: 'c', suggestion: 's', evidence: [] },
      { category: 'p', title: 'd', suggestion: 's', evidence: [] },
    ],
    requested: 2,
  })
const ev = (base: [number, number], post: [number, number]) => [
  { id: 't1', basePass: base[0], baseSeen: 1, postPass: post[0], postSeen: 1 },
  { id: 't2', basePass: base[1], baseSeen: 1, postPass: post[1], postSeen: 1 },
]

it('两臂相同 ⇒ inconclusive', async () => {
  const measure = vi.fn().mockResolvedValue(sample([50], [50], ev([0, 1], [0, 1])))
  const rec = await runHandoff(two(), {} as Llm, {
    k: 1,
    now: 't',
    deps: {
      produce: vi
        .fn()
        .mockResolvedValue({
          filePath: 'f',
          originalContent: 'o',
          newContent: 'n',
          description: 'd',
        }),
      measure,
    },
  })
  expect(rec.aggregate.verdict).toBe('inconclusive')
})

it('基线每题全过 ⇒ no-headroom，且伤害差仍记录', async () => {
  const measure = vi.fn().mockResolvedValue(sample([100], [50], ev([1, 1], [0, 1])))
  const rec = await runHandoff(two(), {} as Llm, {
    k: 1,
    now: 't',
    deps: {
      produce: vi
        .fn()
        .mockResolvedValue({
          filePath: 'f',
          originalContent: 'o',
          newContent: 'n',
          description: 'd',
        }),
      measure,
    },
  })
  expect(rec.aggregate.verdict).toBe('unmeasurable')
  expect(rec.reason).toBe('no-headroom')
  expect(rec.aggregate.damageNew).toBeGreaterThan(0)
})

it('一臂测量 null ⇒ 该对排除；0 对 ⇒ unmeasurable', async () => {
  const measure = vi
    .fn()
    .mockResolvedValueOnce(sample([50], [50], ev([0, 1], [0, 1])))
    .mockResolvedValueOnce(null)
  const rec = await runHandoff(prepared(), {} as Llm, {
    k: 1,
    now: 't',
    deps: {
      produce: vi
        .fn()
        .mockResolvedValue({
          filePath: 'f',
          originalContent: 'o',
          newContent: 'n',
          description: 'd',
        }),
      measure,
    },
  })
  expect(rec.pairs[0]?.reason).toBe('measure-null')
  expect(rec.aggregate.verdict).toBe('unmeasurable')
})

it('空模型闸 failed ⇒ 该对排除', async () => {
  const bad = { ...sample([50], [50], ev([0, 1], [0, 1])), nullModelPassed: 1, nullModelTotal: 4 }
  const rec = await runHandoff(prepared(), {} as Llm, {
    k: 1,
    now: 't',
    deps: {
      produce: vi
        .fn()
        .mockResolvedValue({
          filePath: 'f',
          originalContent: 'o',
          newContent: 'n',
          description: 'd',
        }),
      measure: vi.fn().mockResolvedValue(bad),
    },
  })
  expect(rec.pairs[0]?.reason).toBe('null-model')
})

it('eligible=0 ⇒ no-eligible-signals，零次 produce', async () => {
  const produce = vi.fn()
  const rec = await runHandoff(prepared({ eligible: [] }), {} as Llm, {
    k: 1,
    now: 't',
    deps: { produce, measure: vi.fn() },
  })
  expect(rec.reason).toBe('no-eligible-signals')
  expect(produce).not.toHaveBeenCalled()
})

it('identical ⇒ identical-scaffold，零次 produce/measure', async () => {
  const produce = vi.fn()
  const measure = vi.fn()
  const rec = await runHandoff(prepared({ identical: true }), {} as Llm, {
    k: 1,
    now: 't',
    deps: { produce, measure },
  })
  expect(rec.reason).toBe('identical-scaffold')
  expect(produce).not.toHaveBeenCalled()
  expect(measure).not.toHaveBeenCalled()
})

it('预算在第二对前用尽 ⇒ pairsMeasured=1, budgetExhausted', async () => {
  const measure = vi.fn().mockResolvedValue(sample([50], [50], ev([0, 1], [0, 1])))
  const rec = await runHandoff(two(), {} as Llm, {
    k: 1,
    budget: 1,
    now: 't',
    deps: {
      produce: vi
        .fn()
        .mockResolvedValue({
          filePath: 'f',
          originalContent: 'o',
          newContent: 'n',
          description: 'd',
        }),
      measure,
    },
  })
  expect(rec.measured).toBe(1)
  expect(rec.budgetExhausted).toBe(true)
})

it('把 damage 改成任意数，verdict 不变（伤害差永不进判定）', async () => {
  const runWith = async (evidence: TaskEvidence[]) => {
    const measure = vi
      .fn()
      .mockResolvedValueOnce(sample([50], [50], evidence))
      .mockResolvedValueOnce(sample([50], [80], evidence))
      .mockResolvedValueOnce(sample([50], [50], evidence))
      .mockResolvedValueOnce(sample([50], [80], evidence))
    const rec = await runHandoff(two(), {} as Llm, {
      k: 1,
      now: 't',
      deps: {
        produce: vi
          .fn()
          .mockResolvedValue({
            filePath: 'f',
            originalContent: 'o',
            newContent: 'n',
            description: 'd',
          }),
        measure,
      },
    })
    return { verdict: rec.aggregate.verdict, damage: rec.aggregate.damageNew }
  }
  const clean = await runWith(ev([0, 1], [0, 1]))
  const damaged = await runWith(ev([1, 0], [0, 0]))
  expect(clean.verdict).toBe('better')
  expect(damaged.verdict).toBe('better')
  expect(clean.damage).toBe(0)
  expect(damaged.damage).toBeGreaterThan(0)
})

it('token 部分缺失 ⇒ tokens null，tokenAccounting 降级', async () => {
  const noTokens = {
    skillName: 'safe-coding',
    baselineScores: [50],
    postScores: [80],
    taskEvidence: ev([0, 1], [0, 1]),
  }
  const rec = await runHandoff(prepared(), {} as Llm, {
    k: 1,
    now: 't',
    deps: {
      produce: vi
        .fn()
        .mockResolvedValue({
          filePath: 'f',
          originalContent: 'o',
          newContent: 'n',
          description: 'd',
        }),
      measure: vi.fn().mockResolvedValue(noTokens),
    },
  })
  expect(rec.aggregate.tokensOld).toBeNull()
  expect(rec.aggregate.tokenAccounting).toBe('none')
})

it('源码不含合并闸/待批准状态的引用（结构性守卫）', () => {
  const src = readFileSync(join(import.meta.dirname, '../../src/core/crsi-handoff.ts'), 'utf-8')
  expect(src).not.toMatch(/crsi-modify|approvePending|setPendingVerdict|setPendingProbation/)
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd apps/cli && pnpm vitest run test/core/crsi-handoff.test.ts`
Expected: FAIL — `runHandoff` 不存在。

- [ ] **Step 3: Implement**

顺序：

1. `identical` ⇒ 返回 `unmeasurable (identical-scaffold)`，`pairs: []`。
2. `eligible.length === 0` ⇒ `no-eligible-signals`。
3. 建一次 `targetOf`（`renderSimBlock(readImprovements(), undefined, { model: opts.model, skill: prepared.skillName })` + `taskIds: prepared.tasks.map(t => t.id)`），两臂共用。
4. 逐信号：预算检查（`spent >= budget` 则停）→ 两臂 `produce` → 任一 null 记 `proposal-null` → `measure` → 任一 null 记 `measure-null` → `buildImprovementReport` 取 `deltaMean`、`nullModelGate` → 任一 `failed` 记 `null-model` → 记 tokens（两数组都在才求和，否则 null）与 damage → `diff = deltaNew - deltaOld`。
5. 可计对 = 两臂可测且 nullModel 非 failed。
6. headroom：可计对的 `taskEvidence`（两臂）里，任一题 `postSeen/baseSeen > 0` 且 `pass < seen` ⇒ `ok`；全 `pass === seen` ⇒ `none`；无证据 ⇒ `unknown`。
7. `pairedStats(diffs)` → `classifyHandoff`；`reason`：`headroom==='none'` ⇒ `no-headroom`；`n===0` ⇒ `budgetExhausted ? 'budget-exhausted' : 'all-pairs-unmeasurable'`；否则无。
8. token 记账：可计对里两臂 token 都齐 ⇒ `full`；部分齐 ⇒ `partial`；全缺或 0 对 ⇒ `none`。两臂 token 合计只在全部可计对都齐时给数，否则 null；damage 合计同理（任一缺失 ⇒ 合计 null）。
9. `id: randomUUID()`、`timestamp: opts.now`。

- [ ] **Step 4: Run tests**

Run: `cd apps/cli && pnpm vitest run test/core/crsi-handoff.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/cli/src/core/crsi-handoff.ts apps/cli/test/core/crsi-handoff.test.ts
git commit -m "feat(crsi): run handoff pairs and aggregate ignition evidence"
```

---

### Task 6: 报告与预览渲染

**Files:**

- Modify: `apps/cli/src/core/crsi-handoff.ts`
- Modify: `apps/cli/test/core/crsi-handoff.test.ts`

**Interfaces:**

- Produces:
  - `export function renderHandoffReport(record: HandoffRecord): string`
  - `export function renderHandoffPreview(prepared: PreparedHandoff, k: number): string`

- [ ] **Step 1: Write the failing tests**

```ts
it('报告包含判定、覆盖、无 headroom 说明、伤害差标注与不拦合并', () => {
  const rec = /* unmeasurable/no-headroom，2 对，damage 1/2 */
  const text = renderHandoffReport(rec)
  expect(text).toContain('no-headroom')
  expect(text).toContain('伤害差（非点火证据）')
  expect(text).toContain('不拦合并')
  expect(text).toContain('requested 2')
})
it('预览给出估算调用数且声明未调用 LLM', () => {
  const text = renderHandoffPreview(prepared(), 5)
  expect(text).toContain('dry-run')
  expect(text).toContain('调用')
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd apps/cli && pnpm vitest run test/core/crsi-handoff.test.ts`
Expected: FAIL。

- [ ] **Step 3: Implement**

报告骨架按设计 §8.7：标题行、两版条数/字符、覆盖（requested/eligible/measured）、逐对行（不可测的写 reason）、均值差/噪声/阈值/判定、伤害差单独一行并标注「非点火证据」、结尾说明「better 才构成点火证据；本读数不拦合并」。`reason` 存在时打印其原因。预览打印两版块比较、eligible 的 signalKey、题数与 `≈ requested × 2 × (2k×题数 + 1)` 次调用，并声明未调用 LLM、未写台账。

- [ ] **Step 4: Run tests**

Run: `cd apps/cli && pnpm vitest run test/core/crsi-handoff.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/cli/src/core/crsi-handoff.ts apps/cli/test/core/crsi-handoff.test.ts
git commit -m "feat(crsi): render handoff report and preview"
```

---

### Task 7: CLI 接线 + 公开面计数

**Files:**

- Modify: `apps/cli/src/ui/commands.ts`（handler + 三处注册 + `/crsi` 帮助）
- Create: `apps/cli/test/ui/crsi-handoff.test.ts`
- Modify: `packages/shared/package-info.json`、`packages/shared/src/package-info.ts`、`apps/cli/src/shared/package-info.ts`（`bun run scripts/sync-counts.ts` 产出）
- Modify: `packages/shared/src/i18n/locales/zh-CN.json`、`en-US.json`（`web.features.slash_commands` 的 150 → 151）
- Modify: `apps/telemetry/src/allowlist.json`（`UPDATE_TELEMETRY_ALLOWLIST=1` 重生成）
- Modify: `apps/cli/CLAUDE.md`（CRSI 段与 `/crsi` 命令列表）

**Interfaces:**

- Consumes: Task 1–6 的全部导出；`readProbations`、`LESSONS_FILE`、`measurementModel`。
- Produces: `registry.set('/crsi handoff', crsiHandoffCmd)`；命令标签进入 `getCommandLabelNames()`。

- [ ] **Step 1: Write the failing CLI tests**

按 `test/ui/crsi-bench-capture.test.ts` 的模式，用 `vi.mock('../../src/core/crsi-handoff', ...)` 控制 `resolveHandoffTarget/prepareHandoff/runHandoff/appendHandoffRecord/renderHandoffReport/renderHandoffPreview/handoffPath`，并 mock `../../src/core/probation` 的 `readProbations`：

```ts
it('缺 --skill ⇒ 用法提示，不调用 prepare', async () => {
  const { content } = await handoff()(mkCtx(), [])
  expect(content).toContain('--skill')
  expect(prepare).not.toHaveBeenCalled()
})
it('未知 skill ⇒ 明确错误，不调用 prepare', async () => {
  resolveTarget.mockReturnValue({ ok: false, error: '未找到 skill: nope' })
  const { content } = await handoff()(mkCtx(), ['--skill', 'nope'])
  expect(content).toContain('未找到')
  expect(prepare).not.toHaveBeenCalled()
})
it('无 --since 且 probation 无 lessons 记录 ⇒ 报错且不 append', async () => {
  readProbations.mockReturnValue([
    { filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md', commitHash: 'x' },
  ])
  const { content } = await handoff()(mkCtx(), ['--skill', 'safe-coding'])
  expect(content).toContain('--since')
  expect(append).not.toHaveBeenCalled()
})
it('--dry-run ⇒ 只预览，不 run、不 append', async () => {
  const { content } = await handoff()(mkCtx(), ['--skill', 'safe-coding', '--dry-run'])
  expect(content).toContain('dry-run')
  expect(run).not.toHaveBeenCalled()
  expect(append).not.toHaveBeenCalled()
})
it('默认 k=5、signals=3；成功后 append 并渲染报告', async () => {
  const { content } = await handoff()(mkCtx(), ['--skill', 'safe-coding'])
  expect(run).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    expect.objectContaining({ k: 5 }),
  )
  expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ requested: 3 }))
  expect(append).toHaveBeenCalledTimes(1)
  expect(content).toContain('台账')
})
it('eligible=0 的读数仍追加台账（错误才不追加）', async () => {
  run.mockResolvedValue({
    pairs: [],
    aggregate: { verdict: 'unmeasurable' },
    reason: 'no-eligible-signals',
  })
  await handoff()(mkCtx(), ['--skill', 'safe-coding'])
  expect(append).toHaveBeenCalledTimes(1)
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd apps/cli && pnpm vitest run test/ui/crsi-handoff.test.ts`
Expected: FAIL — `/crsi handoff` 未注册。

- [ ] **Step 3: Implement the handler and registration**

`crsiHandoffCmd`：解析 `--skill/--since/--signals/--k/--budget/--dry-run`（数值 `>=1`）；root 用 `execSync('git rev-parse --show-toplevel', {timeout:5000, encoding:'utf-8'}).trim()`，失败回退 `process.cwd()`；`resolveHandoffTarget(root, skillName)`；since 缺省 = `readProbations().filter(r => r.filePath === LESSONS_FILE).at(-1)?.commitHash`；`prepareHandoff(...)`；`--dry-run` 返回预览；否则 `runHandoff(prepared, llm, { k, budget, model: measurementModel(ctx), now: new Date().toISOString() })` → `appendHandoffRecord(record)` → 报告 + `台账: ${handoffPath()}`。
三处注册：`registry.set('/crsi handoff', crsiHandoffCmd)`（紧随 `/crsi bench`）、命令分类映射 `'/crsi handoff': 'Tools & Skills'`、描述映射一行。`/crsi` 帮助列表若枚举了子命令，同处补一行。

- [ ] **Step 4: Sync counts, locales, allowlist**

```bash
cd apps/cli && bun run scripts/sync-counts.ts
cd apps/cli && UPDATE_TELEMETRY_ALLOWLIST=1 pnpm vitest run test/integrity/telemetry-contract.test.ts
```

把 `packages/shared/src/i18n/locales/{zh-CN,en-US}.json` 的 `web.features.slash_commands.title/desc` 里 `150` 改成同步后的实际命令数。

- [ ] **Step 5: Run the CLI tests + count/integrity guards**

Run: `cd apps/cli && pnpm vitest run test/ui/crsi-handoff.test.ts test/integrity/published-counts.test.ts test/integrity/telemetry-contract.test.ts test/integrity/web-i18n-surface.test.ts`
Expected: PASS。

- [ ] **Step 6: Update CLAUDE.md's CRSI section and command list**

在 `apps/cli/CLAUDE.md` 的 CRSI 段加 handoff 一段（四态、成本公式、no-headroom/damage 语义、不拦合并），`/crsi` 命令列表加 `handoff`。测试计数留到 Task 8。

- [ ] **Step 7: Commit**

```bash
git add apps/cli/src/ui/commands.ts apps/cli/test/ui/crsi-handoff.test.ts apps/cli/CLAUDE.md packages/shared/package-info.json packages/shared/src/package-info.ts apps/cli/src/shared/package-info.ts packages/shared/src/i18n/locales apps/telemetry/src/allowlist.json
git commit -m "feat(crsi): add /crsi handoff command and sync public counts"
```

---

### Task 8: 全量验证与文档计数

**Files:**

- Modify: `apps/cli/CLAUDE.md`（头部测试数、测试表 `core` 行与合计行）
- Modify: `packages/shared/package-info.json`、`packages/shared/src/package-info.ts`、`apps/cli/src/shared/package-info.ts`（测试数）

**Interfaces:** 无新增导出。

- [ ] **Step 1: Run the full suite**

Run: `cd apps/cli && pnpm test`
Expected: 全绿；记下 passed/skipped/文件数。

- [ ] **Step 2: Produce the coverage report and sync test counts**

Run: `cd apps/cli && pnpm coverage`
Run: `cd apps/cli && bun run scripts/sync-counts.ts --test-report coverage/vitest-report.json`
Expected: 三份 package-info 的 `TEST_COUNT` 更新。

- [ ] **Step 3: Update CLAUDE.md's test numbers and table**

把头部 `测试：…` 行、测试表 `core` 行与 `ui` 行的文件数/测试数、`**合计**` 行的数字改成上一步报告的实际值（passed + skipped 的切分按套件输出）。

- [ ] **Step 4: Verify the table**

Run: `cd apps/cli && bun run scripts/sync-counts.ts --check-table --test-report coverage/vitest-report.json`
Expected: 无输出、exit 0。

- [ ] **Step 5: Typecheck / lint / format / integrity**

Run: `cd apps/cli && pnpm typecheck && pnpm lint`
Run: `pnpm format:check`（仓库根）
Run: `cd apps/cli && pnpm vitest run test/integrity`
Expected: 全绿。

- [ ] **Step 6: Commit**

```bash
git add apps/cli/CLAUDE.md packages/shared/package-info.json packages/shared/src/package-info.ts apps/cli/src/shared/package-info.ts
git commit -m "docs(crsi): sync handoff test counts in live docs"
```

---

## Self-Review

- **Spec coverage:** 定义/目标/非目标/反目标（Task 1–6 的测试钉住 null 与 no-headroom）；输入与资格（Task 4）；单对实验（Task 5）；聚合判定（Task 2/5）；预算（Task 5）；台账（Task 3）；CLI（Task 7）；保护与完整性（Task 1/8）；文档（Task 7/8）。
- **Type consistency:** `Headroom`、`HandoffVerdict`、`HandoffUnmeasurableReason`、`HandoffPairReading`、`HandoffRecord`、`PreparedHandoff`、`PrepareResult` 在 Task 1/3/4/5 定义一次，后续引用不改名。
- **Review Focus:** 饱和电池（Task 5 测试）、token 缺失（Task 5）、块相同（Task 4/5）、泄漏（Task 1）、单对失败（Task 5）各有测试。
- **已知边界:** Task 7 的计数同步依赖 registry 真实长度；不要手写数字。Task 8 的测试总数只能由真套件报告给出。
