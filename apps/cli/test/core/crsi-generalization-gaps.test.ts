import { describe, it, expect, beforeEach, vi } from 'vitest'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-crsi-generalization-gaps` }
})

import {
  appendGeneralization,
  computeGeneralizationGap,
  createGeneralizationRecord,
  generalizationPath,
  generalizationReasonLabel,
  readGeneralization,
  renderGeneralizationReport,
  type GeneralizationArmInput,
  type GeneralizationRecord,
} from '../../src/core/crsi-generalization'

const task = (id: string) => ({ id })
const results = (rows: Array<[string, boolean, { truncated?: boolean; uncertain?: boolean }?]>) =>
  rows.map(([id, passed, extra]) => ({
    id,
    passed,
    ...(extra ?? {}),
  })) as GeneralizationArmInput['offResults']

const arm = (over: Partial<GeneralizationArmInput> = {}): GeneralizationArmInput => ({
  tasks: [task('a')],
  offResults: results([['a', false]]),
  onResults: results([['a', true]]),
  k: 1,
  ...over,
})

describe('computeGeneralizationGap 细项', () => {
  it('任务清单之外的 results 被忽略；重复 task id 各计一次', () => {
    const g = computeGeneralizationGap(
      arm({
        tasks: [task('a'), task('a')],
        offResults: results([
          ['a', false],
          ['extra', false],
        ]),
        onResults: results([
          ['a', true],
          ['extra', true],
        ]),
      }),
      arm(),
    )
    expect(g.visibleTasks).toBe(2)
    expect(g.visibleGain).toBe(100)
  })

  it('truncated / uncertain 样本不计入可用轮次（usable != k ⇒ 该题剔除）', () => {
    const g = computeGeneralizationGap(
      arm({
        k: 2,
        offResults: results([
          ['a', false],
          ['a', false, { truncated: true }],
        ]),
        onResults: results([
          ['a', true],
          ['a', true],
        ]),
      }),
      arm(),
    )
    expect(g.visibleTasks).toBe(0)
    expect(g.visibleGain).toBeNull()
    expect(g.reason).toBe('missing-arm')

    const g2 = computeGeneralizationGap(
      arm({
        k: 2,
        offResults: results([
          ['a', false],
          ['a', false],
        ]),
        onResults: results([
          ['a', true],
          ['a', true, { uncertain: true }],
        ]),
      }),
      arm(),
    )
    expect(g2.visibleTasks).toBe(0)
  })

  it('off=100 无 headroom 剔除；部分通过率保留 headroom；负 delta 计入并可得出非正增益', () => {
    const g = computeGeneralizationGap(
      arm({
        tasks: [task('full'), task('half'), task('drop')],
        offResults: results([
          ['full', true],
          ['full', true],
          ['half', true, { truncated: false }],
          ['half', false],
          ['drop', true],
        ]),
        onResults: results([
          ['full', true],
          ['full', true],
          ['half', false],
          ['half', false],
          ['drop', false],
        ]),
        k: 2,
      }),
      arm(),
    )
    // full 无 headroom 剔除；half off=50 → on=0 (delta -50)；drop off=100 剔除
    expect(g.visibleTasks).toBe(1)
    expect(g.visibleGain).toBe(-50)
    expect(g.gap).toBeNull()
    expect(g.reason).toBe('visible-gain-nonpositive')
  })

  it('缺一臂优先于非正增益；保留可测一侧的 gain', () => {
    const noHoldout = computeGeneralizationGap(arm(), arm({ tasks: [] }))
    expect(noHoldout).toMatchObject({
      visibleGain: 100,
      holdoutGain: null,
      gap: null,
      reason: 'missing-arm',
      visibleTasks: 1,
      holdoutTasks: 0,
    })
    const noVisible = computeGeneralizationGap(arm({ tasks: [] }), arm())
    expect(noVisible).toMatchObject({
      visibleGain: null,
      holdoutGain: 100,
      reason: 'missing-arm',
      visibleTasks: 0,
      holdoutTasks: 1,
    })
  })

  it('holdout 负增益 ⇒ gap > 1；两侧多题取均值', () => {
    const g = computeGeneralizationGap(
      arm({
        tasks: [task('a'), task('b')],
        offResults: results([
          ['a', false],
          ['b', false],
        ]),
        onResults: results([
          ['a', true],
          ['b', false],
        ]),
      }),
      arm({
        tasks: [task('s')],
        k: 2,
        offResults: results([
          ['s', true],
          ['s', false],
        ]),
        onResults: results([
          ['s', false],
          ['s', false],
        ]),
      }),
    )
    // visibleGain=50, holdout off=50→on=0（delta -50）→ gap=(50-(-50))/50=2
    expect(g.visibleGain).toBe(50)
    expect(g.holdoutGain).toBe(-50)
    expect(g.gap).toBe(2)
    expect(g.reason).toBeNull()
  })
})

describe('generalizationReasonLabel 与记录字段', () => {
  it('四种输入标签', () => {
    expect(generalizationReasonLabel('missing-arm')).toBe('缺一臂（无配对题）')
    expect(generalizationReasonLabel('visible-gain-nonpositive')).toBe('可见增益 ≤ 0')
    expect(generalizationReasonLabel(null)).toBe('未测得')
    expect(generalizationReasonLabel('other' as never)).toBe('未测得')
  })

  it('createGeneralizationRecord：skillText 为空串仍写 hash；空串元数据省略；缺省时间为 ISO', () => {
    const gap = {
      visibleGain: 50,
      holdoutGain: 10,
      gap: 0.8,
      reason: null,
      visibleTasks: 1,
      holdoutTasks: 1,
    } as const
    const minimal = createGeneralizationRecord({ skillName: 's', k: 1, gap })
    expect('skillHash' in minimal).toBe(false)
    expect('model' in minimal).toBe(false)
    expect('batteryDigest' in minimal).toBe(false)
    expect('judge' in minimal).toBe(false)
    expect(Number.isFinite(Date.parse(minimal.timestamp))).toBe(true)
    expect(minimal.holdoutPool).toBe('sealed')
    expect(minimal).toMatchObject(gap)

    const emptyText = createGeneralizationRecord({
      skillName: 's',
      skillText: '',
      k: 1,
      gap,
      model: '',
      batteryDigest: '',
      judge: '',
    })
    expect(emptyText.skillHash).toHaveLength(16)
    expect('model' in emptyText).toBe(false)
    expect('batteryDigest' in emptyText).toBe(false)
    expect('judge' in emptyText).toBe(false)

    const a = createGeneralizationRecord({ skillName: 's', k: 1, gap })
    const b = createGeneralizationRecord({ skillName: 's', k: 1, gap })
    expect(a.id).not.toBe(b.id)
  })
})

describe('generalization 台账读写边界', () => {
  beforeEach(() => {
    const file = generalizationPath()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '')
  })

  it('路径在 crsi/generalization.jsonl；缺失文件返回 []；空行与坏行跳过', () => {
    expect(generalizationPath().endsWith('crsi/generalization.jsonl')).toBe(true)
    const file = generalizationPath()
    writeFileSync(file, '\n  \nbad\n{"id":"x"}\n\n')
    expect(readGeneralization()).toEqual([{ id: 'x' }])
    rmSync(file)
    expect(existsSync(file)).toBe(false)
    expect(readGeneralization()).toEqual([])
  })

  it('append 落盘 0600、自动建目录、逐行 JSON、保留已有记录并丢弃坏行', () => {
    const file = generalizationPath()
    writeFileSync(file, 'bad-line\n')
    const a = createGeneralizationRecord({
      skillName: 'a',
      k: 1,
      gap: {
        visibleGain: 1,
        holdoutGain: 1,
        gap: 0,
        reason: null,
        visibleTasks: 1,
        holdoutTasks: 1,
      },
      now: '2026-01-01T00:00:00Z',
    })
    appendGeneralization(a)
    const b = { ...a, id: 'second', skillName: 'b' }
    appendGeneralization(b)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    const text = readFileSync(file, 'utf-8')
    expect(text.endsWith('\n')).toBe(true)
    expect(text.trimEnd().split('\n')).toHaveLength(2)
    expect(readGeneralization().map((r) => r.id)).toEqual([a.id, 'second'])

    rmSync(dirname(file), { recursive: true, force: true })
    appendGeneralization(a)
    expect(readGeneralization()).toHaveLength(1)
  })
})

describe('renderGeneralizationReport 细项', () => {
  const base = {
    visibleGain: 50,
    holdoutGain: 10,
    gap: 0.8,
    reason: null,
    visibleTasks: 2,
    holdoutTasks: 1,
  } satisfies Omit<GeneralizationRecord, 'id' | 'timestamp' | 'skillName' | 'k' | 'holdoutPool'>

  const rec = (
    skillName: string,
    over: Partial<GeneralizationRecord> = {},
  ): GeneralizationRecord => ({
    id: `${skillName}-${over.timestamp ?? '0'}`,
    timestamp: '2026-12-18T00:00:00Z',
    skillName,
    k: 1,
    holdoutPool: 'sealed',
    ...base,
    ...over,
  })

  it('空台账给引导语；技能按字典序；时间戳乱序时仍取最新', () => {
    expect(renderGeneralizationReport([])).toContain(
      '暂无泛化落差记录（`/crsi bench --capture` 的合格轮次会写入台账）。',
    )
    const out = renderGeneralizationReport([
      rec('zeta', { timestamp: '2026-12-18T00:00:00Z' }),
      rec('alpha', { timestamp: '2026-12-19T00:00:00Z', gap: 0.2 }),
      rec('alpha', { timestamp: '2026-12-17T00:00:00Z', gap: 0.9 }),
    ])
    const lines = out.split('\n')
    const alpha = lines.find((l) => l.startsWith('- alpha:'))!
    const zeta = lines.find((l) => l.startsWith('- zeta:'))!
    expect(lines.indexOf(alpha)).toBeLessThan(lines.indexOf(zeta))
    expect(alpha).toContain('n=2 轮 · 可算 2')
    expect(alpha).toContain('最新 gap 20.0%')
    expect(alpha).toContain('均值 gap 55.0%')
    expect(alpha).toContain('gate 已用于 0 次测量')
    expect(
      out
        .trimEnd()
        .endsWith('sealed 只作旁证、从不参与选择/裁定；gap 只读，不进 verdict / 闸门 / 试用期。'),
    ).toBe(true)
  })

  it('均值跳过 null gap；最新为 null 时按 reason 标注；gain 文本负/零/正/未测得', () => {
    const nullGap = {
      visibleGain: null,
      holdoutGain: null,
      gap: null,
      reason: 'missing-arm' as const,
      visibleTasks: 0,
      holdoutTasks: 0,
    }
    const out = renderGeneralizationReport([
      rec('s', { timestamp: '2026-12-17T00:00:00Z', gap: 0.5 }),
      rec('s', { timestamp: '2026-12-18T00:00:00Z', ...nullGap }),
      rec('s', { timestamp: '2026-12-16T00:00:00Z', gap: 0.25 }),
    ])
    const line = out.split('\n').find((l) => l.startsWith('- s:'))!
    expect(line).toContain('n=3 轮 · 可算 2')
    expect(line).toContain('最新 gap 未测得（缺一臂（无配对题））')
    expect(line).toContain('可见 gain 未测得 / 隐藏 gain 未测得')
    expect(line).toContain('均值 gap 37.5%')

    const reasonNull = renderGeneralizationReport([
      rec('r', {
        timestamp: '2026-01-01T00:00:00Z',
        gap: null,
        reason: null,
        visibleGain: 0,
        holdoutGain: 0,
      }),
    ])
    expect(reasonNull).toContain('最新 gap 未测得（未测得）')
    expect(reasonNull).toContain('可见 gain 0.0 / 隐藏 gain 0.0')
    expect(reasonNull).toContain('均值 gap 未测得')

    const gains = renderGeneralizationReport([
      rec('g', {
        timestamp: '2026-01-01T00:00:00Z',
        visibleGain: -12.34,
        holdoutGain: 7.89,
        gap: -0.5,
      }),
    ])
    expect(gains).toContain('最新 gap -50.0%')
    expect(gains).toContain('可见 gain -12.3 / 隐藏 gain +7.9')
  })

  it('selectionUseBySkill 仅匹配对应 skill', () => {
    const out = renderGeneralizationReport(
      [rec('s'), rec('t', { timestamp: '2026-12-18T01:00:00Z' })],
      { s: 3, other: 99 },
    )
    expect(out).toContain('- s: n=1 轮 · 可算 1')
    expect(out).toContain('gate 已用于 3 次测量')
    expect(out).toContain('- t: n=1 轮 · 可算 1')
    expect(out).toContain('gate 已用于 0 次测量')
  })
})
