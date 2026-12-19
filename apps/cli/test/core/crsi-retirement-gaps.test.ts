import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PRUNE_MIN_ATTEMPTS,
  PRUNE_WINDOW,
  buildRetirementReport,
  readRetirementEvidence,
  recentEditsWithoutGain,
  type RetirementRule,
} from '../../src/core/crsi-retirement'
import { LESSONS_FILE } from '../../src/core/crsi-producer'
import { MANAGED_RULES } from '../../src/core/crsi-managed-rules'
import { normalizeProblemKey } from '../../src/core/improvement-track'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

const rec = (over: Partial<ImprovementRecord> = {}): ImprovementRecord => ({
  id: 'r1',
  timestamp: '2026-12-01T00:00:00Z',
  skillName: 's',
  changeSet: ['a.ts'],
  causal: true,
  baselineScores: [0],
  postScores: [0],
  deltaMean: 0,
  noise: 0,
  minEffect: 20,
  verdict: 'inconclusive',
  ...over,
})

const decision = (over: Partial<CrsiDecision> = {}): CrsiDecision => ({
  id: 'd1',
  source: 'human',
  decision: 'approved',
  outcome: 'merged',
  filePath: LESSONS_FILE,
  timestamp: '2026-12-01T00:00:00Z',
  ...over,
})

describe('recentEditsWithoutGain 细项', () => {
  it('窗口按时间升序取最后 window 条；窗口外的旧失败不计；窗口内旧 improved 也阻止候选', () => {
    const recs = [
      rec({ id: 'old-bad', timestamp: '2026-01-01T00:00:00Z', verdict: 'regressed' }),
      rec({ id: 'old-good', timestamp: '2026-01-02T00:00:00Z', verdict: 'improved' }),
      rec({ id: 'new1', timestamp: '2026-02-01T00:00:00Z', verdict: 'inconclusive' }),
      rec({ id: 'new2', timestamp: '2026-02-02T00:00:00Z', verdict: 'regressed' }),
    ]
    // window=3 ⇒ 跳过 old-bad，包含 old-good ⇒ 有 improved，不列
    expect(recentEditsWithoutGain(recs, { window: 3 })).toEqual([])
    // window=2 ⇒ 只剩 new1/new2，无 improved ⇒ 候选
    const out = recentEditsWithoutGain(recs, { window: 2 })
    expect(out.map((s) => s.filePath)).toEqual(['a.ts'])
    expect(out[0]!.attempts).toBe(2)
    expect(out[0]!.lastVerdict).toBe('regressed')
    expect(out[0]!.lastTimestamp).toBe('2026-02-02T00:00:00Z')
  })

  it('同一记录 changeSet 重复路径只计一次；多文件记录的每个文件各计一次', () => {
    const recs = [
      rec({ id: 'r1', changeSet: ['a.ts', 'a.ts'], timestamp: '2026-01-01T00:00:00Z' }),
      rec({ id: 'r2', changeSet: ['a.ts', 'b.ts'], timestamp: '2026-01-02T00:00:00Z' }),
    ]
    const out = recentEditsWithoutGain(recs, { minAttempts: 2 })
    expect(out.map((s) => s.filePath)).toEqual(['a.ts'])
    expect(out[0]!.attempts).toBe(2)
    expect(recentEditsWithoutGain(recs, { minAttempts: 1 }).map((s) => s.filePath)).toEqual([
      'a.ts',
      'b.ts',
    ])
  })

  it('minAttempts=1 可用；lastVerdict/lastTimestamp 取该文件最近一条（按时间而非输入顺序）', () => {
    const recs = [
      rec({
        id: 'later',
        timestamp: '2026-03-01T00:00:00Z',
        verdict: 'regressed',
        changeSet: ['x.ts'],
      }),
      rec({
        id: 'earlier',
        timestamp: '2026-01-01T00:00:00Z',
        verdict: 'inconclusive',
        changeSet: ['x.ts'],
      }),
    ]
    const out = recentEditsWithoutGain(recs, { minAttempts: 1 })
    expect(out[0]).toMatchObject({
      filePath: 'x.ts',
      attempts: 2,
      lastVerdict: 'regressed',
      lastTimestamp: '2026-03-01T00:00:00Z',
    })
  })

  it('排序：attempts 降序 → filePath 升序', () => {
    const recs = [
      rec({ id: '1', changeSet: ['b.ts'], timestamp: '2026-01-01T00:00:00Z' }),
      rec({ id: '2', changeSet: ['b.ts'], timestamp: '2026-01-02T00:00:00Z' }),
      rec({ id: '3', changeSet: ['c.ts'], timestamp: '2026-01-03T00:00:00Z' }),
      rec({ id: '4', changeSet: ['c.ts'], timestamp: '2026-01-04T00:00:00Z' }),
      rec({ id: '5', changeSet: ['a.ts'], timestamp: '2026-01-05T00:00:00Z' }),
      rec({ id: '6', changeSet: ['a.ts'], timestamp: '2026-01-06T00:00:00Z' }),
    ]
    expect(recentEditsWithoutGain(recs).map((s) => s.filePath)).toEqual(['a.ts', 'b.ts', 'c.ts'])
  })

  it('踏脚石：多个后续 improved id 去重排序；lineage 与 problemKey 并存时记 lineage', () => {
    const recs = [
      rec({ id: 's1', timestamp: '2026-01-01T00:00:00Z', verdict: 'regressed', problemKey: 'pk' }),
      rec({ id: 's2', timestamp: '2026-01-02T00:00:00Z', verdict: 'regressed', parentId: 's1' }),
      rec({
        id: 's3',
        timestamp: '2026-01-02T12:00:00Z',
        verdict: 'inconclusive',
        problemKey: 'pk2',
      }),
      rec({
        id: 'z-imp',
        timestamp: '2026-01-03T00:00:00Z',
        verdict: 'improved',
        parentId: 's1',
        changeSet: ['z.ts'],
      }),
      rec({
        id: 'a-imp',
        timestamp: '2026-01-04T00:00:00Z',
        verdict: 'improved',
        parentId: 's2',
        changeSet: ['z.ts'],
      }),
      rec({
        id: 'pk-imp',
        timestamp: '2026-01-05T00:00:00Z',
        verdict: 'improved',
        problemKey: 'pk2',
        changeSet: ['z.ts'],
      }),
    ]
    const out = recentEditsWithoutGain(recs)
    expect(out).toHaveLength(1)
    expect(out[0]!.steppingStone).toBe('lineage')
    expect(out[0]!.laterImprovedIds).toEqual(['a-imp', 'pk-imp', 'z-imp'])
  })
})

describe('readRetirementEvidence 细项', () => {
  it('lessons 文件为空 ⇒ 空串；从深层子目录向上找到文件', () => {
    const root = mkdtempSync(join(tmpdir(), 'crsi-retirement-gaps-'))
    try {
      mkdirSync(join(root, 'apps', 'cli', 'deep'), { recursive: true })
      writeFileSync(join(root, 'apps', 'cli', 'crsi-lessons.md'), '')
      const ev = readRetirementEvidence(join(root, 'apps', 'cli', 'deep'), {
        readDecisions: () => [],
        readHandoffs: () => [],
      })
      expect(ev).toEqual({ lessons: '', decisions: [], handoffs: [] })

      writeFileSync(join(root, 'apps', 'cli', 'crsi-lessons.md'), '## a: b\n- 建议: x\n')
      const ev2 = readRetirementEvidence(join(root, 'apps', 'cli', 'deep'), {
        readDecisions: () => [decision()],
        readHandoffs: () => [{ timestamp: 't', skillName: 's', verdict: 'better' }],
      })
      expect(ev2.lessons).toBe('## a: b\n- 建议: x\n')
      expect(ev2.decisions).toHaveLength(1)
      expect(ev2.handoffs).toHaveLength(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('buildRetirementReport 细项', () => {
  const base = {
    lessons: '## cat: title\n- 建议: fix\n',
    decisions: [] as CrsiDecision[],
    handoffs: [] as { timestamp: string; skillName: string; verdict: string }[],
    rules: [] as RetirementRule[],
    records: [] as ImprovementRecord[],
  }

  it('块级 handoff / 文件级决定取最新；同时间戳保留先出现者；description 缺省无描述', () => {
    const out = buildRetirementReport({
      ...base,
      decisions: [
        decision({
          id: 'd1',
          timestamp: '2026-01-01T00:00:00Z',
          description: 'first',
          decision: 'approved',
        }),
        decision({
          id: 'd2',
          timestamp: '2026-01-01T00:00:00Z',
          description: 'second',
          decision: 'rejected',
        }),
        decision({
          id: 'd3',
          timestamp: '2025-01-01T00:00:00Z',
          filePath: 'other.md',
          decision: 'approved',
        }),
      ],
      handoffs: [
        { timestamp: '2026-02-02T00:00:00Z', skillName: 's1', verdict: 'better' },
        { timestamp: '2026-02-01T00:00:00Z', skillName: 's2', verdict: 'not-better' },
      ],
    })
    expect(out).toContain('块级 handoff: better @ 2026-02-02（skill s1；整块读数，不指向单条教训）')
    expect(out).toContain('最近 lessons 文件决定: approved @ 2026-01-01（first）')

    const noDesc = buildRetirementReport({
      ...base,
      decisions: [decision({ description: undefined })],
    })
    expect(noDesc).toContain('最近 lessons 文件决定: approved @ 2026-12-01（无描述）')
  })

  it('无 handoff 与无 lessons 文件决定时给出「不等于无效果 / 可能从未合并」', () => {
    const out = buildRetirementReport(base)
    expect(out).toContain('块级 handoff: 无记录（整块效果未测过 —— 不等于无效果）')
    expect(out).toContain('最近 lessons 文件决定: 无记录（可能从未经闸门合并）')
  })

  it('教训逐条证据：标题无 ": " 无证据；多冒号取首个；gate 来源标注（闸门）；取最新匹配决定', () => {
    const lessons = [
      '## nocolon',
      '- 建议: x',
      '## a: b: c',
      '- 建议: y',
      '## gate: one',
      '- 建议: z',
      '- 严重度: warning',
      '',
      '## gate: two',
      '- 建议: w',
      '- 严重度: bogus',
    ].join('\n')
    const keyA = normalizeProblemKey('CRSI lesson: a — b: c')
    const keyGate = normalizeProblemKey('CRSI lesson: gate — one')
    const out = buildRetirementReport({
      ...base,
      lessons,
      decisions: [
        decision({
          id: 'd-old',
          problemKey: keyGate,
          timestamp: '2026-01-01T00:00:00Z',
          decision: 'rejected',
        }),
        decision({
          id: 'd-new',
          problemKey: keyGate,
          timestamp: '2026-02-02T00:00:00Z',
          decision: 'approved',
          source: 'gate',
        }),
        decision({
          id: 'd-a',
          problemKey: keyA,
          timestamp: '2026-03-03T00:00:00Z',
          decision: 'approved',
        }),
      ],
    })
    expect(out).toContain(
      '- nocolon — critical（默认落档）· 合并证据: 无逐条合并证据（可能经 inbox 批次或手工并入）',
    )
    expect(out).toContain('- a: b: c — critical（默认落档）· 合并证据: approved @ 2026-03-03')
    expect(out).toContain(
      '- gate: one — warning（显式判定）· 合并证据: approved @ 2026-02-02（闸门）',
    )
    // bogus 严重度落 critical 且来历 defaulted
    expect(out).toContain('- gate: two — critical（默认落档）')
  })

  it('教训排序：defaulted+critical < defaulted+warning < declared+critical < declared+warning，同档按标题', () => {
    const lessons = [
      '## z: declared-warning',
      '- 建议: a',
      '- 严重度: warning',
      '## b: declared-critical',
      '- 建议: a',
      '- 严重度: critical',
      '## c: defaulted-bogus',
      '- 建议: a',
      '- 严重度: bogus',
      '## y: defaulted-critical',
      '- 建议: a',
      '## a: defaulted-critical-2',
      '- 建议: a',
    ].join('\n')
    const out = buildRetirementReport({ ...base, lessons })
    const order = out
      .split('\n')
      .filter((l) => l.startsWith('- ') && l.includes('合并证据'))
      .map((l) => l.slice(2).split(' — ')[0])
    // bogus 严重度归一为 critical 且来历 defaulted ⇒ 与两条 defaulted critical 同档，按标题排
    expect(order).toEqual([
      'a: defaulted-critical-2',
      'c: defaulted-bogus',
      'y: defaulted-critical',
      'b: declared-critical',
      'z: declared-warning',
    ])
  })

  it('受管理规则逐条渲染：无记录、0 次应用显示 —、百分比取整、未评估、非 active 标注', () => {
    const rule = MANAGED_RULES[0]!
    const out = buildRetirementReport({
      ...base,
      rules: [
        {
          ruleId: rule.id,
          appliedCount: 3,
          successAfterCount: 1,
          status: 'active',
          lastEvaluatedAt: '2026-12-01T00:00:00Z',
        },
      ],
    })
    expect(out).toContain(
      `- ${rule.id} — 应用 3 次 · 成功 1 次（33%） · 状态 active · 最近评估 2026-12-01T00:00:00Z`,
    )
    const out2 = buildRetirementReport({
      ...base,
      rules: [
        {
          ruleId: rule.id,
          appliedCount: 0,
          successAfterCount: 2,
          status: 'degrading',
          lastEvaluatedAt: '',
        },
      ],
    })
    expect(out2).toContain(
      `- ${rule.id} — 应用 0 次 · 成功 2 次（—） · 状态 degrading · 最近评估 未评估（状态非 active）`,
    )
    const out3 = buildRetirementReport({
      ...base,
      rules: [
        {
          ruleId: 'unknown-rule',
          appliedCount: 0,
          successAfterCount: 0,
          status: 'active',
          lastEvaluatedAt: '',
        },
      ],
    })
    expect(out3).toContain(`- ${rule.id} — 无有效性记录（未触发过 ≠ 无用）`)
  })

  it('简化读数：缺读数时明说；混合时只计 improved 且净删行 / 非 improved 且净增行', () => {
    const none = buildRetirementReport({ ...base, records: [rec({ id: 'old' })] })
    expect(none).toContain('暂无净变化读数 —— 不是「没有简化胜利」（旧记录未记净变化，未测得）。')

    const out = buildRetirementReport({
      ...base,
      records: [
        rec({ id: 'win', verdict: 'improved', netLines: -5 }),
        rec({ id: 'flat', verdict: 'improved', netLines: 0 }),
        rec({ id: 'grew', verdict: 'improved', netLines: 3 }),
        rec({ id: 'cost', verdict: 'regressed', netLines: 2 }),
        rec({ id: 'cost2', verdict: 'inconclusive', netLines: 1 }),
        rec({ id: 'shrank-bad', verdict: 'regressed', netLines: -2 }),
        rec({ id: 'zero-bad', verdict: 'regressed', netLines: 0 }),
        rec({ id: 'legacy' }),
      ],
    })
    expect(out).toContain(
      'improved 且净删行: 1（有净变化读数的 improved 3 条；共 7/8 条有读数，1 条旧记录缺净变化读数（未测得））',
    )
    expect(out).toContain('非 improved 且净增行（复杂度成本提示）: 2')
    expect(out).toContain('只读：机械净变化 + 实测 verdict 并列')

    const complete = buildRetirementReport({
      ...base,
      records: [rec({ id: 'ok', verdict: 'improved', netLines: 1 })],
    })
    expect(complete).not.toContain('旧记录缺净变化读数')
    expect(complete).toContain('共 1/1 条有读数）')
    expect(complete).toContain('improved 且净删行: 0')
  })

  it('pruner 段：无记录明说；无候选带默认窗口与最小次数；候选带日期与 verdict；保留常量默认值', () => {
    expect(PRUNE_WINDOW).toBe(10)
    expect(PRUNE_MIN_ATTEMPTS).toBe(2)
    expect(buildRetirementReport(base)).toContain('暂无测量记录 —— 不是「没有无收益编辑」。')
    const one = buildRetirementReport({
      ...base,
      records: [rec({ id: 'only', timestamp: '2026-12-05T00:00:00Z', verdict: 'regressed' })],
    })
    expect(one).toContain('最近 10 次测量里没有「≥2 次测量且 0 improved」的文件。')
    const stale = buildRetirementReport({
      ...base,
      records: [
        rec({ id: 'r1', timestamp: '2026-12-01T00:00:00Z', verdict: 'inconclusive' }),
        rec({ id: 'r2', timestamp: '2026-12-05T00:00:00Z', verdict: 'regressed' }),
      ],
    })
    expect(stale).toContain('- a.ts — 2 次测量，0 improved（最近 regressed @ 2026-12-05）\n')
    expect(stale).toContain('未测量 ≠ 无用；这里只把候选摆出来，删除仍由人决定。')
  })

  it('无候选教训时仍输出规则/简化/pruner 三段；标题与顺序稳定', () => {
    const out = buildRetirementReport({ ...base, lessons: '' })
    expect(out.split('\n')[0]).toBe('### 退休候选（只列不删）')
    expect(out).toContain('没有可列候选：教训文件为空或未找到。')
    expect(out).toContain('受管理规则（只列不删）：')
    expect(out.indexOf('### 简化读数（只读 · 未判定）')).toBeGreaterThan(
      out.indexOf('受管理规则（只列不删）：'),
    )
    expect(out.indexOf('### 近期编辑无正收益（只列不删）')).toBeGreaterThan(
      out.indexOf('### 简化读数（只读 · 未判定）'),
    )
  })
})
