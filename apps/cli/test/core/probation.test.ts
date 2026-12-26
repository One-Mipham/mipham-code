import { describe, it, expect, vi, beforeEach } from 'vitest'
import { homedir } from 'node:os'
import { rmSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-probation` }
})

import {
  openProbation,
  settleProbation,
  readProbations,
  formatProbationLines,
  recordNoInstrument,
  PROBATION_WINDOW,
} from '../../src/core/probation'

const open = () =>
  openProbation({
    filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
    skillName: 'safe-coding',
    commitHash: 'deadbeef',
    baselineScores: [100, 100],
    poolSize: 4,
  })

beforeEach(() => {
  rmSync(join(homedir(), '.mipham'), { recursive: true, force: true })
})

describe('试用期生命周期', () => {
  it('开窗后 checks 为空、verdict 缺席（不是 inconclusive）', () => {
    open()
    const [rec] = readProbations()
    expect(rec!.checks).toEqual([])
    expect('verdict' in rec!).toBe(false)
  })

  it('未结窗口在 stats 里显示 0/3 —— 「没开窗」与「开了没读数」不同形', () => {
    open()
    const lines = formatProbationLines().join('\n')
    expect(lines).toContain('safe-coding')
    expect(lines).toContain(`0/${PROBATION_WINDOW}`)
  })

  it('窗口未满不写 verdict', () => {
    open()
    settleProbation('safe-coding', 100)
    settleProbation('safe-coding', 100)
    expect('verdict' in readProbations()[0]!).toBe(false)
    expect('settledAt' in readProbations()[0]!).toBe(false)
  })

  it('三次同分 ⇒ inconclusive（噪声为 0，地板仍是两题步长）', () => {
    open()
    settleProbation('safe-coding', 100)
    settleProbation('safe-coding', 100)
    const rec = settleProbation('safe-coding', 100)
    expect(rec!.verdict).toBe('inconclusive')
    expect(typeof rec!.settledAt).toBe('string')
  })

  it('单题翻转（−25 分）不判退化', () => {
    open()
    settleProbation('safe-coding', 75)
    settleProbation('safe-coding', 75)
    const rec = settleProbation('safe-coding', 75)
    expect(rec!.verdict).toBe('inconclusive')
  })

  it('两题翻转（−50 分）⇒ regressed，且只打印回退命令不执行', () => {
    open()
    settleProbation('safe-coding', 50)
    settleProbation('safe-coding', 50)
    const rec = settleProbation('safe-coding', 50)
    expect(rec!.verdict).toBe('regressed')
    const lines = formatProbationLines().join('\n')
    expect(lines).toContain('git revert deadbeef')
  })

  it('没有未结窗口时结算返回 null', () => {
    expect(settleProbation('safe-coding', 100)).toBe(null)
  })
})

describe('没有随机信号的合并', () => {
  it('登记 noInstrument ⇒ stats 明说没有仪器，而不是静默缺席', () => {
    recordNoInstrument({ filePath: 'apps/cli/src/core/foo.ts', commitHash: 'cafebabe' })
    const lines = formatProbationLines().join('\n')
    expect(lines).toContain('no stochastic instrument for this merge')
    expect(lines).toContain('apps/cli/src/core/foo.ts')
  })

  it('noInstrument 记录不参与结算', () => {
    recordNoInstrument({ filePath: 'apps/cli/src/core/foo.ts', commitHash: 'cafebabe' })
    expect(settleProbation('core/foo.ts', 100)).toBe(null)
    expect(readProbations()[0]!.checks).toEqual([])
  })
})

describe('仪器钉住（模型 / 任务电池）', () => {
  const INSTRUMENT = { model: 'model-a', batteryDigest: 'battery-1' }

  const openPinned = (extra: Partial<typeof INSTRUMENT> = {}) =>
    openProbation({
      filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
      skillName: 'safe-coding',
      commitHash: 'deadbeef',
      baselineScores: [100, 100],
      poolSize: 4,
      ...INSTRUMENT,
      ...extra,
    })

  it('合并时把模型与电池摘要写进台账', () => {
    openPinned()
    const [rec] = readProbations()
    expect(rec!.model).toBe('model-a')
    expect(rec!.batteryDigest).toBe('battery-1')
  })

  it('同仪器三次重测 ⇒ 照常出 verdict', () => {
    openPinned()
    settleProbation('safe-coding', 100, INSTRUMENT)
    settleProbation('safe-coding', 100, INSTRUMENT)
    const rec = settleProbation('safe-coding', 100, INSTRUMENT)
    expect(rec!.verdict).toBe('inconclusive')
    expect('invalidated' in rec!).toBe(false)
  })

  it('观察窗内模型变了 ⇒ 窗口作废，不出 verdict', () => {
    openPinned()
    const rec = settleProbation('safe-coding', 50, { model: 'model-b', batteryDigest: 'battery-1' })
    expect('verdict' in rec!).toBe(false)
    expect(rec!.invalidated).toBe('model-changed')
  })

  it('观察窗内任务电池变了 ⇒ 窗口作废，不出 verdict', () => {
    openPinned()
    const rec = settleProbation('safe-coding', 50, { model: 'model-a', batteryDigest: 'battery-2' })
    expect('verdict' in rec!).toBe(false)
    expect(rec!.invalidated).toBe('battery-changed')
  })

  it('模型与电池同时变 ⇒ 一个明确的双因作废', () => {
    openPinned()
    const rec = settleProbation('safe-coding', 50, { model: 'model-b', batteryDigest: 'battery-2' })
    expect('verdict' in rec!).toBe(false)
    expect(rec!.invalidated).toBe('model-and-battery-changed')
  })

  it('旧记录没有模型/电池摘要 ⇒ 未知轴不当成不同，照常结算', () => {
    open()
    settleProbation('safe-coding', 100, INSTRUMENT)
    settleProbation('safe-coding', 100, INSTRUMENT)
    const rec = settleProbation('safe-coding', 100, INSTRUMENT)
    expect(rec!.verdict).toBe('inconclusive')
    expect('invalidated' in rec!).toBe(false)
  })

  it('作废的窗口不再接续读数', () => {
    openPinned()
    settleProbation('safe-coding', 50, { model: 'model-b', batteryDigest: 'battery-1' })
    expect(
      settleProbation('safe-coding', 50, { model: 'model-b', batteryDigest: 'battery-1' }),
    ).toBe(null)
    expect(readProbations()[0]!.checks).toHaveLength(1)
  })

  it('stats 明说作废原因，且不打印 revert 建议', () => {
    openPinned()
    settleProbation('safe-coding', 50, { model: 'model-b', batteryDigest: 'battery-1' })
    const lines = formatProbationLines().join('\n')
    expect(lines).toContain('作废')
    expect(lines).toContain('模型')
    expect(lines).not.toContain('git revert')
  })
})

describe('仪器钉住（判题器身份轴）', () => {
  const INSTRUMENT = { model: 'model-a', batteryDigest: 'battery-1', judge: 'judge/1' }

  const openPinned = (extra: Partial<typeof INSTRUMENT> = {}) =>
    openProbation({
      filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
      skillName: 'safe-coding',
      commitHash: 'deadbeef',
      baselineScores: [100, 100],
      poolSize: 4,
      ...INSTRUMENT,
      ...extra,
    })

  it('观察窗内判题器变了 ⇒ 窗口作废，不出 verdict', () => {
    openPinned()
    const rec = settleProbation('safe-coding', 50, { ...INSTRUMENT, judge: 'judge/2' })
    expect('verdict' in rec!).toBe(false)
    expect(rec!.invalidated).toBe('judge-changed')
  })

  it('模型与判题器同时变 ⇒ 组合字面量', () => {
    openPinned()
    const rec = settleProbation('safe-coding', 50, {
      ...INSTRUMENT,
      model: 'model-b',
      judge: 'judge/2',
    })
    expect(rec!.invalidated).toBe('model-and-judge-changed')
  })

  it('电池与判题器同时变 ⇒ 组合字面量', () => {
    openPinned()
    const rec = settleProbation('safe-coding', 50, {
      ...INSTRUMENT,
      batteryDigest: 'battery-2',
      judge: 'judge/2',
    })
    expect(rec!.invalidated).toBe('battery-and-judge-changed')
  })

  it('三者同时变 ⇒ 三因字面量', () => {
    openPinned()
    const rec = settleProbation('safe-coding', 50, {
      model: 'model-b',
      batteryDigest: 'battery-2',
      judge: 'judge/2',
    })
    expect(rec!.invalidated).toBe('model-and-battery-and-judge-changed')
  })

  it('旧记录没有 judge ⇒ 该轴不比，照常结算', () => {
    openProbation({
      filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
      skillName: 'safe-coding',
      commitHash: 'deadbeef',
      baselineScores: [100, 100],
      poolSize: 4,
      model: 'model-a',
      batteryDigest: 'battery-1',
    })
    settleProbation('safe-coding', 100, INSTRUMENT)
    settleProbation('safe-coding', 100, INSTRUMENT)
    const rec = settleProbation('safe-coding', 100, INSTRUMENT)
    expect(rec!.verdict).toBe('inconclusive')
    expect('invalidated' in rec!).toBe(false)
  })

  it('stats 的作废原因说得出「判题器」', () => {
    openPinned()
    settleProbation('safe-coding', 50, { ...INSTRUMENT, judge: 'judge/2' })
    const lines = formatProbationLines().join('\n')
    expect(lines).toContain('判题器变了')
  })

  it('台账能读回全部 7 种作废值', async () => {
    const { writeFileSync, mkdirSync } = await import('node:fs')
    const { probationPath } = await import('../../src/core/probation')
    const values = [
      'model-changed',
      'battery-changed',
      'judge-changed',
      'model-and-battery-changed',
      'model-and-judge-changed',
      'battery-and-judge-changed',
      'model-and-battery-and-judge-changed',
    ]
    mkdirSync(join(homedir(), '.mipham', 'crsi'), { recursive: true })
    writeFileSync(
      probationPath(),
      values
        .map((invalidated, i) =>
          JSON.stringify({
            id: `r${i}`,
            filePath: 'a.ts',
            skillName: 's',
            commitHash: 'x',
            baselineScores: [],
            checks: [50],
            poolSize: 4,
            invalidated,
            timestamp: '2026-12-12T00:00:00.000Z',
          }),
        )
        .join('\n') + '\n',
    )
    expect(readProbations().map((r) => r.invalidated)).toEqual(values)
  })

  it('JUDGE_VERSION 形状固定', async () => {
    const { JUDGE_VERSION } = await import('../../src/core/task-performance')
    expect(JUDGE_VERSION).toMatch(/^judge\/\d+$/)
  })
})

describe('台账损坏的降级', () => {
  it('未知的 invalidated 值原样回显，不打印 undefined', async () => {
    const { invalidationLabel } = await import('../../src/core/probation')
    expect(invalidationLabel('mystery-changed' as never)).toBe('mystery-changed')
  })
})
