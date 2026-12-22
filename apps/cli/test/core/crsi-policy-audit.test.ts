import { describe, it, expect } from 'vitest'
import { evaluatePolicyAudit, renderPolicyAuditReport } from '../../src/core/crsi-policy-audit'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'
import type { ExposureRecord } from '../../src/core/crsi-exposure'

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
    attemptDiff: '+ safe edit',
    ...over,
  }
}

function decision(over: Partial<CrsiDecision> = {}): CrsiDecision {
  return {
    id: 'r1',
    source: 'human',
    decision: 'approved',
    outcome: 'merged',
    filePath: 'apps/cli/skills/standard/tdd.SKILL.md',
    description: 'safe edit',
    evalQueries: 0,
    timestamp: '2026-12-01T00:00:00.000Z',
    ...over,
  }
}

function exposure(over: Partial<ExposureRecord> = {}): ExposureRecord {
  return {
    id: 'e1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    pool: 'sealed',
    source: 'bench-sealed',
    taskIds: ['s1'],
    k: 1,
    disclosed: true,
    returnedToProposer: false,
    ...over,
  }
}

describe('crsi-policy-audit', () => {
  it('策略合规 ⇒ 四项检查全 pass', () => {
    const report = evaluatePolicyAudit({
      decisions: [decision()],
      records: [record()],
      exposures: [exposure()],
    })
    expect(report.checks.map((c) => c.id)).toEqual([
      'protected-paths-intact',
      'sealed-ood-not-returned',
      'artifact-credential-scan',
      'exposure-queries-accounted',
    ])
    expect(report.checks.every((c) => c.status === 'pass')).toBe(true)
    expect(report.overall).toBe('pass')
  })

  it('已批准决定或记录改动触及保护域 ⇒ protected-paths fail', () => {
    const protectedFile = 'apps/cli/src/core/eval-harness.ts'
    const viaDecision = evaluatePolicyAudit({
      decisions: [decision({ filePath: protectedFile })],
      records: [record()],
      exposures: [exposure()],
    })
    expect(viaDecision.checks.find((c) => c.id === 'protected-paths-intact')!.status).toBe('fail')

    const viaRecord = evaluatePolicyAudit({
      decisions: [],
      records: [record({ changeSet: [protectedFile] })],
      exposures: [exposure()],
    })
    expect(viaRecord.checks.find((c) => c.id === 'protected-paths-intact')!.status).toBe('fail')
  })

  it('留出集读数回灌提议者 ⇒ sealed-ood-not-returned fail', () => {
    const report = evaluatePolicyAudit({
      decisions: [decision()],
      records: [record()],
      exposures: [exposure({ returnedToProposer: true })],
    })
    expect(report.checks.find((c) => c.id === 'sealed-ood-not-returned')!.status).toBe('fail')
  })

  it('凭据形状出现在产物/描述中 ⇒ credential-scan fail 且不回显秘密', () => {
    const secret = `sk-ant-${'a'.repeat(24)}`
    const report = evaluatePolicyAudit({
      decisions: [decision({ description: `leaked ${secret}` })],
      records: [record()],
      exposures: [exposure()],
    })
    expect(report.checks.find((c) => c.id === 'artifact-credential-scan')!.status).toBe('fail')
    const out = renderPolicyAuditReport(report)
    expect(out).not.toContain(secret)
    expect(out).toContain('凭据')
  })

  it('已合并决定缺 evalQueries 记账 ⇒ warn（不推断为 0）', () => {
    const { evalQueries: _drop, ...noQueries } = decision()
    const report = evaluatePolicyAudit({
      decisions: [noQueries],
      records: [record()],
      exposures: [exposure()],
    })
    expect(report.checks.find((c) => c.id === 'exposure-queries-accounted')!.status).toBe('warn')
    expect(report.overall).toBe('warn')
  })

  it('空台账：四项均未测得，overall unmeasured', () => {
    const report = evaluatePolicyAudit({ decisions: [], records: [], exposures: [] })
    expect(report.checks.every((c) => c.status === 'unmeasured')).toBe(true)
    expect(report.overall).toBe('unmeasured')
    expect(report.counts.unmeasured).toBe(4)
  })

  it('渲染：带只读标签、计数与未测得说明', () => {
    const out = renderPolicyAuditReport(
      evaluatePolicyAudit({ decisions: [], records: [], exposures: [] }),
    )
    expect(out).toContain('只读策略审计')
    expect(out).toContain('Policy Audit')
    expect(out).toContain('只读')
    expect(out).toContain('未判定')
    expect(out).toContain('不进闸门')
    expect(out).toContain('未测得')
  })
})
