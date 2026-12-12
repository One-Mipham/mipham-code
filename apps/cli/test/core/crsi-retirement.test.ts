import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildRetirementReport, readRetirementEvidence } from '../../src/core/crsi-retirement'
import { normalizeProblemKey } from '../../src/core/improvement-track'
import type { CrsiDecision } from '../../src/core/improvement-track'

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
    const out = buildRetirementReport({ lessons: LESSONS, decisions: [], handoffs: [], rules: [] })
    expect(out).toContain('无有效性记录（未触发过 ≠ 无用）')
    expect(out).toContain('块级 handoff: 无记录（整块效果未测过 —— 不等于无效果）')
    expect(out).toContain('最近 lessons 文件决定: 无记录')
  })

  it('教训文件为空 ⇒ 没有可列候选，规则表仍出', () => {
    const out = buildRetirementReport({ lessons: '', decisions: [], handoffs: [], rules: [] })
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
