import { describe, it, expect, beforeEach, vi } from 'vitest'
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-crsi-generalization` }
})

import {
  computeGeneralizationGap,
  createGeneralizationRecord,
  appendGeneralization,
  readGeneralization,
  generalizationPath,
  renderGeneralizationReport,
} from '../../src/core/crsi-generalization'
import { classifyDelta, approvalBlockReason } from '../../src/core/improvement-track'

const task = (id: string) => ({ id })
const results = (rows: Array<[string, boolean, boolean?]>) =>
  rows.map(([id, passed, extra]) => ({
    id,
    passed,
    ...(extra ? { truncated: true } : {}),
  }))

describe('computeGeneralizationGap（RSI-Exam 1.0）', () => {
  it('两侧配对增益算 gap = (visibleGain − holdoutGain) / visibleGain', () => {
    const g = computeGeneralizationGap(
      {
        tasks: [task('a'), task('b')],
        offResults: results([
          ['a', false],
          ['b', false],
        ]),
        onResults: results([
          ['a', true],
          ['b', true],
        ]),
        k: 1,
      },
      {
        tasks: [task('s')],
        offResults: results([['s', false]]),
        onResults: results([['s', true]]),
        k: 1,
      },
    )
    // 题目二值题 0→100：visibleGain=100，holdoutGain=100 → gap=0
    expect(g.visibleGain).toBe(100)
    expect(g.holdoutGain).toBe(100)
    expect(g.gap).toBe(0)
    expect(g.visibleTasks).toBe(2)
    expect(g.holdoutTasks).toBe(1)
  })

  it('隐藏收益低于可见 ⇒ gap 为正（过拟合落差）', () => {
    const g = computeGeneralizationGap(
      {
        tasks: [task('a')],
        offResults: results([['a', false]]),
        onResults: results([['a', true]]),
        k: 1,
      },
      {
        tasks: [task('s')],
        offResults: results([['s', false]]),
        onResults: results([['s', false]]),
        k: 1,
      },
    )
    expect(g.visibleGain).toBe(100)
    expect(g.holdoutGain).toBe(0)
    expect(g.gap).toBe(1)
  })

  it('缺一臂 ⇒ gap null + reason missing-arm（不是 0）', () => {
    const arm = {
      tasks: [task('a')],
      offResults: results([['a', false]]),
      onResults: results([['a', true]]),
      k: 1,
    }
    const g = computeGeneralizationGap(arm, { ...arm, tasks: [] })
    expect(g.gap).toBeNull()
    expect(g.reason).toBe('missing-arm')
    expect(g.holdoutGain).toBeNull()
  })

  it('可见增益 ≤ 0 ⇒ gap null + reason visible-gain-nonpositive', () => {
    const g = computeGeneralizationGap(
      {
        tasks: [task('a')],
        offResults: results([['a', false]]),
        onResults: results([['a', false]]),
        k: 1,
      },
      {
        tasks: [task('s')],
        offResults: results([['s', false]]),
        onResults: results([['s', true]]),
        k: 1,
      },
    )
    expect(g.visibleGain).toBe(0)
    expect(g.gap).toBeNull()
    expect(g.reason).toBe('visible-gain-nonpositive')
  })

  it('无 headroom 与缺样本题配对剔除；k 次缺一轮也不算', () => {
    const g = computeGeneralizationGap(
      {
        tasks: [task('nohead'), task('a'), task('missing')],
        // a: off=0,on=100（两轮）；nohead: off=100,on=100；missing: 只有 off
        offResults: results([
          ['a', false],
          ['a', false],
          ['nohead', true],
          ['nohead', true],
          ['missing', false],
          ['missing', false],
        ]),
        onResults: results([
          ['a', true],
          ['a', true],
          ['nohead', true],
          ['nohead', true],
          ['missing', true],
        ]),
        k: 2,
      },
      {
        tasks: [task('s')],
        offResults: results([['s', false]]),
        onResults: results([['s', true]]),
        k: 1,
      },
    )
    expect(g.visibleTasks).toBe(1)
    expect(g.visibleGain).toBe(100)
  })

  it('gap 不参与 classifyDelta / approvalBlockReason（只读）', () => {
    expect(classifyDelta(20, 20)).toBe('improved')
    expect(approvalBlockReason('improved')).toBeNull()
    expect(approvalBlockReason('regressed')).toContain('倒退')
  })
})

describe('泛化落差台账：落盘 + 渲染', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    const file = generalizationPath()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '')
  })

  const gap = {
    visibleGain: 50,
    holdoutGain: 10,
    gap: 0.8,
    reason: null,
    visibleTasks: 2,
    holdoutTasks: 1,
  }

  it('createGeneralizationRecord 带 skillHash / 元数据；append/read 往返且坏行跳过', () => {
    const rec = createGeneralizationRecord({
      skillName: 'safe-coding',
      skillText: 'SKILL',
      k: 3,
      gap,
      model: 'deepseek-flash',
      batteryDigest: 'dig',
      judge: 'judge/1',
      now: '2026-12-18T00:00:00Z',
    })
    expect(rec.skillHash).toHaveLength(16)
    expect(rec.holdoutPool).toBe('sealed')
    appendGeneralization(rec)
    writeFileSync(generalizationPath(), readFileSync(generalizationPath(), 'utf-8') + 'not-json\n')
    const rows = readGeneralization()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ skillName: 'safe-coding', gap: 0.8, k: 3 })
  })

  it('renderGeneralizationReport：空台账明说无记录', () => {
    expect(renderGeneralizationReport([])).toContain('暂无泛化落差记录')
  })

  it('renderGeneralizationReport：n / 最新 gap / 均值 / selection use / sealed 永不选择警告', () => {
    const r1 = createGeneralizationRecord({
      skillName: 'safe-coding',
      k: 3,
      gap,
      now: '2026-12-18T00:00:00Z',
    })
    const r2 = createGeneralizationRecord({
      skillName: 'safe-coding',
      k: 3,
      gap,
      now: '2026-12-18T01:00:00Z',
    })
    const nullRec = createGeneralizationRecord({
      skillName: 'tdd',
      k: 3,
      gap: {
        visibleGain: 0,
        holdoutGain: 10,
        gap: null,
        reason: 'visible-gain-nonpositive',
        visibleTasks: 2,
        holdoutTasks: 1,
      },
      now: '2026-12-18T02:00:00Z',
    })
    const out = renderGeneralizationReport([r1, r2, nullRec], { 'safe-coding': 5 })
    expect(out).toContain('### 泛化落差台账（只读 · RSI-Exam）')
    expect(out).toContain('safe-coding: n=2 轮 · 可算 2')
    expect(out).toContain('最新 gap 80.0%')
    expect(out).toContain('均值 gap 80.0%')
    expect(out).toContain('gate 已用于 5 次测量')
    expect(out).toContain('tdd: n=1 轮 · 可算 0 · 最新 gap 未测得（可见增益 ≤ 0）')
    expect(out).toContain('sealed 只作旁证、从不参与选择/裁定')
  })
})
