import { describe, it, expect } from 'vitest'
import {
  FAILURE_MAP_REPEAT_THRESHOLD,
  buildFailureMap,
  renderFailureMapBlock,
  renderFailureMapReport,
  verifyFailureMap,
  type FailureMap,
  type FailureMapInput,
  type FailureMapMechanism,
} from '../../src/core/crsi-failure-map'
import {
  normalizeProblemKey,
  type CrsiDecision,
  type ImprovementRecord,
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
  changeSet: ['f.md'],
  causal: true,
  baselineScores: [0],
  postScores: [0],
  deltaMean: 0,
  noise: 0,
  minEffect: 20,
  verdict: 'inconclusive',
  ...over,
})

const decision = (over: Partial<CrsiDecision> = {}): CrsiDecision => ({
  id: 'd1',
  source: 'human',
  decision: 'rejected',
  filePath: 'f.md',
  timestamp: '2026-12-11T00:00:00Z',
  ...over,
})

const mech = (over: Partial<FailureMapMechanism> = {}): FailureMapMechanism => ({
  key: 'k',
  label: 'L',
  categories: [],
  sourceCount: 1,
  repeatCount: 1,
  signalOccurrences: 0,
  taskIds: [],
  conditions: [],
  sources: [{ kind: 'signal', id: 's1' }],
  ...over,
})

describe('buildFailureMap 条件、标签与去重边界', () => {
  it('条件折叠空白并截断 200 字符加省略号；恰好 200 不加', () => {
    const exact = 'a'.repeat(200)
    const long = 'b'.repeat(250)
    const map = buildFailureMap({
      signals: [
        signal({ title: exact, occurrences: 1 }),
        signal({ category: 'long', title: long, occurrences: 1 }),
      ],
    })
    const exactM = map.mechanisms.find((m) => m.key === normalizeProblemKey(`timeout: ${exact}`))!
    expect(exactM.conditions).toEqual([exact])
    const longM = map.mechanisms.find((m) => m.key === normalizeProblemKey(`long: ${long}`))!
    expect(longM.conditions).toEqual([`${'b'.repeat(200)}…`])
  })

  it('条件折叠内部空白并去重（同一归一化后文本只保留一次）', () => {
    const map = buildFailureMap({
      signals: [signal({ title: 'A   B' }), signal({ title: 'A B' })],
    })
    expect(map.mechanisms).toHaveLength(1)
    expect(map.mechanisms[0]!.conditions).toEqual(['A B'])
    // 来源 id 用原始 title ⇒ 两条 signal 来源不同；缺省 occurrences 每条 +1
    expect(map.mechanisms[0]!.sourceCount).toBe(2)
    expect(map.mechanisms[0]!.signalOccurrences).toBe(2)
  })

  it('标签取首个创建者并 trim / 空白回落 key；超 160 截断', () => {
    const longTitle = 'T'.repeat(200)
    const map = buildFailureMap({
      signals: [
        signal({ category: 'x', title: '   spaced label   ', problemKey: 'pk' }),
        signal({ category: 'y', title: '   ', problemKey: 'pk2' }),
        signal({ category: 'z', title: longTitle, problemKey: 'pk3' }),
      ],
    })
    expect(map.mechanisms.find((m) => m.key === 'pk')!.label).toBe('spaced label')
    expect(map.mechanisms.find((m) => m.key === 'pk2')!.label).toBe('pk2')
    expect(map.mechanisms.find((m) => m.key === 'pk3')!.label).toBe('T'.repeat(160))
  })

  it('signal 归属：problemKey 优先、taskIds 与 distinctTasks 合并去重、单任务才挂来源 taskId', () => {
    const map = buildFailureMap({
      signals: [
        signal({
          problemKey: '  Custom Key  ',
          taskIds: ['t1', 't2'],
          distinctTasks: ['t2', 't3', ''],
          occurrences: 4,
        }),
        signal({
          problemKey: '  Custom Key  ',
          taskIds: ['t1'],
          distinctTasks: [],
          occurrences: 2,
        }),
      ],
    })
    const m = map.mechanisms[0]!
    expect(m.key).toBe('custom key')
    expect(m.taskIds).toEqual(['t1', 't2', 't3'])
    expect(m.sources).toHaveLength(1)
    expect(m.sources[0]!.taskId).toBeUndefined() // 第一个来源 taskIds 长度 2
    expect(m.signalOccurrences).toBe(6)
    expect(m.categories).toEqual(['timeout'])
  })

  it('signal 仅一条 taskIds 时来源带 taskId；仅 distinctTasks 不挂 taskId；空 taskId 不计数', () => {
    const map = buildFailureMap({
      signals: [
        signal({ problemKey: 'one', taskIds: ['only'], occurrences: 1 }),
        signal({ problemKey: 'distinct', taskIds: [], distinctTasks: ['d1'], occurrences: 1 }),
        signal({ problemKey: 'empty', taskIds: [''], occurrences: 1 }),
      ],
    })
    expect(map.mechanisms.find((m) => m.key === 'one')!.sources[0]!.taskId).toBe('only')
    expect(map.mechanisms.find((m) => m.key === 'distinct')!.sources[0]!.taskId).toBeUndefined()
    expect(map.mechanisms.find((m) => m.key === 'empty')!.taskIds).toEqual([])
  })

  it('record 键：problemKey → postFailureDigest → baselineFailureDigest → id；标签 rationale；不完整臂不算失败题', () => {
    const map = buildFailureMap({
      records: [
        record({
          id: 'r-problem',
          problemKey: 'PK',
          rationale: 'ignored label',
          taskEvidence: [
            { id: 'f', basePass: 1, baseSeen: 1, postPass: 1, postSeen: 3 },
            { id: 'seen0', basePass: 0, baseSeen: 0, postPass: 0, postSeen: 0 },
            { id: 'ok', basePass: 1, baseSeen: 1, postPass: 1, postSeen: 1 },
          ],
        }),
        record({ id: 'r-base-digest', baselineFailureDigest: '  Base   Boom ', rationale: 'why' }),
        record({ id: 'r-none', rationale: '   ' }),
      ],
    })
    const pk = map.mechanisms.find((m) => m.key === 'pk')!
    expect(pk.label).toBe('PK')
    expect(pk.taskIds).toEqual(['f'])
    expect(pk.sources[0]!.taskId).toBe('f')
    expect(pk.sources[0]!.detail).toBe('inconclusive')
    const digest = map.mechanisms.find((m) => m.key === 'digest:base boom')!
    expect(digest.label).toBe('why')
    expect(digest.conditions).toEqual(['Base Boom'])
    const none = map.mechanisms.find((m) => m.key === 'improvement:r-none')!
    expect(none.label).toBe('improvement:r-none')
    expect(none.sources[0]!.taskId).toBeUndefined()
  })

  it('record 多失败题不挂来源 taskId；两条失败题才计数；baseline+post digest 均入条件去重', () => {
    const map = buildFailureMap({
      records: [
        record({
          postFailureDigest: 'same',
          baselineFailureDigest: 'same',
          taskEvidence: [
            { id: 'b', basePass: 0, baseSeen: 1, postPass: 0, postSeen: 1 },
            { id: 'a', basePass: 0, baseSeen: 1, postPass: 0, postSeen: 1 },
          ],
        }),
      ],
    })
    const m = map.mechanisms[0]!
    expect(m.key).toBe('digest:same')
    expect(m.taskIds).toEqual(['a', 'b'])
    expect(m.conditions).toEqual(['same'])
    expect(m.sources[0]!.taskId).toBeUndefined()
  })

  it('record 的 decisionId 只在存在同 id 决定时附带', () => {
    const map = buildFailureMap({
      records: [record({ id: 'r-x', problemKey: 'p' }), record({ id: 'r-y', problemKey: 'p' })],
      decisions: [decision({ id: 'r-x', problemKey: 'p' })],
    })
    const m = map.mechanisms.find((x) => x.key === 'p')!
    const sx = m.sources.find((s) => s.kind === 'improvement' && s.id === 'r-x')!
    const sy = m.sources.find((s) => s.kind === 'improvement' && s.id === 'r-y')!
    expect(sx.decisionId).toBe('r-x')
    expect('decisionId' in sy).toBe(false)
  })

  it('decision 键：problemKey → 归一化 description → id；detail 带 outcome，无 outcome 只有 decision', () => {
    const map = buildFailureMap({
      decisions: [
        decision({ id: 'd1', problemKey: 'p1', description: 'desc' }),
        decision({
          id: 'd2',
          problemKey: undefined,
          description: '  Some  Desc ',
          outcome: 'merged',
        }),
        decision({ id: 'd3', problemKey: undefined, description: undefined, decision: 'approved' }),
      ],
    })
    expect(map.mechanisms.find((m) => m.key === 'p1')!.label).toBe('desc')
    const d2 = map.mechanisms.find((m) => m.key === 'some desc')!
    expect(d2.label).toBe('Some  Desc')
    expect(d2.sources[0]!.detail).toBe('rejected/merged')
    const d3 = map.mechanisms.find((m) => m.key === 'decision:d3')!
    expect(d3.sources[0]!.detail).toBe('approved')
    expect(d3.sources[0]!.decisionId).toBe('d3')
  })

  it('同 source kind:id 跨机制去重（来源只进首个机制 bucket）', () => {
    const map = buildFailureMap({
      signals: [signal({ problemKey: 'k1', category: 'c', title: 't', occurrences: 2 })],
      decisions: [decision({ id: 'd1', problemKey: 'k2' })],
    })
    expect(map.totalSources).toBe(2)
    expect(map.mechanisms.map((m) => m.key).sort()).toEqual(['k1', 'k2'])
  })

  it('排序：sourceCount 降序 → signalOccurrences 降序 → key 升序', () => {
    const map = buildFailureMap({
      signals: [
        signal({ problemKey: 'b', occurrences: 1 }),
        signal({ problemKey: 'a', occurrences: 1 }),
      ],
      records: [record({ id: 'r1', problemKey: 'a' })],
    })
    // a: 2 sources (signal + improvement); b: 1 source
    expect(map.mechanisms.map((m) => m.key)).toEqual(['a', 'b'])

    const occ = buildFailureMap({
      signals: [
        signal({ problemKey: 'x', occurrences: 1 }),
        signal({ problemKey: 'y', occurrences: 5 }),
      ],
    })
    expect(occ.mechanisms.map((m) => m.key)).toEqual(['y', 'x'])
  })

  it('空 tasks/记录/决定/教训输入都不崩；默认参数空地图', () => {
    expect(buildFailureMap()).toEqual({ mechanisms: [], totalSources: 0, warnings: [] })
    // 空缺建议的教训块被 extractCrsiLessonSummaries 跳过（title && suggestion 才 flush）
    expect(buildFailureMap({ lessons: '## a: b\n- 建议: \n' }).mechanisms).toEqual([])
    const oneLesson = buildFailureMap({
      lessons: '## Cat: Title\n- 建议: 建议内容\n',
    })
    expect(oneLesson.mechanisms[0]!.key).toBe('cat: title')
    expect(oneLesson.mechanisms[0]!.sources[0]!.id).toBe('lesson:Cat: Title')
    expect(oneLesson.mechanisms[0]!.conditions).toEqual(['建议内容'])
  })
})

describe('verifyFailureMap 细项', () => {
  const input: FailureMapInput = { signals: [signal({ occurrences: 2 })] }

  it('零来源机制与 sourceCount 不符告警；跨机制重复来源告警', () => {
    const empty: FailureMap = {
      mechanisms: [
        mech({ key: 'zero', sources: [], sourceCount: 0 }),
        mech({ key: 'bad', sources: [{ kind: 'signal', id: 's1' }], sourceCount: 9 }),
        mech({ key: 'dup', sources: [{ kind: 'signal', id: 's1' }], sourceCount: 1 }),
      ],
      totalSources: 10,
      warnings: [],
    }
    const r = verifyFailureMap(empty, input)
    expect(r.ok).toBe(false)
    expect(r.warnings).toContain('机制 zero 无来源记录')
    expect(r.warnings).toContain('机制 bad sourceCount=9 与来源数 1 不符')
    expect(r.warnings.some((w) => w.includes('重复出现在地图'))).toBe(true)
    expect(r.warnings).toContain(`输入来源 signal:signal:timeout:Bash 超时 未出现在地图`)
  })

  it('阈值：默认 2 不要求单来源机制；threshold=1 时单来源机制缺失也告警', () => {
    const dropped: FailureMap = { mechanisms: [], totalSources: 0, warnings: [] }
    const lenient = verifyFailureMap(dropped, input)
    expect(lenient.warnings.some((w) => w.includes('重复机制'))).toBe(false)
    expect(FAILURE_MAP_REPEAT_THRESHOLD).toBe(2)
    const strict = verifyFailureMap(dropped, input, { threshold: 1 })
    expect(strict.warnings.some((w) => w.includes('重复机制') && w.includes('缺失'))).toBe(true)
  })

  it('同 key 机制计数不符告警（期望 vs 得到）', () => {
    const twoSignals: FailureMapInput = {
      signals: [signal({ occurrences: 1 }), signal({ occurrences: 1 })],
      records: [record({ id: 'rx', problemKey: normalizeProblemKey('timeout: Bash 超时') })],
    }
    const map = buildFailureMap(twoSignals)
    expect(map.mechanisms[0]!.sourceCount).toBe(2)
    const tampered = structuredClone(map)
    tampered.mechanisms[0]!.sources.pop()
    tampered.mechanisms[0]!.sourceCount = 1
    tampered.totalSources = 1
    const r = verifyFailureMap(tampered, twoSignals)
    expect(
      r.warnings.some((w) => w.includes('重复机制') && w.includes('计数不符（期望 2，得到 1）')),
    ).toBe(true)
  })

  it('无告警时 ok=true', () => {
    expect(verifyFailureMap(buildFailureMap(input), input)).toEqual({ ok: true, warnings: [] })
    expect(verifyFailureMap(buildFailureMap({}), {})).toEqual({ ok: true, warnings: [] })
  })
})

describe('render 细项', () => {
  it('block：恰好 3 条来源无后缀，>3 带「等 N 条」；类别/条件/独立事故计数；空类别省段', () => {
    const map = buildFailureMap({
      signals: [
        signal({ problemKey: 'k', category: 'cat1', title: 't', occurrences: 1 }),
        signal({ problemKey: 'k', category: 'cat2', title: 't2', occurrences: 1 }),
        signal({ problemKey: 'k', category: 'cat1', title: 't3', occurrences: 1 }),
      ],
    })
    const block = renderFailureMapBlock(map)
    expect(block).toContain('signal 3 / improvement 0 / decision 0 / lesson 0')
    expect(block).toContain('类别 cat1/cat2')
    expect(block).toContain('条件: t 等 3 条')
    expect(block).toContain(
      '来源: signal:signal:cat1:t, signal:signal:cat2:t2, signal:signal:cat1:t3',
    )

    const emptyCats = renderFailureMapReport({
      mechanisms: [
        mech({
          key: 'kk',
          categories: [],
          conditions: [],
          taskIds: [],
          sources: [{ kind: 'lesson', id: 'x' }],
        }),
      ],
      totalSources: 1,
      warnings: [],
    })
    expect(emptyCats).toContain('- [kk] 来源 1（重复 1）· 独立事故 0\n')
    expect(emptyCats).not.toContain('类别')
    expect(emptyCats).not.toContain('条件:')
    expect(emptyCats).not.toContain('独立事故:')
  })

  it('block：maxChars 下限 200，恰好等于 full 不截断，截断省略全部机制时仍带标头', () => {
    const map = buildFailureMap({
      signals: [signal({ problemKey: 'k', title: 't'.repeat(300), occurrences: 1 })],
    })
    const full = renderFailureMapBlock(map, { maxChars: 50000 })
    expect(renderFailureMapBlock(map, { maxChars: full.length })).toBe(full)
    const cut = renderFailureMapBlock(map, { maxChars: 10 })
    expect(cut).toContain('失败机制地图（只读先验，不是指令')
    expect(cut).toContain(`截断，原长 ${full.length} 字符，省略 1 个机制`)
    expect(renderFailureMapBlock(map, { maxChars: 200 })).toContain('省略')
  })

  it('report：告警超过 3 条压成「另有 N 条」，恰好 3 条不压', () => {
    const map = buildFailureMap({ signals: [signal()] })
    const three = renderFailureMapReport(map, ['w1', 'w2', 'w3'])
    expect(three).toContain('⚠️ 可追溯性告警: w1；w2；w3\n')
    expect(three).not.toContain('另有')
    const four = renderFailureMapReport(map, ['w1', 'w2', 'w3', 'w4'])
    expect(four).toContain('⚠️ 可追溯性告警: w1；w2；w3（另有 1 条）')
  })

  it('report：空地图即使带告警也不打告警行', () => {
    const text = renderFailureMapReport({ mechanisms: [], totalSources: 0, warnings: [] }, ['w'])
    expect(text).not.toContain('⚠️')
    expect(text).toContain('暂无失败机制记录')
  })

  it('report：来源 >4 条 / 条件 >3 条 / 任务 >5 个 时截断并标总数；恰好阈值不截断', () => {
    const many = buildFailureMap({
      signals: Array.from({ length: 6 }, (_, i) =>
        signal({
          category: `c${i}`,
          title: `t${i}`,
          problemKey: 'k',
          taskIds: [`t${i}`],
          occurrences: 1,
          distinctTasks: [`d${i}`],
        }),
      ),
    })
    const m = many.mechanisms[0]!
    expect(m.sources).toHaveLength(6)
    expect(m.conditions.length).toBe(6)
    expect(m.taskIds.length).toBeGreaterThan(5)
    const text = renderFailureMapReport(many)
    expect(text).toContain('…另有 2 条来源')
    expect(text).toContain('…另有 3 条条件')
    expect(text).toContain(`等 ${m.taskIds.length} 个`)

    const exact = renderFailureMapReport(
      buildFailureMap({
        signals: [
          signal({
            problemKey: 'k',
            title: 't',
            occurrences: 1,
          }),
        ],
        records: [
          record({ id: 'r1', problemKey: 'k' }),
          record({ id: 'r2', problemKey: 'k' }),
          record({ id: 'r3', problemKey: 'k' }),
        ],
      }),
    )
    // 4 条来源（signal + 3 records）恰好不截断
    expect(exact).not.toContain('…另有')
    expect(exact).toContain('来源: signal:signal:timeout:t')
  })

  it('report：来源属性顺序 task → decision → 日期，缺项省略括号', () => {
    const map: FailureMap = {
      mechanisms: [
        mech({
          key: 'k',
          sourceCount: 3,
          repeatCount: 3,
          sources: [
            {
              kind: 'improvement',
              id: 'r',
              taskId: 't',
              decisionId: 'd',
              timestamp: '2026-12-10T00:00:00Z',
            },
            { kind: 'signal', id: 's', timestamp: '2026-01-02T03:04:05Z' },
            { kind: 'decision', id: 'd' },
          ],
        }),
      ],
      totalSources: 3,
      warnings: [],
    }
    const text = renderFailureMapReport(map)
    expect(text).toContain('improvement:r（task:t · decision:d · 2026-12-10）')
    expect(text).toContain('signal:s（2026-01-02）')
    expect(text).toContain('decision:d ·')
  })

  it('report：恰好 12 个机制不追加省略脚注；来源数为 0 不引「来源:」空行', () => {
    const map: FailureMap = {
      mechanisms: Array.from({ length: 12 }, (_, i) =>
        mech({ key: `k${i}`, sources: [], sourceCount: 0, repeatCount: 0 }),
      ),
      totalSources: 0,
      warnings: [],
    }
    const text = renderFailureMapReport(map)
    expect(text).not.toContain('仅列前')
    expect(text).toContain('  来源: \n')
    expect(text).toContain('机制 12 · 来源 0（signal 0 / improvement 0 / decision 0 / lesson 0）')
  })
})
