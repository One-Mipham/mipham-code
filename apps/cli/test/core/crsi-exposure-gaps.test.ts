import { describe, it, expect, vi, beforeEach } from 'vitest'
import { appendFileSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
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
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-crsi-exposure-gaps` }
})

function exposure(over: Partial<ExposureRecord> = {}): ExposureRecord {
  return {
    id: 'e1',
    timestamp: '2026-12-18T00:00:00.000Z',
    skillName: 'safe-coding',
    pool: 'sealed',
    source: 'bench-sealed',
    taskIds: ['sealed-a'],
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

describe('exposure ledger 边界', () => {
  it('createExposureRecord 默认 id 是 UUID、时间戳为 ISO，并保留任务顺序去重', () => {
    const r = createExposureRecord({
      skillName: 's',
      pool: 'sealed',
      source: 'bench-capture',
      taskIds: ['b', 'a', 'b'],
      k: 3,
    })
    expect(r.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(Number.isFinite(Date.parse(r.timestamp))).toBe(true)
    expect(r.taskIds).toEqual(['b', 'a'])
    expect(r.k).toBe(3)
    expect(r.disclosed).toBe(true)
    expect(r.returnedToProposer).toBe(EXPOSURE_RETURNED_TO_PROPOSER)
  })

  it('文件不存在 / 空白行 / 非对象 / 缺 id 的行都跳过', () => {
    expect(exposureLedgerPath().endsWith('exposure.jsonl')).toBe(true)
    expect(readExposures()).toEqual([])
    const path = exposureLedgerPath()
    appendExposure(exposure({ id: 'keep' }))
    appendFileSync(
      path,
      [
        '',
        '   ',
        'null',
        '[]',
        '{"id": 123}',
        '{"promptVersion": "x"}',
        '{"id": "ok2", "pool": "ood"}',
        'not json',
      ].join('\n') + '\n',
    )
    expect(readExposures().map((r) => r.id)).toEqual(['keep', 'ok2'])
  })

  it('appendExposure 写 0600 文件，追加时保留旧有效记录并丢掉坏行', () => {
    const path = exposureLedgerPath()
    writeFileSync(path, '{bad line\n')
    appendExposure(exposure({ id: 'a' }))
    appendExposure(exposure({ id: 'b' }))
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(readExposures().map((r) => r.id)).toEqual(['a', 'b'])
    expect(readFileSync(path, 'utf-8').trimEnd().split('\n')).toHaveLength(2)
    expect(countExposures()).toBe(2)
  })
})

describe('summarizeExposure 边界', () => {
  it('空输入给出全零结构与空 bySkill', () => {
    const s = summarizeExposure([])
    expect(s).toEqual({
      total: 0,
      byPool: { sealed: 0, ood: 0 },
      bySource: { 'bench-sealed': 0, 'bench-ood': 0, 'bench-capture': 0 },
      returnedToProposer: 0,
      tasksSeen: { sealed: 0, ood: 0 },
      bySkill: [],
      decisions: {
        total: 0,
        withEvalQueries: 0,
        withoutEvalQueries: 0,
        afterExposure: 0,
        maxEvalQueries: 0,
      },
    })
  })

  it('同一 skill 混合池；同 total 按 skillName 升序；任务 id 按池分别去重', () => {
    const s = summarizeExposure([
      exposure({
        id: '1',
        skillName: 'beta',
        pool: 'sealed',
        source: 'bench-capture',
        taskIds: ['x', 'same'],
      }),
      exposure({
        id: '2',
        skillName: 'beta',
        pool: 'ood',
        source: 'bench-ood',
        taskIds: ['y', 'same'],
        returnedToProposer: true,
      }),
      exposure({ id: '3', skillName: 'alpha', taskIds: ['z'] }),
      exposure({ id: '4', skillName: 'gamma', taskIds: [] }),
    ])
    expect(s.tasksSeen).toEqual({ sealed: 3, ood: 2 })
    expect(s.bySource).toEqual({ 'bench-sealed': 2, 'bench-ood': 1, 'bench-capture': 1 })
    expect(s.returnedToProposer).toBe(1)
    expect(s.bySkill).toEqual([
      { skillName: 'beta', sealed: 1, ood: 1, total: 2 },
      { skillName: 'alpha', sealed: 1, ood: 0, total: 1 },
      { skillName: 'gamma', sealed: 1, ood: 0, total: 1 },
    ])
  })

  it('evalQueries 只认数字类型；负数不算 afterExposure 但参与 max', () => {
    const s = summarizeExposure(
      [],
      [
        decision({ id: 'a', evalQueries: '2' as never }),
        decision({ id: 'b', evalQueries: -1 }),
        decision({ id: 'c', evalQueries: 4 }),
      ],
    )
    expect(s.decisions).toEqual({
      total: 3,
      withEvalQueries: 2,
      withoutEvalQueries: 1,
      afterExposure: 1,
      maxEvalQueries: 4,
    })
  })

  it('全部 evalQueries 为 0 时 afterExposure 0、max 0', () => {
    const s = summarizeExposure(
      [],
      [decision({ evalQueries: 0 }), decision({ id: 'd2', evalQueries: 0 })],
    )
    expect(s.decisions).toEqual({
      total: 2,
      withEvalQueries: 2,
      withoutEvalQueries: 0,
      afterExposure: 0,
      maxEvalQueries: 0,
    })
  })
})

describe('renderExposureReport 边界', () => {
  it('没有缺字段决定时不出「旧记录缺字段」括注；withEvalQueries 为 0 时不出最高累计', () => {
    const text = renderExposureReport([], [decision({ evalQueries: 0 })])
    expect(text).toContain('决定记录带 evalQueries: 1/1 条')
    expect(text).not.toContain('旧记录缺字段')
    expect(text).toContain('（最高累计 0）')
    const oldOnly = renderExposureReport([], [decision()])
    expect(oldOnly).toContain('决定记录带 evalQueries: 0/1 条（1 条旧记录缺字段 —— 缺席 ≠ 0）')
    expect(oldOnly).not.toContain('最高累计')
  })

  it('超过 10 个 skill 时截断并报剩余数量', () => {
    const exposures = Array.from({ length: 12 }, (_, i) =>
      exposure({ id: `e${i}`, skillName: `s${String(i).padStart(2, '0')}` }),
    )
    const text = renderExposureReport(exposures)
    expect(text).toContain('按 skill: s00(sealed 1 · ood 0)')
    expect(text).toContain('s09(sealed 1 · ood 0)')
    expect(text).not.toContain('s10(')
    expect(text).toContain('… 另有 2 个')
  })

  it('交给提议者条数与最高累计真实反映输入', () => {
    const text = renderExposureReport(
      [exposure({ returnedToProposer: true }), exposure({ id: 'e2' })],
      [decision({ evalQueries: 7 }), decision({ id: 'd2', evalQueries: 2 })],
    )
    expect(text).toContain('交给提议者上下文: 1 条')
    expect(text).toContain('其中 2 条在已有暴露之后做出（最高累计 7）')
  })
})
