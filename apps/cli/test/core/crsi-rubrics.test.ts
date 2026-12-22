import { describe, it, expect, beforeEach, vi } from 'vitest'
import { rmSync } from 'node:fs'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-crsi-rubrics` }
})

import {
  RUBRIC_RETRIEVAL_LIMIT,
  RUBRICS_BLOCK_MAX_CHARS,
  addRubric,
  deriveRubricsFromLedger,
  loadRubricMemory,
  readRubrics,
  renderRubricsBlock,
  retrieveRubrics,
  rubricsPath,
  upsertRubric,
  buildRubricBlockForProposal,
  type BehavioralRubric,
} from '../../src/core/crsi-rubrics'
import type { CrsiDirection } from '../../src/core/crsi-direction'
import type { ImprovementRecord } from '../../src/core/improvement-track'

function rubric(over: Partial<BehavioralRubric> = {}): BehavioralRubric {
  return {
    id: 'rubric-a',
    skillName: 'tdd',
    desiredBehavior: 'write a failing test first',
    applicableContext: 'new feature implementation',
    boundaryConstraints: ['do not change unrelated tests'],
    evidenceRefs: [{ kind: 'record', id: 'r1' }],
    realizations: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...over,
  }
}

function direction(over: Partial<CrsiDirection> = {}): CrsiDirection {
  return {
    id: 'dir-1',
    target: 'timeout: npm install',
    correction: '读回交付物再宣告完成',
    filePath: 'apps/cli/skills/standard/implement.SKILL.md',
    status: 'open',
    consecutiveRejections: 0,
    attempts: [
      {
        proposalId: 'r1',
        verdict: 'improved',
        decision: 'approved',
        decisionOutcome: 'merged',
        timestamp: '2026-12-01T01:00:00.000Z',
      },
      {
        proposalId: 'p2',
        verdict: 'regressed',
        decision: 'rejected',
        decisionReason: '弄坏任务',
        timestamp: '2026-12-01T02:00:00.000Z',
      },
      {
        proposalId: 'p3',
        decision: 'approved',
        decisionOutcome: 'merged',
        timestamp: '2026-12-01T03:00:00.000Z',
      },
    ],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    ...over,
  }
}

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T01:00:00.000Z',
    skillName: 'implement',
    changeSet: ['f.md'],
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

describe('crsi-rubrics', () => {
  beforeEach(() => {
    rmSync(`${rubricsPath().replace(/\/crsi\/rubrics\.jsonl$/, '')}`, {
      recursive: true,
      force: true,
    })
  })

  it('持久化读写：addRubric 落盘，同 id upsert 更新 latest-by-id', () => {
    const created = addRubric({
      skillName: 'tdd',
      desiredBehavior: 'write a failing test first',
      applicableContext: 'new feature',
      boundaryConstraints: ['do not break unrelated tests'],
      evidenceRefs: [{ kind: 'record', id: 'r1' }],
      now: '2026-12-01T00:00:00.000Z',
    })
    expect(created.id).toMatch(/^rubric-[0-9a-f]+$/)
    expect(readRubrics()).toHaveLength(1)
    expect(readRubrics()[0]!.desiredBehavior).toBe('write a failing test first')

    upsertRubric({
      ...created,
      desiredBehavior: 'write a failing test first, then minimal code',
      updatedAt: '2026-12-02T00:00:00.000Z',
    })
    const rows = readRubrics()
    expect(rows).toHaveLength(1)
    expect(rows[0]!.desiredBehavior).toBe('write a failing test first, then minimal code')
    expect(rows[0]!.createdAt).toBe('2026-12-01T00:00:00.000Z')
  })

  it('从方向台账派生 rubric：字段、证据引用与实现链接（保留未选/失败）', () => {
    const derived = deriveRubricsFromLedger({
      directions: [direction()],
      records: [record()],
      decisions: [],
    })
    expect(derived).toHaveLength(1)
    const r = derived[0]!
    expect(r.skillName).toBe('implement')
    expect(r.desiredBehavior).toBe('读回交付物再宣告完成')
    expect(r.applicableContext).toContain('timeout: npm install')
    expect(r.applicableContext).toContain('implement.SKILL.md')
    expect(r.boundaryConstraints).toEqual([])
    expect(r.evidenceRefs).toEqual(
      expect.arrayContaining([
        { kind: 'direction', id: 'dir-1' },
        { kind: 'record', id: 'r1' },
      ]),
    )
    expect(r.realizations).toHaveLength(3)
    expect(r.realizations.map((x) => x.kind)).toEqual(['guidance', 'guidance', 'guidance'])
    expect(r.realizations[0]).toMatchObject({
      proposalId: 'r1',
      outcome: 'improved',
      selected: true,
    })
    expect(r.realizations[1]).toMatchObject({
      proposalId: 'p2',
      outcome: 'rejected',
      selected: false,
    })
    expect(r.realizations[2]).toMatchObject({
      proposalId: 'p3',
      outcome: 'merged',
      selected: true,
    })
    expect(r.createdAt).toBe('2026-12-01T00:00:00.000Z')
    expect(r.updatedAt).toBe('2026-12-02T00:00:00.000Z')
  })

  it('非 markdown 目标文件把实现链接推断为 structural；无记录时从文件名推 skill', () => {
    const derived = deriveRubricsFromLedger({
      directions: [
        direction({
          id: 'dir-2',
          filePath: 'apps/cli/src/core/foo.ts',
          attempts: [
            {
              proposalId: 'p9',
              decision: 'approved',
              decisionOutcome: 'merged',
              timestamp: '2026-12-01T01:00:00.000Z',
            },
          ],
        }),
      ],
      records: [],
      decisions: [],
    })
    expect(derived[0]!.realizations[0]!.kind).toBe('structural')
    expect(derived[0]!.skillName).toBe('foo')
  })

  it('深度合并存储 rubric 与派生 rubric，同 id 以存储为准', () => {
    const derived = deriveRubricsFromLedger({
      directions: [direction()],
      records: [record()],
      decisions: [],
    })
    const stored = { ...derived[0]!, desiredBehavior: '人工精炼后的行为' }
    const merged = loadRubricMemory({
      directions: [direction()],
      records: [record()],
      decisions: [],
      stored: [stored],
    })
    expect(merged).toHaveLength(1)
    expect(merged[0]!.desiredBehavior).toBe('人工精炼后的行为')
  })

  it('top-k 检索：同 skill 优先、关键词排序、不同 skill 过滤、空缺返回空', () => {
    const rubrics = [
      rubric({
        id: 'r1',
        updatedAt: '2026-12-03T00:00:00.000Z',
        desiredBehavior: 'write a failing test first',
      }),
      rubric({
        id: 'r2',
        updatedAt: '2026-12-02T00:00:00.000Z',
        desiredBehavior: 'keep the diff minimal',
        applicableContext: 'refactor',
      }),
      rubric({
        id: 'r3',
        skillName: 'safe-coding',
        desiredBehavior: 'validate illegal input before throwing',
        applicableContext: 'input handling',
      }),
      rubric({
        id: 'r4',
        skillName: 'debug-loop',
        desiredBehavior: 'write a failing test to reproduce the bug',
      }),
    ]
    const top = retrieveRubrics(rubrics, {
      skillName: 'tdd',
      signalTitle: 'failing test missing',
      limit: 3,
    })
    expect(top.map((r) => r.id)).toEqual(['r1', 'r2'])
    expect(top[0]!.id).toBe('r1')

    const noSkill = retrieveRubrics(rubrics, { signalTitle: 'failing test missing', limit: 3 })
    expect(noSkill.map((r) => r.id)).toEqual(['r1', 'r4'])

    expect(retrieveRubrics(rubrics, {})).toEqual([])
    expect(
      retrieveRubrics(rubrics, { skillName: 'unknown-skill', signalTitle: 'failing test' }),
    ).toEqual([])
  })

  it('默认最多检索 3 条，同分按更新时间降序、id 升序', () => {
    const rubrics = Array.from({ length: 5 }, (_, i) =>
      rubric({
        id: `r${i}`,
        updatedAt: `2026-12-0${i + 1}T00:00:00.000Z`,
      }),
    )
    expect(RUBRIC_RETRIEVAL_LIMIT).toBe(3)
    const top = retrieveRubrics(rubrics, { skillName: 'tdd' })
    expect(top.map((r) => r.id)).toEqual(['r4', 'r3', 'r2'])
  })

  it('渲染：空列表返回空串（提示词逐字不变），有内容时保留未选/失败实现且受长度上限约束', () => {
    expect(renderRubricsBlock([])).toBe('')

    const out = renderRubricsBlock([
      rubric({
        realizations: [
          {
            id: 'dir-1#1',
            kind: 'guidance',
            summary: '读回交付物再宣告完成',
            outcome: 'improved',
            selected: true,
          },
          {
            id: 'dir-1#2',
            kind: 'structural',
            summary: '加一个预检脚本',
            outcome: 'rejected',
            selected: false,
          },
        ],
      }),
    ])
    expect(out).toContain('行为 rubric')
    expect(out).toContain('只读先验')
    expect(out).toContain('write a failing test first')
    expect(out).toContain('new feature implementation')
    expect(out).toContain('do not change unrelated tests')
    expect(out).toContain('证据引用')
    expect(out).toContain('未选/失败 1')
    expect(out).toContain('[structural] rejected')
    expect(out).toContain('[guidance] improved')

    const huge = renderRubricsBlock(
      Array.from({ length: 5 }, (_, i) =>
        rubric({
          id: `r${i}`,
          desiredBehavior: 'x'.repeat(1000),
          applicableContext: 'y'.repeat(1000),
        }),
      ),
    )
    expect(huge.length).toBeLessThanOrEqual(RUBRICS_BLOCK_MAX_CHARS)
    expect(huge).toContain('已截断')
  })

  it('构建提议上下文块：合并存储与派生，只检索相关 rubric', () => {
    const block = buildRubricBlockForProposal({
      directions: [direction()],
      records: [record()],
      decisions: [],
      stored: [
        rubric({ id: 'stored-1', skillName: 'implement', desiredBehavior: 'stored behavior' }),
      ],
      skillName: 'implement',
      filePath: 'apps/cli/skills/standard/implement.SKILL.md',
      signalTitle: 'timeout: npm install',
      signalSuggestion: 'increase timeout',
    })
    expect(block).toContain('读回交付物再宣告完成')
    expect(block).toContain('stored behavior')
    expect(block).not.toContain('write a failing test first')
  })
})
