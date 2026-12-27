import { describe, it, expect, vi } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  appendProposerAblationRecord,
  prepareProposerAblation,
  proposerAblationPath,
  readProposerAblations,
  renderProposerAblationPreview,
  renderProposerAblationReport,
  runProposerAblation,
  type PreparedProposerAblation,
  type ProposerAblationRecord,
} from '../../src/core/crsi-proposer-ablation'
import type { ProseTargetContext } from '../../src/core/crsi-producer'
import type { Llm } from '../../src/providers/llm'
import type {
  PerformanceTask,
  SkillDeltaSample,
  TaskEvidence,
} from '../../src/core/task-performance'

const SKILL_PATH = 'apps/cli/skills/standard/tdd.SKILL.md'
const ORIG = '---\nname: tdd\ndescription: d\n---\n\noriginal body\n'
const NEW = '---\nname: tdd\ndescription: d\n---\n\nnew body\n'

const PRIORS: ProseTargetContext = {
  simBlock: 'SIM',
  taskIds: ['t1'],
  directionBlock: 'DIR',
  failureTracesBlock: 'TRACE',
  failureMapBlock: 'MAP',
  peerMemoryBlock: 'PEER',
  rubricsBlock: 'RUB',
}

function prepared(over: Partial<PreparedProposerAblation> = {}): PreparedProposerAblation {
  return {
    root: '/r',
    skillName: 'tdd',
    targetFile: SKILL_PATH,
    originalContent: ORIG,
    lessonsBlock: 'LESSONS',
    eligible: [{ category: 'p', title: 'c', suggestion: 's', evidence: [] }],
    requested: 1,
    tasks: [{ id: 't1' } as PerformanceTask],
    ablateBlocks: ['sim', 'direction', 'failureTraces', 'failureMap', 'peerMemory', 'rubrics'],
    ...over,
  }
}

const two = (): PreparedProposerAblation =>
  prepared({
    eligible: [
      { category: 'p', title: 'c', suggestion: 's', evidence: [] },
      { category: 'p', title: 'd', suggestion: 's', evidence: [] },
    ],
    requested: 2,
  })

const ev = (base: [number, number], post: [number, number]): TaskEvidence[] => [
  { id: 't1', basePass: base[0], baseSeen: 1, postPass: post[0], postSeen: 1 },
  { id: 't2', basePass: base[1], baseSeen: 1, postPass: post[1], postSeen: 1 },
]

const sample = (
  base: number[],
  post: number[],
  evidence?: TaskEvidence[],
  tokens = 10,
): SkillDeltaSample => ({
  skillName: 'tdd',
  baselineScores: base,
  postScores: post,
  baselineTokens: base.map(() => tokens),
  postTokens: post.map(() => tokens),
  ...(evidence ? { taskEvidence: evidence } : {}),
})

const validProposal = () => ({
  filePath: SKILL_PATH,
  originalContent: ORIG,
  newContent: NEW,
  description: 'd',
})
const noopProposal = () => ({
  filePath: SKILL_PATH,
  originalContent: ORIG,
  newContent: ORIG,
  description: 'd',
})

describe('runProposerAblation', () => {
  it('有先验臂逐对更好 ⇒ better（配对差 = on − off）', async () => {
    const measure = vi
      .fn()
      .mockResolvedValueOnce(sample([50], [70], ev([0, 1], [0, 1])))
      .mockResolvedValueOnce(sample([50], [50], ev([0, 1], [0, 1])))
      .mockResolvedValueOnce(sample([50], [70], ev([0, 1], [0, 1])))
      .mockResolvedValueOnce(sample([50], [50], ev([0, 1], [0, 1])))
    const produce = vi.fn().mockResolvedValue(validProposal())
    const rec = await runProposerAblation(two(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce, measure, priorsFor: () => PRIORS },
    })
    expect(rec.aggregate.verdict).toBe('better')
    expect(rec.measured).toBe(2)
    expect(rec.aggregate.meanDiff).toBe(20)
    expect(rec.aggregate.attempted).toBe(2)
    expect(rec.aggregate.prefilterPassOn).toBe(2)
    expect(rec.aggregate.prefilterPassOff).toBe(2)
    expect(rec.pairs[0]?.diff).toBe(20)
    // 两臂共用 lessonsBlock；produce 的调用顺序 = 每个信号 on → off
    expect(produce.mock.calls[0]?.[4]).toBe('LESSONS')
  })

  it('两臂相同 ⇒ inconclusive', async () => {
    const measure = vi.fn().mockResolvedValue(sample([50], [50], ev([0, 1], [0, 1])))
    const rec = await runProposerAblation(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: {
        produce: vi.fn().mockResolvedValue(validProposal()),
        measure,
        priorsFor: () => PRIORS,
      },
    })
    expect(rec.aggregate.verdict).toBe('inconclusive')
    expect(rec.aggregate.meanDiff).toBe(0)
  })

  it('无先验臂产出原样 no-op ⇒ 预筛拒绝，配对不可测（描述性预筛读数仍计数）', async () => {
    const produce = vi.fn(
      (
        _signal: unknown,
        _llm: unknown,
        _files: unknown,
        _read: unknown,
        _lessons: unknown,
        targetOf: unknown,
      ) => {
        const target = (targetOf as () => ProseTargetContext)()
        return Promise.resolve(target.rubricsBlock ? validProposal() : noopProposal())
      },
    )
    const measure = vi.fn().mockResolvedValue(sample([50], [50], ev([0, 1], [0, 1])))
    const rec = await runProposerAblation(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce, measure, priorsFor: () => PRIORS },
    })
    expect(rec.measured).toBe(0)
    expect(rec.pairs[0]?.reason).toBe('off-prefilter-rejected')
    expect(rec.pairs[0]?.off.status).toBe('prefilter-rejected')
    expect(rec.pairs[0]?.off.prefilterReasons?.[0]).toContain('no-op')
    expect(rec.aggregate.prefilterPassOn).toBe(1)
    expect(rec.aggregate.prefilterPassOff).toBe(0)
    // 通过预筛的一臂照常测量（on），未通过的不测；配对不可测（缺 off 臂）
    expect(measure).toHaveBeenCalledTimes(1)
    expect(rec.aggregate.verdict).toBe('unmeasurable')
    expect(rec.reason).toBe('all-pairs-unmeasurable')
  })

  it('只屏蔽指定块：无先验臂保留未屏蔽的块', async () => {
    const seen: Array<{ hasRubrics: boolean; hasFailureMap: boolean; sim: string }> = []
    const produce = vi.fn(
      (
        _signal: unknown,
        _llm: unknown,
        _files: unknown,
        _read: unknown,
        _lessons: unknown,
        targetOf: unknown,
      ) => {
        const target = (targetOf as () => ProseTargetContext)()
        seen.push({
          hasRubrics: target.rubricsBlock !== undefined,
          hasFailureMap: target.failureMapBlock !== undefined,
          sim: target.simBlock,
        })
        return Promise.resolve(validProposal())
      },
    )
    const measure = vi.fn().mockResolvedValue(sample([50], [50], ev([0, 1], [0, 1])))
    await runProposerAblation(prepared({ ablateBlocks: ['failureMap'] }), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce, measure, priorsFor: () => PRIORS },
    })
    expect(seen[0]).toEqual({ hasRubrics: true, hasFailureMap: true, sim: 'SIM' })
    expect(seen[1]).toEqual({ hasRubrics: true, hasFailureMap: false, sim: 'SIM' })
  })

  it('消融块全为空 ⇒ identical-prompt 短路，零次 produce/measure', async () => {
    const produce = vi.fn()
    const measure = vi.fn()
    const rec = await runProposerAblation(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: {
        produce,
        measure,
        priorsFor: () => ({ simBlock: '', taskIds: ['t1'] }),
      },
    })
    expect(rec.pairs[0]?.reason).toBe('identical-prompt')
    expect(rec.reason).toBe('identical-prompt')
    expect(rec.aggregate.verdict).toBe('unmeasurable')
    expect(produce).not.toHaveBeenCalled()
    expect(measure).not.toHaveBeenCalled()
  })

  it('空模型闸 failed ⇒ 该对排除', async () => {
    const bad = { ...sample([50], [50], ev([0, 1], [0, 1])), nullModelPassed: 1, nullModelTotal: 4 }
    const rec = await runProposerAblation(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: {
        produce: vi.fn().mockResolvedValue(validProposal()),
        measure: vi.fn().mockResolvedValue(bad),
        priorsFor: () => PRIORS,
      },
    })
    expect(rec.pairs[0]?.reason).toBe('on-null-model')
    expect(rec.measured).toBe(0)
  })

  it('eligible=0 ⇒ no-eligible-signals，零次 produce', async () => {
    const produce = vi.fn()
    const rec = await runProposerAblation(prepared({ eligible: [] }), {} as Llm, {
      k: 1,
      now: 't',
      deps: { produce, measure: vi.fn(), priorsFor: () => PRIORS },
    })
    expect(rec.reason).toBe('no-eligible-signals')
    expect(produce).not.toHaveBeenCalled()
  })

  it('预算截断 ⇒ 已测部分只作读数，verdict 上限 inconclusive', async () => {
    const measure = vi
      .fn()
      .mockResolvedValueOnce(sample([50], [80], ev([0, 1], [0, 1])))
      .mockResolvedValueOnce(sample([50], [50], ev([0, 1], [0, 1])))
    const rec = await runProposerAblation(two(), {} as Llm, {
      k: 1,
      budget: 1,
      now: 't',
      deps: {
        produce: vi.fn().mockResolvedValue(validProposal()),
        measure,
        priorsFor: () => PRIORS,
      },
    })
    expect(rec.measured).toBe(1)
    expect(rec.budgetExhausted).toBe(true)
    expect(rec.aggregate.meanDiff).toBe(30)
    expect(rec.aggregate.verdict).toBe('inconclusive')
  })

  it('基线每题全过 ⇒ no-headroom，verdict unmeasurable', async () => {
    const rec = await runProposerAblation(prepared(), {} as Llm, {
      k: 1,
      now: 't',
      deps: {
        produce: vi.fn().mockResolvedValue(validProposal()),
        measure: vi.fn().mockResolvedValue(sample([100], [100], ev([1, 1], [1, 1]))),
        priorsFor: () => PRIORS,
      },
    })
    expect(rec.aggregate.verdict).toBe('unmeasurable')
    expect(rec.reason).toBe('no-headroom')
  })
})

describe('渲染与台账', () => {
  const record = (over: Partial<ProposerAblationRecord> = {}): ProposerAblationRecord => ({
    id: 'a1',
    timestamp: '2026-12-26T00:00:00.000Z',
    skillName: 'tdd',
    targetFile: SKILL_PATH,
    ablatedBlocks: ['failureMap', 'rubrics'],
    requested: 2,
    eligible: 2,
    measured: 1,
    k: 3,
    budgetExhausted: false,
    headroom: 'ok',
    pairs: [
      {
        signalKey: 'p::c',
        measurable: true,
        priorChars: {
          sim: 10,
          direction: 0,
          failureTraces: 0,
          failureMap: 5,
          peerMemory: 0,
          rubrics: 7,
          errorBook: 0,
          gapBoard: 0,
        },
        on: {
          status: 'measured',
          prefilterPassed: true,
          delta: 20,
          tokens: 100,
          damage: 0,
          nullModel: 'passed',
          proposalTokens: 30,
          newContentChars: 100,
        },
        off: {
          status: 'measured',
          prefilterPassed: true,
          delta: 0,
          tokens: 90,
          damage: 0,
          nullModel: 'passed',
          proposalTokens: 28,
          newContentChars: 80,
        },
        deltaOn: 20,
        deltaOff: 0,
        diff: 20,
        tokensOn: 100,
        tokensOff: 90,
        nullModel: 'passed',
        damageOn: 0,
        damageOff: 0,
        damageDiff: 0,
      },
    ],
    aggregate: {
      meanDiff: 20,
      noise: 0,
      noiseUnestimated: false,
      minEffect: 20,
      verdict: 'inconclusive',
      tokensOn: 100,
      tokensOff: 90,
      tokenAccounting: 'full',
      damageOn: 0,
      damageOff: 0,
      damageDiff: 0,
      attempted: 2,
      prefilterPassOn: 2,
      prefilterPassOff: 1,
    },
    ...over,
  })

  it('报告含段头、消融块、逐对 diff、均值差/verdict、预筛描述性读数与只读说明', () => {
    const text = renderProposerAblationReport(record())
    expect(text).toContain('## 🧪 proposer 先验 A/B 消融（skill: tdd, k=3）')
    expect(text).toContain('消融块（无先验臂屏蔽）: failureMap, rubrics')
    expect(text).toContain('diff +20.0')
    expect(text).toContain('均值差: +20.0')
    expect(text).toContain('⇒ inconclusive')
    expect(text).toContain('提案预筛通过（描述性 · 不进判定）: on 2/2 · off 1/2')
    expect(text).toContain('伤害差（非点火证据）')
    expect(text).toContain('diff = 有先验 − 无先验')
  })

  it('预览列出消融块、信号、题数与调用估算，不进 LLM', () => {
    const text = renderProposerAblationPreview(prepared(), 3)
    expect(text).toContain('proposer 先验 A/B 消融预览')
    expect(text).toContain(
      '消融块（无先验臂屏蔽）: sim, direction, failureTraces, failureMap, peerMemory, rubrics',
    )
    expect(text).toContain('eligible 信号（1/1）: p::c')
    expect(text).toContain('gate 题数: 1 · k=3')
    expect(text).toContain('dry-run 未调用 LLM')
  })

  it('台账 append / read 往返（0600 文件），坏行跳过', () => {
    const dir = mkdtempSync(join(tmpdir(), 'crsi-ablation-'))
    const path = join(dir, 'prior-ablations.jsonl')
    expect(appendProposerAblationRecord(record(), path)).toBe(true)
    writeFileSync(path, 'not json\n', { flag: 'a' })
    expect(appendProposerAblationRecord(record({ id: 'a2' }), path)).toBe(true)
    const rows = readProposerAblations(path)
    expect(rows.map((r) => r.id)).toEqual(['a1', 'a2'])
    expect(proposerAblationPath()).toContain('prior-ablations.jsonl')
  })
})

describe('prepareProposerAblation', () => {
  it('解析目标 skill、常驻教训块、资格信号与 gate 题；未知 skill 报错', () => {
    const root = mkdtempSync(join(tmpdir(), 'crsi-ablation-prep-'))
    mkdirSync(join(root, 'apps/cli/skills/standard'), { recursive: true })
    writeFileSync(
      join(root, 'apps/cli/skills/standard/tdd.SKILL.md'),
      '---\nname: tdd\ndescription: test-driven development\n---\n\nBody\n',
    )
    writeFileSync(
      join(root, 'apps/cli/crsi-lessons.md'),
      '## critical: always test\n- 严重度: critical\n- 建议: run tests\n',
    )
    const signals = [
      { category: 'p', title: 'old', suggestion: 's', evidence: [] },
      { category: 'p', title: 'new', suggestion: 's', evidence: [] },
    ]
    const res = prepareProposerAblation({
      root,
      skillName: 'tdd',
      requested: 1,
      blocks: ['failureMap'],
      deps: { readSignals: () => signals },
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.prepared.targetFile).toBe('apps/cli/skills/standard/tdd.SKILL.md')
      expect(res.prepared.eligible.map((s) => s.title)).toEqual(['new'])
      expect(res.prepared.tasks.length).toBeGreaterThan(0)
      expect(res.prepared.ablateBlocks).toEqual(['failureMap'])
      expect(res.prepared.lessonsBlock.length).toBeGreaterThan(0)
    }
    const missing = prepareProposerAblation({ root, skillName: 'nope', requested: 1 })
    expect(missing.ok).toBe(false)
  })
})
