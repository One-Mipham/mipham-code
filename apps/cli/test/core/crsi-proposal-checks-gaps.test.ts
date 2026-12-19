import { describe, it, expect } from 'vitest'
import {
  PROPOSAL_CHECK_MAX_CONTRAST,
  PROPOSAL_CHECK_MAX_MECHANISM,
  PROPOSAL_CHECK_MAX_VALUE,
  evaluateProposalChecks,
  filterProposalChecksToAllowed,
  formatProposalChecksBlock,
  isProposalCheckOutcomeArray,
  sanitizeMechanismChecks,
  type MechanismCheck,
  type ProposalCheckOutcome,
} from '../../src/core/crsi-proposal-checks'
import type { TaskEvidence } from '../../src/core/task-performance'

const evidence = (over: Partial<TaskEvidence> & { id: string }): TaskEvidence => ({
  basePass: 0,
  baseSeen: 3,
  postPass: 0,
  postSeen: 3,
  ...over,
})

describe('sanitizeMechanismChecks 细项', () => {
  it('非数组（含 null/undefined/对象/数字）返回 undefined；元素非对象或数组跳过', () => {
    expect(sanitizeMechanismChecks(undefined)).toBeUndefined()
    expect(sanitizeMechanismChecks(null)).toBeUndefined()
    expect(sanitizeMechanismChecks({})).toBeUndefined()
    expect(sanitizeMechanismChecks(42)).toBeUndefined()
    expect(sanitizeMechanismChecks([null, [], 7, 'x', { taskId: 'a' }])).toBeUndefined()
  })

  it('taskId 去空白；metric/op 必须字符串；value 非数字或非有限跳过；负值钳到 -100', () => {
    const out = sanitizeMechanismChecks([
      { taskId: '  spaced  ', metric: 'delta', op: '>=', value: -500 },
      { taskId: 'a', metric: 1, op: '>=', value: 1 },
      { taskId: 'b', metric: 'delta', op: 1, value: 1 },
      { taskId: 'c', metric: 'delta', op: '>=', value: '5' },
      { taskId: 'd', metric: 'delta', op: '>=', value: Number.POSITIVE_INFINITY },
      { taskId: 'e', metric: 'delta', op: '>=', value: Number.NEGATIVE_INFINITY },
      { taskId: 5, metric: 'delta', op: '>=', value: 1 },
    ])
    expect(out).toEqual([
      { taskId: 'spaced', metric: 'delta', op: '>=', value: -PROPOSAL_CHECK_MAX_VALUE },
    ])
  })

  it('有效项超过上限时在第 8 条处截断（后续无效项不占用名额，命中上限才停）', () => {
    const raw = [
      // 前 3 条无效，不应占名额
      { taskId: '', metric: 'delta', op: '>', value: 0 },
      { taskId: 'x', metric: 'bad', op: '>', value: 0 },
      { taskId: 'y', metric: 'delta', op: '~', value: 0 },
      ...Array.from({ length: PROPOSAL_CHECK_MAX_MECHANISM }, (_, i) => ({
        taskId: `v${i}`,
        metric: 'delta',
        op: '>',
        value: i,
      })),
    ]
    const out = sanitizeMechanismChecks(raw)!
    expect(out).toHaveLength(PROPOSAL_CHECK_MAX_MECHANISM)
    expect(out[0]!.taskId).toBe('v0')
    expect(out.at(-1)!.taskId).toBe(`v${PROPOSAL_CHECK_MAX_MECHANISM - 1}`)
  })
})

describe('filterProposalChecksToAllowed 细项', () => {
  it('允许集可为任意 Iterable（Set）；两者皆 undefined 返回空对象', () => {
    expect(filterProposalChecksToAllowed(new Set(['a']), undefined, undefined)).toEqual({})
    expect(filterProposalChecksToAllowed(new Set(['a']), ['a', 'a'], undefined)).toEqual({
      contrastTaskIds: ['a'],
    })
    expect(filterProposalChecksToAllowed(new Set(['a']), [], [])).toEqual({})
    expect(
      filterProposalChecksToAllowed(
        [],
        ['a'],
        [{ taskId: 'a', metric: 'delta', op: '>', value: 0 }],
      ),
    ).toEqual({})
  })

  it('对比题过滤先去重再截断，保留首次出现顺序；机制检查在过滤后截断 8 条', () => {
    const ids = Array.from({ length: PROPOSAL_CHECK_MAX_CONTRAST + 2 }, (_, i) => `c${i}`)
    const dup = filterProposalChecksToAllowed([...ids, 'c0'], ['c0', 'c1', 'c0', 'c2'], undefined)
    expect(dup.contrastTaskIds).toEqual(['c0', 'c1', 'c2'])
    const many: MechanismCheck[] = Array.from(
      { length: PROPOSAL_CHECK_MAX_MECHANISM + 3 },
      (_, i) => ({
        taskId: i < 2 ? 'off' : `m${i}`,
        metric: 'delta',
        op: '>',
        value: i,
      }),
    )
    const filtered = filterProposalChecksToAllowed(
      many.filter((c) => c.taskId.startsWith('m')).map((c) => c.taskId),
      undefined,
      many,
    )
    expect(filtered.mechanismChecks).toHaveLength(PROPOSAL_CHECK_MAX_MECHANISM)
    expect(filtered.mechanismChecks![0]!.taskId).toBe('m2')
    expect('contrastTaskIds' in filtered).toBe(false)
  })
})

describe('isProposalCheckOutcomeArray 细项', () => {
  it('空数组通过；逐字段校验 kind / taskId / status / detail', () => {
    expect(isProposalCheckOutcomeArray([])).toBe(true)
    const good = { kind: 'mechanism', taskId: 't', status: 'unmeasured', detail: 'd' }
    expect(isProposalCheckOutcomeArray([good])).toBe(true)
    expect(isProposalCheckOutcomeArray([null])).toBe(false)
    expect(isProposalCheckOutcomeArray(['x'])).toBe(false)
    expect(isProposalCheckOutcomeArray([{ ...good, kind: 'other' }])).toBe(false)
    expect(isProposalCheckOutcomeArray([{ ...good, taskId: 1 }])).toBe(false)
    expect(isProposalCheckOutcomeArray([{ ...good, status: 'ok' }])).toBe(false)
    expect(isProposalCheckOutcomeArray([{ ...good, detail: 1 }])).toBe(false)
    expect(isProposalCheckOutcomeArray([good, { ...good, status: 'bad' }])).toBe(false)
  })
})

describe('evaluateProposalChecks 细项', () => {
  it('无任何输入 ⇒ 空数组；重复证据 id 取最后一条', () => {
    expect(evaluateProposalChecks({})).toEqual([])
    const out = evaluateProposalChecks({
      contrastTaskIds: ['t'],
      taskEvidence: [
        evidence({ id: 't', basePass: 3, baseSeen: 3, postPass: 0, postSeen: 3 }),
        evidence({ id: 't', basePass: 1, baseSeen: 3, postPass: 3, postSeen: 3 }),
      ],
    })
    expect(out[0]).toMatchObject({ status: 'satisfied' })
    expect(out[0]!.detail).toContain('基线 33.3% → 改动后 100.0%')
  })

  it('对比题细节逐字：缺读数 / 相等 satisfied / 下降 violated', () => {
    const out = evaluateProposalChecks({
      contrastTaskIds: ['miss', 'eq', 'drop'],
      taskEvidence: [
        evidence({ id: 'eq', basePass: 2, baseSeen: 2, postPass: 1, postSeen: 1 }),
        evidence({ id: 'drop', basePass: 1, baseSeen: 2, postPass: 0, postSeen: 2 }),
      ],
    })
    expect(out[0]).toEqual({
      kind: 'contrast',
      taskId: 'miss',
      status: 'unmeasured',
      detail: '对比题 miss: 无逐题读数（未测得）',
    })
    expect(out[1]).toEqual({
      kind: 'contrast',
      taskId: 'eq',
      status: 'satisfied',
      detail: '对比题 eq: 基线 100.0% → 改动后 100.0%（未下降）',
    })
    expect(out[2]).toEqual({
      kind: 'contrast',
      taskId: 'drop',
      status: 'violated',
      detail: '对比题 drop: 基线 50.0% → 改动后 0.0%（下降）',
    })
  })

  it('机制检查：各指标缺读数分支分别 unmeasured（不因另一臂已知就补 0）', () => {
    const out = evaluateProposalChecks({
      mechanismChecks: [
        { taskId: 'zeroBase', metric: 'basePassRate', op: '>', value: 0 },
        { taskId: 'zeroPost', metric: 'postPassRate', op: '>', value: 0 },
        { taskId: 'zeroBase', metric: 'delta', op: '>=', value: 0 },
        { taskId: 'zeroPost', metric: 'delta', op: '>=', value: 0 },
        { taskId: 'absent', metric: 'postPassRate', op: '>=', value: 0 },
      ],
      taskEvidence: [
        evidence({ id: 'zeroBase', basePass: 0, baseSeen: 0, postPass: 2, postSeen: 2 }),
        evidence({ id: 'zeroPost', basePass: 2, baseSeen: 2, postPass: 0, postSeen: 0 }),
      ],
    })
    expect(out.map((o) => o.status)).toEqual([
      'unmeasured',
      'unmeasured',
      'unmeasured',
      'unmeasured',
      'unmeasured',
    ])
    expect(out[0]!.detail).toBe('机制检查 zeroBase basePassRate > 0: 无逐题读数（未测得）')
    expect(out[4]!.detail).toBe('机制检查 absent postPassRate >= 0: 无逐题读数（未测得）')
  })

  it('比较符边界：等号临界与负 delta 展示', () => {
    const ev = evidence({ id: 't', basePass: 1, baseSeen: 2, postPass: 1, postSeen: 2 })
    const ops: MechanismCheck[] = [
      { taskId: 't', metric: 'delta', op: '>=', value: 0 },
      { taskId: 't', metric: 'delta', op: '<=', value: 0 },
      { taskId: 't', metric: 'delta', op: '>', value: 0 },
      { taskId: 't', metric: 'delta', op: '<', value: 0 },
      { taskId: 't', metric: 'delta', op: '==', value: 0 },
      { taskId: 't', metric: 'delta', op: '==', value: -1 },
    ]
    const out = evaluateProposalChecks({ mechanismChecks: ops, taskEvidence: [ev] })
    expect(out.map((o) => o.status)).toEqual([
      'satisfied',
      'satisfied',
      'violated',
      'violated',
      'satisfied',
      'violated',
    ])
    expect(out[5]!.detail).toBe('机制检查 t delta == -1: 实际 0.0（违反）')

    const negative = evaluateProposalChecks({
      mechanismChecks: [{ taskId: 'n', metric: 'delta', op: '>=', value: -50 }],
      taskEvidence: [evidence({ id: 'n', basePass: 3, baseSeen: 3, postPass: 1, postSeen: 3 })],
    })
    expect(negative[0]!.detail).toBe('机制检查 n delta >= -50: 实际 -66.7（违反）')
  })
})

describe('formatProposalChecksBlock 细项', () => {
  it('各计数分桶准确且顺序固定；恰好 12 条不追加省略行', () => {
    const outcomes: ProposalCheckOutcome[] = [
      { kind: 'contrast', taskId: 'a', status: 'satisfied', detail: 'd1' },
      { kind: 'contrast', taskId: 'b', status: 'violated', detail: 'd2' },
      { kind: 'contrast', taskId: 'c', status: 'unmeasured', detail: 'd3' },
      { kind: 'mechanism', taskId: 'd', status: 'satisfied', detail: 'd4' },
      { kind: 'mechanism', taskId: 'e', status: 'violated', detail: 'd5' },
      { kind: 'mechanism', taskId: 'f', status: 'unmeasured', detail: 'd6' },
    ]
    const block = formatProposalChecksBlock(outcomes)!
    expect(block.split('\n')[0]).toBe(
      '🧪 提案声明检查（只读 · 未判定，不进闸门）: 对比题 satisfied 1 / violated 1 / unmeasured 1 · 机制检查 satisfied 1 / violated 1 / unmeasured 1',
    )
    expect(block.split('\n')).toHaveLength(7)
    expect(block.split('\n')[6]).toBe('- d6')

    const twelve = outcomes.concat(outcomes)
    const exact = formatProposalChecksBlock(twelve)!
    expect(exact.split('\n')).toHaveLength(13)
    expect(exact).not.toContain('未显示')
    const thirteen = formatProposalChecksBlock([
      ...twelve,
      { kind: 'contrast', taskId: 'z', status: 'satisfied', detail: 'd13' },
    ])!
    expect(thirteen.split('\n').at(-1)).toBe('- …另有 1 条未显示')
  })
})
