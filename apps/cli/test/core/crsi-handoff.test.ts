import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  appendHandoffRecord,
  classifyHandoff,
  computeDamage,
  handoffPath,
  HANDOFF_BUDGET_PARITY_MAX_ASYMMETRY_PCT,
  normalizeTitle,
  pairedStats,
  prepareHandoff,
  readHandoffs,
  readLessonsAt,
  renderHandoffPreview,
  renderHandoffReport,
  renderLessonsBlock,
  resolveHandoffTarget,
  runHandoff,
  selectEligibleSignals,
  summarizeHandoffBudgetParity,
  type HandoffRecord,
  type PreparedHandoff,
} from '../../src/core/crsi-handoff'
import type { Llm } from '../../src/providers/llm'
import type {
  PerformanceTask,
  SkillDeltaSample,
  TaskEvidence,
} from '../../src/core/task-performance'
import { LESSONS_FILE, loadAlwaysOnLessonsBlock } from '../../src/core/crsi-producer'
import { normalizeProblemKey } from '../../src/core/improvement-track'
import {
  JUDGE_VERSION,
  loadPerformanceTasks,
  performanceBatteryDigest,
} from '../../src/core/task-performance'
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))

const { readImprovementsMock, buildImprovementReportMock, renderSimBlockMock } = vi.hoisted(() => ({
  readImprovementsMock: vi.fn(() => []),
  buildImprovementReportMock: vi.fn(),
  renderSimBlockMock: vi.fn(),
}))
vi.mock('../../src/core/improvement-track', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/improvement-track')>()
  buildImprovementReportMock.mockImplementation(actual.buildImprovementReport)
  renderSimBlockMock.mockImplementation(actual.renderSimBlock)
  return {
    ...actual,
    readImprovements: readImprovementsMock,
    buildImprovementReport: buildImprovementReportMock,
    renderSimBlock: renderSimBlockMock,
  }
})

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

  it('按目标 skill 过滤已知任务信号；未知/合成 taskIds 保守保留', () => {
    const taskSkills = new Map<string, string | undefined>([
      ['perf-safe-conv-amount', 'safe-coding'],
      ['perf-tdd-range', 'tdd'],
      ['perf-tdd-merge-config', 'tdd'],
    ])
    const signals = [
      { ...sig('validation', 'safe task'), taskIds: ['perf-safe-conv-amount'] },
      { ...sig('skill-output', 'tdd task'), taskIds: ['perf-tdd-range'] },
      { ...sig('validation', 'synthetic id'), taskIds: ['validation: custom'] },
      { ...sig('validation', 'mixed tasks'), taskIds: ['perf-tdd-range', 'perf-safe-conv-amount'] },
    ]
    const got = selectEligibleSignals(signals, '', '', 10, {
      skillName: 'safe-coding',
      taskSkills,
    })
    expect(got.map((s) => s.title)).toEqual(['mixed tasks', 'synthetic id', 'safe task'])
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
  it('覆盖不完整（预算截断 / 有对不可测）⇒ 不给出 better 或 not-better', () => {
    expect(
      classifyHandoff({ meanDiff: 99, noise: 0, n: 2, headroom: 'ok', coverageComplete: false }),
    ).toBe('inconclusive')
    expect(
      classifyHandoff({ meanDiff: -99, noise: 0, n: 2, headroom: 'ok', coverageComplete: false }),
    ).toBe('inconclusive')
    expect(
      classifyHandoff({ meanDiff: 99, noise: 0, n: 2, headroom: 'ok', coverageComplete: true }),
    ).toBe('better')
  })
})

describe('handoff 台账', () => {
  it('追加后可读回，坏行跳过', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'handoff-ledger-')), 'handoffs.jsonl')
    const rec = {
      id: '1',
      timestamp: 't',
      skillName: 'safe-coding',
      sinceCommit: 'abc',
    } as HandoffRecord
    expect(appendHandoffRecord(rec, file)).toBe(true)
    writeFileSync(file, readFileSync(file, 'utf-8') + 'not json\n')
    expect(readHandoffs(file).map((r) => r.id)).toEqual(['1'])
  })
  it('路径存在但不是普通文件 ⇒ 返回 false，不假装写入', () => {
    const dir = mkdtempSync(join(tmpdir(), 'handoff-ledger-dir-'))
    expect(appendHandoffRecord({ id: 'x' } as HandoffRecord, dir)).toBe(false)
  })
  it('默认路径落在 ~/.mipham/crsi/handoffs.jsonl', () => {
    expect(handoffPath()).toMatch(/crsi[\\/]handoffs\.jsonl$/)
  })
})

const tempRoot = (lessons = ''): string => {
  const root = mkdtempSync(join(tmpdir(), 'handoff-root-'))
  mkdirSync(join(root, 'apps', 'cli'), { recursive: true })
  writeFileSync(join(root, LESSONS_FILE), lessons)
  return root
}

describe('resolveHandoffTarget', () => {
  it('按 frontmatter name 精确匹配；找不到返回错误', () => {
    const root = mkdtempSync(join(tmpdir(), 'handoff-skill-'))
    mkdirSync(join(root, 'apps/cli/skills/standard'), { recursive: true })
    writeFileSync(
      join(root, 'apps/cli/skills/standard/safe-coding.SKILL.md'),
      '---\nname: safe-coding\n---\n\nbody\n',
    )
    const got = resolveHandoffTarget(root, 'safe-coding')
    expect(got.ok).toBe(true)
    if (got.ok) expect(got.filePath).toBe('apps/cli/skills/standard/safe-coding.SKILL.md')
    expect(resolveHandoffTarget(root, 'nope').ok).toBe(false)
  })
})

describe('prepareHandoff', () => {
  const base = {
    skillName: 'safe-coding',
    targetFile: 'apps/cli/skills/standard/safe-coding.SKILL.md',
    sinceCommit: 'abc',
    requested: 3,
  }

  it('旧版文件在父提交不存在 ⇒ 空块（合法），不是错误', () => {
    const got = prepareHandoff({
      ...base,
      root: tempRoot('## warning: b\n- 严重度: warning\n- 建议: y\n'),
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
      root: tempRoot(),
      deps: { readLessonsAt: () => ({ content: null, error: 'bad commit' }) },
    })
    expect(got).toEqual({ ok: false, error: 'bad commit' })
  })

  it('两版常驻块逐字相同 ⇒ identical:true', () => {
    const warningLesson = '## warning: b\n- 严重度: warning\n- 建议: y\n'
    const got = prepareHandoff({
      ...base,
      root: tempRoot(warningLesson),
      deps: {
        readLessonsAt: () => ({ content: warningLesson }),
        readSignals: () => [],
        isDirty: () => false,
      },
    })
    expect(got.ok).toBe(true)
    if (got.ok) expect(got.prepared.identical).toBe(true)
  })

  it('--ablate-lessons：旧臂为空教训块、record 与块长度都反映消融', () => {
    const critical = '## security-rule: 只拦危险内容\n- 严重度: critical\n- 建议: 必须验证\n'
    const got = prepareHandoff({
      ...base,
      root: tempRoot(critical),
      ablateLessons: true,
      deps: {
        readLessonsAt: () => ({ content: critical }),
        readSignals: () => [],
        isDirty: () => false,
      },
    })
    expect(got.ok).toBe(true)
    if (got.ok) {
      expect(got.prepared.ablation).toBe('lessons-on-vs-off')
      expect(got.prepared.oldBlock).toBe('')
      expect(got.prepared.oldLessons).toEqual({ count: 0, chars: 0 })
      expect(got.prepared.newBlock.length).toBeGreaterThan(0)
      expect(got.prepared.identical).toBe(false)
    }
  })

  it('--ablate-lessons 且当前无常驻教训 ⇒ identical:true（无事可消融）', () => {
    const got = prepareHandoff({
      ...base,
      root: tempRoot('## warning: b\n- 严重度: warning\n- 建议: y\n'),
      ablateLessons: true,
      deps: {
        readLessonsAt: () => ({ content: null }),
        readSignals: () => [],
        isDirty: () => false,
      },
    })
    expect(got.ok).toBe(true)
    if (got.ok) {
      expect(got.prepared.ablation).toBe('lessons-on-vs-off')
      expect(got.prepared.newBlock).toBe('')
      expect(got.prepared.identical).toBe(true)
    }
  })

  it('该 skill 没有绑定 gate 题 ⇒ ok:false，并列出可测 skill', () => {
    const got = prepareHandoff({
      ...base,
      skillName: 'unbound-skill',
      root: tempRoot(),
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
  const mockGit = vi.mocked(execFileSync)

  beforeEach(() => mockGit.mockReset())

  it('坏 commit ⇒ error', () => {
    mockGit.mockImplementationOnce(() => {
      throw new Error('bad')
    })
    const got = readLessonsAt('/r', 'bad')
    expect(got.content).toBeNull()
    expect(got.error).toContain('不在本仓')
  })

  it('根提交（无父）⇒ error', () => {
    mockGit.mockReturnValueOnce('').mockImplementationOnce(() => {
      throw new Error('no parent')
    })
    const got = readLessonsAt('/r', 'abc')
    expect(got.content).toBeNull()
    expect(got.error).toContain('根提交')
  })

  it('父提交里没有该文件 ⇒ content:null 且无 error', () => {
    mockGit
      .mockReturnValueOnce('')
      .mockReturnValueOnce('')
      .mockImplementationOnce(() => {
        throw new Error('no file')
      })
    expect(readLessonsAt('/r', 'abc')).toEqual({ content: null })
  })

  it('正常读取 ⇒ 内容（首尾空白裁掉）', () => {
    mockGit
      .mockReturnValueOnce('')
      .mockReturnValueOnce('')
      .mockReturnValueOnce('')
      .mockReturnValueOnce('## a: x\n')
    expect(readLessonsAt('/r', 'abc')).toEqual({ content: '## a: x' })
  })
})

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

const two = (): PreparedHandoff =>
  prepared({
    eligible: [
      { category: 'p', title: 'c', suggestion: 's', evidence: [] },
      { category: 'p', title: 'd', suggestion: 's', evidence: [] },
    ],
    requested: 2,
  })

const three = (): PreparedHandoff =>
  prepared({
    eligible: [
      { category: 'p', title: 'c', suggestion: 's', evidence: [] },
      { category: 'p', title: 'd', suggestion: 's', evidence: [] },
      { category: 'p', title: 'e', suggestion: 's', evidence: [] },
    ],
    requested: 3,
  })
const ev = (base: [number, number], post: [number, number]) => [
  { id: 't1', basePass: base[0], baseSeen: 1, postPass: post[0], postSeen: 1 },
  { id: 't2', basePass: base[1], baseSeen: 1, postPass: post[1], postSeen: 1 },
]
const prop = () =>
  vi.fn().mockResolvedValue({
    filePath: 'f',
    originalContent: 'o',
    newContent: 'n',
    description: 'd',
  })

describe('runHandoff', () => {
  it('两臂都更高、headroom 存在 ⇒ better', async () => {
    const measure = vi
      .fn()
      .mockResolvedValueOnce(sample([50], [50], ev([0, 1], [0, 1])))
      .mockResolvedValueOnce(sample([50], [70], ev([0, 1], [0, 1])))
      .mockResolvedValueOnce(sample([50], [50], ev([0, 1], [0, 1])))
      .mockResolvedValueOnce(sample([50], [70], ev([0, 1], [0, 1])))
    const rec = await runHandoff(two(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure },
    })
    expect(rec.aggregate.verdict).toBe('better')
  })

  it('两臂相同 ⇒ inconclusive', async () => {
    const measure = vi.fn().mockResolvedValue(sample([50], [50], ev([0, 1], [0, 1])))
    const rec = await runHandoff(two(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure },
    })
    expect(rec.aggregate.verdict).toBe('inconclusive')
  })

  it('基线每题全过 ⇒ no-headroom，且伤害差仍记录', async () => {
    const measure = vi.fn().mockResolvedValue(sample([100], [50], ev([1, 1], [0, 1])))
    const rec = await runHandoff(two(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure },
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
      deps: { produce: prop(), measure },
    })
    expect(rec.pairs[0]?.reason).toBe('measure-null')
    expect(rec.aggregate.verdict).toBe('unmeasurable')
  })

  it('空模型闸 failed ⇒ 该对排除', async () => {
    const bad = { ...sample([50], [50], ev([0, 1], [0, 1])), nullModelPassed: 1, nullModelTotal: 4 }
    const rec = await runHandoff(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure: vi.fn().mockResolvedValue(bad) },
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
      deps: { produce: prop(), measure },
    })
    expect(rec.measured).toBe(1)
    expect(rec.budgetExhausted).toBe(true)
  })

  it('预算截断（2 对强正差、第 3 对被砍）⇒ inconclusive，不是 better', async () => {
    const old = () => sample([50], [50], ev([0, 1], [0, 1]))
    const better = () => sample([50], [80], ev([0, 1], [0, 1]))
    const measure = vi
      .fn()
      .mockResolvedValueOnce(old())
      .mockResolvedValueOnce(better())
      .mockResolvedValueOnce(old())
      .mockResolvedValueOnce(better())
    const rec = await runHandoff(three(), {} as Llm, {
      k: 1,
      budget: 80,
      now: 't',
      deps: { produce: prop(), measure },
    })
    expect(rec.budgetExhausted).toBe(true)
    expect(rec.measured).toBe(2)
    expect(rec.aggregate.meanDiff).toBe(30)
    expect(rec.aggregate.verdict).toBe('inconclusive')
  })

  it('有对因测量失败被排除（剩 2 对强正差）⇒ inconclusive，不是 better', async () => {
    const old = () => sample([50], [50], ev([0, 1], [0, 1]))
    const better = () => sample([50], [80], ev([0, 1], [0, 1]))
    const measure = vi
      .fn()
      .mockResolvedValueOnce(old())
      .mockResolvedValueOnce(better())
      .mockResolvedValueOnce(old())
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(old())
      .mockResolvedValueOnce(better())
    const rec = await runHandoff(three(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure },
    })
    expect(rec.pairs[1]?.reason).toBe('measure-null')
    expect(rec.aggregate.verdict).toBe('inconclusive')
  })

  it('SIM 块只冻结一次（两臂共享同一份，不被中途重读）', async () => {
    readImprovementsMock.mockClear()
    const measure = vi.fn().mockResolvedValue(sample([50], [50], ev([0, 1], [0, 1])))
    await runHandoff(two(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure },
    })
    expect(readImprovementsMock).toHaveBeenCalledTimes(1)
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
        deps: { produce: prop(), measure },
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
      deps: { produce: prop(), measure: vi.fn().mockResolvedValue(noTokens) },
    })
    expect(rec.aggregate.tokensOld).toBeNull()
    expect(rec.aggregate.tokenAccounting).toBe('none')
  })

  it('源码不含合并闸/待批准状态的引用（结构性守卫）', () => {
    const src = readFileSync(join(import.meta.dirname, '../../src/core/crsi-handoff.ts'), 'utf-8')
    expect(src).not.toMatch(/crsi-modify|approvePending|setPendingVerdict|setPendingProbation/)
  })
})

const record = (): HandoffRecord => ({
  id: 'x',
  timestamp: 't',
  skillName: 'safe-coding',
  sinceCommit: 'abc1234def',
  oldLessons: { count: 1, chars: 10 },
  newLessons: { count: 2, chars: 20, dirty: false },
  requested: 2,
  eligible: 2,
  measured: 2,
  k: 1,
  budgetExhausted: false,
  headroom: 'none',
  reason: 'no-headroom',
  pairs: [
    {
      signalKey: 'p::c',
      measurable: true,
      deltaOld: 0,
      deltaNew: 10,
      diff: 10,
      tokensOld: 5,
      tokensNew: 5,
      nullModel: 'passed',
      damageOld: 1,
      damageNew: 2,
      damageDiff: -1,
    },
    {
      signalKey: 'p::d',
      measurable: true,
      deltaOld: 0,
      deltaNew: 10,
      diff: 10,
      tokensOld: 5,
      tokensNew: 5,
      nullModel: 'passed',
      damageOld: 0,
      damageNew: 0,
      damageDiff: 0,
    },
  ],
  aggregate: {
    meanDiff: 10,
    noise: 0,
    noiseUnestimated: false,
    minEffect: 20,
    verdict: 'unmeasurable',
    tokensOld: 10,
    tokensNew: 10,
    tokenAccounting: 'full',
    damageOld: 1,
    damageNew: 2,
    damageDiff: -1,
  },
})

describe('handoff 消融模式', () => {
  it('runHandoff 把 ablation 写进记录，且两臂实际使用空块 vs 当前块', async () => {
    const blocks: string[] = []
    const produce = vi.fn(async (_s, _l, _f, _r, block: string) => {
      blocks.push(block)
      return { filePath: 'f', originalContent: 'o', newContent: 'n', description: 'd' }
    })
    let call = 0
    const measure = vi.fn().mockImplementation(async () => {
      call++
      return call % 2 === 0
        ? sample([0, 0], [100, 100], ev([0, 0], [1, 1]))
        : sample([0, 0], [0, 0], ev([0, 0], [0, 0]))
    })
    const rec = await runHandoff(
      prepared({
        ablation: 'lessons-on-vs-off',
        oldBlock: '',
        newBlock: 'CURRENT',
        oldLessons: { count: 0, chars: 0 },
        eligible: [
          { category: 'p', title: 'c', suggestion: 's', evidence: [] },
          { category: 'p', title: 'd', suggestion: 's', evidence: [] },
        ],
        requested: 2,
      }),
      {} as Llm,
      {
        k: 4,
        now: '2026-01-01T00:00:00.000Z',
        deps: { produce: produce as never, measure: measure as never },
      },
    )
    expect(rec.ablation).toBe('lessons-on-vs-off')
    expect(blocks).toEqual(['', 'CURRENT', '', 'CURRENT'])
    expect(rec.aggregate.verdict).toBe('better')
  })

  it('报告与预览都标出消融模式与 diff 方向', () => {
    const rec = { ...record(), ablation: 'lessons-on-vs-off' as const }
    const report = renderHandoffReport(rec)
    expect(report).toContain('消融（lessons-on-vs-off）')
    expect(report).toContain('有教训 − 无教训')
    const preview = renderHandoffPreview(prepared({ ablation: 'lessons-on-vs-off' }), 5)
    expect(preview).toContain('消融（lessons-on-vs-off）')
  })
})

describe('renderHandoffReport', () => {
  it('报告包含判定、覆盖、无 headroom 说明、伤害差标注与不拦合并', () => {
    const text = renderHandoffReport(record())
    expect(text).toContain('requested 2')
    expect(text).toContain('no-headroom')
    expect(text).toContain('伤害差（非点火证据）')
    expect(text).toContain('不拦合并')
    expect(text).toContain('unmeasurable')
  })

  it('token 记账完整度写在报告里（不完整 ⇒ budget 只是近似止损）', () => {
    const text = renderHandoffReport({
      ...record(),
      aggregate: { ...record().aggregate, tokenAccounting: 'none' },
    })
    expect(text).toContain('token 记账: none')
    expect(text).toContain('近似止损')
  })

  it('预算对等披露：对称不出 ⚠️；不对称 >10% 或缺读数/记账不完整则标注', () => {
    expect(HANDOFF_BUDGET_PARITY_MAX_ASYMMETRY_PCT).toBe(10)
    const base = record()
    const ok = summarizeHandoffBudgetParity(base.aggregate)
    expect(ok.measured).toBe(true)
    expect(ok.asymmetryPct).toBe(0)
    expect(ok.warning).toBe(false)
    expect(renderHandoffReport(base)).toContain('预算对等: old 10 / new 10 token（不对称 0.0%')

    const skewAgg = { ...base.aggregate, tokensOld: 100, tokensNew: 50 }
    const skew = summarizeHandoffBudgetParity(skewAgg)
    expect(skew.asymmetryPct).toBeCloseTo(50, 6)
    expect(skew.warning).toBe(true)
    const skewText = renderHandoffReport({ ...base, aggregate: skewAgg })
    expect(skewText).toContain('不对称 50.0%')
    expect(skewText).toContain('⚠️ >10%')

    const partial = summarizeHandoffBudgetParity({
      ...base.aggregate,
      tokensOld: 100,
      tokensNew: 98,
      tokenAccounting: 'partial',
    })
    expect(partial.warning).toBe(true)

    const missingAgg = { ...base.aggregate, tokensOld: null, tokensNew: null }
    const missing = summarizeHandoffBudgetParity(missingAgg)
    expect(missing.measured).toBe(false)
    expect(missing.asymmetryPct).toBeNull()
    expect(renderHandoffReport({ ...base, aggregate: missingAgg })).toContain('预算对等: 未测得')
  })

  it('k<3 ⇒ 标注统计功效不足；结尾声明信号防泄漏的残留风险', () => {
    const text = renderHandoffReport(record())
    expect(text).toContain('统计功效不足')
    expect(text).toContain('残留风险')
  })

  it('覆盖不完整且判定 inconclusive ⇒ 报告说明降级原因', () => {
    const { reason: _drop, ...rest } = record()
    const text = renderHandoffReport({
      ...rest,
      measured: 1,
      headroom: 'ok',
      budgetExhausted: true,
      aggregate: { ...record().aggregate, verdict: 'inconclusive', meanDiff: 30 },
    })
    expect(text).toContain('覆盖不完整')
  })
})

describe('renderHandoffPreview', () => {
  it('预览给出估算调用数且声明未调用 LLM', () => {
    const text = renderHandoffPreview(prepared(), 5)
    expect(text).toContain('dry-run')
    expect(text).toContain('调用')
    expect(text).toContain('未写台账')
  })
})

// ── 变异测试补强（2026-12-19）：把上轮存活变异体对应到可观察行为 ──

describe('computeDamage 边界', () => {
  it('baseSeen=0 或 postSeen=0 均排除，绝不把缺席当成 loss', () => {
    expect(
      computeDamage([
        { id: 'a', basePass: 0, baseSeen: 0, postPass: 0, postSeen: 5 },
        { id: 'b', basePass: 5, baseSeen: 5, postPass: 0, postSeen: 0 },
      ]),
    ).toBeNull()
    expect(
      computeDamage([{ id: 'c', basePass: 10, baseSeen: 11, postPass: 7, postSeen: 11 }]),
    ).toBe(3)
  })
})

describe('pairedStats 方差分母（n-1）', () => {
  it('n=3 时分母可分辨：样本方差 = Σ(x-mean)²/2', () => {
    const got = pairedStats([0, 0, 3])
    expect(got.mean).toBe(1)
    expect(got.noise).toBeCloseTo(Math.sqrt(3), 10)
    expect(got.noiseUnestimated).toBe(false)
  })
})

describe('classifyHandoff 边界条件', () => {
  it('n>0 但 meanDiff=null ⇒ unmeasurable', () => {
    expect(classifyHandoff({ meanDiff: null, noise: null, n: 2, headroom: 'ok' })).toBe(
      'unmeasurable',
    )
  })
  it('n=0 且 meanDiff 非空 ⇒ unmeasurable（不落入阈值比较）', () => {
    expect(classifyHandoff({ meanDiff: 999, noise: 0, n: 0, headroom: 'ok' })).toBe('unmeasurable')
  })
  it('headroom=unknown 不是 none：正常比较', () => {
    expect(classifyHandoff({ meanDiff: 20, noise: 0, n: 2, headroom: 'unknown' })).toBe('better')
  })
  it('coverageComplete 缺省为 true；显式 false 时只降级方向性结论', () => {
    expect(classifyHandoff({ meanDiff: 20, noise: 0, n: 2, headroom: 'ok' })).toBe('better')
    expect(
      classifyHandoff({
        meanDiff: 30,
        noise: 0,
        n: 2,
        headroom: 'ok',
        coverageComplete: false,
      }),
    ).toBe('inconclusive')
  })
})

describe('handoff 台账权限与空白行', () => {
  it('appendHandoffRecord 以 0600 落盘并写单行 JSON + 换行', async () => {
    const { statSync } = await import('node:fs')
    const dir = mkdtempSync(join(tmpdir(), 'handoff-mode-'))
    const file = join(dir, 'nested', 'handoffs.jsonl')
    const rec = { id: 'm1', timestamp: 't' } as HandoffRecord
    expect(appendHandoffRecord(rec, file)).toBe(true)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    const raw = readFileSync(file, 'utf-8')
    expect(raw.endsWith('\n')).toBe(true)
    expect(JSON.parse(raw.trim())).toEqual(rec)
  })

  it('readHandoffs 跳过空白行与坏行', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'handoff-blank-')), 'handoffs.jsonl')
    writeFileSync(file, '\n   \n{"id":"ok"}\nnot json\n\n{"id":"ok2"}\n')
    expect(readHandoffs(file).map((r) => r.id)).toEqual(['ok', 'ok2'])
  })
})

describe('resolveHandoffTarget 重名与错误文案', () => {
  it('同名 skill 两份 ⇒ 报重名并列出两个路径', () => {
    const root = mkdtempSync(join(tmpdir(), 'handoff-dup-'))
    mkdirSync(join(root, 'apps/cli/skills/standard'), { recursive: true })
    mkdirSync(join(root, 'apps/cli/skills/mipham'), { recursive: true })
    writeFileSync(join(root, 'apps/cli/skills/standard/dup.SKILL.md'), '---\nname: dup\n---\n')
    writeFileSync(
      join(root, 'apps/cli/skills/mipham/dup2.mipham-skill.md'),
      '---\nname: dup\n---\n',
    )
    const got = resolveHandoffTarget(root, 'dup')
    expect(got.ok).toBe(false)
    if (!got.ok) {
      expect(got.error).toContain('skill 重名')
      expect(got.error).toMatch(/dup\.SKILL\.md, /)
      expect(got.error).toContain('dup.SKILL.md')
      expect(got.error).toContain('dup2.mipham-skill.md')
    }
  })

  it('找不到时错误串点名 skill 名', () => {
    const root = mkdtempSync(join(tmpdir(), 'handoff-none-'))
    const got = resolveHandoffTarget(root, 'ghost-skill')
    expect(got.ok).toBe(false)
    if (!got.ok) expect(got.error).toBe('未找到 skill: ghost-skill')
  })
})

describe('readLessonsAt 的 git 调用形状与 show 失败', () => {
  const mockGit = vi.mocked(execFileSync)
  beforeEach(() => mockGit.mockReset())

  it('四条 git 命令的参数与 cwd/timeout/encoding', () => {
    mockGit.mockReturnValue('')
    mockGit
      .mockReturnValueOnce('')
      .mockReturnValueOnce('')
      .mockReturnValueOnce('')
      .mockReturnValueOnce('## a: x\n')
    readLessonsAt('/repo', 'abc')
    expect(mockGit.mock.calls[0]!.slice(0, 2)).toEqual(['git', ['cat-file', '-e', 'abc^{commit}']])
    expect(mockGit.mock.calls[1]!.slice(0, 2)).toEqual([
      'git',
      ['rev-parse', '--verify', 'abc^^{commit}'],
    ])
    expect(mockGit.mock.calls[2]!.slice(0, 2)).toEqual([
      'git',
      ['cat-file', '-e', `abc^:${LESSONS_FILE}`],
    ])
    expect(mockGit.mock.calls[3]!.slice(0, 2)).toEqual(['git', ['show', `abc^:${LESSONS_FILE}`]])
    expect(mockGit.mock.calls[3]![2]).toEqual({
      cwd: '/repo',
      timeout: 5000,
      encoding: 'utf-8',
    })
  })

  it('show 失败 ⇒ error 带原消息，不静默当空', () => {
    mockGit
      .mockReturnValueOnce('')
      .mockReturnValueOnce('')
      .mockReturnValueOnce('')
      .mockImplementationOnce(() => {
        throw new Error('boom-show')
      })
    const got = readLessonsAt('/repo', 'abc')
    expect(got.content).toBeNull()
    expect(got.error).toContain('读取旧版教训失败')
    expect(got.error).toContain('boom-show')
  })
})

describe('prepareHandoff 补强', () => {
  const base = {
    skillName: 'safe-coding',
    targetFile: 'apps/cli/skills/standard/safe-coding.SKILL.md',
    sinceCommit: 'abc',
    requested: 3,
  }

  it('当前仓库读不到 crsi-lessons.md ⇒ ok:false 并点名路径', () => {
    const root = mkdtempSync(join(tmpdir(), 'handoff-nolessons-'))
    const got = prepareHandoff({
      ...base,
      root,
      deps: {
        readLessonsAt: () => ({ content: null }),
        readSignals: () => [],
        isDirty: () => false,
      },
    })
    expect(got.ok).toBe(false)
    if (!got.ok) {
      expect(got.error).toContain(LESSONS_FILE)
      expect(got.error).toContain(root)
    }
  })

  it('两版教训统计与 eligible 选择、dirty 标记都进 PreparedHandoff', () => {
    const oldLesson = '## critical: old\n- 严重度: critical\n- 建议: y\n'
    const newLesson =
      '## critical: old\n- 严重度: critical\n- 建议: y\n\n' +
      '## critical: fresh\n- 严重度: critical\n- 建议: z\n'
    const got = prepareHandoff({
      ...base,
      root: tempRoot(newLesson),
      deps: {
        readLessonsAt: () => ({ content: oldLesson }),
        readSignals: () => [sig('p', 'fresh'), sig('p', 'never-seen')],
        isDirty: () => true,
      },
    })
    expect(got.ok).toBe(true)
    if (got.ok) {
      expect(got.prepared.oldBlock).toBe(renderLessonsBlock(oldLesson))
      expect(got.prepared.newBlock).toBe(renderLessonsBlock(newLesson))
      expect(got.prepared.identical).toBe(false)
      expect(got.prepared.oldLessons).toEqual({
        count: 1,
        chars: renderLessonsBlock(oldLesson).length,
      })
      expect(got.prepared.newLessons).toEqual({
        count: 2,
        chars: renderLessonsBlock(newLesson).length,
        dirty: true,
      })
      // 'fresh' 在 new 教训里出现 → 排除；'never-seen' 两版都没出现 → 入选。
      expect(got.prepared.eligible.map((s) => s.title)).toEqual(['never-seen'])
      expect(got.prepared.requested).toBe(3)
      expect(got.prepared.tasks.length).toBeGreaterThan(0)
    }
  })

  it('prepareHandoff 用电池 taskIds 的 skill 归属排除其它 skill 的信号', () => {
    const got = prepareHandoff({
      ...base,
      root: tempRoot('## warning: b\n- 严重度: warning\n- 建议: y\n'),
      deps: {
        readLessonsAt: () => ({ content: '' }),
        readSignals: () => [
          { ...sig('validation', 'safe signal'), taskIds: ['perf-safe-conv-amount'] },
          {
            ...sig('skill-output', 'tdd signal'),
            taskIds: ['perf-tdd-range', 'perf-tdd-merge-config'],
          },
          { ...sig('validation', 'synthetic signal'), taskIds: ['validation: custom'] },
        ],
        isDirty: () => false,
      },
    })
    expect(got.ok).toBe(true)
    if (got.ok) {
      expect(got.prepared.eligible.map((s) => s.title)).toEqual(['synthetic signal', 'safe signal'])
    }
  })

  it('deps 省略时走默认 readLessonsAt/readSignals/isDirty（dirty=true）', () => {
    // 默认 readSignals 读 per-pid 临时 home；同一进程里先跑的测试文件可能已写进
    // signal-inbox.jsonl（Stryker / 进程复用），先清掉保证「默认 inbox 为空」的前提。
    const home = join(tmpdir(), `mipham-test-home-${process.pid}`)
    rmSync(join(home, '.mipham', 'crsi', 'signal-inbox.jsonl'), { force: true })
    const mockGit = vi.mocked(execFileSync)
    mockGit.mockReset()
    const lesson = '## critical: a\n- 严重度: critical\n- 建议: x\n'
    mockGit.mockImplementation((_cmd: string, args?: readonly string[]) => {
      const argv = args ?? []
      if (argv.includes('--porcelain')) return ' M apps/cli/crsi-lessons.md\n'
      if (argv[0] === 'show') return lesson
      return ''
    })
    const got = prepareHandoff({ ...base, root: tempRoot(lesson), requested: 5 })
    expect(got.ok).toBe(true)
    if (got.ok) {
      expect(got.prepared.newLessons.dirty).toBe(true)
      expect(got.prepared.oldLessons.count).toBe(1)
      expect(got.prepared.eligible).toEqual([])
    }
    expect(mockGit.mock.calls.some((c) => (c[1] as string[]).includes('--porcelain'))).toBe(true)
  })

  it('deps 省略且 git status 失败 ⇒ dirty 视为 false（不抛错）', () => {
    const mockGit = vi.mocked(execFileSync)
    mockGit.mockReset()
    const lesson = '## critical: a\n- 严重度: critical\n- 建议: x\n'
    mockGit.mockImplementation((_cmd: string, args?: readonly string[]) => {
      const argv = args ?? []
      if (argv.includes('--porcelain')) throw new Error('git status failed')
      if (argv[0] === 'show') return lesson
      return ''
    })
    const got = prepareHandoff({ ...base, root: tempRoot(lesson) })
    expect(got.ok).toBe(true)
    if (got.ok) expect(got.prepared.newLessons.dirty).toBe(false)
  })
})

describe('runHandoff 补强（完整读数与边界）', () => {
  it('identical 短路：完整默认记录字段、无 model/budget/ablation 键', async () => {
    const rec = await runHandoff(prepared({ identical: true }), {} as Llm, {
      k: 2,
      now: '2026-12-19T00:00:00.000Z',
      deps: { produce: vi.fn(), measure: vi.fn() },
    })
    expect(rec).toMatchObject({
      timestamp: '2026-12-19T00:00:00.000Z',
      skillName: 'safe-coding',
      sinceCommit: 'abc',
      oldLessons: { count: 1, chars: 10 },
      newLessons: { count: 2, chars: 20, dirty: false },
      requested: 1,
      eligible: 1,
      measured: 0,
      k: 2,
      budgetExhausted: false,
      headroom: 'unknown',
      reason: 'identical-scaffold',
      pairs: [],
      aggregate: {
        meanDiff: null,
        noise: null,
        noiseUnestimated: false,
        minEffect: null,
        verdict: 'unmeasurable',
        tokensOld: null,
        tokensNew: null,
        tokenAccounting: 'none',
        damageOld: null,
        damageNew: null,
        damageDiff: null,
      },
    })
    expect('model' in rec).toBe(false)
    expect('budget' in rec).toBe(false)
    expect('ablation' in rec).toBe(false)
  })

  it('预算为 0：不跑任何一对，reason=budget-exhausted，model/budget 写入记录', async () => {
    const produce = vi.fn()
    const measure = vi.fn()
    const rec = await runHandoff(two(), {} as Llm, {
      k: 1,
      budget: 0,
      model: 'm1',
      now: 't',
      deps: { produce, measure },
    })
    expect(produce).not.toHaveBeenCalled()
    expect(rec.model).toBe('m1')
    expect(rec.budget).toBe(0)
    expect(rec.measured).toBe(0)
    expect(rec.budgetExhausted).toBe(true)
    expect(rec.reason).toBe('budget-exhausted')
    expect(rec.headroom).toBe('unknown')
    expect(rec.aggregate.minEffect).toBeNull()
    expect(rec.aggregate.tokensOld).toBeNull()
    expect(rec.aggregate.tokensNew).toBeNull()
    expect(rec.aggregate.tokenAccounting).toBe('none')
    expect(rec.aggregate.damageOld).toBeNull()
    expect(rec.aggregate.damageNew).toBeNull()
    expect(rec.aggregate.damageDiff).toBeNull()
    expect(rec.aggregate.verdict).toBe('unmeasurable')
  })

  it('proposal 返回 null ⇒ proposal-null 对，不调 measure，reason=all-pairs-unmeasurable', async () => {
    const produce = vi.fn().mockResolvedValue(null)
    const measure = vi.fn()
    const rec = await runHandoff(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce, measure },
    })
    expect(produce).toHaveBeenCalledTimes(1)
    expect(measure).not.toHaveBeenCalled()
    expect(rec.measured).toBe(0)
    expect(rec.reason).toBe('all-pairs-unmeasurable')
    expect(rec.pairs).toHaveLength(1)
    expect(rec.pairs[0]).toEqual({
      signalKey: 'p::c',
      measurable: false,
      reason: 'proposal-null',
      deltaOld: null,
      deltaNew: null,
      diff: null,
      tokensOld: null,
      tokensNew: null,
      nullModel: 'untested',
      damageOld: null,
      damageNew: null,
      damageDiff: null,
    })
    expect(rec.aggregate.meanDiff).toBeNull()
    expect(rec.aggregate.minEffect).toBeNull()
  })

  it('两对都 better：diff=新−旧、伤害差=旧−新、token 合计与 full 记账、nullModel passed', async () => {
    const good = (base: number[], post: number[], evidence: TaskEvidence[]): SkillDeltaSample => ({
      skillName: 'safe-coding',
      baselineScores: base,
      postScores: post,
      baselineTokens: [10],
      postTokens: [10],
      taskEvidence: evidence,
      nullModelPassed: 0,
      nullModelTotal: 2,
    })
    const oldEvidence: TaskEvidence[] = [
      { id: 't1', basePass: 5, baseSeen: 5, postPass: 3, postSeen: 5 }, // 2
      { id: 't2', basePass: 4, baseSeen: 5, postPass: 4, postSeen: 5 }, // 0, headroom via 4<5
    ]
    const newEvidence: TaskEvidence[] = [
      { id: 't1', basePass: 5, baseSeen: 5, postPass: 5, postSeen: 5 },
      { id: 't2', basePass: 4, baseSeen: 5, postPass: 5, postSeen: 5 },
    ]
    const measure = vi
      .fn()
      .mockResolvedValueOnce(good([50], [50], oldEvidence))
      .mockResolvedValueOnce(good([50], [80], newEvidence))
      .mockResolvedValueOnce(good([50], [50], oldEvidence))
      .mockResolvedValueOnce(good([50], [80], newEvidence))
    const rec = await runHandoff(two(), {} as Llm, {
      k: 2,
      now: 't',
      deps: { produce: prop(), measure },
    })
    expect(rec.measured).toBe(2)
    expect(rec.headroom).toBe('ok')
    expect(rec.reason).toBeUndefined()
    expect(rec.budgetExhausted).toBe(false)
    for (const p of rec.pairs) {
      expect(p.measurable).toBe(true)
      expect(p.deltaOld).toBe(0)
      expect(p.deltaNew).toBe(30)
      expect(p.diff).toBe(30)
      expect(p.tokensOld).toBe(20)
      expect(p.tokensNew).toBe(20)
      expect(p.nullModel).toBe('passed')
      expect(p.damageOld).toBe(2)
      expect(p.damageNew).toBe(0)
      expect(p.damageDiff).toBe(2)
    }
    expect(rec.aggregate).toEqual({
      meanDiff: 30,
      noise: 0,
      noiseUnestimated: false,
      minEffect: 20,
      verdict: 'better',
      tokensOld: 40,
      tokensNew: 40,
      tokenAccounting: 'full',
      damageOld: 4,
      damageNew: 0,
      damageDiff: 4,
    })
  })

  it('nullModel 只有两臂都 passed 才是 passed，否则 untested（仍可测）', async () => {
    const plain = sample([50], [50], ev([0, 1], [0, 1]))
    const withPassGate = {
      ...sample([50], [80], ev([0, 1], [0, 1])),
      nullModelPassed: 0,
      nullModelTotal: 2,
    }
    const measure = vi.fn().mockResolvedValueOnce(plain).mockResolvedValueOnce(withPassGate)
    const rec = await runHandoff(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure },
    })
    expect(rec.pairs[0]?.measurable).toBe(true)
    expect(rec.pairs[0]?.nullModel).toBe('untested')
    expect(rec.pairs[0]?.diff).toBe(30)
  })

  it('token 记账 partial：一对有 token 一对没有 ⇒ 合计 null，不得补 0', async () => {
    const withTokens = sample([50], [50], ev([0, 1], [0, 1]), 10)
    const noTokens = {
      skillName: 'safe-coding',
      baselineScores: [50],
      postScores: [50],
      taskEvidence: ev([0, 1], [0, 1]),
    }
    const measure = vi
      .fn()
      .mockResolvedValueOnce(withTokens)
      .mockResolvedValueOnce(withTokens)
      .mockResolvedValueOnce(noTokens)
      .mockResolvedValueOnce(noTokens)
    const rec = await runHandoff(two(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure },
    })
    expect(rec.measured).toBe(2)
    expect(rec.aggregate.tokenAccounting).toBe('partial')
    expect(rec.aggregate.tokensOld).toBeNull()
    expect(rec.aggregate.tokensNew).toBeNull()
    expect(rec.pairs[0]?.tokensOld).toBe(20)
    expect(rec.pairs[1]?.tokensOld).toBeNull()
  })

  it('单臂 token 缺失（baseline 有、post 无）⇒ 该臂 tokens=null（不因 && 变异抛错）', async () => {
    const half = {
      skillName: 'safe-coding',
      baselineScores: [50],
      postScores: [50],
      baselineTokens: [10],
      taskEvidence: ev([0, 1], [0, 1]),
    }
    const rec = await runHandoff(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure: vi.fn().mockResolvedValue(half) },
    })
    expect(rec.pairs[0]?.tokensOld).toBeNull()
    expect(rec.pairs[0]?.tokensNew).toBeNull()
    expect(rec.aggregate.tokenAccounting).toBe('none')
  })

  it('无可测题/伤害缺失：damage 聚合 null；只有 baseSeen=0 证据 ⇒ headroom unknown', async () => {
    const noEvidence = {
      skillName: 'safe-coding',
      baselineScores: [50],
      postScores: [50],
      baselineTokens: [1],
      postTokens: [1],
      taskEvidence: [{ id: 'x', basePass: 0, baseSeen: 0, postPass: 0, postSeen: 1 }],
    }
    const rec = await runHandoff(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure: vi.fn().mockResolvedValue(noEvidence) },
    })
    expect(rec.headroom).toBe('unknown')
    expect(rec.aggregate.damageOld).toBeNull()
    expect(rec.aggregate.damageNew).toBeNull()
    expect(rec.aggregate.damageDiff).toBeNull()
  })

  it('produce 收到目标文件 reader 与冻结的 targetOf（taskIds + simBlock）', async () => {
    const root = tempRoot('## critical: a\n- 严重度: critical\n- 建议: x\n')
    const target = 'apps/cli/TARGET.md'
    writeFileSync(join(root, target), 'target-body\n')
    let seenTarget: { simBlock: string; taskIds: string[] } | undefined
    let readBack = ''
    const produce = vi.fn(
      async (
        _signal: unknown,
        _llm: unknown,
        files: string[],
        reader: (p: string) => string,
        _block: string,
        targetOf: () => { simBlock: string; taskIds: string[] },
      ) => {
        expect(files).toEqual([target])
        readBack = reader(target)
        seenTarget = targetOf()
        return { filePath: target, originalContent: 'o', newContent: 'n', description: 'd' }
      },
    )
    const measure = vi.fn().mockResolvedValue(sample([50], [50], ev([0, 1], [0, 1])))
    const p = prepared({
      root,
      targetFile: target,
      tasks: [{ id: 't1' }, { id: 't2' }] as PerformanceTask[],
    })
    await runHandoff(p, {} as Llm, { k: 1, now: 't', deps: { produce: produce as never, measure } })
    expect(readBack).toBe('target-body\n')
    expect(seenTarget?.taskIds).toEqual(['t1', 't2'])
    expect(typeof seenTarget?.simBlock).toBe('string')
  })

  it('headroom none 的 reason=no-headroom 且 minEffect 在 n=0 时缺席', async () => {
    const allPass = sample([100], [100], ev([1, 1], [1, 1]))
    const rec = await runHandoff(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure: vi.fn().mockResolvedValue(allPass) },
    })
    expect(rec.headroom).toBe('none')
    expect(rec.reason).toBe('no-headroom')
  })

  it('n=0（measure-null）时 minEffect=null、reason=all-pairs-unmeasurable', async () => {
    const rec = await runHandoff(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure: vi.fn().mockResolvedValue(null) },
    })
    expect(rec.reason).toBe('all-pairs-unmeasurable')
    expect(rec.aggregate.minEffect).toBeNull()
    expect(rec.aggregate.verdict).toBe('unmeasurable')
  })
})

describe('renderHandoffReport 补强（逐分支精确文案）', () => {
  const base = record()

  it('头部/脚手架/配对行/均值差/token 记账/伤害差/说明全部精确', () => {
    const text = renderHandoffReport({
      ...base,
      reason: undefined,
      newLessons: { count: 2, chars: 20, dirty: true },
      budgetExhausted: true,
      measured: 2,
      eligible: 2,
      k: 3,
      pairs: [
        {
          signalKey: 'p::c',
          measurable: true,
          deltaOld: -5,
          deltaNew: 10,
          diff: 15,
          tokensOld: null,
          tokensNew: 5,
          nullModel: 'passed',
          damageOld: 0,
          damageNew: 0,
          damageDiff: 0,
        },
        {
          signalKey: 'p::d',
          measurable: true,
          deltaOld: 0,
          deltaNew: 0,
          diff: 0,
          tokensOld: 5,
          tokensNew: 5,
          nullModel: 'passed',
          damageOld: 0,
          damageNew: 0,
          damageDiff: 0,
        },
      ],
      aggregate: {
        meanDiff: 7.5,
        noise: 2.5,
        noiseUnestimated: false,
        minEffect: 20,
        verdict: 'inconclusive',
        tokensOld: 10,
        tokensNew: 10,
        tokenAccounting: 'full',
        damageOld: 0,
        damageNew: 2,
        damageDiff: -2,
      },
    })
    expect(text).toContain('## 🔥 handoff 点火测试（skill: safe-coding, since: abc1234, k=3）')
    expect(text).toContain('工作树已修改')
    expect(text).toContain('requested 2 · eligible 2 · measured 2 · 预算用尽')
    expect(text).not.toContain('统计功效不足')
    expect(text).toContain('  #1 [p::c] old -5.0 | new +10.0 | diff +15.0 · tokens 未测得/5')
    expect(text).toContain('  #2 [p::d] old +0.0 | new +0.0 | diff +0.0 · tokens 5/5')
    expect(text).toContain('均值差: +7.5 · 配对噪声: 2.5 · 阈值: 20.0 ⇒ inconclusive')
    expect(text).toContain('token 记账: full')
    expect(text).not.toContain('近似止损')
    expect(text).toContain('伤害差（非点火证据）: old 丢失 0 题 · new 丢失 2 题（新臂多弄坏 2）')
  })

  it('不可测对：序号、reason 缺席显示 unknown；均值差未测得带 reason 后缀', () => {
    const text = renderHandoffReport({
      ...base,
      reason: 'all-pairs-unmeasurable',
      pairs: [
        {
          signalKey: 'p::x',
          measurable: false,
          deltaOld: null,
          deltaNew: null,
          diff: null,
          tokensOld: null,
          tokensNew: null,
          nullModel: 'untested',
          damageOld: null,
          damageNew: null,
          damageDiff: null,
        },
        {
          signalKey: 'p::y',
          measurable: false,
          reason: 'proposal-null',
          deltaOld: null,
          deltaNew: null,
          diff: null,
          tokensOld: null,
          tokensNew: null,
          nullModel: 'untested',
          damageOld: null,
          damageNew: null,
          damageDiff: null,
        },
      ],
      aggregate: {
        ...base.aggregate,
        meanDiff: null,
        noise: null,
        minEffect: null,
        verdict: 'unmeasurable',
        tokensOld: null,
        tokensNew: null,
        tokenAccounting: 'partial',
        damageOld: null,
        damageNew: null,
        damageDiff: null,
      },
    })
    expect(text).toContain('  #1 [p::x] 不可测（unknown）')
    expect(text).toContain('  #2 [p::y] 不可测（proposal-null）')
    expect(text).toContain('均值差: 未测得（all-pairs-unmeasurable）')
    expect(text).toContain('token 记账: partial（不完整 ⇒ budget 只是近似止损）')
    expect(text).toContain('伤害差（非点火证据）: 未测得')
  })

  it('n=1 噪声标未估计；无 reason 时无后缀；均值差 0 带 + 号', () => {
    const text = renderHandoffReport({
      ...base,
      reason: undefined,
      aggregate: {
        ...base.aggregate,
        meanDiff: 0,
        noise: 0,
        noiseUnestimated: true,
        minEffect: 20,
        verdict: 'inconclusive',
        tokenAccounting: 'none',
        damageOld: 1,
        damageNew: 1,
        damageDiff: 0,
      },
    })
    expect(text).toContain('均值差: +0.0 · 配对噪声: 未估计（n=1） · 阈值: 20.0 ⇒ inconclusive')
    expect(text).not.toContain('（all-pairs')
    expect(text).toContain('两臂相同')
  })

  it('minEffect 缺席时按 0.0 显示；覆盖不完整提示仅在 inconclusive 且缺覆盖时出现', () => {
    const text = renderHandoffReport({
      ...base,
      reason: undefined,
      measured: 1,
      eligible: 2,
      aggregate: { ...base.aggregate, meanDiff: 5, noise: 0, minEffect: null, verdict: 'better' },
    })
    expect(text).toContain('阈值: 0.0 ⇒ better')
    expect(text).not.toContain('覆盖不完整')
  })

  it('伤害差为正 ⇒ 新臂少弄坏；否则损伤方向不可反', () => {
    const text = renderHandoffReport({
      ...base,
      aggregate: { ...base.aggregate, damageOld: 0, damageNew: 3, damageDiff: 3 },
    })
    expect(text).toContain('新臂少弄坏 3')
    const same = renderHandoffReport({
      ...base,
      aggregate: { ...base.aggregate, damageOld: 2, damageNew: 2, damageDiff: 0 },
    })
    expect(same).toContain('两臂相同')
  })
})

describe('renderHandoffPreview 补强', () => {
  it('估算公式精确：eligible × 2 × (2k × tasks + 1)', () => {
    const p = prepared({
      eligible: [
        { category: 'p', title: 'c', suggestion: 's', evidence: [] },
        { category: 'a', title: 'b', suggestion: 's', evidence: [] },
      ],
      requested: 5,
      tasks: [{ id: 't1' }, { id: 't2' }, { id: 't3' }] as PerformanceTask[],
      oldBlock: 'OLD!',
      newBlock: 'NEWBLOCK',
      identical: true,
    })
    const text = renderHandoffPreview(p, 3)
    // 2 * 2 * (2*3*3 + 1) = 4 * 19 = 76
    expect(text).toContain('eligible 信号（2/5）: p::c, a::b')
    expect(text).toContain('gate 题数: 3 · k=3 · 估算 ≈ 76 次 LLM 调用')
    expect(text).toContain('旧常驻块: 4 字符 · 新常驻块: 8 字符（相同 ⇒ 会短路，不跑）')
  })

  it('无 eligible 时显示（无）而非空串', () => {
    const text = renderHandoffPreview(prepared({ eligible: [], requested: 0, identical: false }), 1)
    expect(text).toContain('eligible 信号（0/0）: （无）')
    expect(text).not.toContain('会短路')
  })
})

// ── 变异测试补强 第二轮 ──

describe('prepareHandoff 默认路径与旧版空内容的信号过滤', () => {
  const base = {
    skillName: 'safe-coding',
    targetFile: 'apps/cli/skills/standard/safe-coding.SKILL.md',
    sinceCommit: 'abc',
    requested: 3,
  }
  it('旧版无文件 + 信号标题字面是 Stryker 占位符：仍按「都没见过」入选', () => {
    const got = prepareHandoff({
      ...base,
      root: tempRoot('## critical: fresh\n- 严重度: critical\n- 建议: z\n'),
      deps: {
        readLessonsAt: () => ({ content: null }),
        readSignals: () => [sig('p', 'Stryker was here')],
        isDirty: () => false,
      },
    })
    expect(got.ok).toBe(true)
    if (got.ok) expect(got.prepared.eligible.map((s) => s.title)).toEqual(['Stryker was here'])
  })

  it('默认 isDirty：git status 空输出 ⇒ false；且调用参数带 --porcelain -- path', () => {
    const mockGit = vi.mocked(execFileSync)
    mockGit.mockReset()
    const lesson = '## critical: a\n- 严重度: critical\n- 建议: x\n'
    mockGit.mockImplementation((_cmd: string, args?: readonly string[]) => {
      const argv = args ?? []
      if (argv.includes('--porcelain')) return ''
      if (argv[0] === 'show') return lesson
      return ''
    })
    const got = prepareHandoff({ ...base, root: tempRoot(lesson) })
    expect(got.ok).toBe(true)
    if (got.ok) expect(got.prepared.newLessons.dirty).toBe(false)
    const statusCall = mockGit.mock.calls.find((c) => (c[1] as string[]).includes('--porcelain'))
    expect(statusCall?.[1]).toEqual(['status', '--porcelain', '--', LESSONS_FILE])
  })
})

describe('runHandoff 第二轮：非零旧差值、损伤方向、缺证据、噪声阈值', () => {
  const goodSample = (
    base: number[],
    post: number[],
    evidence?: TaskEvidence[],
    extra: Partial<SkillDeltaSample> = {},
  ): SkillDeltaSample => ({
    skillName: 'safe-coding',
    baselineScores: base,
    postScores: post,
    baselineTokens: [10],
    postTokens: [10],
    ...(evidence ? { taskEvidence: evidence } : {}),
    ...extra,
  })

  it('diff = new − old 在旧差值非零时可分辨（不是相加）', async () => {
    const measure = vi
      .fn()
      .mockResolvedValueOnce(goodSample([50], [60], ev([0, 1], [0, 1])))
      .mockResolvedValueOnce(goodSample([50], [80], ev([0, 1], [0, 1])))
    const rec = await runHandoff(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure },
    })
    expect(rec.pairs[0]?.deltaOld).toBe(10)
    expect(rec.pairs[0]?.deltaNew).toBe(30)
    expect(rec.pairs[0]?.diff).toBe(20)
    expect(rec.aggregate.meanDiff).toBe(20)
  })

  it('nullModel 顺序互换（old passed / new untested）仍是 untested', async () => {
    const withGate = {
      ...goodSample([50], [50], ev([0, 1], [0, 1])),
      nullModelPassed: 0,
      nullModelTotal: 2,
    }
    const plain = goodSample([50], [80], ev([0, 1], [0, 1]))
    const rec = await runHandoff(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: {
        produce: prop(),
        measure: vi.fn().mockResolvedValueOnce(withGate).mockResolvedValueOnce(plain),
      },
    })
    expect(rec.pairs[0]?.measurable).toBe(true)
    expect(rec.pairs[0]?.nullModel).toBe('untested')
  })

  it('伤害差方向：old 丢 1、new 丢 2 ⇒ diff = -1；聚合也走 old−new', async () => {
    const oldEv: TaskEvidence[] = [
      { id: 't1', basePass: 5, baseSeen: 5, postPass: 4, postSeen: 5 }, // 1
      { id: 't2', basePass: 4, baseSeen: 5, postPass: 4, postSeen: 5 }, // headroom
    ]
    const newEv: TaskEvidence[] = [
      { id: 't1', basePass: 5, baseSeen: 5, postPass: 3, postSeen: 5 }, // 2
      { id: 't2', basePass: 4, baseSeen: 5, postPass: 4, postSeen: 5 },
    ]
    const measure = vi
      .fn()
      .mockResolvedValueOnce(goodSample([50], [50], oldEv))
      .mockResolvedValueOnce(goodSample([50], [50], newEv))
    const rec = await runHandoff(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure },
    })
    expect(rec.pairs[0]?.damageOld).toBe(1)
    expect(rec.pairs[0]?.damageNew).toBe(2)
    expect(rec.pairs[0]?.damageDiff).toBe(-1)
    expect(rec.aggregate.damageOld).toBe(1)
    expect(rec.aggregate.damageNew).toBe(2)
    expect(rec.aggregate.damageDiff).toBe(-1)
  })

  it('一臂有证据、一臂缺 taskEvidence ⇒ 该对 damageDiff=null，聚合 damage 全 null（不补 0）', async () => {
    const withEv = goodSample([50], [50], ev([0, 1], [0, 1]))
    const noEv = goodSample([50], [80], undefined)
    const rec = await runHandoff(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: {
        produce: prop(),
        measure: vi.fn().mockResolvedValueOnce(withEv).mockResolvedValueOnce(noEv),
      },
    })
    expect(rec.pairs[0]?.measurable).toBe(true)
    expect(rec.pairs[0]?.damageOld).toBe(0)
    expect(rec.pairs[0]?.damageNew).toBeNull()
    expect(rec.pairs[0]?.damageDiff).toBeNull()
    expect(rec.aggregate.damageOld).toBe(0)
    expect(rec.aggregate.damageNew).toBeNull()
    expect(rec.aggregate.damageDiff).toBeNull()
  })

  it('两对中一对 damage=null ⇒ damageSum 用 every，不是 some 部分求和', async () => {
    const withEv = goodSample([50], [50], ev([0, 1], [0, 1]))
    const noEv = goodSample([50], [50], undefined)
    const measure = vi
      .fn()
      .mockResolvedValueOnce(withEv)
      .mockResolvedValueOnce(withEv)
      .mockResolvedValueOnce(noEv)
      .mockResolvedValueOnce(noEv)
    const rec = await runHandoff(two(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure },
    })
    expect(rec.measured).toBe(2)
    expect(rec.aggregate.damageOld).toBeNull()
    expect(rec.aggregate.damageNew).toBeNull()
    expect(rec.aggregate.damageDiff).toBeNull()
  })

  it('新臂缺 taskEvidence 不崩（pairEvidence push 有守卫）且 headroom 仍由旧臂证据决定', async () => {
    const oldEv = goodSample([50], [50], ev([0, 1], [0, 1]))
    const newNoEv = goodSample([50], [80], undefined)
    const measure = vi.fn().mockResolvedValueOnce(oldEv).mockResolvedValueOnce(newNoEv)
    const rec = await runHandoff(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure },
    })
    expect(rec.headroom).toBe('ok')
    expect(rec.pairs[0]?.measurable).toBe(true)
  })

  it('三对差值有噪声 ⇒ minEffect 取 2×噪声（不被 noise && 0 吞掉）', async () => {
    const threeEligible = three()
    const oldS = goodSample([50], [50], ev([0, 1], [0, 1]))
    const new30 = goodSample([50], [80], ev([0, 1], [0, 1]))
    const new60 = goodSample([50], [110], ev([0, 1], [0, 1]))
    const measure = vi
      .fn()
      .mockResolvedValueOnce(oldS)
      .mockResolvedValueOnce(new30)
      .mockResolvedValueOnce(oldS)
      .mockResolvedValueOnce(new30)
      .mockResolvedValueOnce(oldS)
      .mockResolvedValueOnce(new60)
    const rec = await runHandoff(threeEligible, {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce: prop(), measure },
    })
    expect(rec.aggregate.meanDiff).toBe(40)
    expect(rec.aggregate.noise).toBeGreaterThan(0)
    expect(rec.aggregate.minEffect).toBeCloseTo(Math.max(20, 2 * (rec.aggregate.noise ?? 0)), 10)
    expect(rec.aggregate.verdict).toBe('better')
  })

  it('measure 收到目标文件与冻结三件套；buildImprovementReport/renderSimBlock 参数正确', async () => {
    renderSimBlockMock.mockClear()
    buildImprovementReportMock.mockClear()
    const measure = vi.fn().mockResolvedValue(goodSample([50], [50], ev([0, 1], [0, 1])))
    await runHandoff(prepared(), {} as Llm, {
      k: 2,
      model: 'm-x',
      now: 't',
      deps: { produce: prop(), measure },
    })
    expect(measure).toHaveBeenCalledWith(
      expect.anything(),
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: 'o',
        newContent: 'n',
      },
      { k: 2 },
    )
    expect(renderSimBlockMock).toHaveBeenCalledTimes(1)
    expect(renderSimBlockMock).toHaveBeenCalledWith(
      [],
      undefined,
      expect.objectContaining({
        model: 'm-x',
        skill: 'safe-coding',
        batteryDigest: performanceBatteryDigest(),
        judge: JUDGE_VERSION,
      }),
    )
    const call = buildImprovementReportMock.mock.calls[0]!
    expect(call[1]).toEqual(['apps/cli/skills/standard/safe-coding.SKILL.md'])
    expect(call[2]).toBeUndefined()
    expect(call[3]).toMatchObject({
      problemKey: normalizeProblemKey('handoff: p: c'),
      rationale: 'handoff arm',
      model: 'm-x',
      batteryDigest: performanceBatteryDigest(),
      judge: JUDGE_VERSION,
    })
  })
})

describe('renderHandoffReport 第三轮：覆盖/伤害/占位符', () => {
  const base = record()
  const rep = (over: Partial<HandoffRecord>, agg: Partial<HandoffRecord['aggregate']> = {}) =>
    renderHandoffReport({
      ...base,
      reason: undefined,
      ...over,
      aggregate: { ...base.aggregate, ...agg },
    })

  it('可测对缺少数值 ⇒ signed 显示未测得', () => {
    const text = renderHandoffReport({
      ...base,
      reason: undefined,
      pairs: [
        {
          signalKey: 'p::z',
          measurable: true,
          deltaOld: null,
          deltaNew: null,
          diff: null,
          tokensOld: null,
          tokensNew: null,
          nullModel: 'untested',
          damageOld: null,
          damageNew: null,
          damageDiff: null,
        },
      ],
    })
    expect(text).toContain('old 未测得 | new 未测得 | diff 未测得 · tokens 未测得/未测得')
  })

  it('覆盖不完整提示：inconclusive 且 measured<eligible；或 inconclusive 且 budgetExhausted；完整时不提示', () => {
    const warn = '覆盖不完整（预算截断或存在不可测对）⇒ 判定上限 inconclusive'
    expect(
      rep({ measured: 1, eligible: 2, budgetExhausted: false }, { verdict: 'inconclusive' }),
    ).toContain(warn)
    expect(
      rep({ measured: 2, eligible: 2, budgetExhausted: true }, { verdict: 'inconclusive' }),
    ).toContain(warn)
    expect(
      rep({ measured: 2, eligible: 2, budgetExhausted: false }, { verdict: 'inconclusive' }),
    ).not.toContain(warn)
    expect(
      rep({ measured: 2, eligible: 2, budgetExhausted: false }, { verdict: 'better' }),
    ).not.toContain(warn)
    expect(
      rep({ measured: 3, eligible: 2, budgetExhausted: false }, { verdict: 'inconclusive' }),
    ).not.toContain(warn)
  })

  it('伤害字段部分 null ⇒ 仍显示未测得（不能只要求「非全 null」）', () => {
    const partialA = rep({}, { damageOld: 1, damageNew: null, damageDiff: null })
    expect(partialA).toContain('伤害差（非点火证据）: 未测得')
    const partialB = rep({}, { damageOld: 1, damageNew: 2, damageDiff: null })
    expect(partialB).toContain('伤害差（非点火证据）: 未测得')
  })

  it('非消融、非 dirty、非预算用尽、full 记账时报告里没有任何占位符泄漏', () => {
    const text = rep(
      { newLessons: { count: 2, chars: 20, dirty: false }, budgetExhausted: false },
      { tokenAccounting: 'full' },
    )
    expect(text).not.toContain('Stryker')
    expect(text).not.toContain('消融模式下')
    expect(text.endsWith('本读数不拦合并。')).toBe(true)
  })

  it('预览逐行形状固定（不出现占位符或空行漂移）', () => {
    const text = renderHandoffPreview(prepared({ identical: false }), 2)
    const lines = text.split('\n')
    expect(lines).toHaveLength(6)
    expect(lines[0]).toBe('## 🔎 handoff 预览（dry-run，skill: safe-coding）')
    expect(lines[1]).toBe('旧常驻块: 3 字符 · 新常驻块: 3 字符')
    expect(lines[2]).toBe('eligible 信号（1/1）: p::c')
    expect(lines[3]).toContain('gate 题数: 1 · k=2 · 估算 ≈ 10 次 LLM 调用')
    expect(lines[4]).toBe('')
    expect(lines[5]).toBe('说明: dry-run 未调用 LLM，未写台账。')
    expect(text).not.toContain('Stryker')
  })
})

// ── 变异测试补强 第三轮（边角与精确文案）──
describe('handoff 第三轮补强', () => {
  it('resolveHandoffTarget：skill 路径是目录（读失败）时跳过而不是抛错', () => {
    const root = mkdtempSync(join(tmpdir(), 'handoff-dir-'))
    mkdirSync(join(root, 'apps/cli/skills/standard/bad.SKILL.md'), { recursive: true })
    const got = resolveHandoffTarget(root, 'any')
    expect(got.ok).toBe(false)
    if (!got.ok) expect(got.error).toContain('未找到 skill: any')
  })

  it('无绑定 gate 题时列出的可测 skill 去重且不含空项', () => {
    const expected = [
      ...new Set(
        loadPerformanceTasks()
          .map((t) => t.skill)
          .filter((s): s is string => !!s),
      ),
    ].join(', ')
    const got = prepareHandoff({
      skillName: 'unbound-skill',
      targetFile: 'x',
      sinceCommit: 'abc',
      requested: 1,
      root: tempRoot(),
      deps: {
        readLessonsAt: () => ({ content: null }),
        readSignals: () => [],
        isDirty: () => false,
      },
    })
    expect(got.ok).toBe(false)
    if (!got.ok) {
      expect(got.error).toBe(`skill "unbound-skill" 没有绑定的 gate 题（可测：${expected}）`)
      expect(got.error).not.toContain('undefined')
      expect(got.error).not.toContain(', ,')
    }
  })

  it('token 配对单边缺失：old 有 / new 无 ⇒ partial；反向也 partial', async () => {
    const withT = sample([50], [50], ev([0, 1], [0, 1]), 10)
    const noT = {
      skillName: 'safe-coding',
      baselineScores: [50],
      postScores: [50],
      taskEvidence: ev([0, 1], [0, 1]),
    }
    const mk = (a: SkillDeltaSample, b: SkillDeltaSample) =>
      runHandoff(prepared(), {} as Llm, {
        k: 1,
        now: 't',
        deps: {
          produce: prop(),
          measure: vi.fn().mockResolvedValueOnce(a).mockResolvedValueOnce(b),
        },
      })
    const r1 = await mk(withT, noT)
    expect(r1.pairs[0]?.tokensOld).toBe(20)
    expect(r1.pairs[0]?.tokensNew).toBeNull()
    expect(r1.aggregate.tokenAccounting).toBe('partial')
    const r2 = await mk(noT, withT)
    expect(r2.pairs[0]?.tokensOld).toBeNull()
    expect(r2.pairs[0]?.tokensNew).toBe(20)
    expect(r2.aggregate.tokenAccounting).toBe('partial')
  })

  it('伤害：old 缺证据 / new 有证据 ⇒ damageOld=null、damageNew=0、damageDiff=null', async () => {
    const noEv = {
      skillName: 'safe-coding',
      baselineScores: [50],
      postScores: [50],
      baselineTokens: [1],
      postTokens: [1],
    }
    const withEv = sample([50], [80], ev([0, 1], [0, 1]))
    const rec = await runHandoff(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: {
        produce: prop(),
        measure: vi.fn().mockResolvedValueOnce(noEv).mockResolvedValueOnce(withEv),
      },
    })
    expect(rec.pairs[0]?.damageOld).toBeNull()
    expect(rec.pairs[0]?.damageNew).toBe(0)
    expect(rec.pairs[0]?.damageDiff).toBeNull()
    expect(rec.aggregate.damageOld).toBeNull()
    expect(rec.aggregate.damageNew).toBe(0)
    expect(rec.aggregate.damageDiff).toBeNull()
  })

  it('报告行用换行连接（不是拼接），伤害三字段任缺一都显示未测得', () => {
    const base = record()
    const text = renderHandoffReport({
      ...base,
      reason: undefined,
      aggregate: { ...base.aggregate, damageOld: null, damageNew: 0, damageDiff: null },
    })
    expect(text).toContain('\n旧脚手架:')
    expect(text.split('\n').length).toBeGreaterThan(5)
    expect(text).toContain('伤害差（非点火证据）: 未测得')
  })
})

describe('meta-level reset（ClinEvolve reset-target）', () => {
  it('prepareHandoff 读取 reset-target 基线并带进 prepared 与预览', () => {
    const got = prepareHandoff({
      root: tempRoot('## warning: b\n- 严重度: warning\n- 建议: y\n'),
      skillName: 'safe-coding',
      targetFile: 'apps/cli/skills/standard/safe-coding.SKILL.md',
      sinceCommit: 'abc',
      requested: 1,
      resetTargetRef: 'BASE',
      deps: {
        readLessonsAt: () => ({ content: null }),
        readSignals: () => [],
        isDirty: () => false,
        readSkillAt: (_root, ref, file) => {
          expect(ref).toBe('BASE')
          expect(file).toBe('apps/cli/skills/standard/safe-coding.SKILL.md')
          return { content: 'BASE SKILL' }
        },
      },
    })
    expect(got.ok).toBe(true)
    if (got.ok) {
      expect(got.prepared.resetTarget).toEqual({
        ref: 'BASE',
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        content: 'BASE SKILL',
      })
      const preview = renderHandoffPreview(got.prepared, 3)
      expect(preview).toContain(
        '目标任务程序重置: BASE:apps/cli/skills/standard/safe-coding.SKILL.md',
      )
    }
  })

  it('reset-target 读取失败 ⇒ ok:false，不静默当空', () => {
    const got = prepareHandoff({
      root: tempRoot(),
      skillName: 'safe-coding',
      targetFile: 'apps/cli/skills/standard/safe-coding.SKILL.md',
      sinceCommit: 'abc',
      requested: 1,
      resetTargetRef: 'BASE',
      deps: {
        readLessonsAt: () => ({ content: null }),
        readSignals: () => [],
        isDirty: () => false,
        readSkillAt: () => ({ content: null, error: 'bad ref' }),
      },
    })
    expect(got).toEqual({ ok: false, error: 'bad ref' })
  })

  it('runHandoff 两臂都读到 reset-target 基线内容，记录与报告标出重置', async () => {
    const contents: string[] = []
    const produce = vi.fn(async (_s, _l, _files, readContent: (p: string) => string) => {
      contents.push(readContent('apps/cli/skills/standard/safe-coding.SKILL.md'))
      return { filePath: 'f', originalContent: 'base', newContent: 'n', description: 'd' }
    })
    const measure = vi.fn().mockResolvedValue(sample([50], [50], ev([0, 1], [0, 1])))
    const rec = await runHandoff(
      prepared({
        resetTarget: {
          ref: 'BASE',
          filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
          content: 'BASE SKILL',
        },
      }),
      {} as Llm,
      {
        k: 1,
        now: '2026-01-01T00:00:00.000Z',
        deps: { produce: produce as never, measure },
      },
    )
    expect(contents).toEqual(['BASE SKILL', 'BASE SKILL'])
    expect(rec.resetTarget).toEqual({
      ref: 'BASE',
      filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
      chars: 10,
    })
    expect(renderHandoffReport(rec)).toContain(
      '目标任务程序重置: BASE:apps/cli/skills/standard/safe-coding.SKILL.md',
    )
  })
})
