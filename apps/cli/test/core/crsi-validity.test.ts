import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-crsi-validity` }
})

import {
  appendValidityEvents,
  applyValidityEvents,
  closedEntityIds,
  closedLessonKeys,
  closedRubricIds,
  entityKey,
  readValidityEvents,
  validityPath,
  type ValidityEvent,
} from '../../src/core/crsi-validity-events'
import {
  buildRetainedValidity,
  formatValidityRow,
  renderValidityReport,
  renderValidityStats,
  resolveEntitySelector,
  shortValidityId,
  syncValidity,
} from '../../src/core/crsi-validity'
import { revocationKey } from '../../src/core/crsi-lesson-key'
import { LESSONS_FILE, loadAlwaysOnLessonsBlock } from '../../src/core/crsi-producer'
import { InstructionsLoader } from '../../src/core/instructions'
import { selectRubricsForProposal, type BehavioralRubric } from '../../src/core/crsi-rubrics'
import type { RetentionLooRecord } from '../../src/core/crsi-retention-loo'

const HOME = `${tmpdir()}/mipham-test-crsi-validity`
const LESSONS = [
  '## demo: lesson A',
  '- 建议: do A',
  '- 严重度: critical',
  '',
  '## demo: lesson B',
  '- 建议: do B',
  '- 严重度: critical',
  '',
].join('\n')
const keyA = revocationKey('demo: lesson A', 'do A')
const keyB = revocationKey('demo: lesson B', 'do B')

let tmp: string
beforeEach(() => {
  rmSync(HOME, { recursive: true, force: true })
  tmp = mkdtempSync(join(tmpdir(), 'validity-test-'))
})

function event(
  over: Partial<ValidityEvent> & Pick<ValidityEvent, 'kind' | 'id' | 'event'>,
): ValidityEvent {
  return { at: '2026-12-26T00:00:00.000Z', ...over }
}

function retentionRecord(over: Partial<RetentionLooRecord> = {}): RetentionLooRecord {
  return {
    id: 'rec-1',
    timestamp: '2026-12-26T05:00:00.000Z',
    k: 1,
    budgetExhausted: false,
    residentTotal: 1,
    skippedOverCap: 0,
    rules: [],
    lessons: [],
    summary: {
      rules: { retains: 0, candidate: 0, inconclusive: 0, unmeasured: 0 },
      lessons: { retains: 0, candidate: 0, inconclusive: 0, unmeasured: 0 },
      total: { retains: 0, candidate: 0, inconclusive: 0, unmeasured: 0 },
    },
    tokens: { total: null, accounting: 'none' },
    ...over,
  }
}

describe('validity events ledger', () => {
  it('applyValidityEvents 回放：observed/validated/superseded、重入开新区间、旧区间保留', () => {
    const map = applyValidityEvents([
      event({
        kind: 'lesson',
        id: 'L1',
        event: 'observed',
        at: '2026-01-01T00:00:00.000Z',
        validFrom: '2025-12-01T00:00:00.000Z',
      }),
      event({ kind: 'lesson', id: 'L1', event: 'validated', at: '2026-01-05T00:00:00.000Z' }),
      event({
        kind: 'lesson',
        id: 'L1',
        event: 'superseded',
        at: '2026-02-01T00:00:00.000Z',
        supersededBy: 'L2',
        reason: 'merged',
      }),
      event({ kind: 'lesson', id: 'L1', event: 'observed', at: '2026-03-01T00:00:00.000Z' }),
    ])
    const meta = map.get(entityKey('lesson', 'L1'))!
    expect(meta.intervals).toHaveLength(2)
    expect(meta.intervals[0]).toMatchObject({
      validFrom: '2025-12-01T00:00:00.000Z',
      validTo: '2026-02-01T00:00:00.000Z',
      supersededBy: 'L2',
      reason: 'merged',
    })
    expect(meta.intervals[1]).toEqual({ validFrom: '2026-03-01T00:00:00.000Z' })
    expect(meta.current).toBe(true)
    expect(meta.lastValidatedAt).toBe('2026-01-05T00:00:00.000Z')
    expect(closedEntityIds([], 'lesson').size).toBe(0)

    const closed = applyValidityEvents([
      event({ kind: 'lesson', id: 'L1', event: 'observed', at: '2026-01-01T00:00:00.000Z' }),
      event({
        kind: 'lesson',
        id: 'L1',
        event: 'invalidated',
        at: '2026-02-01T00:00:00.000Z',
        reason: 'stale',
      }),
      event({ kind: 'lesson', id: 'L1', event: 'invalidated', at: '2026-02-02T00:00:00.000Z' }),
    ]).get(entityKey('lesson', 'L1'))!
    expect(closed.current).toBe(false)
    expect(closed.intervals).toHaveLength(1)
    expect(closed.intervals[0]!.validTo).toBe('2026-02-01T00:00:00.000Z')
  })

  it('读/追加台账：坏行跳过；非普通文件追加返回 false', () => {
    const path = join(tmp, 'validity.jsonl')
    const good: ValidityEvent[] = [
      event({ kind: 'rule', id: 'r1', event: 'observed', title: 'Bash' }),
      event({ kind: 'rubric', id: 'rb1', event: 'validated', at: '2026-12-26T01:00:00.000Z' }),
      // 缺 supersededBy 的 superseded 事件视为坏行
      {
        at: '2026-12-26T00:00:00.000Z',
        kind: 'lesson',
        id: 'L9',
        event: 'superseded',
      } as unknown as ValidityEvent,
    ]
    expect(appendValidityEvents(good, path)).toBe(true)
    writeFileSync(path, readFileSync(path, 'utf-8') + '{broken\n', 'utf-8')
    const read = readValidityEvents(path)
    expect(read).toHaveLength(2)
    expect(read.map((e) => e.kind)).toEqual(['rule', 'rubric'])

    mkdirSync(join(tmp, 'dir'), { recursive: true })
    expect(appendValidityEvents([good[0]!], join(tmp, 'dir'))).toBe(false)
    expect(appendValidityEvents([], join(tmp, 'nothing'))).toBe(true)
  })
})

describe('buildRetainedValidity', () => {
  it('派生三类实体的 validFrom/validTo/supersededBy/lastValidatedAt', () => {
    const report = buildRetainedValidity({
      lessonsContent: '## demo: lesson A\n- 建议: do A\n- 严重度: critical\n',
      rules: [{ id: 'r1', title: 'Bash' }],
      rubrics: [
        {
          id: 'rb1',
          title: 'write a failing test first',
          createdAt: '2026-12-20T00:00:00.000Z',
          realizations: [
            { outcome: 'improved', timestamp: '2026-12-22T00:00:00.000Z' },
            { outcome: 'rejected', timestamp: '2026-12-25T00:00:00.000Z' },
          ],
        },
      ],
      snapshot: [
        { key: keyA, title: 'demo: lesson A', firstSeenAt: '2026-12-01T00:00:00.000Z' },
        { key: keyB, title: 'demo: lesson B', firstSeenAt: '2026-12-02T00:00:00.000Z' },
      ],
      reviews: new Map([
        [keyA, { key: keyA, title: 'demo: lesson A', at: '2026-12-10T00:00:00.000Z' }],
      ]),
      revoked: [{ at: '2026-12-15T00:00:00.000Z', key: keyB, title: 'demo: lesson B' }],
      events: [],
      retentionRecords: [
        retentionRecord({
          timestamp: '2026-12-26T05:00:00.000Z',
          rules: [
            {
              kind: 'rule',
              id: 'r1',
              toolName: 'Bash',
              enabled: true,
              verdict: 'retains',
              total: 8,
              matched: 8,
              withPass: 8,
              withoutPass: 0,
              diff: 8,
            },
          ],
          lessons: [
            {
              kind: 'lesson',
              id: keyA,
              title: 'demo: lesson A',
              severity: 'critical',
              verdict: 'retains',
              deltaMean: 25,
              noise: 0,
              minEffect: 20,
              tokens: 100,
              taskCount: 1,
              k: 1,
            },
          ],
        }),
      ],
    })

    const a = report.rows.find((r) => r.kind === 'lesson' && r.id === keyA)!
    expect(a.current).toBe(true)
    expect(a.inLibrary).toBe(true)
    expect(a.validFrom).toBe('2026-12-01T00:00:00.000Z')
    // retention-loo 的 05:00 比 review 的 12-10 更晚
    expect(a.lastValidatedAt).toBe('2026-12-26T05:00:00.000Z')

    const b = report.rows.find((r) => r.kind === 'lesson' && r.id === keyB)!
    expect(b.current).toBe(false)
    expect(b.inLibrary).toBe(false)
    expect(b.validTo).toBe('2026-12-15T00:00:00.000Z')

    const r1 = report.rows.find((r) => r.kind === 'rule')!
    expect(r1.current).toBe(true)
    expect(r1.validFrom).toBeUndefined()
    expect(r1.lastValidatedAt).toBe('2026-12-26T05:00:00.000Z')

    const rb1 = report.rows.find((r) => r.kind === 'rubric')!
    expect(rb1.current).toBe(true)
    expect(rb1.validFrom).toBe('2026-12-20T00:00:00.000Z')
    // rejected 不算验证；improved 算
    expect(rb1.lastValidatedAt).toBe('2026-12-22T00:00:00.000Z')

    expect(report.summary).toMatchObject({
      current: { lesson: 1, rule: 1, rubric: 1 },
      history: { lesson: 1, rule: 0, rubric: 0 },
      total: 4,
    })
    expect(report.summary.validated).toBe(3)
  })

  it('事件关闭区间 + supersededBy 保留历史；仍在库里的关闭项标 inLibrary', () => {
    const report = buildRetainedValidity({
      lessonsContent: LESSONS,
      rules: [{ id: 'r1' }],
      rubrics: [{ id: 'rb1', title: 'x', createdAt: '2026-12-20T00:00:00.000Z' }],
      snapshot: [{ key: keyA, title: 'demo: lesson A', firstSeenAt: '2026-12-01T00:00:00.000Z' }],
      reviews: new Map(),
      revoked: [],
      retentionRecords: [],
      events: [
        event({ kind: 'lesson', id: keyA, event: 'observed', at: '2026-12-01T00:00:00.000Z' }),
        event({
          kind: 'lesson',
          id: keyA,
          event: 'superseded',
          at: '2026-12-26T00:00:00.000Z',
          supersededBy: 'rb1',
        }),
        event({
          kind: 'rubric',
          id: 'rb1',
          event: 'observed',
          at: '2026-12-20T00:00:00.000Z',
          validFrom: '2026-12-20T00:00:00.000Z',
        }),
      ],
    })
    const a = report.rows.find((r) => r.kind === 'lesson' && r.id === keyA)!
    expect(a.current).toBe(false)
    expect(a.inLibrary).toBe(true)
    expect(a.validTo).toBe('2026-12-26T00:00:00.000Z')
    expect(a.supersededBy).toBe('rb1')
    expect(report.summary.superseded).toBe(1)
    expect(report.rows.find((r) => r.kind === 'rubric')!.current).toBe(true)
  })
})

describe('syncValidity', () => {
  it('首次观测写 observed（含已知 validFrom）；二次无变化；移除后按撤回 at 关闭；不删旧记录', () => {
    const path = join(tmp, 'validity.jsonl')
    const base = {
      lessonsContent: LESSONS,
      rules: [{ id: 'r1', title: 'Bash' }],
      rubrics: [{ id: 'rb1', title: 'x', createdAt: '2026-12-20T00:00:00.000Z' }],
      snapshot: [
        { key: keyA, title: 'demo: lesson A', firstSeenAt: '2026-12-01T00:00:00.000Z' },
        { key: keyB, title: 'demo: lesson B', firstSeenAt: '2026-12-02T00:00:00.000Z' },
      ],
      reviews: new Map(),
      revoked: [],
      retentionRecords: [],
      events: undefined as ValidityEvent[] | undefined,
    }
    const first = syncValidity(base, { now: '2026-12-26T10:00:00.000Z', path })
    expect(first).toMatchObject({ observed: 4, invalidated: 0, written: true })

    const second = syncValidity(base, { now: '2026-12-26T10:05:00.000Z', path })
    expect(second).toMatchObject({ reported: 0, observed: 0, invalidated: 0, written: true })

    const revoked = [{ at: '2026-12-26T11:00:00.000Z', key: keyB, title: 'demo: lesson B' }]
    const third = syncValidity(
      { ...base, lessonsContent: '## demo: lesson A\n- 建议: do A\n- 严重度: critical\n', revoked },
      { now: '2026-12-26T12:00:00.000Z', path },
    )
    expect(third).toMatchObject({ observed: 0, invalidated: 1, written: true })
    const events = readValidityEvents(path)
    expect(events).toHaveLength(5)
    const closeB = events.find(
      (e) => e.kind === 'lesson' && e.id === keyB && e.event === 'invalidated',
    )!
    expect(closeB.at).toBe('2026-12-26T11:00:00.000Z')
    const observedB = events.find(
      (e) => e.kind === 'lesson' && e.id === keyB && e.event === 'observed',
    )!
    expect(observedB.validFrom).toBe('2026-12-02T00:00:00.000Z')

    // 旧记录仍在（作废而非删除）
    expect(events.filter((e) => e.id === keyB)).toHaveLength(2)

    // 规则 / rubric 从库中消失 ⇒ invalidated at now
    const fourth = syncValidity(
      { ...base, lessonsContent: '', rules: [], rubrics: [], revoked: [], events: undefined },
      { now: '2026-12-26T13:00:00.000Z', path },
    )
    expect(fourth.invalidated).toBeGreaterThanOrEqual(1)
    const events4 = readValidityEvents(path)
    expect(
      events4.some(
        (e) =>
          e.kind === 'rule' && e.event === 'invalidated' && e.at === '2026-12-26T13:00:00.000Z',
      ),
    ).toBe(true)
    expect(
      events4.some(
        (e) =>
          e.kind === 'rubric' && e.event === 'invalidated' && e.at === '2026-12-26T13:00:00.000Z',
      ),
    ).toBe(true)
  })

  it('台账路径不是普通文件 ⇒ written=false', () => {
    const dir = join(tmp, 'blocked')
    mkdirSync(dir)
    const res = syncValidity(
      {
        lessonsContent: '## demo: lesson A\n- 建议: do A\n- 严重度: critical\n',
        rules: [],
        rubrics: [],
        snapshot: [],
        reviews: new Map(),
        revoked: [],
        retentionRecords: [],
        events: [],
      },
      { now: '2026-12-26T10:00:00.000Z', path: dir },
    )
    expect(res.observed).toBe(1)
    expect(res.written).toBe(false)
  })
})

describe('selector / render', () => {
  const report = buildRetainedValidity({
    lessonsContent: '## demo: lesson A\n- 建议: do A\n- 严重度: critical\n',
    rules: [{ id: 'managed-tool-params-dangerous-commands' }],
    rubrics: [
      { id: 'rubric-abcdef123456', title: 'behaviour', createdAt: '2026-12-20T00:00:00.000Z' },
    ],
    snapshot: [{ key: keyA, title: 'demo: lesson A', firstSeenAt: '2026-12-01T00:00:00.000Z' }],
    reviews: new Map(),
    revoked: [{ at: '2026-12-15T00:00:00.000Z', key: keyB, title: 'demo: lesson B' }],
    retentionRecords: [],
    events: [],
  })

  it('resolveEntitySelector：kind:id / 完整 id / 唯一前缀 / 过短与未知错误', () => {
    expect(resolveEntitySelector(report.rows, 'rubric:rubric-abcdef123456').ok).toBe(true)
    expect(
      resolveEntitySelector(report.rows, `rule:managed-tool-params-dangerous-commands`).ok,
    ).toBe(true)
    const prefix = resolveEntitySelector(report.rows, `rubric:rubric-ab`)
    expect(prefix.ok).toBe(true)
    if (prefix.ok) expect(prefix.row.kind).toBe('rubric')
    expect(resolveEntitySelector(report.rows, 'rubric:abc').ok).toBe(false)
    expect(resolveEntitySelector(report.rows, 'nope-nope').ok).toBe(false)
    expect(resolveEntitySelector(report.rows, '').ok).toBe(false)
    // 跨 kind 前缀：`demo` 无命中；`rubric-` 唯一命中 rubric
    expect(resolveEntitySelector(report.rows, 'rubric-abcdef').ok).toBe(true)
  })

  it('报告与 stats 段含摘要、行内容、作废而非删除说明', () => {
    const out = renderValidityReport(report)
    expect(out).toContain('retained 实体时效元数据（只读 · 作废而非删除）')
    expect(out).toContain('当前有效: 教训 1 · 规则 1 · rubric 1')
    expect(out).toContain('历史 1')
    expect(out).toContain('作废而非删除')
    expect(out).toContain('validFrom 2026-12-01 00:00')
    expect(out).toContain('validTo 2026-12-15 00:00')
    expect(out).toContain(shortValidityId(keyA))

    const stats = renderValidityStats(report)
    expect(stats).toContain('### retained 实体时效元数据（只读 · 作废而非删除）')
    expect(stats).toContain('当前有效: 教训 1 · 规则 1 · rubric 1 · 历史 1')
    expect(stats).toContain('/crsi validity')

    const row = report.rows.find((r) => r.current)!
    expect(formatValidityRow(row)).toContain(`[${row.kind}]`)
  })
})

describe('作废的落地侧：注入与检索跳过已关闭项', () => {
  it('closedLessonKeys / closedRubricIds 反映台账；教训块与 rubric 检索跳过作废项', () => {
    // 空台账 ⇒ 不过滤
    expect(closedLessonKeys().size).toBe(0)
    expect(closedRubricIds().size).toBe(0)

    const lessonsPath = join(tmp, 'crsi-lessons.md')
    writeFileSync(lessonsPath, LESSONS, 'utf-8')
    const before = loadAlwaysOnLessonsBlock(lessonsPath)
    expect(before).toContain('demo: lesson A')
    expect(before).toContain('demo: lesson B')

    appendValidityEvents(
      [
        event({ kind: 'lesson', id: keyA, event: 'observed', at: '2026-12-01T00:00:00.000Z' }),
        event({ kind: 'lesson', id: keyA, event: 'invalidated', at: '2026-12-26T00:00:00.000Z' }),
        event({ kind: 'rubric', id: 'rb-1', event: 'observed', at: '2026-12-01T00:00:00.000Z' }),
        event({
          kind: 'rubric',
          id: 'rb-1',
          event: 'superseded',
          at: '2026-12-26T00:00:00.000Z',
          supersededBy: 'rb-2',
        }),
      ],
      validityPath(),
    )

    expect(closedLessonKeys().has(keyA)).toBe(true)
    expect(closedRubricIds().has('rb-1')).toBe(true)

    // 教训文件没改，但已关闭的条目不再注入
    const after = loadAlwaysOnLessonsBlock(lessonsPath)
    expect(after).not.toContain('demo: lesson A')
    expect(after).toContain('demo: lesson B')

    const stored: BehavioralRubric[] = [
      {
        id: 'rb-1',
        skillName: 'tdd',
        desiredBehavior: 'write a failing test first',
        applicableContext: 'new feature',
        boundaryConstraints: [],
        evidenceRefs: [],
        realizations: [],
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'rb-2',
        skillName: 'tdd',
        desiredBehavior: 'write a failing test first',
        applicableContext: 'new feature',
        boundaryConstraints: [],
        evidenceRefs: [],
        realizations: [],
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    ]
    const picked = selectRubricsForProposal({
      directions: [],
      records: [],
      decisions: [],
      stored,
      skillName: 'tdd',
      signalTitle: 'failing test',
    })
    expect(picked.map((r) => r.id)).toEqual(['rb-2'])
  })

  it('InstructionsLoader 系统提示同样跳过已关闭教训（未改文件）', () => {
    const root = mkdtempSync(join(tmpdir(), 'validity-instr-'))
    mkdirSync(join(root, 'apps', 'cli'), { recursive: true })
    writeFileSync(join(root, LESSONS_FILE), LESSONS, 'utf-8')
    appendValidityEvents(
      [
        event({ kind: 'lesson', id: keyA, event: 'observed', at: '2026-12-01T00:00:00.000Z' }),
        event({ kind: 'lesson', id: keyA, event: 'invalidated', at: '2026-12-26T00:00:00.000Z' }),
      ],
      validityPath(),
    )
    const loader = new InstructionsLoader()
    loader.loadAll(root)
    const prompt = loader.buildSystemPrompt()
    expect(prompt).not.toContain('demo: lesson A')
    expect(prompt).toContain('demo: lesson B')
    rmSync(root, { recursive: true, force: true })
  })
})
