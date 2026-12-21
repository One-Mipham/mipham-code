import { describe, it, expect } from 'vitest'
import {
  assessPrescriptionDelta,
  assessPrescriptiveLoad,
  auditTextPrescription,
  formatPrescriptionDeltaHeuristic,
  renderPrescriptiveLoadReport,
  summarizeTierOutcomes,
} from '../../src/core/crsi-prescription'

describe('auditTextPrescription', () => {
  it('统计字符、指令行、祈使/禁止行（跳过 frontmatter 与代码块）', () => {
    const text = [
      '---',
      'name: demo',
      'must: ignored',
      '---',
      '# Demo',
      '- You must run the test first',
      '- Never skip checks',
      '- Only edit the target file',
      '```',
      '- must inside code fence',
      '```',
      '- 必须验证输出',
      '- 禁止修改无关文件',
    ].join('\n')
    const a = auditTextPrescription(text)
    expect(a.chars).toBe(text.length)
    expect(a.instructionLines).toBe(5)
    expect(a.imperativeLines).toBe(2)
    expect(a.prohibitiveLines).toBe(3)
    expect(a.duplicates).toEqual([])
  })

  it('识别完全重复与近重复指令', () => {
    const text = [
      '- Always read the file before editing it',
      '- always read the file before editing it!',
      '- Always read the source file before editing it',
      '- Run the focused test suite first',
    ].join('\n')
    const a = auditTextPrescription(text)
    expect(a.duplicates).toHaveLength(1)
    expect(a.duplicates[0]!.count).toBe(2)
    expect(a.duplicates[0]!.lineNumbers).toEqual([1, 2])
    expect(a.nearDuplicates.length).toBeGreaterThanOrEqual(1)
    const pair = a.nearDuplicates[0]!
    expect(pair.similarity).toBeGreaterThanOrEqual(0.8)
  })

  it('空文本得到全零读数', () => {
    expect(auditTextPrescription('')).toMatchObject({
      chars: 0,
      approxTokens: 0,
      instructionLines: 0,
      imperativeLines: 0,
      prohibitiveLines: 0,
      duplicates: [],
      nearDuplicates: [],
    })
  })
})

describe('assessPrescriptiveLoad', () => {
  it('分别审计 skill 与教训并给合计', () => {
    const audit = assessPrescriptiveLoad('- must check\n', '- never guess\n')
    expect(audit.skill.imperativeLines).toBe(1)
    expect(audit.lessons.prohibitiveLines).toBe(1)
    expect(audit.combined.instructionLines).toBe(2)
    expect(audit.combined.chars).toBe('- must check\n'.length + 1 + '- never guess\n'.length)
  })
})

describe('summarizeTierOutcomes', () => {
  it('按档位分组；缺席档位归入 unknown，不冒充 standard', () => {
    const got = summarizeTierOutcomes([
      { verdict: 'improved', deltaMean: 40, modelTier: 'small' },
      { verdict: 'regressed', deltaMean: -20, modelTier: 'small' },
      { verdict: 'inconclusive', deltaMean: 5 },
    ])
    expect(got.map((g) => g.tier)).toEqual(['small', 'unknown'])
    expect(got[0]).toMatchObject({ records: 2, improved: 1, regressed: 1, meanDelta: 10 })
    expect(got[1]).toMatchObject({ records: 1, inconclusive: 1, meanDelta: 5 })
  })

  it('无记录 ⇒ 空数组（未测得）', () => {
    expect(summarizeTierOutcomes([])).toEqual([])
  })
})

describe('renderPrescriptiveLoadReport', () => {
  it('渲染只读/未判定声明、表格与档位行', () => {
    const audit = assessPrescriptiveLoad('- must do x\n', '- never do y\n')
    const text = renderPrescriptiveLoadReport(audit, [
      { tier: 'frontier', records: 1, improved: 1, regressed: 0, inconclusive: 0, meanDelta: 30 },
    ])
    expect(text).toContain('只读 · 未判定')
    expect(text).toContain('| 教训 |')
    expect(text).toContain('frontier: 1 条')
    expect(text).toContain('不冒充 standard')
  })

  it('无记录时明说未测得', () => {
    const text = renderPrescriptiveLoadReport(assessPrescriptiveLoad('', ''))
    expect(text).toContain('尚无改进记录（未测得）')
  })

  it('可选常驻教训块单独审计并标注每请求实际注入', () => {
    const audit = assessPrescriptiveLoad('', '', '- must stay\n')
    expect(audit.residentLessons).toMatchObject({
      chars: 12,
      instructionLines: 1,
      imperativeLines: 1,
      prohibitiveLines: 0,
    })
    const text = renderPrescriptiveLoadReport(audit)
    expect(text).toContain('| 常驻教训块（实际注入） | 12 | ≈3 | 1 | 1 | 0 |')
    expect(text).toContain('教训全文含元数据/证据')
  })

  it('未提供常驻块时不出现该行（缺席不是 0）', () => {
    const text = renderPrescriptiveLoadReport(assessPrescriptiveLoad('', ''))
    expect(text).not.toContain('| 常驻教训块（实际注入） |')
  })
})

describe('assessPrescriptionDelta / formatPrescriptionDeltaHeuristic', () => {
  it('新增 blanket 禁止 ⇒ 触发并报条数与样例', () => {
    const d = assessPrescriptionDelta('- 必须验证输出\n', '- 必须验证输出\n- 禁止任何未授权修改\n')
    expect(d.addedProhibitive).toBe(1)
    expect(d.addedBlanketProhibitions).toBe(1)
    expect(d.flagged).toBe(true)
    const line = formatPrescriptionDeltaHeuristic(
      '- 必须验证输出\n',
      '- 必须验证输出\n- 禁止任何未授权修改\n',
    )
    expect(line).toContain('预设负担启发式（只读 · 未判定）')
    expect(line).toContain('新增禁止 1 条（其中 blanket 1 条）')
    expect(line).toContain('只提示、不进闸')
  })

  it('祈使行急增（≥50%）且新增祈使行 ⇒ 触发；温和增长不触发', () => {
    const before = '- must a\n- must b\n'
    const sharp = assessPrescriptionDelta(before, before + '- must c\n')
    expect(sharp.addedImperative).toBe(1)
    expect(sharp.imperativeGrowthPct).toBe(50)
    expect(sharp.flagged).toBe(true)

    const base = '- must a\n- must b\n- must c\n- must d\n'
    const mild = assessPrescriptionDelta(base, base + '- must e\n')
    expect(mild.addedImperative).toBe(1)
    expect(mild.imperativeGrowthPct).toBe(25)
    expect(mild.flagged).toBe(false)
    expect(formatPrescriptionDeltaHeuristic(base, base + '- must e\n')).toBeNull()
  })

  it('基线为 0：不冒充百分比；单条不触发，两条急增触发', () => {
    const one = assessPrescriptionDelta('- run tests\n', '- run tests\n- must check\n')
    expect(one.imperativeGrowthPct).toBeNull()
    expect(one.flagged).toBe(false)
    const two = assessPrescriptionDelta(
      '- run tests\n',
      '- run tests\n- must check\n- always verify\n',
    )
    expect(two.flagged).toBe(true)
    const line = formatPrescriptionDeltaHeuristic(
      '- run tests\n',
      '- run tests\n- must check\n- always verify\n',
    )
    expect(line).toContain('基线 0')
  })

  it('无变化或仅删除旧规则 ⇒ 不触发（回执逐字不变）', () => {
    const text = '- must a\n- never do any x\n'
    expect(assessPrescriptionDelta(text, text).flagged).toBe(false)
    expect(formatPrescriptionDeltaHeuristic(text, '- must a\n')).toBeNull()
  })
})
