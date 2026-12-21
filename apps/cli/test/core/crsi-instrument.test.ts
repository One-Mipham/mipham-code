import { describe, it, expect } from 'vitest'
import type { Llm } from '../../src/providers/llm'
import {
  loadPerformanceTasks,
  renderTaskPrompt,
  runTaskPerformance,
  measureSkillDelta,
  measureSkillDeltaRepeated,
  resolveLlmModel,
  collectReportModels,
  JUDGE_VERSION,
  type PerformanceTask,
} from '../../src/core/task-performance'
import { measureCapture } from '../../src/core/capture-measure'
import {
  evaluateArmModels,
  commonArmModel,
  armMismatchLabel,
  formatArmIdentityIssue,
  evidenceInstrument,
  computeEvidenceFreshness,
  renderFreshnessReport,
} from '../../src/core/crsi-instrument'
import type {
  CrsiDecision,
  ImprovementRecord,
  ImprovementVerdict,
} from '../../src/core/improvement-track'

const SAFE_PROPS = {
  filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
  originalContent: '---\nname: safe-coding\ndescription: x\n---\nweak',
  newContent: '---\nname: safe-coding\ndescription: x\n---\nstrong',
}

function findTaskByPrompt(prompt: string): PerformanceTask | undefined {
  return loadPerformanceTasks().find((t) => renderTaskPrompt(t) === prompt)
}

/** 带 getActiveModel 能力的 mock llm：回答正确；调用计数由 counter 驱动模型切换。 */
function modelLlm(
  activeModel: () => string,
  counter: { calls: number } = { calls: 0 },
): Llm & { getActiveModel: () => string } {
  return {
    getActiveModel: activeModel,
    chat: async function* (req) {
      counter.calls++
      const prompt = String(req.messages[0]?.content ?? '')
      const task = findTaskByPrompt(prompt)
      yield {
        type: 'text',
        content: !task ? '' : task.kind === 'select' ? task.correct : task.oracleCode,
      }
    },
  }
}

const SAFE_COUNT = loadPerformanceTasks().filter((t) => t.skill === 'safe-coding').length

describe('evaluateArmModels', () => {
  it('两臂同一单一模型 ⇒ consistent true + 两臂模型', () => {
    expect(evaluateArmModels(['m'], ['m'])).toEqual({
      baselineModels: ['m'],
      postModels: ['m'],
      baselineModel: 'm',
      postModel: 'm',
      consistent: true,
    })
  })

  it('两臂不同 ⇒ false + arm-models-differ', () => {
    const id = evaluateArmModels(['m-old'], ['m-new'])
    expect(id.consistent).toBe(false)
    expect(id.mismatch).toBe('arm-models-differ')
    expect(id.baselineModel).toBe('m-old')
    expect(id.postModel).toBe('m-new')
  })

  it('臂内多变 ⇒ false + 具名原因；缺席（未观测到）⇒ consistent null（不可判）', () => {
    expect(evaluateArmModels(['a', 'b'], ['b'])).toMatchObject({
      consistent: false,
      mismatch: 'baseline-multi-model',
    })
    expect(evaluateArmModels(['a'], ['a', 'b'])).toMatchObject({
      consistent: false,
      mismatch: 'post-multi-model',
    })
    expect(evaluateArmModels([], [])).toMatchObject({ consistent: null })
    expect(evaluateArmModels(['a'], [])).toMatchObject({
      consistent: null,
      baselineModel: 'a',
    })
    expect('postModel' in evaluateArmModels(['a'], [])).toBe(false)
  })

  it('commonArmModel：同模型给该模型；一臂缺席给已知者；不同给 undefined', () => {
    expect(commonArmModel('a', 'a')).toBe('a')
    expect(commonArmModel('a', undefined)).toBe('a')
    expect(commonArmModel(undefined, 'b')).toBe('b')
    expect(commonArmModel('a', 'b')).toBeUndefined()
    expect(commonArmModel(undefined, undefined)).toBeUndefined()
  })

  it('不一致的说明行；一致/不可判/缺席返回 null', () => {
    const bad = evaluateArmModels(['a', 'b'], ['c'])
    expect(armMismatchLabel(bad.mismatch!)).toContain('多个模型')
    const line = formatArmIdentityIssue(bad)!
    expect(line).toContain('⚠️ 仪器身份不一致')
    expect(line).toContain('基线模型 [a, b]')
    expect(line).toContain('改动后模型 [c]')
    expect(formatArmIdentityIssue(evaluateArmModels(['a'], ['a']))).toBeNull()
    expect(formatArmIdentityIssue(evaluateArmModels(['a'], []))).toBeNull()
    expect(formatArmIdentityIssue(undefined)).toBeNull()
  })
})

describe('解析模型观测（task-performance）', () => {
  it('runTaskPerformance 记录请求前观测到的模型；不暴露模型 ⇒ 键缺席', async () => {
    const withModel = modelLlm(() => 'm-1')
    const r = await runTaskPerformance(withModel, {
      tasks: loadPerformanceTasks().filter((t) => t.id === 'perf-safe-parse-positive'),
    })
    expect(r.models).toEqual(['m-1'])

    const plain: Llm = {
      chat: async function* () {
        yield { type: 'text', content: 'x' }
      },
    }
    const r2 = await runTaskPerformance(plain, {
      tasks: loadPerformanceTasks().filter((t) => t.id === 'perf-safe-parse-positive'),
    })
    expect('models' in r2).toBe(false)
  })

  it('resolveLlmModel 按能力探测；collectReportModels 去重保序', () => {
    expect(resolveLlmModel(modelLlm(() => 'm-1'))).toBe('m-1')
    expect(resolveLlmModel(modelLlm(() => ''))).toBeUndefined()
    expect(
      resolveLlmModel({
        chat: async function* () {
          yield { type: 'stop' }
        },
      }),
    ).toBeUndefined()
    expect(
      resolveLlmModel({
        getActiveModel: () => {
          throw new Error('boom')
        },
        chat: async function* () {
          yield { type: 'stop' }
        },
      } as unknown as Llm),
    ).toBeUndefined()
    expect(collectReportModels([{ models: ['a', 'b'] }, {}, { models: ['b', 'c'] }])).toEqual([
      'a',
      'b',
      'c',
    ])
  })

  it('measureSkillDeltaRepeated：两臂同一模型 ⇒ 记录两臂模型与 judge', async () => {
    const s = await measureSkillDeltaRepeated(
      modelLlm(() => 'm-same'),
      SAFE_PROPS,
      { k: 1 },
    )
    expect(s).not.toBeNull()
    expect(s!.baselineModel).toBe('m-same')
    expect(s!.postModel).toBe('m-same')
    expect(s!.judge).toBe(JUDGE_VERSION)
  }, 30_000)

  it('measureSkillDeltaRepeated：两臂模型不同 ⇒ null（不出 delta）', async () => {
    const counter = { calls: 0 }
    const llm = modelLlm(() => (counter.calls < SAFE_COUNT ? 'm-old' : 'm-new'), counter)
    const s = await measureSkillDeltaRepeated(llm, SAFE_PROPS, { k: 1 })
    expect(s).toBeNull()
  }, 30_000)

  it('measureSkillDeltaRepeated：臂内切换模型 ⇒ null', async () => {
    const counter = { calls: 0 }
    const llm = modelLlm(() => (counter.calls < 4 ? 'm-a' : 'm-b'), counter)
    const s = await measureSkillDeltaRepeated(llm, SAFE_PROPS, { k: 1 })
    expect(s).toBeNull()
  }, 30_000)

  it('measureSkillDeltaRepeated：llm 不暴露模型 ⇒ 缺席而非伪造一致', async () => {
    const plain: Llm = {
      chat: async function* (req) {
        const prompt = String(req.messages[0]?.content ?? '')
        const task = findTaskByPrompt(prompt)
        yield {
          type: 'text',
          content: !task ? '' : task.kind === 'select' ? task.correct : task.oracleCode,
        }
      },
    }
    const s = await measureSkillDeltaRepeated(plain, SAFE_PROPS, { k: 1 })
    expect(s).not.toBeNull()
    expect('baselineModel' in s!).toBe(false)
    expect('postModel' in s!).toBe(false)
  }, 30_000)

  it('measureSkillDelta：两臂模型不同同样判 null', async () => {
    const counter = { calls: 0 }
    const llm = modelLlm(() => (counter.calls < SAFE_COUNT ? 'm-old' : 'm-new'), counter)
    const d = await measureSkillDelta(llm, SAFE_PROPS)
    expect(d).toBeNull()
  }, 30_000)
})

describe('capture 两臂仪器身份', () => {
  it('off/on 模型不同 ⇒ consistent false', async () => {
    const counter = { calls: 0 }
    const llm = modelLlm(() => (counter.calls < SAFE_COUNT ? 'm-off' : 'm-on'), counter)
    const res = await measureCapture(llm, {
      skillName: 'safe-coding',
      skillText: '校验输入',
      k: 1,
    })
    expect(res.armIdentity.consistent).toBe(false)
    expect(res.armIdentity.mismatch).toBe('arm-models-differ')
    expect(res.armIdentity.baselineModels).toEqual(['m-off'])
    expect(res.armIdentity.postModels).toEqual(['m-on'])
  }, 30_000)

  it('两臂同一模型 ⇒ consistent true', async () => {
    const res = await measureCapture(
      modelLlm(() => 'm-same'),
      {
        skillName: 'safe-coding',
        skillText: '校验输入',
        k: 1,
      },
    )
    expect(res.armIdentity.consistent).toBe(true)
    expect(res.armIdentity.baselineModel).toBe('m-same')
    expect(res.armIdentity.postModel).toBe('m-same')
  }, 30_000)
})

const rec = (id: string, over: Partial<ImprovementRecord> = {}): ImprovementRecord => ({
  id,
  timestamp: '2026-12-18T00:00:00Z',
  skillName: 'safe-coding',
  changeSet: ['f.md'],
  causal: true,
  baselineScores: [50],
  postScores: [50],
  deltaMean: 0,
  noise: 0,
  minEffect: 20,
  verdict: 'inconclusive' as ImprovementVerdict,
  ...over,
})

const dec = (id: string, over: Partial<CrsiDecision> = {}): CrsiDecision => ({
  id,
  source: 'human',
  decision: 'approved',
  outcome: 'merged',
  timestamp: '2026-12-18T00:00:00Z',
  ...over,
})

describe('evidenceInstrument / computeEvidenceFreshness', () => {
  it('证据三元组：记录值优先；缺 model 时回退到两臂共同模型', () => {
    expect(
      evidenceInstrument(
        rec('r', {
          model: 'm-rec',
          baselineModel: 'm-arm',
          postModel: 'm-arm',
          batteryDigest: 'b',
          judge: 'judge/1',
        }),
      ),
    ).toEqual({ model: 'm-rec', batteryDigest: 'b', judge: 'judge/1' })
    expect(evidenceInstrument(rec('r', { baselineModel: 'm-arm', postModel: 'm-arm' }))).toEqual({
      model: 'm-arm',
    })
    expect(evidenceInstrument(rec('r', { baselineModel: 'a', postModel: 'b' }))).toEqual({})
  })

  it('已合并决定按 id 关联测量记录：新鲜 / 陈旧 / 不可判 / 无证据分开计', () => {
    const current = { model: 'm-new', batteryDigest: 'b-new', judge: 'j1' }
    const decisions = [
      dec('r-stale', { filePath: 'f1.md' }),
      dec('r-fresh', { filePath: 'f2.md' }),
      dec('r-unknown', { filePath: 'f3.md' }),
      dec('proposal:no-record', { filePath: 'f4.md' }),
      dec('r-rejected', { decision: 'rejected', outcome: undefined }),
      dec('r-failed', { outcome: 'merge-failed' }),
    ]
    const records = [
      rec('r-stale', { model: 'm-old', batteryDigest: 'b-new', judge: 'j1' }),
      rec('r-fresh', { model: 'm-new', batteryDigest: 'b-new', judge: 'j1' }),
      rec('r-unknown'), // 无仪器字段
      rec('r-rejected', { model: 'm-other' }),
    ]
    const report = computeEvidenceFreshness(decisions, records, current)
    expect(report.mergedTotal).toBe(4)
    expect(report.mergedWithEvidence).toBe(3)
    expect(report.mergedWithoutEvidence).toBe(1)
    expect(report.freshCount).toBe(1)
    expect(report.staleCount).toBe(1)
    expect(report.unknownCount).toBe(1)
    const stale = report.entries.find((e) => e.decisionId === 'r-stale')!
    expect(stale.stale).toBe(true)
    expect(stale.staleAxes).toEqual(['model'])
    expect(stale.comparableAxes).toEqual(['model', 'batteryDigest', 'judge'])
    const unknown = report.entries.find((e) => e.decisionId === 'r-unknown')!
    expect(unknown.stale).toBeNull()
    expect(unknown.comparableAxes).toEqual([])
  })

  it('只比较两侧都已知的轴：一侧缺席不算陈旧也不算新鲜', () => {
    const current = { model: 'm-new', batteryDigest: 'b-new' }
    const report = computeEvidenceFreshness([dec('r1')], [rec('r1', { judge: 'j1' })], current)
    expect(report.unknownCount).toBe(1)
    const report2 = computeEvidenceFreshness(
      [dec('r1')],
      [rec('r1', { batteryDigest: 'b-old' })],
      current,
    )
    expect(report2.staleCount).toBe(1)
    expect(report2.entries[0]!.staleAxes).toEqual(['batteryDigest'])
  })

  it('render：当前仪器、计数、陈旧复验候选与纪律说明；空输入仍渲染', () => {
    const current = { model: 'm-new', batteryDigest: 'b-new', judge: 'j1' }
    const report = computeEvidenceFreshness(
      [dec('r1', { filePath: 'f1.md' })],
      [rec('r1', { model: 'm-old', batteryDigest: 'b-new', judge: 'j1' })],
      current,
    )
    const text = renderFreshnessReport(report)
    expect(text).toContain('### 证据新鲜度（只读 · 复验候选）')
    expect(text).toContain('当前仪器: model m-new · batteryDigest b-new · judge j1')
    expect(text).toContain('已合并决定: 1 条（有测量记录 1 · 无测量记录 0')
    expect(text).toContain('陈旧（复验候选） 1')
    expect(text).toContain('f1.md：model m-old → 当前 m-new')
    expect(text).toContain('不自动重验、不改判定、不删除任何产物')

    const empty = renderFreshnessReport(
      computeEvidenceFreshness([], [], { batteryDigest: 'b', judge: 'j' }),
    )
    expect(empty).toContain('当前仪器: model 未知 · batteryDigest b · judge j')
    expect(empty).toContain('已合并决定: 0 条')
    expect(empty).not.toContain('复验候选（只列不重验')
  })
})
