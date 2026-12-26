/**
 * CRSI 可复现报告包（arXiv 2611 §10.5）核心测试：
 * 台账清单、纯函数组装（仪器 / 组件 / 经验来源 / 编辑 / 候选选择 / 变化度 /
 * 失败 / 成本 / 回滚）、未测得诚实标注、摘要与默认路径。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  REPRO_REPORT_FORMAT,
  buildReproReport,
  collectLedgerManifest,
  defaultReproReportPath,
  formatReproSummary,
  type ReproReportInput,
} from '../../src/core/crsi-repro-report'
import {
  JUDGE_VERSION,
  loadPerformanceTasks,
  performanceBatteryDigest,
} from '../../src/core/task-performance'
import { PROSE_GENERATE_PROMPT_VERSION } from '../../src/core/crsi-producer'
import type { BehavioralRubric } from '../../src/core/crsi-rubrics'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'
import type { ProbationRecord } from '../../src/core/probation'
import type { RecoveryEvent } from '../../src/core/crsi-recovery'
import type { CrsiDirection } from '../../src/core/crsi-direction'
import type { CrsiSignal } from '../../src/core/crsi-producer'
import type { HandoffRecord } from '../../src/core/crsi-handoff'
import type { RetentionLooRecord } from '../../src/core/crsi-retention-loo'
import type { CascadeSkipRecord } from '../../src/core/crsi-cascade'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'crsi-repro-'))
  dirs.push(dir)
  return dir
}

const LESSONS = `## Lesson A
- 建议: do the first thing
- 严重度: critical

## Lesson B
- 建议: do the second thing
- 严重度: warning
`

const SKILL_CONTENT = `---\nname: demo-skill\ndescription: demo\nversion: 1.2.0\n---\n# Demo\nDo a thing.\n`

const RUBRIC: BehavioralRubric = {
  id: 'rubric-1',
  skillName: 'demo-skill',
  desiredBehavior: 'behave',
  applicableContext: 'ctx',
  boundaryConstraints: ['b'],
  evidenceRefs: [
    { kind: 'decision', id: 'd1' },
    { kind: 'record', id: 'r1' },
  ],
  realizations: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
}

const LONG_REASON = 'x'.repeat(400)

const R1: ImprovementRecord = {
  id: 'r1',
  timestamp: '2026-12-26T01:00:00.000Z',
  skillName: 'demo-skill',
  changeSet: ['apps/cli/skills/standard/demo-skill.SKILL.md'],
  causal: true,
  baselineScores: [50, 50],
  postScores: [75, 75],
  deltaMean: 25,
  noise: 0,
  minEffect: 20,
  verdict: 'improved',
  origin: 'prose',
  model: 'm1',
  batteryDigest: 'bat1',
  judge: JUDGE_VERSION,
  promptVersion: PROSE_GENERATE_PROMPT_VERSION,
  baselineTokens: [100, 100],
  postTokens: [150, 150],
  proposalTokens: 40,
  screenSeed: 0,
  screenTaskIds: ['t1'],
  screenTokens: 10,
  judgeTokens: 0,
  baselineComposition: {
    passed: 1,
    wrong: 1,
    truncated: 1,
    uncertain: 2,
    judgeErrors: 1,
    judgeTimeouts: 1,
    seen: 2,
  },
}

const R2: ImprovementRecord = {
  id: 'r2',
  timestamp: '2026-12-26T02:00:00.000Z',
  skillName: 'demo-skill',
  changeSet: ['apps/cli/skills/standard/demo-skill.SKILL.md'],
  causal: true,
  baselineScores: [60],
  postScores: [30],
  deltaMean: -30,
  noise: 5,
  minEffect: 20,
  verdict: 'regressed',
  model: 'm1',
  nullModelGate: 'failed',
  parentId: null,
}

const D1: CrsiDecision = {
  id: 'r1',
  timestamp: '2026-12-26T01:05:00.000Z',
  source: 'human',
  decision: 'approved',
  outcome: 'merged',
  reason: LONG_REASON,
  filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md',
  description: 'candidate one',
  origin: 'prose',
  proposalTokens: 40,
  commitHash: 'aaaa1111bbbb2222',
  target: { targetFailure: 'fix one', expectedEffect: 20 },
}
const D2: CrsiDecision = {
  id: 'r2',
  timestamp: '2026-12-26T02:05:00.000Z',
  source: 'human',
  decision: 'rejected',
  reason: 'harmful',
  proposalTokens: 50,
  target: { targetFailure: 'fix two' },
}
const D3: CrsiDecision = {
  id: 'gate:deadbeef',
  timestamp: '2026-12-26T03:00:00.000Z',
  source: 'gate',
  decision: 'rejected',
  reason: 'content screen rejected',
}
const D4: CrsiDecision = {
  id: 'proposal:cafebabe',
  timestamp: '2026-12-26T04:00:00.000Z',
  source: 'human',
  decision: 'approved',
  outcome: 'merge-failed',
  reason: 'conflict',
  proposalTokens: 5,
  description: 'never merged',
}

const PROBATION: ProbationRecord = {
  id: 'prob-1',
  filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md',
  skillName: 'demo-skill',
  commitHash: 'aaaa1111bbbb2222',
  proposalId: 'r2',
  baselineScores: [60],
  checks: [30],
  poolSize: 10,
  verdict: 'regressed',
  timestamp: '2026-12-26T02:10:00.000Z',
  settledAt: '2026-12-26T02:30:00.000Z',
}

const RECOVERY_EVENT: RecoveryEvent = {
  at: '2026-12-26T03:10:00.000Z',
  kind: 'rollback',
  method: 'git-revert',
  commitHash: 'aaaa1111bbbb2222',
  revertCommitHash: 'bbbb2222cccc3333',
  proposalId: 'r2',
  skillName: 'demo-skill',
  filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md',
  reason: LONG_REASON,
  source: 'manual',
}

const DIRECTION: CrsiDirection = {
  id: 'dir-1',
  target: 'target',
  correction: 'correction',
  status: 'open',
  consecutiveRejections: 0,
  attempts: [
    { proposalId: 'r1', verdict: 'improved', timestamp: '2026-12-26T01:00:00.000Z' },
    { proposalId: 'r2', verdict: 'regressed', timestamp: '2026-12-26T02:00:00.000Z' },
  ],
  createdAt: '2026-12-26T00:00:00.000Z',
  updatedAt: '2026-12-26T02:00:00.000Z',
}

const SIGNALS: CrsiSignal[] = [
  { category: 'timeout', title: 'A', suggestion: 's', evidence: [], severity: 'critical' },
  {
    category: 'timeout',
    title: 'B',
    suggestion: 's',
    evidence: [],
    severity: 'warning',
    occurrences: 2,
  },
  { category: 'timeout', title: 'C', suggestion: 's', evidence: [], occurrences: 1 },
]

const CASCADE_SKIP = {
  id: 'c1',
  timestamp: '2026-12-26T05:00:00.000Z',
  skillName: 'demo-skill',
  filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md',
  reason: 'all-no-output',
  outcome: 'failed',
  screenSeed: 0,
  screenTaskIds: ['t1'],
  taskOutcomes: [],
  skipped: true,
  durationMs: 10,
} as CascadeSkipRecord

function fullInput(overrides: Partial<ReproReportInput> = {}): ReproReportInput {
  return {
    now: '2026-12-27T00:00:00.000Z',
    packageVersion: '0.85.95',
    root: '/repo',
    lessonsContent: LESSONS,
    skillFiles: [
      { filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md', content: SKILL_CONTENT },
    ],
    rubrics: [RUBRIC],
    improvements: [R1, R2],
    decisions: [D1, D2, D3, D4],
    probations: [PROBATION],
    handoffs: [{} as HandoffRecord],
    directions: [DIRECTION],
    signals: SIGNALS,
    retentionLoo: [{} as RetentionLooRecord],
    recoveryEvents: [RECOVERY_EVENT],
    cascadeSkips: [CASCADE_SKIP],
    reviewCount: 3,
    ledgers: [
      {
        name: 'improvements.jsonl',
        path: '/home/.mipham/crsi/improvements.jsonl',
        exists: true,
        bytes: 10,
        records: 2,
        sha256: 'a'.repeat(64),
      },
      {
        name: 'decisions.jsonl',
        path: '/home/.mipham/crsi/decisions.jsonl',
        exists: false,
        bytes: null,
        records: null,
        sha256: null,
      },
    ],
    ...overrides,
  }
}

describe('collectLedgerManifest', () => {
  it('存在记字节/记录数/sha256；空文件 records=0；缺席 exists=false 且全 null', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'improvements.jsonl'), '{"id":"a"}\n\n{"id":"b"}\n')
    writeFileSync(join(dir, 'decisions.jsonl'), '')
    const manifest = collectLedgerManifest(dir)
    const byName = new Map(manifest.map((m) => [m.name, m]))
    const imp = byName.get('improvements.jsonl')!
    expect(imp.exists).toBe(true)
    expect(imp.records).toBe(2)
    expect(imp.bytes).toBeGreaterThan(0)
    expect(imp.sha256).toMatch(/^[0-9a-f]{64}$/)
    const dec = byName.get('decisions.jsonl')!
    expect(dec).toMatchObject({ exists: true, bytes: 0, records: 0 })
    expect(dec.sha256).toMatch(/^[0-9a-f]{64}$/)
    const prob = byName.get('probation.jsonl')!
    expect(prob).toMatchObject({ exists: false, bytes: null, records: null, sha256: null })
    expect(manifest.length).toBeGreaterThan(10)
  })
})

describe('buildReproReport', () => {
  it('完整夹具：仪器 / 任务 / 组件 / 经验来源 / 编辑 / 候选选择 / 变化度 / 失败 / 成本 / 回滚', () => {
    const report = buildReproReport(fullInput())

    expect(report.format).toBe(REPRO_REPORT_FORMAT)
    expect(report.generatedAt).toBe('2026-12-27T00:00:00.000Z')
    expect(report.packageVersion).toBe('0.85.95')
    expect(report.root).toBe('/repo')

    expect(report.instruments).toEqual({
      judgeVersion: JUDGE_VERSION,
      batteryDigest: performanceBatteryDigest(),
      prosePromptVersion: PROSE_GENERATE_PROMPT_VERSION,
      models: ['m1'],
      batteries: ['bat1'],
      judgeVersions: [JUDGE_VERSION],
      promptVersions: [PROSE_GENERATE_PROMPT_VERSION],
    })
    const allTasks = loadPerformanceTasks({ pool: 'all' })
    expect(report.tasks.total).toBe(allTasks.length)
    expect(report.tasks.gate + report.tasks.sealed + report.tasks.ood).toBe(report.tasks.total)
    expect(report.tasks.batteryDigest).toBe(performanceBatteryDigest())

    expect(report.components.lessons).toMatchObject({
      present: true,
      summaryCount: 2,
      residentCount: 1,
      demotedCount: 1,
    })
    expect(report.components.lessons.contentHash).toMatch(/^[0-9a-f]{16}$/)
    expect(report.components.skills).toEqual([
      {
        name: 'demo-skill',
        filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md',
        version: '1.2.0',
        contentHash: expect.stringMatching(/^[0-9a-f]{16}$/),
        clauseCount: 1,
      },
    ])
    expect(report.components.rules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'managed-tool-params-dangerous-commands',
          toolName: 'Bash',
          category: 'tool-params',
          enabled: true,
          source: 'managed',
        }),
      ]),
    )
    expect(report.components.rubrics).toEqual([
      {
        id: 'rubric-1',
        skillName: 'demo-skill',
        desiredBehavior: 'behave',
        updatedAt: '2026-12-02T00:00:00.000Z',
        evidenceRefs: 2,
        realizations: 0,
      },
    ])

    expect(report.experienceSources).toEqual({
      improvements: 2,
      decisions: 4,
      directions: 1,
      openDirections: 1,
      directionAttempts: 2,
      signals: 3,
      readySignals: 2,
      handoffs: 1,
      retentionLoo: 1,
      recoveryEvents: 1,
      reviews: 3,
      rubrics: 1,
    })

    expect(report.edits.map((e) => e.id)).toEqual(['r1', 'r2'])
    const e1 = report.edits[0]!
    expect(e1).toMatchObject({
      skillName: 'demo-skill',
      filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md',
      verdict: 'improved',
      deltaMean: 25,
      noise: 0,
      minEffect: 20,
      origin: 'prose',
      decision: 'approved',
      decisionSource: 'human',
      decisionOutcome: 'merged',
      commitHash: 'aaaa1111bbbb2222',
      screenSeed: 0,
      screenTaskIds: ['t1'],
      screenTokens: 10,
      proposalTokens: 40,
    })
    expect(e1.decisionReason).toContain('原长 400')
    expect(e1.decisionReason!.length).toBeLessThanOrEqual(340)
    const e2 = report.edits[1]!
    expect(e2).toMatchObject({
      verdict: 'regressed',
      decision: 'rejected',
      decisionSource: 'human',
      decisionReason: 'harmful',
      parentId: null,
    })

    expect(report.candidateSelection.map((c) => c.id)).toEqual([
      'r1',
      'r2',
      'gate:deadbeef',
      'proposal:cafebabe',
    ])
    const byId = new Map(report.candidateSelection.map((c) => [c.id, c]))
    expect(byId.get('r1')).toMatchObject({
      hasMeasurement: true,
      expectedEffect: 20,
      targetFailure: 'fix one',
    })
    expect(byId.get('gate:deadbeef')).toMatchObject({
      source: 'gate',
      decision: 'rejected',
      hasMeasurement: false,
    })
    expect(byId.get('proposal:cafebabe')).toMatchObject({
      outcome: 'merge-failed',
      proposalTokens: 5,
      hasMeasurement: false,
    })

    expect(report.variation.verdicts).toEqual({ improved: 1, regressed: 1, inconclusive: 0 })
    expect(report.variation.deltaMean).toEqual({
      n: 2,
      min: -30,
      max: 25,
      mean: -2.5,
      stddev: 27.5,
    })
    expect(report.variation.noise).toEqual({ n: 2, mean: 2.5 })
    expect(report.variation.minEffect).toEqual({ n: 2, mean: 20 })
    expect(report.variation.abbaRecords).toBe(0)
    expect(report.variation.legacyArmOrderRecords).toBe(2)

    expect(report.failures.regressed).toEqual([
      { id: 'r2', skillName: 'demo-skill', deltaMean: -30, timestamp: '2026-12-26T02:00:00.000Z' },
    ])
    expect(report.failures.decisions).toEqual({
      gateRejected: 1,
      humanRejected: 1,
      mergeFailed: 1,
    })
    expect(report.failures.judge).toEqual({
      errors: 1,
      timeouts: 1,
      truncated: 1,
      uncertain: 2,
    })
    expect(report.failures.cascadeSkipped).toBe(1)
    expect(report.failures.nullModelFailed).toBe(1)
    expect(report.failures.unmeasuredCandidates).toBe(2)

    expect(report.costs.update).toEqual({
      proposalTokens: 95,
      reportedCount: 3,
      unmeasuredCount: 1,
    })
    expect(report.costs.verification).toEqual({
      measurementTokens: 500,
      reportedRecords: 1,
      unmeasuredRecords: 1,
      screenTokens: 10,
      screenRecords: 1,
      judgeTokens: 0,
      judgeRecords: 1,
      tokensPerImproved: 500,
      improvedRecordsWithTokens: 1,
      totalReportedTokens: 510,
    })

    expect(report.recovery.summary.rolledBack).toBe(1)
    expect(report.recovery.summary.byMethod['git-revert']).toBe(1)
    expect(report.recovery.events).toHaveLength(1)
    expect(report.recovery.events[0]).toMatchObject({
      kind: 'rollback',
      method: 'git-revert',
      commitHash: 'aaaa1111bbbb2222',
      revertCommitHash: 'bbbb2222cccc3333',
    })
    expect(report.recovery.events[0]!.reason).toContain('原长 400')

    expect(report.unmeasured.join('\n')).toContain('1 个候选缺提案 token')
    expect(report.unmeasured.join('\n')).toContain('1 条记录缺测量两臂 token')
    expect(report.unmeasured.join('\n')).toContain('1 条记录无预筛 token 读数')
    expect(report.unmeasured.join('\n')).toContain('1 条记录无判题 token 读数')
    expect(report.unmeasured.join('\n')).toContain('decisions.jsonl')
    expect(report.unmeasured.join('\n')).toContain('2 条决定没有对应测量记录')
  })

  it('空输入：不抛，未测得逐项明说、不补 0', () => {
    const report = buildReproReport({
      now: '2026-12-27T00:00:00.000Z',
      root: '/repo',
      lessonsContent: null,
      skillFiles: [],
      rubrics: [],
      improvements: [],
      decisions: [],
      probations: [],
      handoffs: [],
      directions: [],
      signals: [],
      retentionLoo: [],
      recoveryEvents: [],
      cascadeSkips: [],
      reviewCount: 0,
      ledgers: [],
    })
    expect(report.components.lessons).toEqual({
      present: false,
      contentHash: null,
      chars: null,
      summaryCount: null,
      residentCount: null,
      demotedCount: null,
    })
    expect(report.edits).toEqual([])
    expect(report.variation.deltaMean).toEqual({
      n: 0,
      min: null,
      max: null,
      mean: null,
      stddev: null,
    })
    expect(report.costs.update).toEqual({
      proposalTokens: null,
      reportedCount: 0,
      unmeasuredCount: 0,
    })
    expect(report.costs.verification).toMatchObject({
      measurementTokens: null,
      screenTokens: null,
      judgeTokens: null,
      tokensPerImproved: null,
      totalReportedTokens: null,
    })
    expect(report.unmeasured.join('\n')).toContain('lessons 文件不可读')
    expect(report.unmeasured.join('\n')).toContain('未收集到 skill 文件')
    expect(report.unmeasured.join('\n')).toContain('没有测量记录')
  })

  it('包版本缺席记 null；ledger 全缺席在 unmeasured 中列出数量', () => {
    const report = buildReproReport(
      fullInput({
        packageVersion: undefined,
        ledgers: [
          {
            name: 'improvements.jsonl',
            path: '/x/improvements.jsonl',
            exists: false,
            bytes: null,
            records: null,
            sha256: null,
          },
        ],
      }),
    )
    expect(report.packageVersion).toBeNull()
    expect(report.unmeasured.join('\n')).toContain('1 个台账文件不存在：improvements.jsonl')
  })
})

describe('formatReproSummary + defaultReproReportPath', () => {
  it('摘要含路径、格式、仪器、成本与未测得说明', () => {
    const report = buildReproReport(fullInput())
    const text = formatReproSummary(report, '/tmp/repro.json')
    expect(text).toContain('📦 CRSI 可复现报告已写入：/tmp/repro.json')
    expect(text).toContain(`format=${REPRO_REPORT_FORMAT}`)
    expect(text).toContain(`judge=${JUDGE_VERSION}`)
    expect(text).toContain('models=m1')
    expect(text).toContain('improved 1 / regressed 1 / inconclusive 0')
    expect(text).toContain('gateRejected 1')
    expect(text).toContain('实际方法: git-revert×1')
    expect(text).toContain('未测得（')
  })

  it('默认路径带 mipham-crsi-repro 与安全化时间戳', () => {
    const path = defaultReproReportPath('2026-12-27T01:02:03.456Z')
    expect(path).toContain('mipham-crsi-repro-2026-12-27T01-02-03-456Z.json')
    expect(defaultReproReportPath(Date.now())).toMatch(/mipham-crsi-repro-.*\.json$/)
  })
})
