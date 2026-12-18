import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  appendHandoffRecord,
  classifyHandoff,
  computeDamage,
  handoffPath,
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
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))

const { readImprovementsMock } = vi.hoisted(() => ({ readImprovementsMock: vi.fn(() => []) }))
vi.mock('../../src/core/improvement-track', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/improvement-track')>()
  return { ...actual, readImprovements: readImprovementsMock }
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
      skillName: 'code-review',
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
