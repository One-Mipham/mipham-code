import { describe, it, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  planClauseAblations,
  runClauseAblation,
  appendClauseAblationRecord,
  readClauseAblations,
  summarizeClauseAblations,
  renderClauseAblationReport,
  type ClauseAblationReading,
  type ClauseAblationRecord,
} from '../../src/core/crsi-clause-ablation'
import type { SkillDeltaSample } from '../../src/core/task-performance'
import type { Llm } from '../../src/providers/llm'

const llm = {} as Llm

function sample(baseline: number[], post: number[]): SkillDeltaSample {
  return { skillName: 'tdd', baselineScores: baseline, postScores: post }
}

function reading(over: Partial<ClauseAblationReading> = {}): ClauseAblationReading {
  return {
    clauseHash: 'h1',
    clauseText: '- clause',
    clauseChars: 8,
    lineNumber: 2,
    measurable: true,
    deltaMean: 20,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    attribution: 'helps',
    ...over,
  }
}

function ablationRecord(over: Partial<ClauseAblationRecord> = {}): ClauseAblationRecord {
  return {
    id: 'a1',
    timestamp: '2026-12-22T00:00:00.000Z',
    skillName: 'tdd',
    filePath: 'apps/cli/skills/standard/tdd.SKILL.md',
    k: 3,
    fullClauseCount: 1,
    planned: 1,
    measured: 1,
    skippedOverCap: 0,
    readings: [reading()],
    summary: { helps: 1, harms: 0, inconclusive: 0, unmeasured: 0 },
    ...over,
  }
}

describe('planClauseAblations', () => {
  it('逐条删除新增条款并保留 frontmatter 与其它行；只删不改返回空数组', () => {
    const old = '---\nname: tdd\n---\n- A\n- B\n'
    const neu = '---\nname: tdd\n---\n- A\n- B\n- C\n- D\n'
    const variants = planClauseAblations(old, neu)
    expect(variants).toHaveLength(2)
    expect(variants.map((v) => v.clauseText)).toEqual(['- C', '- D'])
    for (const v of variants) {
      expect(v.ablatedContent).not.toBe(neu)
      expect(v.ablatedContent).toContain('name: tdd')
      expect(v.ablatedContent).toContain('- A\n- B\n')
      expect(v.clauseHash).toHaveLength(16)
      expect(v.clauseChars).toBe(3)
    }
    expect(variants[0]!.ablatedContent).not.toContain('- C')
    expect(variants[0]!.ablatedContent).toContain('- D')
    expect(planClauseAblations(neu, '---\nname: tdd\n---\n- A\n- B\n')).toEqual([])
  })

  it('重复新增行只产出去重后的唯一消融内容', () => {
    const variants = planClauseAblations('', '---\nname: tdd\n---\n- X\n- X\n')
    expect(variants).toHaveLength(1)
    expect(variants[0]!.clauseText).toBe('- X')
    expect((variants[0]!.ablatedContent.match(/- X/g) ?? []).length).toBe(1)
  })
})

describe('runClauseAblation', () => {
  it('每条款独立测量：全量 − 消融为正=helps，为负=harms，噪声内=inconclusive，null=unmeasured', async () => {
    const old = '---\nname: tdd\n---\n- A\n'
    const full = '---\nname: tdd\n---\n- A\n- H\n- B\n- N\n- U\n'
    const measures = new Map<string, SkillDeltaSample | null>()
    const planned = planClauseAblations(old, full)
    expect(planned).toHaveLength(4)
    measures.set(planned[0]!.ablatedContent, sample([40, 40, 40], [60, 60, 60]))
    measures.set(planned[1]!.ablatedContent, sample([80, 80, 80], [50, 50, 50]))
    measures.set(planned[2]!.ablatedContent, sample([50, 50, 50], [55, 55, 55]))
    measures.set(planned[3]!.ablatedContent, null)
    const record = await runClauseAblation(
      {
        skillName: 'tdd',
        filePath: 'apps/cli/skills/standard/tdd.SKILL.md',
        originalContent: old,
        fullContent: full,
      },
      llm,
      {
        k: 3,
        now: '2026-12-22T00:00:00.000Z',
        deps: {
          measure: async (_llm, proposal) => measures.get(proposal.originalContent ?? '') ?? null,
        },
      },
    )
    expect(record.planned).toBe(4)
    expect(record.measured).toBe(3)
    expect(record.summary).toEqual({ helps: 1, harms: 1, inconclusive: 1, unmeasured: 1 })
    expect(record.readings.map((r) => r.attribution)).toEqual([
      'helps',
      'harms',
      'inconclusive',
      'unmeasured',
    ])
    expect(record.readings[3]!.reason).toBe('measure-null')
    expect(record.readings[0]!.clauseText).toBe('- H')
  })

  it('无新增条款记录空读数并标 reason', async () => {
    const record = await runClauseAblation(
      {
        skillName: 'tdd',
        filePath: 'apps/cli/skills/standard/tdd.SKILL.md',
        originalContent: '---\nname: tdd\n---\n- A\n',
        fullContent: '---\nname: tdd\n---\n- A\n',
      },
      llm,
      { k: 3, now: 't', deps: { measure: async () => null } },
    )
    expect(record.readings).toEqual([])
    expect(record.reason).toBe('no-changed-clauses')
    expect(record.summary.unmeasured).toBe(0)
  })

  it('超过条款上限时截断并记录 skippedOverCap（有界）', async () => {
    const old = '---\nname: tdd\n---\n'
    const full = old + '- 1\n- 2\n- 3\n- 4\n'
    const record = await runClauseAblation(
      {
        skillName: 'tdd',
        filePath: 'apps/cli/skills/standard/tdd.SKILL.md',
        originalContent: old,
        fullContent: full,
      },
      llm,
      {
        k: 3,
        now: 't',
        maxClauses: 2,
        deps: { measure: async () => sample([50, 50], [50, 50]) },
      },
    )
    expect(record.planned).toBe(2)
    expect(record.skippedOverCap).toBe(2)
    expect(record.readings).toHaveLength(2)
  })
})

describe('clause ablation ledger + stats report', () => {
  it('追加/读取跳过坏行，汇总按 attribution 计数并渲染只读段', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mipham-clause-ablation-'))
    const path = join(dir, 'clause-ablations.jsonl')
    try {
      expect(readClauseAblations(path)).toEqual([])
      expect(appendClauseAblationRecord(ablationRecord(), path)).toBe(true)
      expect(
        appendClauseAblationRecord(
          ablationRecord({
            id: 'a2',
            readings: [
              reading({
                clauseHash: 'h2',
                attribution: 'harms',
                verdict: 'regressed',
                deltaMean: -20,
              }),
              reading({
                clauseHash: 'h3',
                attribution: 'unmeasured',
                measurable: false,
                verdict: null,
                deltaMean: null,
              }),
            ],
          }),
          path,
        ),
      ).toBe(true)
      expect(readClauseAblations(path)).toHaveLength(2)
      const summary = summarizeClauseAblations(readClauseAblations(path))
      expect(summary.records).toBe(2)
      expect(summary.clauses).toBe(3)
      expect(summary.helps).toBe(1)
      expect(summary.harms).toBe(1)
      expect(summary.unmeasured).toBe(1)
      const out = renderClauseAblationReport(summary)
      expect(out).toContain('单条款消融')
      expect(out).toContain('helps')
      expect(out).toContain('未判定')
      const empty = renderClauseAblationReport(summarizeClauseAblations([]))
      expect(empty).toContain('暂无单条款消融读数')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
