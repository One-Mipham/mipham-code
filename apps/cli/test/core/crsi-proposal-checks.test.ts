import { describe, it, expect } from 'vitest'
import {
  sanitizeMechanismChecks,
  filterProposalChecksToAllowed,
  evaluateProposalChecks,
  formatProposalChecksBlock,
  isProposalCheckOutcomeArray,
  PROPOSAL_CHECK_MAX_CONTRAST,
  PROPOSAL_CHECK_MAX_MECHANISM,
  type MechanismCheck,
} from '../../src/core/crsi-proposal-checks'
import type { TaskEvidence } from '../../src/core/task-performance'

const evidence = (over: Partial<TaskEvidence> & { id: string }): TaskEvidence => ({
  basePass: 0,
  baseSeen: 3,
  postPass: 0,
  postSeen: 3,
  ...over,
})

describe('sanitizeMechanismChecks', () => {
  it('只接受闭集 metric/op、有限 value 与非空 taskId', () => {
    const raw = [
      { taskId: 'a', metric: 'postPassRate', op: '>=', value: 60 },
      { taskId: 'b', metric: 'delta', op: '==', value: 0 },
      { taskId: 'c', metric: 'bogus', op: '>=', value: 1 },
      { taskId: 'd', metric: 'delta', op: '~', value: 1 },
      { taskId: 'e', metric: 'delta', op: '>', value: Number.NaN },
      { taskId: '  ', metric: 'delta', op: '>', value: 1 },
      { taskId: 'f', metric: 'basePassRate', op: '<=', value: 999 },
      'not-an-object',
    ]
    const out = sanitizeMechanismChecks(raw)!
    expect(out).toEqual([
      { taskId: 'a', metric: 'postPassRate', op: '>=', value: 60 },
      { taskId: 'b', metric: 'delta', op: '==', value: 0 },
      { taskId: 'f', metric: 'basePassRate', op: '<=', value: 100 },
    ])
    expect(sanitizeMechanismChecks('nope')).toBeUndefined()
    expect(sanitizeMechanismChecks([])).toBeUndefined()
  })

  it('数量有界', () => {
    const raw = Array.from({ length: PROPOSAL_CHECK_MAX_MECHANISM + 5 }, (_, i) => ({
      taskId: `t${i}`,
      metric: 'delta',
      op: '>',
      value: 0,
    }))
    expect(sanitizeMechanismChecks(raw)!.length).toBe(PROPOSAL_CHECK_MAX_MECHANISM)
  })
})

describe('filterProposalChecksToAllowed', () => {
  it('按允许题清单过滤并去重；空结果整键省略', () => {
    const out = filterProposalChecksToAllowed(
      ['a', 'b'],
      ['a', 'x', 'a'],
      [
        { taskId: 'a', metric: 'delta', op: '>', value: 0 },
        { taskId: 'x', metric: 'delta', op: '>', value: 0 },
      ],
    )
    expect(out).toEqual({
      contrastTaskIds: ['a'],
      mechanismChecks: [{ taskId: 'a', metric: 'delta', op: '>', value: 0 }],
    })
    expect(filterProposalChecksToAllowed(['a'], ['x', 'y'], undefined)).toEqual({})
    expect(filterProposalChecksToAllowed(['a'], undefined, [])).toEqual({})
  })

  it('对比题数量有界', () => {
    const ids = Array.from({ length: PROPOSAL_CHECK_MAX_CONTRAST + 3 }, (_, i) => `t${i}`)
    expect(filterProposalChecksToAllowed(ids, ids, undefined).contrastTaskIds!.length).toBe(
      PROPOSAL_CHECK_MAX_CONTRAST,
    )
  })
})

describe('evaluateProposalChecks', () => {
  it('对比题：通过率不下降 ⇒ satisfied；下降 ⇒ violated；缺读数 ⇒ unmeasured', () => {
    const out = evaluateProposalChecks({
      contrastTaskIds: ['ok', 'drop', 'missing', 'zero'],
      taskEvidence: [
        evidence({ id: 'ok', basePass: 2, baseSeen: 3, postPass: 2, postSeen: 3 }),
        evidence({ id: 'drop', basePass: 3, baseSeen: 3, postPass: 1, postSeen: 3 }),
        evidence({ id: 'zero', basePass: 0, baseSeen: 0, postPass: 0, postSeen: 3 }),
      ],
    })
    expect(out.map((o) => [o.taskId, o.status])).toEqual([
      ['ok', 'satisfied'],
      ['drop', 'violated'],
      ['missing', 'unmeasured'],
      ['zero', 'unmeasured'],
    ])
    expect(out[0]!.detail).toContain('基线 66.7% → 改动后 66.7%（未下降）')
    expect(out[1]!.detail).toContain('基线 100.0% → 改动后 33.3%（下降）')
    expect(out[2]!.detail).toContain('未测得')
  })

  it('机制检查：basePassRate / postPassRate / delta 与五种比较符', () => {
    const cases: MechanismCheck[] = [
      { taskId: 't', metric: 'basePassRate', op: '==', value: 33.33333333333333 },
      { taskId: 't', metric: 'postPassRate', op: '>', value: 60 },
      { taskId: 't', metric: 'delta', op: '>=', value: 60 },
      { taskId: 't', metric: 'delta', op: '<', value: 60 },
      { taskId: 't', metric: 'postPassRate', op: '<=', value: 100 },
    ]
    const out = evaluateProposalChecks({
      mechanismChecks: cases,
      taskEvidence: [evidence({ id: 't', basePass: 1, baseSeen: 3, postPass: 3, postSeen: 3 })],
    })
    expect(out.map((o) => o.status)).toEqual([
      'satisfied',
      'satisfied',
      'satisfied',
      'violated',
      'satisfied',
    ])
    expect(out[2]!.detail).toContain('实际 66.7（满足）')
  })

  it('机制检查缺读数 ⇒ unmeasured（不补 0）', () => {
    const out = evaluateProposalChecks({
      mechanismChecks: [{ taskId: 'missing', metric: 'delta', op: '>', value: 0 }],
      taskEvidence: [],
    })
    expect(out).toEqual([expect.objectContaining({ status: 'unmeasured', taskId: 'missing' })])
  })
})

describe('formatProposalChecksBlock', () => {
  it('无结果返回 null；有结果给汇总与明细', () => {
    expect(formatProposalChecksBlock(undefined)).toBeNull()
    expect(formatProposalChecksBlock([])).toBeNull()
    const block = formatProposalChecksBlock([
      { kind: 'contrast', taskId: 'a', status: 'satisfied', detail: '对比题 a ok' },
      { kind: 'mechanism', taskId: 'b', status: 'violated', detail: '机制检查 b bad' },
    ])!
    expect(block).toContain('提案声明检查（只读 · 未判定，不进闸门）')
    expect(block).toContain('对比题 satisfied 1 / violated 0 / unmeasured 0')
    expect(block).toContain('机制检查 satisfied 0 / violated 1 / unmeasured 0')
    expect(block).toContain('- 对比题 a ok')
    expect(block).toContain('- 机制检查 b bad')
  })

  it('超过 12 条明说省略', () => {
    const outcomes = Array.from({ length: 14 }, (_, i) => ({
      kind: 'contrast' as const,
      taskId: `t${i}`,
      status: 'satisfied' as const,
      detail: `d${i}`,
    }))
    expect(formatProposalChecksBlock(outcomes)).toContain('另有 2 条未显示')
  })
})

describe('isProposalCheckOutcomeArray', () => {
  it('合法数组通过，畸形整键不认', () => {
    expect(
      isProposalCheckOutcomeArray([
        { kind: 'contrast', taskId: 'a', status: 'satisfied', detail: 'x' },
      ]),
    ).toBe(true)
    expect(isProposalCheckOutcomeArray([{ kind: 'contrast' }])).toBe(false)
    expect(isProposalCheckOutcomeArray('nope')).toBe(false)
  })
})
