import { describe, it, expect, afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { execSync } from 'node:child_process'
import { CrsiSandbox } from '../../src/core/crsi-sandbox'
import { LESSONS_FILE } from '../../src/core/crsi-producer'
import {
  runCrsiModification,
  approvePending,
  rejectPending,
  hasPending,
  setPendingDecisionTarget,
  setPendingProbation,
  getPendingDecisionTarget,
} from '../../src/core/crsi-modify'
import {
  getPendingVerdict,
  readDecisions,
  setPendingVerdict,
} from '../../src/core/improvement-track'
import type { CrsiProposal } from '../../src/core/crsi-modify'
import { appendEvalScore, runEval } from '../../src/core/eval-harness'
import {
  startDirection,
  recordDirectionAttempt,
  readDirections,
  directionsPath,
} from '../../src/core/crsi-direction'
import {
  appendExposure,
  createExposureRecord,
  exposureLedgerPath,
} from '../../src/core/crsi-exposure'
import { probationPath, readProbations } from '../../src/core/probation'

// Isolate the sandbox report dir (matching crsi-sandbox.test.ts).
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    homedir: () => `${actual.tmpdir()}/mipham-test-crsi-modify`,
  }
})

// Repo-root-relative path inside the worktree (worktree = full monorepo copy).
const WORKTREE_FILE = 'apps/cli/README.md'

/**
 * 夹具是一棵**自建的临时仓库**（同 `crsi-sandbox.test.ts` 的理由）：
 * `CrsiSandbox` 只接受「自己那棵工作树的根」，而进程 cwd 是 `apps/cli`（真仓库的子目录）
 * ⇒ 拿 cwd 构造会被形状闸拒绝；更要紧的是，此前这些 `createWorktree()` 全都在**真仓库**
 * 上建 worktree / 建分支，那是本文件不该有的副作用。
 */
function initSandboxRepo(): string {
  // realpathSync：macOS 的 /var 是指向 /private/var 的链接，而 git 回的是物理路径。
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'crsi-modify-repo-')))
  mkdirSync(join(root, 'apps', 'cli'), { recursive: true })
  writeFileSync(join(root, WORKTREE_FILE), 'crsi-modify fixture body\n')
  // 组件一致性闸（P1b）的正向对照：lessons 来源必须能改到 lessons 文件。
  writeFileSync(join(root, LESSONS_FILE), '## 既有教训\n')
  const git = (args: string) => execSync(`git ${args}`, { cwd: root, stdio: 'ignore' })
  git('init -q')
  git('config user.email crsi-modify@test.invalid')
  git('config user.name crsi-modify-test')
  // 关掉签名，否则继承本机的 commit.gpgsign 会去要钥匙。
  git('config commit.gpgsign false')
  git('add -A')
  git('commit -q -m fixture')
  return root
}

let sandboxRepo: string

beforeAll(() => {
  sandboxRepo = initSandboxRepo()
})

afterAll(() => {
  rmSync(sandboxRepo, { recursive: true, force: true })
})

beforeEach(() => {
  // 清空 rewards 日志，避免跨运行残留的旧分数（如 gap 表上线前的 100）触发假退化。
  rmSync(join(homedir(), '.mipham', 'crsi', 'eval-scores.jsonl'), { force: true })
  rmSync(join(homedir(), '.mipham', 'crsi', 'decisions.jsonl'), { force: true })
  rmSync(directionsPath(), { force: true })
  rmSync(exposureLedgerPath(), { force: true })
  rmSync(probationPath(), { force: true })
  setPendingVerdict(null)
})

afterEach(() => {
  // 安全清理：reject = 回滚 worktree，不触碰真实仓库。
  if (hasPending()) rejectPending()
})

describe('runCrsiModification', () => {
  it('新一次修改作废旧测量 —— 进程退出后残留的 pending-verdict 不得判新候选', async () => {
    // 真实场景：上一进程测量完、未批准就退出；pendingSandbox 是内存单例（新进程为 null），
    // 但 pending-verdict.json 还在磁盘上。若不清，新候选会被旧测量（含方向性计数）判掉。
    setPendingVerdict('improved', { fixedSeparated: 1, brokenSeparated: 5 })
    const sandbox = new CrsiSandbox(sandboxRepo)
    const result = await runCrsiModification(
      {
        description: 'blocked',
        filePath: 'apps/cli/test/foo.test.ts',
        newContent: '{}',
        blastRadius: ['apps/cli/test/foo.test.ts'],
      },
      sandbox,
    )
    expect(result.phase).toBe('failed')
    expect(getPendingVerdict()).toBeNull()
  })

  it('rejects protected paths without running tests', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    const result = await runCrsiModification(
      {
        description: 'blocked',
        filePath: 'apps/cli/test/foo.test.ts',
        newContent: '{}',
        blastRadius: ['apps/cli/test/foo.test.ts'],
      },
      sandbox,
    )
    expect(result.phase).toBe('failed')
    expect(result.error).toContain('Protected path')
    expect(hasPending()).toBe(false)
  })

  it('tests pass → phase passed + diff + pending', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: true,
      totalTests: 0,
      failedTests: 0,
      output: '',
    })
    const result = await runCrsiModification(
      {
        description: 'safe change',
        filePath: WORKTREE_FILE,
        newContent: 'crsi-modify-test\n',
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
    )
    expect(result.phase).toBe('passed')
    expect(result.diff).toContain('crsi-modify-test')
    expect(hasPending()).toBe(true)
  })

  it('tests fail → phase failed + auto-rollback (no pending)', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: false,
      totalTests: 1,
      failedTests: 1,
      output: '',
    })
    const result = await runCrsiModification(
      {
        description: 'failing',
        filePath: WORKTREE_FILE,
        newContent: '{}',
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
    )
    expect(result.phase).toBe('failed')
    expect(hasPending()).toBe(false)
  })

  it('tests fail → the sandbox output rides along in `error`', async () => {
    // 此前这里返回的 error 是空串，用户只看到「❌ 修改未通过（phase: failed）。」
    // 而没有一行原因 —— 真实运行（2026-11-25）里那条原因正是
    // `sh: vitest: command not found`，被吞掉后无从修复。
    const sandbox = new CrsiSandbox(sandboxRepo)
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: false,
      totalTests: 1,
      failedTests: 1,
      output: 'sh: vitest: command not found\nERR_PNPM_RECURSIVE_RUN_FIRST_FAIL',
    })
    const result = await runCrsiModification(
      {
        description: 'failing',
        filePath: WORKTREE_FILE,
        newContent: '{}',
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
    )
    expect(result.phase).toBe('failed')
    expect(result.error).toContain('vitest: command not found')
    expect(hasPending()).toBe(false)
  })

  it('rejects a proposal without declared blast radius (完整覆盖闸)', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    const result = await runCrsiModification(
      { description: 'no blast radius', filePath: WORKTREE_FILE, newContent: '{}' },
      sandbox,
    )
    expect(result.phase).toBe('failed')
    expect(result.error).toContain('blast radius')
    expect(hasPending()).toBe(false)
  })

  it('custom rewardFn low score → gate rolls back (regression)', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: true,
      totalTests: 0,
      failedTests: 0,
      output: '',
    })
    appendEvalScore('custom-reward', { score: 90, passed: 9, total: 10 })
    const result = await runCrsiModification(
      {
        description: 'regress',
        filePath: WORKTREE_FILE,
        newContent: '{}',
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
      {
        rewardFn: {
          name: 'custom-reward',
          description: 'test',
          evaluate: () => ({ total: 10, passed: 0, score: 0, failures: ['all'] }),
        },
      },
    )
    expect(result.phase).toBe('failed')
    expect(result.error).toContain('Reward regression')
    expect(hasPending()).toBe(false)
  })

  it('custom rewardFn score >= last → passes (no regression)', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: true,
      totalTests: 0,
      failedTests: 0,
      output: '',
    })
    appendEvalScore('custom-reward', { score: 50, passed: 5, total: 10 })
    const result = await runCrsiModification(
      {
        description: 'good',
        filePath: WORKTREE_FILE,
        newContent: '{}',
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
      {
        rewardFn: {
          name: 'custom-reward',
          description: 'test',
          evaluate: () => ({ total: 10, passed: 8, score: 80, failures: ['a', 'b'] }),
        },
      },
    )
    expect(result.phase).toBe('passed')
    expect(hasPending()).toBe(true)
  })

  // ── GUARD 方向性非回归门（2611.23476） ──
  // 有逐契约历史且契约集合未变时，判定看「收益是否超过回归」而不是标量分数。
  const passTests = (sandbox: CrsiSandbox) =>
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: true,
      totalTests: 0,
      failedTests: 0,
      output: '',
    })

  const runWith = (sandbox: CrsiSandbox, name: string, results: Array<Record<string, unknown>>) =>
    runCrsiModification(
      {
        description: 'gate',
        filePath: WORKTREE_FILE,
        newContent: '{}',
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
      {
        rewardFn: {
          name,
          description: 'test',
          evaluate: () => ({
            total: results.length,
            passed: results.filter((r) => r.passed === true).length,
            score: Math.round(
              (results.filter((r) => r.passed === true).length / results.length) * 100,
            ),
            failures: [],
            results: results as never,
          }),
        },
      },
    )

  it('方向性闸：修好 1 条、弄坏 1 条 ⇒ 拒（标量分数同分，旧闸会放行）', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    passTests(sandbox)
    appendEvalScore('dir-equal', {
      score: 50,
      passed: 1,
      total: 2,
      results: [
        { id: 'a', description: 'a', passed: false },
        { id: 'b', description: 'b', passed: true },
      ],
    })
    const result = await runWith(sandbox, 'dir-equal', [
      { id: 'a', description: 'a', passed: true },
      { id: 'b', description: 'b', passed: false },
    ])
    expect(result.phase).toBe('failed')
    expect(result.error).toContain('Directional regret gate')
    expect(result.error).toContain('收益未超过回归')
  })

  it('方向性闸：修好 2 条、弄坏 1 条 ⇒ 放行，并显示两侧读数', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    passTests(sandbox)
    appendEvalScore('dir-gain', {
      score: 33,
      passed: 1,
      total: 3,
      results: [
        { id: 'a', description: 'a', passed: false },
        { id: 'b', description: 'b', passed: true },
        { id: 'c', description: 'c', passed: false },
      ],
    })
    const result = await runWith(sandbox, 'dir-gain', [
      { id: 'a', description: 'a', passed: true },
      { id: 'b', description: 'b', passed: false },
      { id: 'c', description: 'c', passed: true },
    ])
    expect(result.phase).toBe('passed')
    expect(result.regretNote).toBe('新破坏 1 · 新修复 2 · 仍未解决 0')
  })

  it('方向性闸：契约集合变了 ⇒ 退回标量分数闸（分母不可比）', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    passTests(sandbox)
    appendEvalScore('dir-set', {
      score: 100,
      passed: 1,
      total: 1,
      results: [{ id: 'a', description: 'a', passed: true }],
    })
    const result = await runWith(sandbox, 'dir-set', [
      { id: 'a', description: 'a', passed: true },
      { id: 'new', description: 'new', passed: false },
    ])
    expect(result.phase).toBe('failed')
    expect(result.error).toContain('Reward regression')
    expect(result.error).not.toContain('Directional regret')
  })

  it('方向性闸：只有新修复、零新破坏 ⇒ 放行且不误报回归', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    passTests(sandbox)
    appendEvalScore('dir-fix', {
      score: 50,
      passed: 1,
      total: 2,
      results: [
        { id: 'a', description: 'a', passed: false },
        { id: 'b', description: 'b', passed: true },
      ],
    })
    const result = await runWith(sandbox, 'dir-fix', [
      { id: 'a', description: 'a', passed: true },
      { id: 'b', description: 'b', passed: true },
    ])
    expect(result.phase).toBe('passed')
    expect(result.regretNote).toBe('新破坏 0 · 新修复 1 · 仍未解决 0')
  })

  it('anchor regression rejects even when aggregate score does not drop', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: true,
      totalTests: 0,
      failedTests: 0,
      output: '',
    })
    const result = await runCrsiModification(
      {
        description: 'anchor-break',
        filePath: WORKTREE_FILE,
        newContent: '{}',
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
      {
        rewardFn: {
          name: 'anchor-test',
          description: 'test',
          evaluate: () => ({
            total: 2,
            passed: 1,
            score: 50,
            failures: [],
            results: [
              { id: 'constitution-facets', description: 'x', passed: false, role: 'anchor' },
              { id: 'other', description: 'x', passed: true },
            ],
          }),
        },
      },
    )
    expect(result.phase).toBe('failed')
    expect(result.error).toContain('Anchor regression')
    expect(hasPending()).toBe(false)
  })

  it('合并型净增被 fail-closed 拒绝，且不创建 worktree（收敛闸）', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    const spy = vi.spyOn(sandbox, 'createWorktree')
    const result = await runCrsiModification(
      {
        description: 'grow',
        filePath: LESSONS_FILE,
        originalContent: '## a: 1\n',
        newContent: '## a: 1\n\n## b: 2\n',
        blastRadius: [LESSONS_FILE],
        merge: true,
      },
      sandbox,
    )
    expect(result.applied).toBe(false)
    expect(result.phase).toBe('failed')
    expect(result.error).toContain('必须收敛')
    // 闸的位置由 spy 钉住：createWorktree 一次都没被调用 ⇒ 零副作用。
    // getDiff() 返回 '' 只是 worktreePath 未设的结果 —— 建了再 removeWorktree 回滚
    // 也会把它置回 undefined，两种情形同样为 '' ⇒ 它不证据位置，别拿它当判据。
    expect(spy).not.toHaveBeenCalled()
    expect(sandbox.getDiff()).toBe('')
  })

  it('含危险不可见字符的提案被内容闸拒绝，且不创建 worktree', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    const spy = vi.spyOn(sandbox, 'createWorktree')
    const result = await runCrsiModification(
      {
        description: 'zero width',
        filePath: WORKTREE_FILE,
        newContent: 'a​b\n',
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
    )
    expect(result.applied).toBe(false)
    expect(result.phase).toBe('failed')
    expect(result.error).toContain('Content screen rejected: hidden-unicode')
    expect(spy).not.toHaveBeenCalled()
    expect(hasPending()).toBe(false)
  })

  it('内容闸拒绝落 gate 决定，并带调用方传入的 origin', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    const result = await runCrsiModification(
      {
        description: 'credential',
        filePath: WORKTREE_FILE,
        newContent: `sk-ant-${'c'.repeat(30)}\n`,
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
      { origin: 'prose' },
    )
    expect(result.phase).toBe('failed')
    expect(readDecisions().at(-1)).toMatchObject({ source: 'gate', origin: 'prose' })
    expect(readDecisions().at(-1)!.reason).toContain('credential-shape')
  })

  it('闸门拒绝决定带 proposalTokens（未传则缺席，不补 0）', async () => {
    const sandbox1 = new CrsiSandbox(sandboxRepo)
    await runCrsiModification(
      {
        description: 'credential',
        filePath: WORKTREE_FILE,
        newContent: `sk-ant-${'c'.repeat(30)}\n`,
        blastRadius: [WORKTREE_FILE],
      },
      sandbox1,
      { origin: 'prose', proposalTokens: 42 },
    )
    expect(readDecisions().at(-1)!.proposalTokens).toBe(42)

    const sandbox2 = new CrsiSandbox(sandboxRepo)
    await runCrsiModification(
      {
        description: 'credential2',
        filePath: WORKTREE_FILE,
        newContent: `sk-ant-${'d'.repeat(30)}\n`,
        blastRadius: [WORKTREE_FILE],
      },
      sandbox2,
      { origin: 'prose' },
    )
    expect('proposalTokens' in readDecisions().at(-1)!).toBe(false)
  })
})

describe('组件一致性闸（P1b）', () => {
  it('声明的来源与改动目标不一致 ⇒ 拒绝，且不创建 worktree', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    const spy = vi.spyOn(sandbox, 'createWorktree')
    const result = await runCrsiModification(
      {
        description: '声明 rule，实际改 lessons',
        filePath: LESSONS_FILE,
        newContent: '## 新教训\n',
        blastRadius: [LESSONS_FILE],
      },
      sandbox,
      { origin: 'rule' },
    )
    expect(result.applied).toBe(false)
    expect(result.phase).toBe('failed')
    expect(result.error).toContain("origin 'rule'")
    expect(spy).not.toHaveBeenCalled()
    expect(readDecisions().at(-1)).toMatchObject({ source: 'gate', origin: 'rule' })
  })

  it('来源与目标一致 ⇒ 通过组件闸并进入 pending', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: true,
      totalTests: 0,
      failedTests: 0,
      output: '',
    })
    const result = await runCrsiModification(
      {
        description: 'lessons 追加',
        filePath: LESSONS_FILE,
        originalContent: '## 既有教训\n',
        newContent: '## 既有教训\n\n## 新教训：提交前读回文件\n',
        blastRadius: [LESSONS_FILE],
      },
      sandbox,
      {
        origin: 'lessons',
        rewardFn: {
          name: 'component-gate-stub',
          description: '正反对照测试替身',
          evaluate: () => ({ total: 1, passed: 1, score: 100, failures: [] }),
        },
      },
    )
    expect(result.phase).toBe('passed')
    expect(hasPending()).toBe(true)
  })
})

describe('pending registry', () => {
  it('approve/reject with no pending returns failure', () => {
    expect(approvePending().success).toBe(false)
    expect(rejectPending().success).toBe(false)
  })

  it('reject clears pending after a passed modification', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: true,
      totalTests: 0,
      failedTests: 0,
      output: '',
    })
    await runCrsiModification(
      {
        description: 'pending',
        filePath: WORKTREE_FILE,
        newContent: 'pending-test\n',
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
    )
    expect(hasPending()).toBe(true)
    const r = rejectPending()
    expect(r.success).toBe(true)
    expect(hasPending()).toBe(false)
  })
})

describe('CrsiProposal ε 字段（类型面）', () => {
  it('expectedEffect / risk / merge 均为可选，缺席时对象仍合法', () => {
    const bare: CrsiProposal = {
      description: 'd',
      filePath: 'apps/cli/src/foo.ts',
      newContent: 'x',
      blastRadius: ['apps/cli/src/foo.ts'],
    }
    expect(bare.expectedEffect).toBeUndefined()
    const full: CrsiProposal = { ...bare, expectedEffect: 12, risk: '可能变慢' }
    expect(full.expectedEffect).toBe(12)
    expect(full.risk).toBe('可能变慢')
    const merged: CrsiProposal = { ...bare, merge: true }
    expect(merged.merge).toBe(true)
  })
})

// 判据自身可信：`evaluate()` 出事时**不得**被当成「候选变差了」。
// 三态区分：判了它差 / 判了它好 / **没能判**。第三态此前不存在 ——
// 抛错会穿出本函数（worktree 不回收），残缺报告会被当成退化。
describe('量具不可用时不得记成「判它差」', () => {
  const okTests = (sandbox: CrsiSandbox) =>
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: true,
      totalTests: 0,
      failedTests: 0,
      output: '',
    })

  const run = (sandbox: CrsiSandbox, evaluate: () => never | unknown, minContracts?: number) =>
    runCrsiModification(
      {
        description: 'x',
        filePath: WORKTREE_FILE,
        newContent: '{}',
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
      {
        rewardFn: {
          name: 'broken',
          description: 'test',
          minContracts,
          evaluate: evaluate as never,
        },
      },
    )

  it('evaluate 抛错 ⇒ 不抛出、回滚、明说 Harness unavailable（今天这条路径会穿出去且不回收 worktree）', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    okTests(sandbox)
    const rollback = vi.spyOn(sandbox, 'rollback')

    const result = await run(sandbox, () => {
      throw new Error('sandbox 进程被 killed')
    })

    expect(result.phase).toBe('failed')
    expect(result.error).toContain('Harness unavailable')
    expect(result.error).toContain('sandbox 进程被 killed')
    // 关键措辞：不得把量具故障说成候选缺陷。
    expect(result.error).not.toContain('Reward regression')
    expect(rollback).toHaveBeenCalled()
    expect(hasPending()).toBe(false)
  })

  it('契约集为空 ⇒ Harness unavailable（该情形 score 恰为 100，会被当成满分放行）', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    okTests(sandbox)
    const rollback = vi.spyOn(sandbox, 'rollback')

    const result = await run(sandbox, () => ({
      total: 0,
      passed: 0,
      score: 100,
      failures: [],
      results: [],
    }))

    expect(result.phase).toBe('failed')
    expect(result.error).toContain('Harness unavailable')
    expect(rollback).toHaveBeenCalled()
    expect(hasPending()).toBe(false)
  })

  const tinyResults = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `c${i}`, description: 'x', passed: true }))

  it('声明的下限没跑满 ⇒ Harness unavailable（量具缩水读作「全绿」）', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    okTests(sandbox)
    const n = 3
    const result = await run(
      sandbox,
      () => ({ total: n, passed: n, score: 100, failures: [], results: tinyResults(n) }),
      40,
    )
    expect(result.phase).toBe('failed')
    expect(result.error).toContain('Harness unavailable')
    expect(result.error).toContain('40')
    expect(hasPending()).toBe(false)
  })

  it('未声明下限的奖励源报少量契约 ⇒ 不判量具故障（下限是电池主人的主张，不能强加给可插拔奖励源）', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    okTests(sandbox)
    const n = 2
    const result = await run(sandbox, () => ({
      total: n,
      passed: n,
      score: 100,
      failures: [],
      results: tinyResults(n),
    }))
    // 少量契约**不是**量具故障 —— 只是这条奖励源本来就只有两条契约。
    expect(result.phase).toBe('passed')
    expect(result.rewardNote).toBeUndefined()
  })

  it('rewardFn 不提供逐契约结果 ⇒ 过，但明说 anchor 闸未施加（不静默跳过）', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    okTests(sandbox)
    const result = await run(sandbox, () => ({
      total: 10,
      passed: 10,
      score: 100,
      failures: [],
    }))
    expect(result.phase).toBe('passed')
    expect(result.rewardNote).toBeDefined()
    expect(result.rewardNote).toContain('anchor')
    expect(result.rewardNote).toContain('broken')
  })

  it('正对照：正常量具路径不产生 rewardNote', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    okTests(sandbox)
    const result = await runCrsiModification(
      { description: 'x', filePath: WORKTREE_FILE, newContent: '{}', blastRadius: [WORKTREE_FILE] },
      sandbox,
      {
        rewardFn: {
          name: 'healthy',
          description: 'test',
          evaluate: () => runEval(),
        },
      },
    )
    expect(result.phase).toBe('passed')
    expect(result.rewardNote).toBeUndefined()
  })
})

describe('决定台账接线', () => {
  it('blast radius 拒绝落 gate 决定', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    const result = await runCrsiModification(
      { description: 'no blast', filePath: WORKTREE_FILE, newContent: 'no-blast\n' },
      sandbox,
    )
    expect(result.phase).toBe('failed')
    const decisions = readDecisions()
    expect(decisions).toHaveLength(1)
    expect(decisions[0]!.source).toBe('gate')
    expect(decisions[0]!.id).toMatch(/^gate:/)
    expect(decisions[0]!.reason).toContain('blast radius')
    // 谱系：无已合并决定 ⇒ 显式根 null；候选内容哈希已记。
    expect(decisions[0]!.parentId).toBeNull()
    expect(decisions[0]!.candidateContentHash).toHaveLength(16)
  })

  it('人类拒绝理由落 human 决定', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: true,
      totalTests: 0,
      failedTests: 0,
      output: '',
    })
    await runCrsiModification(
      {
        description: 'pending-reason',
        filePath: WORKTREE_FILE,
        newContent: 'reject-reason\n',
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
    )
    expect(hasPending()).toBe(true)
    // 命令侧在测量成功后登记记录 id；这里直接模拟。
    setPendingDecisionTarget({
      id: 'r1',
      filePath: WORKTREE_FILE,
      description: 'pending-reason',
      parentId: null,
      baseContentHash: 'base-hash',
      candidateContentHash: 'cand-hash',
      proposalTokens: 33,
    })
    const r = rejectPending('方向不对')
    expect(r.success).toBe(true)
    const d = readDecisions().at(-1)!
    expect(d.source).toBe('human')
    expect(d.decision).toBe('rejected')
    expect(d.reason).toBe('方向不对')
    expect(d.parentId).toBeNull()
    expect(d.baseContentHash).toBe('base-hash')
    expect(d.candidateContentHash).toBe('cand-hash')
    expect(d.proposalTokens).toBe(33)
  })

  it('决定带 evalQueries：截至落账时已记录的 sealed/ood 暴露累计数（无暴露则记 0）', async () => {
    // 无暴露时闸门拒绝记 0（记账启用后的真实读数，不是缺席）。
    await runCrsiModification(
      { description: 'no blast', filePath: WORKTREE_FILE, newContent: 'no-blast-2\n' },
      new CrsiSandbox(sandboxRepo),
    )
    expect(readDecisions().at(-1)!.evalQueries).toBe(0)

    appendExposure(
      createExposureRecord({
        skillName: 'safe-coding',
        pool: 'sealed',
        source: 'bench-sealed',
        taskIds: ['sealed-a'],
        k: 1,
      }),
    )
    appendExposure(
      createExposureRecord({
        skillName: 'safe-coding',
        pool: 'ood',
        source: 'bench-ood',
        taskIds: ['ood-a'],
        k: 1,
      }),
    )
    await runCrsiModification(
      { description: 'no blast', filePath: WORKTREE_FILE, newContent: 'no-blast-3\n' },
      new CrsiSandbox(sandboxRepo),
    )
    expect(readDecisions().at(-1)!.evalQueries).toBe(2)

    // 人类拒绝路径同样读当前暴露累计数。
    const sandbox = new CrsiSandbox(sandboxRepo)
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: true,
      totalTests: 0,
      failedTests: 0,
      output: '',
    })
    await runCrsiModification(
      {
        description: 'pending-exposure',
        filePath: WORKTREE_FILE,
        newContent: 'exposure-reject\n',
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
    )
    setPendingDecisionTarget({ id: 'r-exp', filePath: WORKTREE_FILE })
    rejectPending('no')
    expect(readDecisions().at(-1)!.evalQueries).toBe(2)
  })
})

describe('决定台账的来源（origin）', () => {
  it('闸门拒绝记录 runCrsiModification 传入的 origin', async () => {
    // 沙箱根须是夹具仓库（默认构造会用 cwd，而 cwd 是外层仓库的子目录会被形状闸拒绝）；
    // blastRadius 闸在 createWorktree 之前，零副作用。
    const r = await runCrsiModification(
      { description: 'x', filePath: 'apps/cli/src/x.ts', newContent: 'x', blastRadius: [] },
      new CrsiSandbox(sandboxRepo),
      { origin: 'prose' },
    )
    expect(r.applied).toBe(false) // blastRadius 为空 ⇒ 闸门拒绝
    expect(readDecisions().at(-1)).toMatchObject({ source: 'gate', origin: 'prose' })
  })

  it('人批准/拒绝回写 directionId：批准 merged 结束方向，拒绝累计连续拒绝', async () => {
    const openPending = async (tag: string) => {
      const sandbox = new CrsiSandbox(sandboxRepo)
      vi.spyOn(sandbox, 'runTests').mockReturnValue({
        passed: true,
        totalTests: 0,
        failedTests: 0,
        output: '',
      })
      await runCrsiModification(
        {
          description: tag,
          filePath: WORKTREE_FILE,
          newContent: `${tag}\n`,
          blastRadius: [WORKTREE_FILE],
        },
        sandbox,
      )
      expect(hasPending()).toBe(true)
    }

    const dir = startDirection({ target: 't', correction: 'c', id: 'dir-test' })
    recordDirectionAttempt(dir.id, { proposalId: 'p1', verdict: 'inconclusive' })
    await openPending('dir-approve')
    setPendingDecisionTarget({ id: 'p1', directionId: dir.id })
    const approved = approvePending()
    expect(approved.success).toBe(true)
    expect(approved.direction?.status).toBe('ended')
    expect(approved.direction?.endReason).toBe('merged')
    expect(readDirections().find((d) => d.id === dir.id)?.status).toBe('ended')

    const dir2 = startDirection({ target: 't2', correction: 'c2', id: 'dir-test-2' })
    recordDirectionAttempt(dir2.id, { proposalId: 'p2', verdict: 'inconclusive' })
    await openPending('dir-reject')
    setPendingDecisionTarget({ id: 'p2', directionId: dir2.id })
    const rejected = rejectPending('不合适')
    expect(rejected.success).toBe(true)
    expect(rejected.direction?.consecutiveRejections).toBe(1)
    expect(rejected.direction?.status).toBe('open')
    const stored = readDirections().find((d) => d.id === dir2.id)!
    expect(stored.attempts[0]!.decision).toBe('rejected')
    expect(stored.attempts[0]!.decisionReason).toBe('不合适')
  })

  it('人类批准/拒绝透传 PendingDecisionTarget.origin；缺席则不写该键', async () => {
    const openPending = async (tag: string) => {
      const sandbox = new CrsiSandbox(sandboxRepo)
      vi.spyOn(sandbox, 'runTests').mockReturnValue({
        passed: true,
        totalTests: 0,
        failedTests: 0,
        output: '',
      })
      await runCrsiModification(
        {
          description: tag,
          filePath: WORKTREE_FILE,
          newContent: `${tag}\n`,
          blastRadius: [WORKTREE_FILE],
        },
        sandbox,
      )
      expect(hasPending()).toBe(true)
    }

    await openPending('origin-approve')
    setPendingDecisionTarget({ id: 'p1', origin: 'crossover' })
    expect(approvePending().success).toBe(true)

    await openPending('origin-reject')
    setPendingDecisionTarget({ id: 'p2', origin: 'rule' })
    expect(rejectPending('理由').success).toBe(true)

    await openPending('origin-absent')
    setPendingDecisionTarget({ id: 'p3' })
    expect(approvePending().success).toBe(true)

    const byId = new Map(readDecisions().map((d) => [d.id, d]))
    expect(byId.get('p1')!.origin).toBe('crossover')
    expect(byId.get('p2')!.origin).toBe('rule')
    expect('origin' in byId.get('p3')!).toBe(false)
  })

  it('批准合并记录 commitHash，并在试用期登记同一 proposalId（机制审计精确 join 键）', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: true,
      totalTests: 0,
      failedTests: 0,
      output: '',
    })
    await runCrsiModification(
      {
        description: 'audit join',
        filePath: WORKTREE_FILE,
        newContent: 'audit-join\n',
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
    )
    expect(hasPending()).toBe(true)
    setPendingDecisionTarget({
      id: 'proposal:audit-join',
      filePath: WORKTREE_FILE,
    })
    const approved = approvePending()
    expect(approved.success).toBe(true)

    const dec = readDecisions().find((d) => d.id === 'proposal:audit-join')!
    expect(dec.outcome).toBe('merged')
    expect(dec.commitHash).toMatch(/^[0-9a-f]{7,40}$/)

    const prob = readProbations().find((p) => p.proposalId === 'proposal:audit-join')!
    expect(prob.commitHash).toBe(dec.commitHash)
    expect(prob.noInstrument).toBe(true)
    expect(prob.filePath).toBe(WORKTREE_FILE)
  })

  it('有随机仪器的合并开试用期窗口时同样写入 proposalId', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: true,
      totalTests: 0,
      failedTests: 0,
      output: '',
    })
    await runCrsiModification(
      {
        description: 'audit join probation',
        filePath: WORKTREE_FILE,
        newContent: 'audit-join-probation\n',
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
    )
    setPendingDecisionTarget({ id: 'proposal:audit-probation', filePath: WORKTREE_FILE })
    setPendingProbation({
      filePath: WORKTREE_FILE,
      skillName: 'safe-coding',
      baselineScores: [60, 60, 60],
      poolSize: 17,
    })
    const approved = approvePending()
    expect(approved.success).toBe(true)
    expect(approved.probationOpened).toBe(true)

    const dec = readDecisions().find((d) => d.id === 'proposal:audit-probation')!
    const prob = readProbations().find((p) => p.proposalId === 'proposal:audit-probation')!
    expect(prob.commitHash).toBe(dec.commitHash)
    expect(prob.skillName).toBe('safe-coding')
  })
})

describe('RHE 实现类型 / rubric 链接进决定记录', () => {
  async function openPending(tag: string) {
    const sandbox = new CrsiSandbox(sandboxRepo)
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: true,
      totalTests: 0,
      failedTests: 0,
      output: '',
    })
    await runCrsiModification(
      {
        description: tag,
        filePath: WORKTREE_FILE,
        newContent: `${tag}\n`,
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
    )
    expect(hasPending()).toBe(true)
  }

  it('批准 / 拒绝 / 闸门拒绝都透传 realizationKind 与 rubricIds；缺席不写键', async () => {
    await openPending('rhe-approve')
    setPendingDecisionTarget({
      id: 'proposal:rhe-approve',
      filePath: WORKTREE_FILE,
      realizationKind: 'combined',
      rubricIds: ['rubric-a', 'rubric-b'],
    })
    expect(approvePending().success).toBe(true)
    const approved = readDecisions().find((d) => d.id === 'proposal:rhe-approve')!
    expect(approved.realizationKind).toBe('combined')
    expect(approved.rubricIds).toEqual(['rubric-a', 'rubric-b'])

    await openPending('rhe-reject')
    setPendingDecisionTarget({
      id: 'proposal:rhe-reject',
      filePath: WORKTREE_FILE,
      realizationKind: 'structural',
    })
    expect(rejectPending('不需要').success).toBe(true)
    const rejected = readDecisions().find((d) => d.id === 'proposal:rhe-reject')!
    expect(rejected.realizationKind).toBe('structural')
    expect('rubricIds' in rejected).toBe(false)

    const sandbox = new CrsiSandbox(sandboxRepo)
    const gated = await runCrsiModification(
      {
        description: 'rhe-gate',
        filePath: WORKTREE_FILE,
        newContent: 'rhe-gate\n',
        blastRadius: [],
        realizationKind: 'guidance',
        rubricIds: ['rubric-gate'],
      },
      sandbox,
    )
    expect(gated.phase).toBe('failed')
    const gateDec = readDecisions().at(-1)!
    expect(gateDec.source).toBe('gate')
    expect(gateDec.realizationKind).toBe('guidance')
    expect(gateDec.rubricIds).toEqual(['rubric-gate'])
  })
})

describe('S1-7 泛化声明进决定记录', () => {
  async function openPending(tag: string) {
    const sandbox = new CrsiSandbox(sandboxRepo)
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: true,
      totalTests: 0,
      failedTests: 0,
      output: '',
    })
    await runCrsiModification(
      {
        description: tag,
        filePath: WORKTREE_FILE,
        newContent: `${tag}\n`,
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
    )
    expect(hasPending()).toBe(true)
  }

  it('批准与拒绝都把泛化声明写入决定记录（只记录、不进闸门）', async () => {
    await openPending('gen-approve')
    setPendingDecisionTarget({
      id: 'proposal:gen-approve',
      filePath: WORKTREE_FILE,
      generalizationPlan: '留出复验后再决定；仅可见增益即拒绝',
    })
    expect(getPendingDecisionTarget()?.generalizationPlan).toBe(
      '留出复验后再决定；仅可见增益即拒绝',
    )
    expect(approvePending().success).toBe(true)
    expect(getPendingDecisionTarget()).toBeNull()

    const approved = readDecisions().find((d) => d.id === 'proposal:gen-approve')!
    expect(approved.generalizationPlan).toBe('留出复验后再决定；仅可见增益即拒绝')

    await openPending('gen-reject')
    setPendingDecisionTarget({
      id: 'proposal:gen-reject',
      filePath: WORKTREE_FILE,
      generalizationPlan: '重复检查计划',
    })
    expect(rejectPending('不需要').success).toBe(true)
    const rejected = readDecisions().find((d) => d.id === 'proposal:gen-reject')!
    expect(rejected.generalizationPlan).toBe('重复检查计划')
  })

  it('闸门拒绝的决定同样记录提案携带的泛化声明', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    const result = await runCrsiModification(
      {
        description: 'gate-gen',
        filePath: WORKTREE_FILE,
        newContent: 'gate-gen\n',
        blastRadius: [],
        generalizationPlan: '只有留出复验才算数',
      },
      sandbox,
    )
    expect(result.phase).toBe('failed')
    const dec = readDecisions().at(-1)!
    expect(dec.source).toBe('gate')
    expect(dec.generalizationPlan).toBe('只有留出复验才算数')
  })

  it('目标没有泛化声明时不写该键（缺席 ≠ 空串）', async () => {
    await openPending('gen-absent')
    setPendingDecisionTarget({ id: 'proposal:gen-absent', filePath: WORKTREE_FILE })
    expect(approvePending().success).toBe(true)
    const dec = readDecisions().find((d) => d.id === 'proposal:gen-absent')!
    expect('generalizationPlan' in dec).toBe(false)
  })

  it('批准与拒绝都把提案时的目标块写入决定记录（E5 / N4，只记录）', async () => {
    const target = {
      targetFailure: '修 Bash 超时',
      expectedEffect: 5,
      expectedFixes: ['t1'],
      relevantTaskIds: ['t1', 't2'],
    }
    await openPending('target-approve')
    setPendingDecisionTarget({
      id: 'proposal:target-approve',
      filePath: WORKTREE_FILE,
      target,
    })
    expect(getPendingDecisionTarget()?.target).toEqual(target)
    expect(approvePending().success).toBe(true)
    expect(getPendingDecisionTarget()).toBeNull()
    const approved = readDecisions().find((d) => d.id === 'proposal:target-approve')!
    expect(approved.target).toEqual(target)

    await openPending('target-reject')
    setPendingDecisionTarget({
      id: 'proposal:target-reject',
      filePath: WORKTREE_FILE,
      target: { targetFailure: 'x' },
    })
    expect(rejectPending('不需要').success).toBe(true)
    const rejected = readDecisions().find((d) => d.id === 'proposal:target-reject')!
    expect(rejected.target).toEqual({ targetFailure: 'x' })
  })

  it('闸门拒绝的决定同样记录提案目标块；未提供时不写键', async () => {
    const sandbox = new CrsiSandbox(sandboxRepo)
    const result = await runCrsiModification(
      {
        description: 'gate-target',
        filePath: WORKTREE_FILE,
        newContent: 'gate-target\n',
        blastRadius: [],
        expectedEffect: 7,
        expectedFixes: ['t9'],
        relevantTaskIds: ['t9'],
      },
      sandbox,
    )
    expect(result.phase).toBe('failed')
    const dec = readDecisions().at(-1)!
    expect(dec.source).toBe('gate')
    expect(dec.target).toEqual({
      targetFailure: 'gate-target',
      expectedEffect: 7,
      expectedFixes: ['t9'],
      relevantTaskIds: ['t9'],
    })

    const sandbox2 = new CrsiSandbox(sandboxRepo)
    await runCrsiModification(
      {
        description: 'gate-no-target',
        filePath: WORKTREE_FILE,
        newContent: 'gate-no-target\n',
        blastRadius: [],
      },
      sandbox2,
    )
    const dec2 = readDecisions().at(-1)!
    expect(dec2.target).toEqual({ targetFailure: 'gate-no-target' })
  })

  it('E4 提案声明：批准 / 拒绝 / 闸门拒绝都落账；未声明不写键', async () => {
    const checks = [{ taskId: 't1', metric: 'delta' as const, op: '>=' as const, value: 20 }]
    await openPending('e4-approve')
    setPendingDecisionTarget({
      id: 'proposal:e4-approve',
      filePath: WORKTREE_FILE,
      contrastTaskIds: ['t2'],
      mechanismChecks: checks,
    })
    expect(getPendingDecisionTarget()?.contrastTaskIds).toEqual(['t2'])
    expect(getPendingDecisionTarget()?.mechanismChecks).toEqual(checks)
    expect(approvePending().success).toBe(true)
    const approved = readDecisions().find((d) => d.id === 'proposal:e4-approve')!
    expect(approved.contrastTaskIds).toEqual(['t2'])
    expect(approved.mechanismChecks).toEqual(checks)

    await openPending('e4-reject')
    setPendingDecisionTarget({
      id: 'proposal:e4-reject',
      filePath: WORKTREE_FILE,
      contrastTaskIds: ['t3'],
    })
    expect(rejectPending('不要').success).toBe(true)
    const rejected = readDecisions().find((d) => d.id === 'proposal:e4-reject')!
    expect(rejected.contrastTaskIds).toEqual(['t3'])
    expect('mechanismChecks' in rejected).toBe(false)

    const sandbox = new CrsiSandbox(sandboxRepo)
    const result = await runCrsiModification(
      {
        description: 'gate-e4',
        filePath: WORKTREE_FILE,
        newContent: 'gate-e4\n',
        blastRadius: [],
        contrastTaskIds: ['t4'],
        mechanismChecks: checks,
      },
      sandbox,
    )
    expect(result.phase).toBe('failed')
    const gate = readDecisions().at(-1)!
    expect(gate.source).toBe('gate')
    expect(gate.contrastTaskIds).toEqual(['t4'])
    expect(gate.mechanismChecks).toEqual(checks)
  })
})

describe('approvePending 分支（力推理由与合并失败）', () => {
  async function openPending(tag: string): Promise<CrsiSandbox> {
    const sandbox = new CrsiSandbox(sandboxRepo)
    vi.spyOn(sandbox, 'runTests').mockReturnValue({
      passed: true,
      totalTests: 0,
      failedTests: 0,
      output: '',
    })
    await runCrsiModification(
      {
        description: tag,
        filePath: WORKTREE_FILE,
        newContent: `${tag}\n`,
        blastRadius: [WORKTREE_FILE],
      },
      sandbox,
    )
    expect(hasPending()).toBe(true)
    return sandbox
  }

  it('forceReason 写入决定记录（trim 后）', async () => {
    await openPending('force-approve')
    setPendingDecisionTarget({ id: 'proposal:force-approve', filePath: WORKTREE_FILE })
    const approved = approvePending({ forceReason: '  请人工放行  ' })
    expect(approved.success).toBe(true)
    const decision = readDecisions().find((d) => d.id === 'proposal:force-approve')!
    expect(decision.forced).toBe(true)
    expect(decision.forceReason).toBe('请人工放行')
  })

  it('merge 失败：决定记 merge-failed 且不登记试用期', async () => {
    const sandbox = await openPending('merge-fail')
    vi.spyOn(sandbox, 'merge').mockReturnValue({ success: false, message: 'merge refused' })
    setPendingDecisionTarget({ id: 'proposal:merge-fail', filePath: WORKTREE_FILE })
    const approved = approvePending()
    expect(approved.success).toBe(false)
    expect(approved.probationOpened).toBeUndefined()
    const decision = readDecisions().find((d) => d.id === 'proposal:merge-fail')!
    expect(decision.outcome).toBe('merge-failed')
    expect(readProbations().some((p) => p.proposalId === 'proposal:merge-fail')).toBe(false)
  })
})
