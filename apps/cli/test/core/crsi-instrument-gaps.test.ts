import { describe, it, expect } from 'vitest'
import {
  INSTRUMENT_AXES,
  armMismatchLabel,
  commonArmModel,
  computeEvidenceFreshness,
  evaluateArmModels,
  evidenceInstrument,
  formatArmIdentityIssue,
  renderFreshnessReport,
} from '../../src/core/crsi-instrument'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

const record = (over: Partial<ImprovementRecord> = {}): ImprovementRecord => ({
  id: 'r1',
  timestamp: '2026-12-01T00:00:00Z',
  skillName: 'safe-coding',
  changeSet: ['f.md'],
  causal: true,
  baselineScores: [0],
  postScores: [0],
  deltaMean: 0,
  noise: 0,
  minEffect: 20,
  verdict: 'improved',
  ...over,
})

const decision = (over: Partial<CrsiDecision> = {}): CrsiDecision => ({
  id: 'r1',
  source: 'human',
  decision: 'approved',
  outcome: 'merged',
  filePath: 'f.md',
  timestamp: '2026-12-01T00:00:00Z',
  ...over,
})

describe('evaluateArmModels 细项', () => {
  it('过滤空串/非字符串并去重保序；重复同一模型仍一致', () => {
    const id = evaluateArmModels(['m1', 'm1', '', 7 as never], ['m1', 'm1'])
    expect(id).toEqual({
      baselineModels: ['m1'],
      postModels: ['m1'],
      baselineModel: 'm1',
      postModel: 'm1',
      consistent: true,
    })
  })

  it('两臂皆无观测 ⇒ consistent null 且无单模型字段', () => {
    expect(evaluateArmModels([], ['', 1 as never])).toEqual({
      baselineModels: [],
      postModels: [],
      consistent: null,
    })
  })

  it('仅一臂观测到模型 ⇒ consistent null 但带该臂单模型', () => {
    expect(evaluateArmModels(['m1'], [])).toEqual({
      baselineModels: ['m1'],
      postModels: [],
      baselineModel: 'm1',
      consistent: null,
    })
    expect(evaluateArmModels([], ['m2'])).toEqual({
      baselineModels: [],
      postModels: ['m2'],
      postModel: 'm2',
      consistent: null,
    })
  })

  it('基线臂多变优先报告；两臂皆多变只报 baseline；不填多变的单模型字段', () => {
    const both = evaluateArmModels(['a', 'b'], ['c', 'd'])
    expect(both).toEqual({
      baselineModels: ['a', 'b'],
      postModels: ['c', 'd'],
      consistent: false,
      mismatch: 'baseline-multi-model',
    })
    const baselineMultiPostSingle = evaluateArmModels(['a', 'b'], ['c'])
    expect(baselineMultiPostSingle).toMatchObject({
      postModel: 'c',
      consistent: false,
      mismatch: 'baseline-multi-model',
    })
    expect('baselineModel' in baselineMultiPostSingle).toBe(false)
    expect(evaluateArmModels(['a'], ['b', 'c'])).toEqual({
      baselineModels: ['a'],
      postModels: ['b', 'c'],
      baselineModel: 'a',
      consistent: false,
      mismatch: 'post-multi-model',
    })
    expect(evaluateArmModels(['a'], ['b']).mismatch).toBe('arm-models-differ')
  })
})

describe('commonArmModel / labels / issue line 细项', () => {
  it('commonArmModel 空串视为缺席；两侧皆缺席 undefined；相同字符串回自身', () => {
    expect(commonArmModel(undefined, undefined)).toBeUndefined()
    // 空串两侧都缺席（falsy 分支）→ 回落 baselineModel ?? postModel = ''
    expect(commonArmModel('', '')).toBe('')
    // ?? 不跳过空串：仅 baseline 为空串时返回空串，仅 post 为空串时返回 baseline
    expect(commonArmModel('', 'm')).toBe('')
    expect(commonArmModel('m', '')).toBe('m')
    expect(commonArmModel('m', 'm')).toBe('m')
    expect(commonArmModel('m1', 'm2')).toBeUndefined()
  })

  it('armMismatchLabel 三个文案', () => {
    expect(armMismatchLabel('baseline-multi-model')).toBe('基线臂观测到多个模型')
    expect(armMismatchLabel('post-multi-model')).toBe('改动后臂观测到多个模型')
    expect(armMismatchLabel('arm-models-differ')).toBe('两臂模型不一致')
  })

  it('formatArmIdentityIssue：非不一致一律 null；缺 mismatch 用默认文案；空模型列显示未知', () => {
    expect(formatArmIdentityIssue(undefined)).toBeNull()
    expect(formatArmIdentityIssue(evaluateArmModels(['a'], ['a']))).toBeNull()
    expect(formatArmIdentityIssue(evaluateArmModels([], []))).toBeNull()
    expect(
      formatArmIdentityIssue({
        baselineModels: [],
        postModels: [],
        consistent: false,
      }),
    ).toBe(
      '⚠️ 仪器身份不一致（两臂模型不一致）：基线模型 [未知] / 改动后模型 [未知] ⇒ 这不是同一台仪器上的 delta，本轮读数不可归因',
    )
    expect(
      formatArmIdentityIssue({
        baselineModels: ['a', 'b'],
        postModels: [],
        consistent: false,
        mismatch: 'baseline-multi-model',
      }),
    ).toContain('基线模型 [a, b] / 改动后模型 [未知]')
  })
})

describe('evidenceInstrument 细项', () => {
  it('record.model 优先于两臂共同模型；空串 model 也优先；缺 model 时回退共同/单侧模型', () => {
    expect(
      evidenceInstrument(record({ model: 'explicit', baselineModel: 'a', postModel: 'a' })),
    ).toEqual({
      model: 'explicit',
    })
    expect(evidenceInstrument(record({ model: '', baselineModel: 'a', postModel: 'a' }))).toEqual({
      model: '',
    })
    expect(evidenceInstrument(record({ baselineModel: 'a', postModel: 'a' }))).toEqual({
      model: 'a',
    })
    expect(evidenceInstrument(record({ baselineModel: 'a' }))).toEqual({ model: 'a' })
    expect(evidenceInstrument(record({ postModel: 'b' }))).toEqual({ model: 'b' })
    expect(evidenceInstrument(record({ baselineModel: 'a', postModel: 'b' }))).toEqual({})
  })

  it('batteryDigest/judge 了有 undefined 才缺；空串仍写入', () => {
    expect(evidenceInstrument(record({ batteryDigest: '', judge: 'j2', model: 'm' }))).toEqual({
      model: 'm',
      batteryDigest: '',
      judge: 'j2',
    })
    expect(evidenceInstrument(record({ model: 'm' }))).toEqual({ model: 'm' })
  })
})

describe('computeEvidenceFreshness 细项', () => {
  it('只收 human approved merged；同 id 决定后写覆盖先写；记录按 id 取最新', () => {
    const r = computeEvidenceFreshness(
      [
        decision({ id: 'x', source: 'gate' }),
        decision({ id: 'y', source: 'human', decision: 'rejected' }),
        decision({ id: 'z', source: 'human', decision: 'approved', outcome: 'merge-failed' }),
        decision({ id: 'a', source: 'human' }),
        decision({ id: 'b', source: 'human', timestamp: 'old', description: 'first' }),
        decision({ id: 'b', source: 'human', timestamp: 'new', description: 'second' }),
      ],
      [
        record({ id: 'a', model: 'm1' }),
        record({ id: 'b', model: 'old', judge: 'j1' }),
        record({ id: 'b', model: 'm1', judge: 'j1' }),
      ],
      { model: 'm1', judge: 'j1' },
    )
    expect(r.mergedTotal).toBe(2)
    expect(r.mergedWithEvidence).toBe(2)
    expect(r.mergedWithoutEvidence).toBe(0)
    expect(r.entries.map((e) => e.decisionId)).toEqual(['a', 'b'])
    expect(r.entries[1]).toMatchObject({ description: 'second', timestamp: 'new', stale: false })
    expect(r.freshCount).toBe(2)
  })

  it('无测量记录计 missing 且不产出条目；未知轴不比较；可比轴缺失 ⇒ unknown', () => {
    const r = computeEvidenceFreshness(
      [
        decision({ id: 'no-rec' }),
        decision({ id: 'no-comparable', filePath: 'a.md' }),
        decision({ id: 'one-stale', filePath: undefined }),
      ],
      [record({ id: 'no-comparable' }), record({ id: 'one-stale', model: 'm1', judge: 'j2' })],
      { model: 'm1', judge: 'j1' },
    )
    expect(r.mergedTotal).toBe(3)
    expect(r.mergedWithEvidence).toBe(2)
    expect(r.mergedWithoutEvidence).toBe(1)
    expect(r.entries.map((e) => e.decisionId)).toEqual(['no-comparable', 'one-stale'])
    expect(r.entries[0]).toMatchObject({
      comparableAxes: [],
      staleAxes: [],
      stale: null,
    })
    expect(r.entries[1]).toMatchObject({
      comparableAxes: ['model', 'judge'],
      staleAxes: ['judge'],
      stale: true,
    })
    expect(r.unknownCount).toBe(1)
    expect(r.staleCount).toBe(1)
    expect(r.freshCount).toBe(0)
  })

  it('可选字段只在其存在时写入条目；轴顺序固定且多轴陈旧按序', () => {
    const r = computeEvidenceFreshness(
      [
        decision({ id: 'a', filePath: undefined, description: '', origin: 'prose' }),
        decision({ id: 'b' }),
      ],
      [
        record({ id: 'a', model: 'x', batteryDigest: 'd1', judge: 'j-old', skillName: 'sk' }),
        record({ id: 'b', model: 'x', batteryDigest: 'd1', judge: 'j-old' }),
      ],
      { model: 'y', batteryDigest: 'd2', judge: 'j-new' },
    )
    const a = r.entries[0]!
    expect('filePath' in a).toBe(false)
    expect(a.description).toBe('')
    expect(a.origin).toBe('prose')
    expect(a.skillName).toBe('sk')
    expect(a.staleAxes).toEqual(INSTRUMENT_AXES.slice())
    expect(a.stale).toBe(true)
    const b = r.entries[1]!
    expect(b.filePath).toBe('f.md')
    expect('origin' in b).toBe(false)
    expect(b.staleAxes).toEqual(['model', 'batteryDigest', 'judge'])
  })

  it('证据 model 缺失但两臂共同模型已知时可比较；两臂不同则 model 不可比', () => {
    const same = computeEvidenceFreshness(
      [decision({ id: 'a' })],
      [record({ id: 'a', baselineModel: 'm1', postModel: 'm1' })],
      { model: 'm2' },
    )
    expect(same.entries[0]!.recorded).toEqual({ model: 'm1' })
    expect(same.entries[0]!.staleAxes).toEqual(['model'])

    const differ = computeEvidenceFreshness(
      [decision({ id: 'a' })],
      [record({ id: 'a', baselineModel: 'm1', postModel: 'm2' })],
      { model: 'm2' },
    )
    expect(differ.entries[0]!.recorded).toEqual({})
    expect(differ.entries[0]!.comparableAxes).toEqual([])
    expect(differ.entries[0]!.stale).toBeNull()
  })
})

describe('renderFreshnessReport 细项', () => {
  it('当前仪器缺轴显示未知；空报告计数与无复验候选段；脚注', () => {
    const r = computeEvidenceFreshness([], [], {})
    const text = renderFreshnessReport(r)
    expect(text).toContain('当前仪器: model 未知 · batteryDigest 未知 · judge 未知')
    expect(text).toContain('已合并决定: 0 条（有测量记录 0 · 无测量记录 0 —— 未测 ≠ 新鲜）')
    expect(text).toContain('新鲜 0 · 陈旧（复验候选） 0 · 不可判（无两侧共同已知轴） 0')
    expect(text).not.toContain('复验候选（只列不重验')
    expect(text).toContain(
      '只读：只列复验候选，不自动重验、不改判定、不删除任何产物；只比较两侧都已知的轴（缺席 = 未知，不当作不同也不当作新鲜）。',
    )
  })

  it('复验候选目标回退 filePath → skillName → decisionId；多轴与缺值未知；日期截 10 位', () => {
    const r = computeEvidenceFreshness(
      [
        decision({ id: 'by-file', filePath: 'a.md', timestamp: '2026-12-01T12:00:00Z' }),
        decision({ id: 'by-skill', filePath: undefined, timestamp: '2026-12-02T12:00:00Z' }),
        decision({ id: 'by-id', filePath: undefined, timestamp: '2026-12-03T12:00:00Z' }),
      ],
      [
        record({ id: 'by-file', model: 'old', judge: 'j-old', skillName: 'sk-file' }),
        record({ id: 'by-skill', model: 'old', skillName: 'sk-skill' }),
        record({ id: 'by-id', model: 'old', skillName: 'sk-id' }),
      ],
      { model: 'new', batteryDigest: 'dig', judge: 'j-new' },
    )
    const text = renderFreshnessReport(r)
    expect(text).toContain('复验候选（只列不重验、不删产物）:')
    expect(text).toContain(
      '- ⚠️ a.md：model old → 当前 new · judge j-old → 当前 j-new（记录 by-file @ 2026-12-01）',
    )
    // filePath 在 record.entries 里：decision.filePath undefined 时不写 filePath
    expect(text).toContain('- ⚠️ sk-skill：model old → 当前 new（记录 by-skill @ 2026-12-02）')
    expect(text).toContain('- ⚠️ sk-id：model old → 当前 new（记录 by-id @ 2026-12-03）')
    expect(text).toContain('新鲜 0 · 陈旧（复验候选） 3 · 不可判（无两侧共同已知轴） 0')
  })

  it('stale 条目的 recorded 或 current 缺失轴显示未知（构造报告）', () => {
    const text = renderFreshnessReport({
      current: {},
      entries: [
        {
          decisionId: 'd',
          recordId: 'r',
          timestamp: '2026-12-01T00:00:00Z',
          recorded: {},
          comparableAxes: [],
          staleAxes: ['judge'],
          stale: true,
        },
      ],
      mergedTotal: 1,
      mergedWithEvidence: 1,
      mergedWithoutEvidence: 0,
      freshCount: 0,
      staleCount: 1,
      unknownCount: 0,
    })
    expect(text).toContain('- ⚠️ d：judge 未知 → 当前 未知（记录 r @ 2026-12-01）')
  })
})
