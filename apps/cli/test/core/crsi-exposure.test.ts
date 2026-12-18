import { describe, it, expect, vi, beforeEach } from 'vitest'
import { appendFileSync, rmSync } from 'node:fs'
import {
  EXPOSURE_RETURNED_TO_PROPOSER,
  appendExposure,
  countExposures,
  createExposureRecord,
  exposureLedgerPath,
  readExposures,
  renderExposureReport,
  summarizeExposure,
  type ExposureRecord,
} from '../../src/core/crsi-exposure'
import type { CrsiDecision } from '../../src/core/improvement-track'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-crsi-exposure` }
})

function exposure(over: Partial<ExposureRecord> = {}): ExposureRecord {
  return {
    id: 'e1',
    timestamp: '2026-12-18T00:00:00.000Z',
    skillName: 'safe-coding',
    pool: 'sealed',
    source: 'bench-sealed',
    taskIds: ['sealed-a', 'sealed-b'],
    k: 1,
    disclosed: true,
    returnedToProposer: false,
    ...over,
  }
}

function decision(over: Partial<CrsiDecision> = {}): CrsiDecision {
  return {
    id: 'd1',
    source: 'human',
    decision: 'approved',
    timestamp: '2026-12-18T00:00:00.000Z',
    ...over,
  }
}

beforeEach(() => {
  rmSync(exposureLedgerPath(), { force: true })
})

describe('exposure ledger', () => {
  it('creates records with deterministic flags and deduped task ids', () => {
    const r = createExposureRecord({
      skillName: 'safe-coding',
      pool: 'ood',
      source: 'bench-ood',
      taskIds: ['ood-a', 'ood-b', 'ood-a'],
      k: 2,
      now: '2026-12-18T01:00:00.000Z',
      id: 'fixed-id',
    })
    expect(r).toEqual({
      id: 'fixed-id',
      timestamp: '2026-12-18T01:00:00.000Z',
      skillName: 'safe-coding',
      pool: 'ood',
      source: 'bench-ood',
      taskIds: ['ood-a', 'ood-b'],
      k: 2,
      disclosed: true,
      returnedToProposer: EXPOSURE_RETURNED_TO_PROPOSER,
    })
    expect(r.returnedToProposer).toBe(false)
  })

  it('appends and reads back records, skipping corrupted lines, and counts them', () => {
    expect(readExposures()).toEqual([])
    appendExposure(exposure({ id: 'e1' }))
    appendExposure(exposure({ id: 'e2', pool: 'ood', source: 'bench-ood' }))
    appendFileSync(exposureLedgerPath(), '{broken\n')
    expect(countExposures()).toBe(2)
    expect(readExposures().map((r) => r.id)).toEqual(['e1', 'e2'])
  })
})

describe('summarizeExposure', () => {
  it('aggregates pools, sources, skills, distinct tasks, and proposer-context flag', () => {
    const s = summarizeExposure([
      exposure({ id: 'e1', taskIds: ['s1', 's2'] }),
      exposure({
        id: 'e2',
        pool: 'ood',
        source: 'bench-ood',
        skillName: 'research',
        taskIds: ['o1'],
      }),
      exposure({
        id: 'e3',
        source: 'bench-capture',
        taskIds: ['s2', 's3'],
        returnedToProposer: true,
      }),
    ])
    expect(s.total).toBe(3)
    expect(s.byPool).toEqual({ sealed: 2, ood: 1 })
    expect(s.bySource).toEqual({ 'bench-sealed': 1, 'bench-ood': 1, 'bench-capture': 1 })
    expect(s.tasksSeen).toEqual({ sealed: 3, ood: 1 })
    expect(s.returnedToProposer).toBe(1)
    expect(s.bySkill).toEqual([
      { skillName: 'safe-coding', sealed: 2, ood: 0, total: 2 },
      { skillName: 'research', sealed: 0, ood: 1, total: 1 },
    ])
  })

  it('accounts for decisions with and without evalQueries (absent is not zero)', () => {
    const s = summarizeExposure(
      [exposure()],
      [
        decision({ id: 'd0' }), // old record: no evalQueries
        decision({ id: 'd1', evalQueries: 0 }),
        decision({ id: 'd2', evalQueries: 3 }),
      ],
    )
    expect(s.decisions).toEqual({
      total: 3,
      withEvalQueries: 2,
      withoutEvalQueries: 1,
      afterExposure: 1,
      maxEvalQueries: 3,
    })
  })

  it('reports zero after-exposure decisions when no evalQueries are recorded', () => {
    const s = summarizeExposure([], [decision({ id: 'old' })])
    expect(s.decisions.withEvalQueries).toBe(0)
    expect(s.decisions.withoutEvalQueries).toBe(1)
    expect(s.decisions.afterExposure).toBe(0)
    expect(s.decisions.maxEvalQueries).toBe(0)
  })
})

describe('renderExposureReport', () => {
  it('prints sealed/ood queries, source breakdown, proposer context and decision accounting', () => {
    const text = renderExposureReport(
      [
        exposure({ id: 'e1', skillName: 'safe-coding' }),
        exposure({ id: 'e2', pool: 'ood', source: 'bench-ood', skillName: 'research' }),
      ],
      [decision({ id: 'd1', evalQueries: 1 }), decision({ id: 'd2' })],
    )
    expect(text).toContain('### sealed/ood 暴露与查询记账（只读）')
    expect(text).toContain(
      'sealed queries: 1（n=2 tasks；读数一旦用于指导编辑就变成优化面的一部分）',
    )
    expect(text).toContain('ood queries: 1（n=2 tasks）')
    expect(text).toContain('来源: --sealed 1 · --ood 1 · --capture 的 sealed 旁证 0')
    expect(text).toContain('按 skill: research(sealed 0 · ood 1) · safe-coding(sealed 1 · ood 0)')
    expect(text).toContain('交给提议者上下文: 0 条')
    expect(text).toContain('决定记录带 evalQueries: 1/2 条（1 条旧记录缺字段 —— 缺席 ≠ 0）')
    expect(text).toContain('其中 1 条在已有暴露之后做出（最高累计 1）')
    expect(text).toContain('只读：不改 verdict / 闸门 / 试用期，不阻止重查')
  })

  it('handles an empty ledger explicitly', () => {
    const text = renderExposureReport([], [])
    expect(text).toContain('sealed queries: 0（n=0 tasks')
    expect(text).toContain('按 skill: 暂无暴露记录')
    expect(text).toContain('决定记录带 evalQueries: 0/0 条')
  })
})
