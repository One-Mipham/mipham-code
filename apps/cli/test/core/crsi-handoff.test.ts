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
  renderLessonsBlock,
  resolveHandoffTarget,
  selectEligibleSignals,
  type HandoffRecord,
} from '../../src/core/crsi-handoff'
import { LESSONS_FILE, loadAlwaysOnLessonsBlock } from '../../src/core/crsi-producer'
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))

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
    appendHandoffRecord(rec, file)
    writeFileSync(file, readFileSync(file, 'utf-8') + 'not json\n')
    expect(readHandoffs(file).map((r) => r.id)).toEqual(['1'])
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
