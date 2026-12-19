import { describe, it, expect } from 'vitest'
import {
  PRESCRIPTIVE_GROWTH_THRESHOLD_PCT,
  PRESCRIPTION_TIER_ORDER,
  assessPrescriptionDelta,
  assessPrescriptiveLoad,
  auditTextPrescription,
  formatPrescriptionDeltaHeuristic,
  renderPrescriptiveLoadReport,
  summarizeTierOutcomes,
} from '../../src/core/crsi-prescription'

describe('auditTextPrescription —— 行抽取与正则覆盖', () => {
  it('frontmatter 只在首行是 --- 时跳过；未闭合时吃掉全文', () => {
    expect(auditTextPrescription('---\nname: x\n- must keep').chars).toBeGreaterThan(0)
    expect(auditTextPrescription('---\nname: x\n- must keep').instructionLines).toBe(0)
    expect(auditTextPrescription('\n---\n- must keep').instructionLines).toBe(1)
  })

  it('代码围栏必须用同种定界符关闭，~~~ 与 ``` 不互关', () => {
    const text = ['```', '~~~', '- must hidden', '```', '- must visible'].join('\n')
    const a = auditTextPrescription(text)
    expect(a.instructionLines).toBe(1)
    expect(a.imperativeLines).toBe(1)
    const tilde = ['~~~', '```', '- must hidden', '~~~', '- never visible'].join('\n')
    expect(auditTextPrescription(tilde).instructionLines).toBe(1)
  })

  it('缩进围栏行也被识别', () => {
    const text = ['  ```', '  - must hidden', '  ```', '- must visible'].join('\n')
    const a = auditTextPrescription(text)
    expect(a.instructionLines).toBe(1)
  })

  it('列表行支持 - * + 与 1. / 2) 形态；其它前缀不算', () => {
    const text = ['- a', '* b', '+ c', '1. d', '2) e', '-- no', '1: no', 'plain'].join('\n')
    expect(auditTextPrescription(text).instructionLines).toBe(5)
  })

  it('空行与非列表行不影响指令统计，但祈使/禁止行按任意非空行统计', () => {
    const a = auditTextPrescription('\nplain must line\n\n- never list line\n')
    expect(a.instructionLines).toBe(1)
    expect(a.imperativeLines).toBe(1)
    expect(a.prohibitiveLines).toBe(1)
  })

  it('祈使模式逐项命中（含大小写与中文）', () => {
    for (const line of ['must', 'ALWAYS', 'required', '必须', '务必', '始终', '总是', '一定']) {
      expect(auditTextPrescription(line).imperativeLines, line).toBe(1)
    }
  })

  it('禁止模式逐项命中（含大小写与中文）', () => {
    for (const line of [
      'never',
      'DO NOT',
      "don't",
      'avoid',
      'Only',
      '禁止',
      '绝不',
      '严禁',
      '请勿',
      '不要',
      '不可',
      '不得',
      '不能',
      '只能',
      '只用',
      '仅用',
      '仅限',
    ]) {
      expect(auditTextPrescription(line).prohibitiveLines, line).toBe(1)
    }
  })

  it('approxTokens = ceil(chars / 4)', () => {
    expect(auditTextPrescription('abcde').approxTokens).toBe(2)
    expect(auditTextPrescription('abcd').approxTokens).toBe(1)
    expect(auditTextPrescription('').approxTokens).toBe(0)
  })

  it('重复指令按规范化文本分组，并按 count 降序 / 文本升序排序', () => {
    const text = ['- b', '- b', '- a!', '- A', '- C: x', '- c x', '- c x', '- c x'].join('\n')
    const dup = auditTextPrescription(text).duplicates
    expect(dup.map((d) => [d.normalized, d.count])).toEqual([
      ['c x', 4],
      ['a', 2],
      ['b', 2],
    ])
    expect(dup.find((d) => d.normalized === 'a')!.lineNumbers).toEqual([3, 4])
  })

  it('近重复：只比较长度 ≥12 的不同指令，长度差 >50% 剪枝，按相似度降序', () => {
    const base = 'always read the file before editing it'
    const close = 'always read the source file before editing it'
    const short1 = '- must run tests'
    const short2 = '- must run test'
    const far = 'totally unrelated longer instruction line here'
    const text = ['- ' + base, '- ' + close, short1, short2, '- ' + far].join('\n')
    const near = auditTextPrescription(text).nearDuplicates
    expect(near.length).toBeGreaterThanOrEqual(1)
    expect(near.some((p) => p.a === base && p.b === close)).toBe(true)
    const pair = near.find((p) => p.a === base && p.b === close)!
    expect(pair.similarity).toBeGreaterThanOrEqual(0.8)
    expect(near.every((p) => p.a.length >= 12 && p.b.length >= 12)).toBe(true)
    for (let i = 1; i < near.length; i++) {
      expect(near[i - 1]!.similarity).toBeGreaterThanOrEqual(near[i]!.similarity)
    }
  })
})

describe('assessPrescriptiveLoad 与 summarizeTierOutcomes', () => {
  it('combined 文本是 skill + 换行 + lessons 的一次整体审计', () => {
    const skill = '- must shared line'
    const lessons = '- shared line\n- shared line'
    // 注意 skill 的 '- must shared line' 与 lessons 的 '- shared line' 规范化后不同
    const audit = assessPrescriptiveLoad(skill, lessons)
    expect(audit.combined.chars).toBe(skill.length + 1 + lessons.length)
    expect(audit.combined.instructionLines).toBe(3)
    const dup = audit.combined.duplicates
    expect(dup).toHaveLength(1)
    expect(dup[0]!.lineNumbers).toEqual([2, 3])
  })

  it('跨 skill / lessons 的同文指令在 combined 里合并为重复组', () => {
    const a = assessPrescriptiveLoad('- always verify output', '- always verify output')
    expect(a.skill.duplicates).toHaveLength(0)
    expect(a.lessons.duplicates).toHaveLength(0)
    expect(a.combined.duplicates).toHaveLength(1)
    expect(a.combined.duplicates[0]!.count).toBe(2)
    expect(a.combined.duplicates[0]!.lineNumbers).toEqual([1, 2])
  })

  it('summarizeTierOutcomes 按固定档位顺序输出并按记录数求均值', () => {
    const got = summarizeTierOutcomes([
      { verdict: 'inconclusive', deltaMean: 99 },
      { verdict: 'improved', deltaMean: 30, modelTier: 'frontier' },
      { verdict: 'improved', deltaMean: 10, modelTier: 'frontier' },
      { verdict: 'regressed', deltaMean: -5, modelTier: 'standard' },
      { verdict: 'inconclusive', deltaMean: 1, modelTier: 'small' },
    ])
    expect(got.map((g) => g.tier)).toEqual(['frontier', 'standard', 'small', 'unknown'])
    expect(got).toEqual([
      { tier: 'frontier', records: 2, improved: 2, regressed: 0, inconclusive: 0, meanDelta: 20 },
      { tier: 'standard', records: 1, improved: 0, regressed: 1, inconclusive: 0, meanDelta: -5 },
      { tier: 'small', records: 1, improved: 0, regressed: 0, inconclusive: 1, meanDelta: 1 },
      { tier: 'unknown', records: 1, improved: 0, regressed: 0, inconclusive: 1, meanDelta: 99 },
    ])
    expect(PRESCRIPTION_TIER_ORDER).toEqual(['frontier', 'standard', 'small', 'unknown'])
  })

  it('未知 verdict 归入 inconclusive；所有档位缺席时不生成行', () => {
    const got = summarizeTierOutcomes([
      { verdict: 'weird' as never, deltaMean: 7, modelTier: 'small' },
    ])
    expect(got).toEqual([
      { tier: 'small', records: 1, improved: 0, regressed: 0, inconclusive: 1, meanDelta: 7 },
    ])
  })
})

describe('assessPrescriptionDelta 细节', () => {
  it('只统计新增（规范化后不在旧文本里的）行；前后同义改写不算新增', () => {
    const before = '- MUST verify!\n'
    const after = '- must verify\n- must verify again\n'
    const d = assessPrescriptionDelta(before, after)
    expect(d.addedImperative).toBe(1)
    expect(d.imperativeDelta).toBe(1)
    expect(d.imperativeGrowthPct).toBe(100)
  })

  it('围栏与 frontmatter 里的新增行不计入', () => {
    const before = ''
    const after = ['---', 'must: x', '---', '```', '- must hidden', '```'].join('\n')
    const d = assessPrescriptionDelta(before, after)
    expect(d.addedImperative).toBe(0)
    expect(d.flagged).toBe(false)
  })

  it('非列表的普通行也计入新增祈使/禁止', () => {
    const d = assessPrescriptionDelta('', 'must do it\navoid that')
    expect(d.addedImperative).toBe(1)
    expect(d.addedProhibitive).toBe(1)
    expect(d.addedBlanketProhibitions).toBe(0)
  })

  it('blanket 禁止样例最多 3 条，保留 trim 后原文', () => {
    const lines = [
      '  - never do one  ',
      '- avoid all two',
      '- only any three',
      '- do not every four',
    ]
    const d = assessPrescriptionDelta('', lines.join('\n'))
    expect(d.addedBlanketProhibitions).toBe(4)
    expect(d.blanketSamples).toHaveLength(3)
    expect(d.blanketSamples).toEqual(['- never do one', '- avoid all two', '- only any three'])
  })

  it('祈使 blanket 行不计入 addedBlanketProhibitions（只在禁止分支内数）', () => {
    const d = assessPrescriptionDelta('', '- always must verify')
    expect(d.addedImperative).toBe(1)
    expect(d.addedProhibitive).toBe(0)
    expect(d.addedBlanketProhibitions).toBe(0)
    expect(d.flagged).toBe(false)
  })

  it('blanket 模式逐项识别', () => {
    for (const word of [
      'never',
      'always',
      'all',
      'any',
      'every',
      'everything',
      'nothing',
      '任何',
      '所有',
      '一律',
      '永远',
      '全部',
      '总是',
      '绝不',
      '严禁',
    ]) {
      const d = assessPrescriptionDelta('', `- never ${word}`)
      expect(d.addedBlanketProhibitions, word).toBe(1)
    }
  })

  it('增长率为负或零时计算正确且不因增长触发', () => {
    const before = '- must a\n- must b\n- must c\n'
    const after = '- must a\n'
    const d = assessPrescriptionDelta(before, after)
    expect(d.imperativeDelta).toBe(-2)
    expect(d.imperativeGrowthPct).toBeCloseTo(-66.666, 2)
    expect(d.addedImperative).toBe(0)
    expect(d.flagged).toBe(false)
  })

  it('禁止侧基线为 0 时新增 2 行触发，1 行不触发', () => {
    expect(assessPrescriptionDelta('', '- avoid a').flagged).toBe(false)
    expect(assessPrescriptionDelta('', '- avoid a\n- avoid b').flagged).toBe(true)
  })

  it('阈值常量是 50 且恰好 50% 触发', () => {
    expect(PRESCRIPTIVE_GROWTH_THRESHOLD_PCT).toBe(50)
    const before = '- must a\n- must b\n'
    const exact = assessPrescriptionDelta(before, before + '- must c\n')
    expect(exact.imperativeGrowthPct).toBe(50)
    expect(exact.flagged).toBe(true)
    const deltaBefore = '- must a\n- must b\n- must c\n- must d\n'
    const mild = assessPrescriptionDelta(deltaBefore, deltaBefore + '- must e\n- must f\n')
    expect(mild.imperativeGrowthPct).toBe(50)
    expect(mild.flagged).toBe(true)
  })

  it('新增行同时是祈使与禁止时两边都计', () => {
    const d = assessPrescriptionDelta('', '- must never do x\n')
    expect(d.addedImperative).toBe(1)
    expect(d.addedProhibitive).toBe(1)
  })

  it('无变化时 growthPct 依基线是否为 0 返回 null / 0', () => {
    const d = assessPrescriptionDelta('- must a\n- must b\n', '- must a\n- must b\n')
    expect(d.imperativeGrowthPct).toBe(0)
    expect(d.prohibitiveGrowthPct).toBeNull()
  })
})

describe('formatPrescriptionDeltaHeuristic 格式细节', () => {
  it('仅 new blanket 触发时只报禁止与 blanket 条数和第一个样例', () => {
    const line = formatPrescriptionDeltaHeuristic(
      '- plain\n',
      '- plain\n- never touch any file\n- never touch all files\n',
    )!
    expect(line).toContain('新增禁止 2 条（其中 blanket 2 条）')
    expect(line).not.toContain('新增祈使')
    expect(line).toContain('祈使行 0→0（基线 0）')
    expect(line).toContain('禁止行 0→2（基线 0）')
    expect(line).toContain('例:「- never touch any file」')
  })

  it('仅祈使增长触发时报新增祈使、无 blanket 括注与样例', () => {
    const line = formatPrescriptionDeltaHeuristic(
      '- must a\n- must b\n',
      '- must a\n- must b\n- must c\n',
    )!
    expect(line).toContain('新增祈使 1 条')
    expect(line).not.toContain('新增禁止')
    expect(line).not.toContain('blanket')
    expect(line).not.toContain('例:')
    expect(line).toContain('（+50%）')
  })

  it('禁止增长但非 blanket 触发时没有 blanket 括注', () => {
    const before = '- avoid a\n- avoid b\n'
    const after = before + '- avoid c\n'
    const line = formatPrescriptionDeltaHeuristic(before, after)!
    expect(line).toContain('新增禁止 1 条')
    expect(line).not.toContain('blanket')
  })

  it('四舍五入百分比，负增长显示负号', () => {
    const line = formatPrescriptionDeltaHeuristic(
      '- must a\n- must b\n- must c\n',
      '- must a\n- never any x\n',
    )!
    // 祈使 3 → 1：-66.666... → -67%；禁止基线 0 → 基线 0
    expect(line).toContain('祈使行 3→1（-67%）')
    expect(line).toContain('禁止行 0→1（基线 0）')
  })

  it('样例超过 40 字符时截断并加省略号', () => {
    const long = '- never ' + 'x'.repeat(60)
    const line = formatPrescriptionDeltaHeuristic('- plain\n', `- plain\n${long}\n`)!
    expect(line).toContain(`例:「${long.slice(0, 40)}…」`)
    expect(line).not.toContain('x'.repeat(60))
  })

  it('未触发返回 null，触发时恒定带只读/不进闸字样', () => {
    expect(formatPrescriptionDeltaHeuristic('- a\n', '- a\n')).toBeNull()
    const line = formatPrescriptionDeltaHeuristic('', '- never any x')!
    expect(line.startsWith('⚠️ 预设负担启发式（只读 · 未判定）: ')).toBe(true)
    expect(line.endsWith('只提示、不进闸')).toBe(true)
  })
})

describe('renderPrescriptiveLoadReport 细节', () => {
  it('表格逐行渲染三份文本的算术读数', () => {
    const audit = assessPrescriptiveLoad('- must ok\n', '- never bad\n')
    const out = renderPrescriptiveLoadReport(audit)
    expect(out).toContain(
      `| skill | ${audit.skill.chars} | ≈${audit.skill.approxTokens} | 1 | 1 | 0 |`,
    )
    expect(out).toContain(
      `| 教训 | ${audit.lessons.chars} | ≈${audit.lessons.approxTokens} | 1 | 0 | 1 |`,
    )
    expect(out).toContain('重复指令: 无')
    expect(out).toContain('近重复指令: 无')
    expect(out).toContain('尚无改进记录（未测得）')
  })

  it('重复组超过 3 组时显示前 3 组与剩余数', () => {
    const text = ['alpha', 'bravo', 'charlie', 'delta', 'echo']
      .map((w) => `- dup ${w}\n- dup ${w}`)
      .join('\n')
    const out = renderPrescriptiveLoadReport(assessPrescriptiveLoad(text, ''))
    expect(out).toContain('重复指令: 5 组 — ')
    expect(out).toContain('… 另 2 组')
    expect(out).toContain('dup alpha」')
    expect(out).not.toContain('dup delta」')
    expect(out).not.toContain('dup echo」')
  })

  it('重复组文本超过 48 字符时截断', () => {
    const long = 'a'.repeat(60)
    const out = renderPrescriptiveLoadReport(assessPrescriptiveLoad(`- ${long}\n- ${long}`, ''))
    expect(out).toContain(`「${'a'.repeat(48)}…」×2`)
  })

  it('近重复对超过 2 对时显示前 2 对与剩余数，名称截断到 24', () => {
    const base = 'always read the file before editing it now'
    const variants = [
      base,
      'always read the source file before editing it now',
      'always read the files before editing it now please',
      'always read that file before editing it now then',
    ]
    const text = variants.map((v) => '- ' + v).join('\n')
    const out = renderPrescriptiveLoadReport(assessPrescriptiveLoad(text, ''))
    expect(out).toMatch(/近重复指令: \d+ 对 — /)
    expect(out).toContain('… 另 ')
    expect(out).toContain('(0.')
  })

  it('档位行格式化：null 均值显示未测得，正负均值带符号一位小数', () => {
    const out = renderPrescriptiveLoadReport(assessPrescriptiveLoad('', ''), [
      {
        tier: 'frontier',
        records: 2,
        improved: 1,
        regressed: 1,
        inconclusive: 0,
        meanDelta: 12.34,
      },
      {
        tier: 'standard',
        records: 1,
        improved: 0,
        regressed: 1,
        inconclusive: 0,
        meanDelta: -5.67,
      },
      { tier: 'small', records: 1, improved: 0, regressed: 0, inconclusive: 1, meanDelta: 0 },
      { tier: 'unknown', records: 1, improved: 0, regressed: 0, inconclusive: 1, meanDelta: null },
    ])
    expect(out).toContain(
      '  - frontier: 2 条 · improved 1 / regressed 1 / inconclusive 0 · 均值 Δ +12.3',
    )
    expect(out).toContain(
      '  - standard: 1 条 · improved 0 / regressed 1 / inconclusive 0 · 均值 Δ -5.7',
    )
    expect(out).toContain(
      '  - small: 1 条 · improved 0 / regressed 0 / inconclusive 1 · 均值 Δ +0.0',
    )
    expect(out).toContain(
      '  - unknown: 1 条 · improved 0 / regressed 0 / inconclusive 1 · 均值 Δ 未测得',
    )
  })
})
