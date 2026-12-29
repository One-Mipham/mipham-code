import { describe, it, expect } from 'vitest'
import {
  buildCausalTransferReport,
  renderCausalTransferReport,
} from '../../src/core/crsi-causal-transfer'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'],
    causal: true,
    baselineScores: [50],
    postScores: [70],
    deltaMean: 20,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    ...over,
  }
}

function decision(over: Partial<CrsiDecision> = {}): CrsiDecision {
  return {
    id: 'r1',
    source: 'human',
    decision: 'approved',
    outcome: 'merged',
    timestamp: '2026-12-01T00:00:00.000Z',
    ...over,
  }
}

const COMPOSITION = { passed: 5, wrong: 3, truncated: 1, uncertain: 1, seen: 10 }

describe('因果继承（Causal Transfer，SIM arXiv 2611.18856 v2）', () => {
  it('完整三元组：病因（problemKey + 基线失败 + 理由）· 假设（预测 + 泛化声明）· 验证因果（实测 + 决定）', () => {
    const report = buildCausalTransferReport({
      records: [
        record({
          id: 'r-complete',
          problemKey: 'tdd: empty input accepted',
          rationale: 'reject empty input early',
          baselineComposition: COMPOSITION,
          baselineFailureDigest: 'tdd-empty',
          predictedDelta: 20,
          predictionHit: true,
          predictedFixes: ['p1', 'p2'],
          fixedTasks: ['p1'],
          missedFixes: ['p2'],
          brokenTasks: [],
          taskEvidence: [{ id: 'p1', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 }],
          proposalChecks: [
            { kind: 'contrast', taskId: 'c1', status: 'satisfied', detail: 'ok' },
            { kind: 'mechanism', taskId: 'p2', status: 'violated', detail: 'no' },
            { kind: 'mechanism', taskId: 'p3', status: 'unmeasured', detail: 'missing' },
          ],
          clauseEffect: {
            clauseLines: 1,
            clauseChars: 10,
            clauseHash: 'abc',
            activated: true,
            baselineWrongSeen: 0.5,
            postWrongSeen: 0.25,
            wrongSeenDelta: -0.25,
            benefit: 'benefited',
          },
        }),
      ],
      decisions: [
        decision({
          id: 'r-complete',
          generalizationPlan: 'only visible gains rejected',
          reason: 'improves tdd gate',
          commitHash: '1234567890abcdef',
        }),
      ],
    })
    expect(report.mergedChanges).toBe(1)
    expect(report.complete).toBe(1)
    expect(report.partial).toBe(0)
    expect(report.unmeasured).toBe(0)
    expect(report.carriedBySim).toBe(1)
    const r = report.records[0]!
    expect(r.completeness).toBe('complete')
    expect(r.missing).toEqual([])
    expect(r.present).toEqual({ cause: true, hypothesis: true, verification: true })
    expect(r.cause).toMatchObject({
      problemKey: 'tdd: empty input accepted',
      baselineFailure: { wrong: 3, seen: 10, truncated: 1, uncertain: 1 },
      baselineFailureDigest: 'tdd-empty',
      rationale: 'reject empty input early',
    })
    expect(r.hypothesis).toEqual({
      predictedDelta: 20,
      predictedFixes: 2,
      generalizationPlan: 'only visible gains rejected',
    })
    expect(r.verification).toMatchObject({
      verdict: 'improved',
      deltaMean: 20,
      predictionHit: true,
      fixedTasks: 1,
      missedFixes: 1,
      brokenTasks: 0,
      taskEvidenceCount: 1,
      proposalChecks: { satisfied: 1, violated: 1, unmeasured: 1 },
      clauseEffectBenefit: 'benefited',
      decisionReason: 'improves tdd gate',
      commitHash: '1234567890abcdef',
      measured: true,
    })
  })

  it('部分三元组：缺假设 / 缺病因分别计入 partial，无 problemKey 的已测记录进不了 SIM', () => {
    const report = buildCausalTransferReport({
      records: [
        record({ id: 'no-hyp', problemKey: 'tdd: a' }),
        record({ id: 'no-cause', deltaMean: 30 }),
      ],
      decisions: [
        decision({ id: 'no-hyp' }),
        decision({ id: 'no-cause', description: 'why reason' }),
      ],
    })
    expect(report.partial).toBe(2)
    expect(report.missingHypothesis).toBe(2)
    expect(report.missingCause).toBe(1)
    expect(report.carriedBySim).toBe(1)
    expect(report.notCarriedIds).toEqual(['no-cause'])
    const noCause = report.records.find((r) => r.id === 'no-cause')!
    expect(noCause.present).toEqual({ cause: false, hypothesis: false, verification: true })
    expect(noCause.cause.rationale).toBe('why reason')
    expect(noCause.carriedBySim).toBe(false)
  })

  it('已合并但无测量记录：验证因果未测得（不是 0），决定里的目标 / 病因不冒充实测', () => {
    const report = buildCausalTransferReport({
      records: [],
      decisions: [
        decision({ id: 'd-merged', reason: 'merged without measurement' }),
        decision({
          id: 'd-target',
          problemKey: 'tdd: b',
          target: { expectedEffect: 15, expectedFixes: ['t1'] },
        }),
      ],
    })
    expect(report.mergedChanges).toBe(2)
    expect(report.unmeasured).toBe(1)
    expect(report.partial).toBe(1)
    expect(report.missingVerification).toBe(2)
    expect(report.carriedBySim).toBe(0)
    expect(report.notCarriedIds).toEqual(['d-merged', 'd-target'])
    const dTarget = report.records.find((r) => r.id === 'd-target')!
    expect(dTarget.verification).toMatchObject({
      verdict: null,
      deltaMean: null,
      measured: false,
    })
    expect(dTarget.hypothesis).toEqual({
      predictedDelta: 15,
      predictedFixes: 1,
      generalizationPlan: null,
    })
    expect(dTarget.skillName).toBe('未测得')
  })

  it('只认已合并（approved + merged）；拒绝 / merge-failed / 重复 id 不计入', () => {
    const report = buildCausalTransferReport({
      records: [record({ id: 'm1', problemKey: 'k' })],
      decisions: [
        decision({ id: 'm1' }),
        decision({ id: 'rej', decision: 'rejected' }),
        decision({ id: 'failed', outcome: 'merge-failed' }),
        decision({ id: 'no-outcome', outcome: undefined }),
      ],
    })
    expect(report.mergedChanges).toBe(1)
    expect(report.records.map((r) => r.id)).toEqual(['m1'])
  })

  it('别名候选：同一基线失败签名 → 不同 problemKey；同键不产生别名', () => {
    const report = buildCausalTransferReport({
      records: [
        record({ id: 'a1', problemKey: 'k1', baselineFailureDigest: 'sig-A' }),
        record({ id: 'a2', problemKey: 'k2', baselineFailureDigest: 'sig-A' }),
        record({ id: 'a3', problemKey: 'k1', baselineFailureDigest: 'sig-A' }),
        record({ id: 'b1', problemKey: 'k3', baselineFailureDigest: 'sig-B' }),
        record({ id: 'b2', problemKey: 'k3', baselineFailureDigest: 'sig-B' }),
        record({ id: 'c1', problemKey: 'k4' }),
      ],
      decisions: ['a1', 'a2', 'a3', 'b1', 'b2', 'c1'].map((id) => decision({ id })),
    })
    expect(report.aliasCandidates).toHaveLength(1)
    expect(report.aliasCandidates[0]).toEqual({
      failureDigest: 'sig-A',
      problemKeys: ['k1', 'k2'],
      recordIds: ['a1', 'a2', 'a3'],
    })
  })

  it('病因复用：同一 problemKey 跨 ≥2 个 skill；同 skill 不列，未测得 skill 不冒充', () => {
    const report = buildCausalTransferReport({
      records: [
        record({ id: 's1', skillName: 'tdd', problemKey: 'shared-cause' }),
        record({ id: 's2', skillName: 'safe-coding', problemKey: 'shared-cause' }),
        record({ id: 's3', skillName: 'tdd', problemKey: 'tdd-only' }),
        record({ id: 's4', skillName: 'tdd', problemKey: 'tdd-only' }),
      ],
      decisions: ['s1', 's2', 's3', 's4'].map((id) => decision({ id })),
    })
    expect(report.crossSkillCauses).toEqual([
      { problemKey: 'shared-cause', skills: ['safe-coding', 'tdd'], recordIds: ['s1', 's2'] },
    ])
  })

  it('渲染：空台账写未测得（缺席 ≠ 0）；完整段带 arXiv 引用、三元组、未随 SIM 与别名警告；只读声明', () => {
    const empty = renderCausalTransferReport(
      buildCausalTransferReport({ records: [], decisions: [] }),
    )
    expect(empty).toContain('### 🧬 因果继承（病因 · 假设 · 验证因果，只读 · 未判定）')
    expect(empty).toContain('arXiv 2611.18856')
    expect(empty).toContain('暂无已合并决定')
    expect(empty).toContain('缺席 ≠ 0')

    const report = buildCausalTransferReport({
      records: [
        record({
          id: 'ok',
          skillName: 'tdd',
          problemKey: 'tdd: cause',
          baselineComposition: COMPOSITION,
          baselineFailureDigest: 'sig-X',
          predictedDelta: 20,
          predictionHit: true,
          predictedFixes: ['p1'],
          fixedTasks: ['p1'],
          missedFixes: [],
          brokenTasks: [],
          verdict: 'improved',
          deltaMean: 22,
        }),
        record({
          id: 'alias',
          skillName: 'safe-coding',
          problemKey: 'safe: other',
          baselineFailureDigest: 'sig-X',
        }),
        record({ id: 'orphan', skillName: 'tdd', deltaMean: 10, verdict: 'inconclusive' }),
      ],
      decisions: [
        decision({ id: 'ok', generalizationPlan: 'plan', commitHash: 'abcdef1234567890' }),
        decision({ id: 'alias' }),
        decision({ id: 'orphan' }),
      ],
    })
    const text = renderCausalTransferReport(report)
    expect(text).toContain('已合并决定（代码已被继承）3 条')
    expect(text).toContain('完整 1 · 部分 2 · 未测得 0')
    expect(text).toContain('缺失项：病因 1 条')
    expect(text).toContain('可随 SIM 传给下一代')
    expect(text).toContain('orphan')
    expect(text).toContain('别名候选')
    expect(text).toContain('safe: other ↔ tdd: cause')
    expect(text).toContain('[ok] tdd · 病因: tdd: cause；基线失败 3/10（截断 1 · 未测 1）')
    expect(text).toContain('假设: 预测 Δ +20.0 · 预测修好 1 题 · 含泛化声明')
    expect(text).toContain('验证因果: improved Δ +22.0 · 预测命中 · 修好 1/漏 0/弄坏 0')
    expect(text).toContain('commit abcdef12')
    expect(text).toContain(
      '[orphan] tdd · 病因: 未测得 → 假设: 未测得 → 验证因果: inconclusive Δ +10.0',
    )
    expect(text).toContain('只读：不改判定、不进任何闸门 / 试用期')
  })
})
