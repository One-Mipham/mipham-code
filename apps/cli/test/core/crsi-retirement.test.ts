import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildRetirementReport, readRetirementEvidence } from '../../src/core/crsi-retirement'
import { normalizeProblemKey } from '../../src/core/improvement-track'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

const LESSONS = `# Lessons

## timeout: Bash 失败: timeout

- 建议: 加 timeout

## search: 全仓 Grep

- 建议: 先 scope
- 严重度: critical

## style: 啰嗦

- 建议: 少写
- 严重度: warning
`

const approvedSearch: CrsiDecision = {
  id: 'd-search',
  source: 'human',
  decision: 'approved',
  outcome: 'merged',
  problemKey: normalizeProblemKey('CRSI lesson: search — 全仓 Grep'),
  filePath: 'apps/cli/crsi-lessons.md',
  description: 'CRSI lesson: search — 全仓 Grep',
  timestamp: '2026-11-20T00:00:00Z',
}

const batchMerge: CrsiDecision = {
  id: 'd-batch',
  source: 'human',
  decision: 'approved',
  outcome: 'merged',
  problemKey: normalizeProblemKey('CRSI inbox: 2 条收件箱教训'),
  filePath: 'apps/cli/crsi-lessons.md',
  description: 'CRSI inbox: 2 条收件箱教训',
  timestamp: '2026-12-01T00:00:00Z',
}

const handoff = {
  timestamp: '2026-12-02T00:00:00Z',
  skillName: 'safe-coding',
  verdict: 'not-better' as const,
}

describe('buildRetirementReport', () => {
  const report = () =>
    buildRetirementReport({
      lessons: LESSONS,
      decisions: [approvedSearch, batchMerge],
      handoffs: [handoff],
      rules: [
        {
          ruleId: 'managed-tool-params-dangerous-commands',
          appliedCount: 12,
          successAfterCount: 6,
          status: 'degrading',
          lastEvaluatedAt: '2026-12-01',
        },
      ],
      records: [],
    })

  it('只列不删 + 未测量 ≠ 无用 + lesson 级不可测的边界', () => {
    const out = report()
    expect(out).toContain('### 退休候选（只列不删）')
    expect(out).toContain('只列候选，不删除')
    expect(out).toContain('「未测量」≠「无用」')
    expect(out).toContain('lesson 级不可测')
  })

  it('默认落档的 critical 排在显式判定之前', () => {
    const out = report()
    expect(out.indexOf('timeout: Bash 失败: timeout')).toBeGreaterThanOrEqual(0)
    expect(out.indexOf('timeout: Bash 失败: timeout')).toBeLessThan(
      out.indexOf('search: 全仓 Grep'),
    )
    expect(out).toContain('critical（默认落档）')
    expect(out).toContain('critical（显式判定）')
  })

  it('逐条合并证据按 producer 的 problemKey 精确匹配；无匹配明说', () => {
    const out = report()
    expect(out).toContain('approved @ 2026-11-20')
    expect(out).toContain('无逐条合并证据（可能经 inbox 批次或手工并入）')
  })

  it('文件级决定与块级 handoff 分开报，且注明不指向单条教训', () => {
    const out = report()
    expect(out).toContain('最近 lessons 文件决定: approved @ 2026-12-01')
    expect(out).toContain('CRSI inbox: 2 条收件箱教训')
    expect(out).toContain('块级 handoff: not-better @ 2026-12-02')
    expect(out).toContain('不指向单条教训')
  })

  it('受管理规则带有效性读数；非 active 标出状态', () => {
    const out = report()
    expect(out).toContain('managed-tool-params-dangerous-commands')
    expect(out).toContain('应用 12 次 · 成功 6 次（50%）')
    expect(out).toContain('状态 degrading')
    expect(out).toContain('（状态非 active）')
  })
})

describe('buildRetirementReport —— 缺席与空态', () => {
  it('没有有效性记录 ⇒ 明说「未触发过 ≠ 无用」', () => {
    const out = buildRetirementReport({
      lessons: LESSONS,
      decisions: [],
      handoffs: [],
      rules: [],
      records: [],
    })
    expect(out).toContain('无有效性记录（未触发过 ≠ 无用）')
    expect(out).toContain('块级 handoff: 无记录（整块效果未测过 —— 不等于无效果）')
    expect(out).toContain('最近 lessons 文件决定: 无记录')
  })

  it('教训文件为空 ⇒ 没有可列候选，规则表仍出', () => {
    const out = buildRetirementReport({
      lessons: '',
      decisions: [],
      handoffs: [],
      rules: [],
      records: [],
    })
    expect(out).toContain('没有可列候选：教训文件为空或未找到')
    expect(out).toContain('managed-tool-params-dangerous-commands')
  })
})

describe('readRetirementEvidence', () => {
  it('从 root 找 lessons 文件，并注入两个台账读取器', () => {
    const root = mkdtempSync(join(tmpdir(), 'crsi-retirement-'))
    try {
      mkdirSync(join(root, 'apps', 'cli'), { recursive: true })
      writeFileSync(join(root, 'apps', 'cli', 'crsi-lessons.md'), LESSONS)
      const evidence = readRetirementEvidence(root, {
        readDecisions: () => [approvedSearch],
        readHandoffs: () => [handoff],
      })
      expect(evidence.lessons).toBe(LESSONS)
      expect(evidence.decisions).toEqual([approvedSearch])
      expect(evidence.handoffs).toEqual([handoff])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('找不到 lessons 文件 ⇒ lessons 空串，不抛', () => {
    const root = mkdtempSync(join(tmpdir(), 'crsi-retirement-empty-'))
    try {
      const evidence = readRetirementEvidence(root, {
        readDecisions: () => [],
        readHandoffs: () => [],
      })
      expect(evidence.lessons).toBe('')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('pruner：近期编辑无正收益（只列不删）', () => {
  const rec = (
    id: string,
    filePath: string,
    verdict: 'improved' | 'regressed' | 'inconclusive',
    timestamp: string,
  ): ImprovementRecord => ({
    id,
    timestamp,
    skillName: 's',
    changeSet: [filePath],
    causal: true,
    baselineScores: [0],
    postScores: [verdict === 'improved' ? 100 : 0],
    deltaMean: verdict === 'improved' ? 100 : 0,
    noise: 0,
    minEffect: 20,
    verdict,
  })

  it('窗口内同一文件 ≥2 次测量且 0 improved ⇒ 列为候选；有改进的文件不列', () => {
    const out = buildRetirementReport({
      lessons: '',
      decisions: [],
      handoffs: [],
      rules: [],
      records: [
        rec('r1', 'a.ts', 'inconclusive', '2026-12-01T00:00:00Z'),
        rec('r2', 'a.ts', 'regressed', '2026-12-02T00:00:00Z'),
        rec('r3', 'b.ts', 'improved', '2026-12-03T00:00:00Z'),
      ],
    })
    expect(out).toContain('### 近期编辑无正收益（只列不删）')
    expect(out).toContain('a.ts — 2 次测量，0 improved')
    expect(out).not.toContain('b.ts —')
  })

  it('踏脚石旁证（实谱系）：后续 improved 经 parentId 链源于无收益尝试 ⇒ 仍列候选但标注仅提示', () => {
    const out = buildRetirementReport({
      lessons: '',
      decisions: [],
      handoffs: [],
      rules: [],
      records: [
        { ...rec('r1', 'a.ts', 'inconclusive', '2026-12-01T00:00:00Z'), parentId: null },
        { ...rec('r2', 'a.ts', 'inconclusive', '2026-12-02T00:00:00Z'), parentId: 'r1' },
        { ...rec('r3', 'b.ts', 'improved', '2026-12-03T00:00:00Z'), parentId: 'r2' },
      ],
    })
    expect(out).toContain('a.ts — 2 次测量，0 improved')
    expect(out).toContain('可能为踏脚石，仅提示（后续 improved 共享 谱系: r3）')
    expect(out).toContain('删除仍由人决定')
  })

  it('踏脚石旁证（problemKey 回退，无谱系）：后续改进共享问题键 ⇒ 标注 problemKey', () => {
    const out = buildRetirementReport({
      lessons: '',
      decisions: [],
      handoffs: [],
      rules: [],
      records: [
        { ...rec('r1', 'a.ts', 'regressed', '2026-12-01T00:00:00Z'), problemKey: 'same-problem' },
        { ...rec('r2', 'a.ts', 'inconclusive', '2026-12-02T00:00:00Z'), problemKey: 'other' },
        { ...rec('r3', 'b.ts', 'improved', '2026-12-03T00:00:00Z'), problemKey: 'same-problem' },
      ],
    })
    expect(out).toContain('a.ts — 2 次测量，0 improved')
    expect(out).toContain('可能为踏脚石，仅提示（后续 improved 共享 problemKey: r3）')
  })

  it('无后续改进证据时不标踏脚石（缺席不是「肯定不是」）', () => {
    const out = buildRetirementReport({
      lessons: '',
      decisions: [],
      handoffs: [],
      rules: [],
      records: [
        rec('r1', 'a.ts', 'inconclusive', '2026-12-01T00:00:00Z'),
        rec('r2', 'a.ts', 'regressed', '2026-12-02T00:00:00Z'),
      ],
    })
    expect(out).toContain('a.ts — 2 次测量，0 improved')
    expect(out).not.toContain('踏脚石')
  })

  it('只有一次尝试不算（一次观测不足以退休）', () => {
    const out = buildRetirementReport({
      lessons: '',
      decisions: [],
      handoffs: [],
      rules: [],
      records: [rec('r1', 'a.ts', 'regressed', '2026-12-01T00:00:00Z')],
    })
    expect(out).toContain('没有「≥2 次测量且 0 improved」的文件')
  })

  it('窗口外的旧尝试不计入窗口读数', () => {
    const newer = Array.from({ length: 10 }, (_, i) =>
      rec(`n${i}`, 'b.ts', 'inconclusive', `2026-12-${String(i + 2).padStart(2, '0')}T00:00:00Z`),
    )
    const out = buildRetirementReport({
      lessons: '',
      decisions: [],
      handoffs: [],
      rules: [],
      records: [rec('old', 'a.ts', 'regressed', '2026-01-01T00:00:00Z'), ...newer],
    })
    // a.ts 在最近 10 次里只有 0 次（旧记录被挤出窗口）⇒ 不列；b.ts 10 次 0 improved ⇒ 列。
    expect(out).toContain('b.ts — 10 次测量，0 improved')
    expect(out).not.toContain('a.ts —')
  })

  it('没有测量记录 ⇒ 明说「暂无」，不冒充零候选', () => {
    const out = buildRetirementReport({
      lessons: '',
      decisions: [],
      handoffs: [],
      rules: [],
      records: [],
    })
    expect(out).toContain('暂无测量记录')
  })

  it('未测量 ≠ 无用：候选段逐字声明删除仍由人决定', () => {
    const out = buildRetirementReport({
      lessons: '',
      decisions: [],
      handoffs: [],
      rules: [],
      records: [
        rec('r1', 'a.ts', 'inconclusive', '2026-12-01T00:00:00Z'),
        rec('r2', 'a.ts', 'regressed', '2026-12-02T00:00:00Z'),
      ],
    })
    expect(out).toContain('未测量 ≠ 无用；这里只把候选摆出来，删除仍由人决定。')
  })
})

describe('简化读数（K3）：批准后的净变化与 verdict 并列读数', () => {
  const rec = (
    id: string,
    verdict: 'improved' | 'regressed' | 'inconclusive',
    netLines?: number,
  ): ImprovementRecord => ({
    id,
    timestamp: '2026-12-05T00:00:00Z',
    skillName: 's',
    changeSet: ['f'],
    causal: true,
    baselineScores: [0],
    postScores: [verdict === 'improved' ? 100 : 0],
    deltaMean: verdict === 'improved' ? 100 : 0,
    noise: 0,
    minEffect: 20,
    verdict,
    ...(netLines !== undefined ? { netLines } : {}),
  })

  it('统计 improved 且净删行与非 improved 且净增行；旧记录缺读数计未测得', () => {
    const out = buildRetirementReport({
      lessons: '',
      decisions: [],
      handoffs: [],
      rules: [],
      records: [
        rec('r1', 'improved', -4),
        rec('r2', 'improved'),
        rec('r3', 'inconclusive', 12),
        rec('r4', 'regressed', -2),
      ],
    })
    expect(out).toContain('### 简化读数（只读 · 未判定）')
    expect(out).toContain('improved 且净删行: 1')
    expect(out).toContain('有净变化读数的 improved 1 条')
    expect(out).toContain('共 3/4 条有读数，1 条旧记录缺净变化读数（未测得）')
    expect(out).toContain('非 improved 且净增行（复杂度成本提示）: 1')
    expect(out).toContain('只读：机械净变化 + 实测 verdict 并列，不改判定或删除决定')
  })

  it('全部旧记录无净变化读数 ⇒ 明说未测得，不声称没有简化胜利', () => {
    const out = buildRetirementReport({
      lessons: '',
      decisions: [],
      handoffs: [],
      rules: [],
      records: [rec('r1', 'improved')],
    })
    expect(out).toContain('暂无净变化读数')
    expect(out).toContain('不是「没有简化胜利」')
  })
})
