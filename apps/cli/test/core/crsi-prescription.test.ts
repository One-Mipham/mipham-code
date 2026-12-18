import { describe, it, expect } from 'vitest'
import {
  assessPrescriptiveLoad,
  auditTextPrescription,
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
})
