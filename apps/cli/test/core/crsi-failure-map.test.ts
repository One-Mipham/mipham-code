import { describe, it, expect } from 'vitest'
import {
  buildFailureMap,
  verifyFailureMap,
  renderFailureMapBlock,
  renderFailureMapReport,
  FAILURE_MAP_BLOCK_MAX_CHARS,
  type FailureMapInput,
} from '../../src/core/crsi-failure-map'
import {
  normalizeProblemKey,
  type ImprovementRecord,
  type CrsiDecision,
} from '../../src/core/improvement-track'
import type { CrsiSignal } from '../../src/core/crsi-producer'

const signal = (over: Partial<CrsiSignal> = {}): CrsiSignal => ({
  category: 'timeout',
  title: 'Bash 超时',
  suggestion: '加 timeout',
  evidence: ['e'],
  ...over,
})

const record = (over: Partial<ImprovementRecord> = {}): ImprovementRecord => ({
  id: 'r1',
  timestamp: '2026-12-10T00:00:00Z',
  skillName: 'safe-coding',
  changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
  causal: true,
  baselineScores: [0],
  postScores: [0],
  deltaMean: 0,
  noise: 0,
  minEffect: 20,
  verdict: 'inconclusive',
  problemKey: normalizeProblemKey('timeout: Bash 超时'),
  ...over,
})

const decision = (over: Partial<CrsiDecision> = {}): CrsiDecision => ({
  id: 'r1',
  source: 'human',
  decision: 'rejected',
  filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
  problemKey: normalizeProblemKey('timeout: Bash 超时'),
  description: 'timeout: Bash 超时',
  timestamp: '2026-12-11T00:00:00Z',
  ...over,
})

const LESSONS = `# Lessons

## timeout: Bash 超时

- 建议: 加 timeout

## search: 全仓 Grep

- 建议: 先 scope
`

describe('buildFailureMap：确定性分组、来源链接与条件保留', () => {
  it('按 problemKey 聚合 signal / improvement / decision，并保留来源字段与独立任务', () => {
    const input: FailureMapInput = {
      signals: [
        signal({ occurrences: 3, taskIds: ['t1'], distinctTasks: ['t1', 't2'] }),
        signal({ category: 'search', title: '全仓 Grep', problemKey: 'search: 全仓 grep' }),
      ],
      records: [
        record({
          taskEvidence: [
            { id: 't1', basePass: 1, baseSeen: 3, postPass: 0, postSeen: 3 },
            { id: 't3', basePass: 3, baseSeen: 3, postPass: 3, postSeen: 3 },
          ],
          postFailureDigest: 't1: timeout',
        }),
      ],
      decisions: [decision()],
      lessons: LESSONS,
    }
    const map = buildFailureMap(input)
    const timeout = map.mechanisms.find((m) => m.key === normalizeProblemKey('timeout: Bash 超时'))!
    expect(timeout).toBeDefined()
    expect(timeout.sourceCount).toBe(4) // signal + improvement + decision + lesson
    expect(timeout.repeatCount).toBe(4)
    expect(timeout.signalOccurrences).toBe(3)
    expect(timeout.taskIds).toEqual(['t1', 't2'])
    expect(timeout.categories).toEqual(['timeout'])
    expect(timeout.conditions).toContain('Bash 超时')
    expect(timeout.conditions).toContain('t1: timeout')
    expect(timeout.conditions).toContain('加 timeout')
    const sigSource = timeout.sources.find((s) => s.kind === 'signal')!
    expect(sigSource.taskId).toBe('t1')
    const recSource = timeout.sources.find((s) => s.kind === 'improvement')!
    expect(recSource.id).toBe('r1')
    expect(recSource.decisionId).toBe('r1')
    expect(recSource.taskId).toBe('t1') // 仅一道 post 失败题 ⇒ 附 taskId
    expect(recSource.timestamp).toBe('2026-12-10T00:00:00Z')
    const decSource = timeout.sources.find((s) => s.kind === 'decision')!
    expect(decSource.decisionId).toBe('r1')
    const lessonSource = timeout.sources.find((s) => s.kind === 'lesson')!
    expect(lessonSource.id).toBe('lesson:timeout: Bash 超时')

    const search = map.mechanisms.find((m) => m.key === 'search: 全仓 grep')!
    expect(search.sources.map((s) => s.kind)).toEqual(['signal', 'lesson'])
    expect(map.totalSources).toBe(6)
    expect(map.warnings).toEqual([])
  })

  it('缺少 problemKey 的记录按失败摘要键分组；完全无键改按记录/决定 id 保留', () => {
    const map = buildFailureMap({
      records: [
        record({ id: 'r-dig', problemKey: undefined, postFailureDigest: 't9: boom' }),
        record({ id: 'r-solo', problemKey: undefined }),
      ],
      decisions: [decision({ id: 'd-solo', problemKey: undefined, description: undefined })],
    })
    expect(map.mechanisms.some((m) => m.key.startsWith('digest:'))).toBe(true)
    expect(map.mechanisms.some((m) => m.key === 'improvement:r-solo')).toBe(true)
    expect(map.mechanisms.some((m) => m.key === 'decision:d-solo')).toBe(true)
  })

  it('同样输入产出相同顺序（确定性排序：来源数 → signal occurrences → key）', () => {
    const input: FailureMapInput = {
      signals: [
        signal({ occurrences: 1 }),
        signal({ category: 'search', title: '全仓 Grep', occurrences: 5 }),
      ],
      lessons: LESSONS,
    }
    const a = buildFailureMap(input)
    const b = buildFailureMap(input)
    expect(a).toEqual(b)
    expect(a.mechanisms.map((m) => m.key)).toEqual([
      'search: 全仓 grep',
      normalizeProblemKey('timeout: Bash 超时'),
    ])
  })

  it('空输入 ⇒ 空地图（不是没有失败）', () => {
    const map = buildFailureMap({})
    expect(map.mechanisms).toEqual([])
    expect(map.totalSources).toBe(0)
    expect(renderFailureMapBlock(map)).toBe('')
    expect(renderFailureMapReport(map)).toContain('暂无失败机制记录')
  })
})

describe('verifyFailureMap：确定性可追溯性检查', () => {
  const input: FailureMapInput = {
    signals: [signal({ occurrences: 2 })],
    records: [record()],
    decisions: [decision()],
    lessons: LESSONS,
  }

  it('正常构建结果通过检查', () => {
    const map = buildFailureMap(input)
    expect(verifyFailureMap(map, input)).toEqual({ ok: true, warnings: [] })
  })

  it('引用不存在的来源 / 来源缺失 / 计数不符 / 重复机制丢失 ⇒ 告警', () => {
    const map = buildFailureMap(input)
    const tampered = structuredClone(map)
    tampered.mechanisms[0]!.sources.push({ kind: 'decision', id: 'ghost' })
    const r1 = verifyFailureMap(tampered, input)
    expect(r1.ok).toBe(false)
    expect(r1.warnings.some((w) => w.includes('不存在的来源'))).toBe(true)
    expect(r1.warnings.some((w) => w.includes('sourceCount'))).toBe(true)

    const dropped = structuredClone(map)
    dropped.mechanisms = []
    dropped.totalSources = 0
    const r2 = verifyFailureMap(dropped, input)
    expect(r2.ok).toBe(false)
    expect(r2.warnings.some((w) => w.includes('未出现在地图'))).toBe(true)
    expect(r2.warnings.some((w) => w.includes('重复机制'))).toBe(true)

    const wrongTotal = structuredClone(map)
    wrongTotal.totalSources += 1
    const r3 = verifyFailureMap(wrongTotal, input)
    expect(r3.warnings.some((w) => w.includes('totalSources'))).toBe(true)
  })
})

describe('renderFailureMapReport / renderFailureMapBlock：证据视图与有界先验', () => {
  const input: FailureMapInput = {
    signals: [
      signal({ occurrences: 2, taskIds: ['t1', 't2'] }),
      signal({ category: 'search', title: '全仓 Grep', occurrences: 1 }),
    ],
    records: [
      record({
        postFailureDigest: 't1: timeout',
        taskEvidence: [{ id: 't1', basePass: 0, baseSeen: 3, postPass: 0, postSeen: 3 }],
      }),
    ],
    decisions: [decision()],
    lessons: LESSONS,
  }

  it('报告段含机制/来源计数、来源链接、独立事故与只读声明', () => {
    const map = buildFailureMap(input)
    const text = renderFailureMapReport(map)
    expect(text).toContain('### 失败机制地图（只读 · 可追溯来源）')
    expect(text).toContain('只读，不判定、不改路由或闸门')
    expect(text).toContain('signal 2 / improvement 1 / decision 1 / lesson 2')
    expect(text).toContain('来源: signal:signal:timeout:Bash 超时')
    expect(text).toContain('improvement:r1（task:t1 · decision:r1 · 2026-12-10）')
    expect(text).toContain('独立事故: t1, t2')
    expect(text).toContain('条件: Bash 超时 | t1: timeout | 加 timeout')
  })

  it('可追溯性告警在报告顶部显示（只提示不判）', () => {
    const map = buildFailureMap(input)
    const text = renderFailureMapReport(map, ['输入来源 decision:x 未出现在地图'])
    expect(text).toContain('⚠️ 可追溯性告警: 输入来源 decision:x 未出现在地图')
  })

  it('block 有界：超长时截断并显式标原长与省略机制数，不静默丢', () => {
    const many: FailureMapInput = {
      signals: Array.from({ length: 40 }, (_, i) =>
        signal({ category: 'c', title: `失败 ${i}`, occurrences: 40 - i }),
      ),
    }
    const map = buildFailureMap(many)
    const block = renderFailureMapBlock(map, { maxChars: 400 })
    expect(block.length).toBeGreaterThan(0)
    expect(block.length).toBeLessThanOrEqual(480) // 标头 + 截断注记有余量
    expect(block).toContain('截断，原长')
    expect(block).toContain('省略')
    expect(block).toContain('机制 40')
    expect(renderFailureMapBlock(map, { maxChars: 50000 }).length).toBeGreaterThan(400)
    expect(renderFailureMapBlock(map).length).toBeLessThanOrEqual(FAILURE_MAP_BLOCK_MAX_CHARS + 100)
  })

  it('报告只列前 12 个机制并明说省略数量', () => {
    const many: FailureMapInput = {
      signals: Array.from({ length: 20 }, (_, i) =>
        signal({ category: 'c', title: `失败 ${i}`, occurrences: 20 - i }),
      ),
    }
    const text = renderFailureMapReport(buildFailureMap(many))
    expect(text).toContain('仅列前 12 / 20 个机制；其余 8 个未显示，不静默丢弃计数')
  })
})
