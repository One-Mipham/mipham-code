import { describe, it, expect, vi, beforeEach } from 'vitest'
import { homedir } from 'node:os'
import { rmSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Llm } from '../../src/providers/llm'
import {
  loadPerformanceTasks,
  renderTaskPrompt,
  type PerformanceTask,
} from '../../src/core/task-performance'
import {
  CASCADE_SCREEN_SEED,
  CASCADE_SCREEN_MAX_TASKS,
  selectScreenTasks,
  outcomeOfScreenedResult,
  classifyScreen,
  runCascadeScreen,
  measureSkillDeltaCascaded,
  appendCascadeSkip,
  readCascadeSkips,
  createCascadeSkipRecord,
  screenOutcomeKind,
  cascadeReasonLabel,
  formatCascadeSkipLine,
  summarizeCascade,
  renderCascadeReport,
  type CascadeScreenResult,
  type CascadeSkipRecord,
} from '../../src/core/crsi-cascade'
import type { ImprovementRecord } from '../../src/core/improvement-track'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-crsi-cascade` }
})

const PROPOSAL = {
  filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
  originalContent: '---\nname: safe-coding\ndescription: x\n---\nweak',
  newContent: '---\nname: safe-coding\ndescription: x\n---\nstrong',
}

function findTaskByPrompt(prompt: string): PerformanceTask | undefined {
  return loadPerformanceTasks().find((t) => renderTaskPrompt(t) === prompt)
}

/** 用 mock LLM 回答所有题：遇到题目提示词就回该题参考解/正确 label。 */
const answeringLlm = (counter?: { calls: number }): Llm => ({
  chat: async function* (req) {
    if (counter) counter.calls++
    const prompt = String(req.messages[0]?.content ?? '')
    const task = findTaskByPrompt(prompt)
    const answer = !task ? '' : task.kind === 'select' ? task.correct : task.oracleCode
    yield { type: 'text', content: answer }
  },
})

/** 有 usage、有非空输出但测试必失败（wrong）—— 不是「无可判分输出」。 */
const wrongButUsableLlm = (counter?: { calls: number }): Llm => ({
  chat: async function* () {
    if (counter) counter.calls++
    yield { type: 'usage', inputTokens: 5, outputTokens: 5 }
    yield { type: 'text', content: 'export function nope(): number { return 42 }' }
  },
})

/** 有 usage 但零文本（空输出）。 */
const emptyOutputLlm = (counter?: { calls: number }): Llm => ({
  chat: async function* () {
    if (counter) counter.calls++
    yield { type: 'usage', inputTokens: 10, outputTokens: 0 }
  },
})

/** 零文本且零 usage（仪器/上游故障）。 */
const uncertainLlm = (counter?: { calls: number }): Llm => ({
  chat: async function* () {
    if (counter) counter.calls++
  },
})

describe('selectScreenTasks', () => {
  it('只选 gate 池、该 skill 绑定、按电池顺序取前 2 题（sealed/ood 永不进）', () => {
    const all = loadPerformanceTasks({ pool: 'all' })
    const picked = selectScreenTasks(all, 'safe-coding')
    expect(picked).toHaveLength(CASCADE_SCREEN_MAX_TASKS)
    expect(picked.map((t) => t.id)).toEqual(['perf-safe-parse-positive', 'perf-safe-parse-int'])
    expect(picked.every((t) => (t.split ?? 'gate') === 'gate' && t.skill === 'safe-coding')).toBe(
      true,
    )
    // sealed 题不在预筛里
    expect(picked.map((t) => t.id)).not.toContain('perf-safe-divide')
    expect(selectScreenTasks(all, 'tdd').map((t) => t.id)).toEqual([
      'perf-tdd-stack',
      'perf-tdd-queue',
    ])
    expect(selectScreenTasks(all, 'no-such-skill')).toEqual([])
  })
})

describe('classifyScreen（确定性预筛判据）', () => {
  it('至少一题可判分（passed 或 wrong）⇒ 通过', () => {
    expect(classifyScreen(['passed'])).toEqual({ passed: true })
    expect(classifyScreen(['wrong', 'no-output'])).toEqual({ passed: true })
    expect(classifyScreen(['passed', 'uncertain'])).toEqual({ passed: true })
  })

  it('全部无可判分输出 ⇒ 不通过 + 具名原因', () => {
    expect(classifyScreen(['no-output', 'no-output'])).toEqual({
      passed: false,
      reason: 'all-no-output',
    })
    expect(classifyScreen(['truncated'])).toEqual({ passed: false, reason: 'all-truncated' })
    expect(classifyScreen(['uncertain', 'uncertain'])).toEqual({
      passed: false,
      reason: 'all-uncertain',
    })
    expect(classifyScreen(['no-output', 'uncertain'])).toEqual({
      passed: false,
      reason: 'all-unusable',
    })
    expect(classifyScreen([])).toEqual({ passed: false, reason: 'no-tasks' })
  })

  it('只分「输出可否判分」，从不返回 improved/regressed', () => {
    const r = classifyScreen(['wrong', 'wrong']) as Record<string, unknown>
    expect(r).toEqual({ passed: true })
    expect('verdict' in r).toBe(false)
  })
})

describe('outcomeOfScreenedResult', () => {
  it('passed 优先；uncertain/truncated/no-output/wrong 分开', () => {
    expect(
      outcomeOfScreenedResult({ id: 'a', description: '', passed: true, truncated: true }),
    ).toBe('passed')
    expect(
      outcomeOfScreenedResult({ id: 'a', description: '', passed: false, uncertain: true }),
    ).toBe('uncertain')
    expect(
      outcomeOfScreenedResult({ id: 'a', description: '', passed: false, truncated: true }),
    ).toBe('truncated')
    expect(
      outcomeOfScreenedResult({ id: 'a', description: '', passed: false, noOutput: true }),
    ).toBe('no-output')
    expect(outcomeOfScreenedResult({ id: 'a', description: '', passed: false })).toBe('wrong')
  })
})

describe('runCascadeScreen', () => {
  it('空输出 × 全部预筛题 ⇒ 不通过（all-no-output），token 照记', async () => {
    const screen = await runCascadeScreen(emptyOutputLlm(), PROPOSAL)
    expect(screen).not.toBeNull()
    expect(screen!.passed).toBe(false)
    expect(screen!.reason).toBe('all-no-output')
    expect(screen!.skillName).toBe('safe-coding')
    expect(screen!.seed).toBe(CASCADE_SCREEN_SEED)
    expect(screen!.taskIds).toEqual(['perf-safe-parse-positive', 'perf-safe-parse-int'])
    expect(screen!.taskOutcomes.every((t) => t.outcome === 'no-output')).toBe(true)
    expect(screen!.tokensUsed).toBe(40) // 2 题 × 2 次尝试（空输出重试一次）× 10
  })

  it('全部答错（wrong）但输出可判分 ⇒ 通过（质量判据不归预筛）', async () => {
    const screen = await runCascadeScreen(wrongButUsableLlm(), PROPOSAL)
    expect(screen!.passed).toBe(true)
    expect(screen!.reason).toBeUndefined()
    expect(screen!.taskOutcomes.every((t) => t.outcome === 'wrong')).toBe(true)
  })

  it('仪器故障（零文本零 usage）⇒ 不通过 all-uncertain，token 缺席而非 0', async () => {
    const screen = await runCascadeScreen(uncertainLlm(), PROPOSAL)
    expect(screen!.passed).toBe(false)
    expect(screen!.reason).toBe('all-uncertain')
    expect('tokensUsed' in screen!).toBe(false)
  })

  it('非 skill / 无绑定任务 ⇒ null（不适用）', async () => {
    expect(
      await runCascadeScreen(answeringLlm(), {
        filePath: 'apps/cli/src/foo.ts',
        originalContent: 'x',
        newContent: 'y',
      }),
    ).toBeNull()
    expect(
      await runCascadeScreen(answeringLlm(), {
        filePath: 'apps/cli/skills/standard/no-such.SKILL.md',
        newContent: '---\nname: no-such\ndescription: x\n---\nbody',
      }),
    ).toBeNull()
  })
})

describe('measureSkillDeltaCascaded', () => {
  it('预筛不通过 ⇒ 跳过全量（不再调用 LLM / 不产 sample），返回 screened 无 verdict', async () => {
    const counter = { calls: 0 }
    const outcome = await measureSkillDeltaCascaded(emptyOutputLlm(counter), PROPOSAL)
    expect(outcome.kind).toBe('screened')
    if (outcome.kind !== 'screened') throw new Error('unreachable')
    expect(outcome.screen.reason).toBe('all-no-output')
    expect('sample' in outcome).toBe(false)
    expect('verdict' in outcome).toBe(false)
    // 只跑了 2 道预筛题（每题空输出重试一次 = 4 次调用），没有全量 k=5×2 臂
    expect(counter.calls).toBe(4)
  })

  it('预筛通过 ⇒ 跑全量 k 次两臂；预筛样本不复用（调用数 = 2 + 2×k×绑定题数）', async () => {
    const counter = { calls: 0 }
    const k = 1
    const outcome = await measureSkillDeltaCascaded(answeringLlm(counter), PROPOSAL, { k })
    expect(outcome.kind).toBe('measured')
    if (outcome.kind !== 'measured') throw new Error('unreachable')
    expect(outcome.sample.baselineScores).toHaveLength(k)
    expect(outcome.sample.postScores).toHaveLength(k)
    expect(outcome.screen.passed).toBe(true)
    const boundCount = loadPerformanceTasks().filter((t) => t.skill === 'safe-coding').length
    expect(counter.calls).toBe(CASCADE_SCREEN_MAX_TASKS + 2 * k * boundCount)
  }, 60_000)

  it('非 skill 提案 ⇒ not-applicable（不调用 LLM）', async () => {
    const counter = { calls: 0 }
    const outcome = await measureSkillDeltaCascaded(answeringLlm(counter), {
      filePath: 'apps/cli/src/foo.ts',
      originalContent: 'x',
      newContent: 'y',
    })
    expect(outcome.kind).toBe('not-applicable')
    expect(counter.calls).toBe(0)
  })
})

describe('cascade 跳过台账', () => {
  beforeEach(() => {
    rmSync(join(homedir(), '.mipham', 'crsi'), { recursive: true, force: true })
  })

  const screenFail: CascadeScreenResult = {
    skillName: 'safe-coding',
    seed: 0,
    taskIds: ['perf-safe-parse-positive', 'perf-safe-parse-int'],
    passed: false,
    reason: 'all-no-output',
    taskOutcomes: [
      { id: 'perf-safe-parse-positive', outcome: 'no-output' },
      { id: 'perf-safe-parse-int', outcome: 'no-output' },
    ],
    tokensUsed: 20,
    durationMs: 12,
  }

  it('createCascadeSkipRecord：预筛通过 ⇒ null（不伪造跳过）；不通过 ⇒ skipped=true 且无 verdict', () => {
    expect(
      createCascadeSkipRecord({
        screen: { ...screenFail, passed: true, reason: undefined },
        filePath: 'f.md',
      }),
    ).toBeNull()
    const rec = createCascadeSkipRecord({
      screen: screenFail,
      filePath: PROPOSAL.filePath,
      description: 'd',
      origin: 'prose',
      now: '2026-12-18T00:00:00Z',
      id: 'skip-1',
    })!
    expect(rec.skipped).toBe(true)
    expect(rec.outcome).toBe('failed')
    expect(rec.reason).toBe('all-no-output')
    expect('verdict' in rec).toBe(false)
    expect(rec.screenTaskIds).toEqual(screenFail.taskIds)
    expect(rec.screenSeed).toBe(0)
    expect(rec.tokensUsed).toBe(20)
  })

  it('screenOutcomeKind：仪器/无题为 unmeasured，其余为 failed', () => {
    expect(screenOutcomeKind('all-uncertain')).toBe('unmeasured')
    expect(screenOutcomeKind('no-tasks')).toBe('unmeasured')
    expect(screenOutcomeKind('all-no-output')).toBe('failed')
    expect(screenOutcomeKind('all-truncated')).toBe('failed')
    expect(screenOutcomeKind('all-unusable')).toBe('failed')
  })

  it('append/read：保留无 verdict 跳过记录，坏行跳过，文件 0600', () => {
    const rec = createCascadeSkipRecord({
      screen: screenFail,
      filePath: PROPOSAL.filePath,
      id: 'skip-a',
    })!
    appendCascadeSkip(rec)
    appendCascadeSkip({
      ...rec,
      id: 'skip-b',
      reason: 'all-uncertain',
      outcome: 'unmeasured',
      tokensUsed: undefined,
    } as never)
    expect(readCascadeSkips().map((r) => r.id)).toEqual(['skip-a', 'skip-b'])
    const file = join(homedir(), '.mipham', 'crsi', 'cascade.jsonl')
    expect(existsSync(file)).toBe(true)
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('reason 标签与跳过回执行；通过预筛返回 null', () => {
    for (const r of [
      'all-no-output',
      'all-truncated',
      'all-uncertain',
      'all-unusable',
      'no-tasks',
    ] as const) {
      expect(cascadeReasonLabel(r).length).toBeGreaterThan(0)
    }
    const line = formatCascadeSkipLine(screenFail)!
    expect(line).toContain('⏭️ 评估级联：预筛未通过')
    expect(line).toContain('全部预筛题无可用输出')
    expect(line).toContain('seed 0 × 2 题')
    expect(line).toContain('无 verdict；不进闸')
    expect(formatCascadeSkipLine({ ...screenFail, passed: true, reason: undefined })).toBeNull()
  })
})

describe('summarizeCascade / renderCascadeReport', () => {
  const rec = (over: Partial<ImprovementRecord> = {}): ImprovementRecord => ({
    id: 'r1',
    timestamp: '2026-12-18T00:00:00Z',
    skillName: 'safe-coding',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [50],
    postScores: [50],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    ...over,
  })
  const skip = (over: Partial<CascadeSkipRecord> = {}): CascadeSkipRecord => ({
    id: 's1',
    timestamp: '2026-12-18T00:00:00Z',
    skillName: 'safe-coding',
    filePath: PROPOSAL.filePath,
    reason: 'all-no-output',
    outcome: 'failed',
    screenSeed: 0,
    screenTaskIds: ['perf-safe-parse-positive', 'perf-safe-parse-int'],
    taskOutcomes: [],
    skipped: true,
    tokensUsed: 20,
    durationMs: 5,
    ...over,
  })

  it('汇总记录/跳过与 token（未报 usage 单列，不冒充 0）', () => {
    const s = summarizeCascade(
      [
        rec({ id: 'r1', screenSeed: 0, screenTaskIds: ['a', 'b'], screenTokens: 12 }),
        rec({ id: 'r2', screenSeed: 0, screenTaskIds: ['a', 'b'] }),
        rec({ id: 'r3' }), // 旧记录/直测：不计入未报
      ],
      [
        skip({ id: 's1' }),
        skip({ id: 's2', tokensUsed: undefined, reason: 'all-uncertain', outcome: 'unmeasured' }),
      ],
    )
    expect(s.recordsTotal).toBe(3)
    expect(s.recordsWithScreen).toBe(2)
    expect(s.recordsWithoutScreen).toBe(1)
    expect(s.screenTokens).toEqual({ known: 12, reported: 1, unreported: 1 })
    expect(s.skippedTotal).toBe(2)
    expect(s.skippedFailed).toBe(1)
    expect(s.skippedUnmeasured).toBe(1)
    expect(s.reasons['all-no-output']).toBe(1)
    expect(s.reasons['all-uncertain']).toBe(1)
    expect(s.skipTokens).toEqual({ known: 20, reported: 1, unreported: 1 })
  })

  it('空输入仍渲染只读段；无 token 报 usage 时明说未测得而不是 0', () => {
    const text = renderCascadeReport([], [])
    expect(text).toContain('### 评估级联（AlphaEvolve / DGM，只读）')
    expect(text).toContain('全量测量: 0 条（经预筛 0 · 未走级联/旧记录 0）')
    expect(text).toContain('预筛跳过全量: 0 次')
    expect(text).toContain('未测')
    expect(text).toContain('不改判定、闸门或合并')
  })

  it('有记录/跳过时渲染计数与原因', () => {
    const text = renderCascadeReport(
      [rec({ screenSeed: 0, screenTaskIds: ['a', 'b'], screenTokens: 12 })],
      [skip()],
    )
    expect(text).toContain('全量测量: 1 条（经预筛 1 · 未走级联/旧记录 0）')
    expect(text).toContain('预筛跳过全量: 1 次（failed 1 · unmeasured 0）')
    expect(text).toContain('all-no-output 1')
    expect(text).toContain('记录侧 12（1 条报 usage）')
    expect(text).toContain('跳过台账侧 20（1 条报 usage）')
  })
})
