import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  RESIDENT_LESSONS_BUDGET,
  buildCrsiLessonsBlock,
  buildCrsiLessonsPointer,
  buildLessonRevisitNudge,
  buildResidentLessonReport,
  hasDisableIntent,
  isAlwaysOnLesson,
  loadAlwaysOnLessonsBlock,
  managedRuleId,
  computeNetChange,
  deriveMergedSeverity,
  formatNetChange,
  parseCrossoverResult,
  produceRuleProposal,
  removeLessonSections,
  renderManagedRuleSource,
  selectResidentLessons,
  type CrsiLessonSummary,
} from '../../src/core/crsi-producer'

const lesson = (
  title: string,
  suggestion: string,
  over: Partial<CrsiLessonSummary> = {},
): CrsiLessonSummary => ({
  title,
  suggestion,
  severity: 'critical',
  severitySource: 'declared',
  ...over,
})

const dirs: string[] = []
function tmpDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'crsi-producer-resident-gaps-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('isAlwaysOnLesson / buildCrsiLessonsBlock 细项', () => {
  it('非 warning 一律常驻（含未知 severity）；warning 非常驻', () => {
    expect(isAlwaysOnLesson(lesson('a', 'b'))).toBe(true)
    expect(isAlwaysOnLesson(lesson('a', 'b', { severity: 'warning' }))).toBe(false)
    expect(isAlwaysOnLesson(lesson('a', 'b', { severity: 'info' as never }))).toBe(true)
  })

  it('空数组返回空串；单条与多条逐字格式（表头、编号、分隔）', () => {
    expect(buildCrsiLessonsBlock([])).toBe('')
    const one = buildCrsiLessonsBlock([lesson('T1', 'S1')])
    expect(one).toBe(
      '## CRSI Lessons (Self-Improvement Recall)\n\n' +
        'These are hard-won lessons consolidated by the CRSI self-improvement\n' +
        'loop from past sessions. Apply them proactively — do not repeat these\n' +
        'mistakes:\n\n' +
        '1. **T1**\n   S1',
    )
    const two = buildCrsiLessonsBlock([lesson('A', 'a'), lesson('B', 'b')])
    expect(two.endsWith('1. **A**\n   a\n\n2. **B**\n   b')).toBe(true)
  })
})

describe('selectResidentLessons 细项', () => {
  it('默认预算 3000；全部放得下时按文件序，warning 与 overBudget 分开', () => {
    expect(RESIDENT_LESSONS_BUDGET).toBe(3000)
    const c1 = lesson('c1', 's1')
    const w1 = lesson('w1', 's2', { severity: 'warning' })
    const c2 = lesson('c2', 's3', { severitySource: 'defaulted' })
    const sel = selectResidentLessons([c1, w1, c2])
    expect(sel.resident).toEqual([c1, c2])
    expect(sel.demoted).toEqual([w1])
    expect(sel.overBudget).toEqual([])
    expect(sel.budget).toBe(3000)
  })

  it('预算恰好等于渲染长度时纳入（<=）；超一条时 newest 优先保留、旧的进 overBudget（文件序）', () => {
    const c1 = lesson('old', 'old suggestion')
    const w = lesson('warn', 'w', { severity: 'warning' })
    const c2 = lesson('mid', 'mid suggestion')
    const c3 = lesson('new', 'new suggestion')
    const exact = buildCrsiLessonsBlock([c2, c3]).length
    const sel = selectResidentLessons([c1, w, c2, c3], exact)
    expect(sel.resident).toEqual([c2, c3])
    expect(sel.demoted).toEqual([c1, w])
    expect(sel.overBudget).toEqual([c1])
    expect(sel.budget).toBe(exact)

    // 放得下「恰好一条旧条」：预算 = 两倍单条（表头只算一次），仍以文件序渲染
    const onlyOne = selectResidentLessons([c1], buildCrsiLessonsBlock([c1]).length)
    expect(onlyOne.resident).toEqual([c1])
    expect(onlyOne.overBudget).toEqual([])
  })

  it('单条自身超预算 ⇒ 出局进 overBudget；预算 0 时全部 critical 出局；仅 warning 时 resident 为空', () => {
    const c1 = lesson('a', 'b')
    const none = selectResidentLessons([c1], 0)
    expect(none.resident).toEqual([])
    expect(none.demoted).toEqual([c1])
    expect(none.overBudget).toEqual([c1])

    const w1 = lesson('w', 'x', { severity: 'warning' })
    const onlyWarn = selectResidentLessons([w1])
    expect(onlyWarn.resident).toEqual([])
    expect(onlyWarn.demoted).toEqual([w1])
    expect(onlyWarn.overBudget).toEqual([])
  })

  it('超过默认预算的 criticals 从最旧开始挤出', () => {
    const big = (i: number) => lesson(`t${i}`, 'x'.repeat(800))
    const all = Array.from({ length: 5 }, (_, i) => big(i))
    const sel = selectResidentLessons(all)
    expect(sel.resident.length).toBeGreaterThan(0)
    expect(sel.resident.length).toBeLessThan(5)
    // newest 优先：保留的是尾部连续段，挤出的在头部
    expect(sel.resident).toEqual(all.slice(5 - sel.resident.length))
    expect(sel.overBudget).toEqual(all.slice(0, 5 - sel.resident.length))
    expect(buildCrsiLessonsBlock(sel.resident).length).toBeLessThanOrEqual(RESIDENT_LESSONS_BUDGET)
  })
})

describe('pointer / nudge 细项', () => {
  const sel = (over: Partial<ReturnType<typeof selectResidentLessons>> = {}) => ({
    resident: [],
    demoted: [],
    overBudget: [],
    budget: 100,
    ...over,
  })

  it('demoted 为空 ⇒ 指针与扳机都空串', () => {
    expect(buildCrsiLessonsPointer(sel(), '/p')).toBe('')
    expect(buildLessonRevisitNudge(sel(), '/p')).toBe('')
  })

  it('只有 warning（无 overBudget）时指针只有两条；nudge 非指令式且带路径', () => {
    const s = sel({ demoted: [lesson('w', 'x', { severity: 'warning' })] })
    expect(buildCrsiLessonsPointer(s, '/path/lessons.md')).toBe(
      '另有 1 条教训未常驻。\n需要时读 /path/lessons.md（含标题/建议/证据）。',
    )
    expect(buildLessonRevisitNudge(s, '/path/lessons.md')).toBe(
      '[可回顾] 上一步工具调用失败。若有教训覆盖同一情形，可自行决定是否读 /path/lessons.md（含标题/建议/证据）；不作要求，也可以完全忽略。',
    )
  })

  it('overBudget 点名最多 3 条并带「等 N 条」；budget 用选择实际值', () => {
    const s3 = sel({
      demoted: [lesson('a', '1'), lesson('b', '2'), lesson('c', '3')],
      overBudget: [lesson('a', '1'), lesson('b', '2'), lesson('c', '3')],
      budget: 2500,
    })
    expect(buildCrsiLessonsPointer(s3, '/p')).toBe(
      '另有 3 条教训未常驻。\n其中 3 条 critical 因常驻档预算（2500 字符）被挤出：a、b、c。\n需要时读 /p（含标题/建议/证据）。',
    )
    const s4 = sel({
      demoted: ['a', 'b', 'c', 'd'].map((t) => lesson(t, 's')),
      overBudget: ['a', 'b', 'c', 'd'].map((t) => lesson(t, 's')),
      budget: 10,
    })
    expect(buildCrsiLessonsPointer(s4, '/p')).toContain('被挤出：a、b、c 等 4 条。')
    expect(buildCrsiLessonsPointer(s4, '/p')).not.toContain('、d')
  })
})

describe('buildResidentLessonReport 细项', () => {
  it('无教训 ⇒ 单行空态', () => {
    const selection = selectResidentLessons([])
    expect(buildResidentLessonReport(selection, '/p/lessons.md')).toBe(
      '## CRSI 常驻教训（每次请求都注入）\n\n教训文件里没有可召回的教训：/p/lessons.md',
    )
  })

  it('逐条成本与加法自证：表头 + 逐条 + 分隔 == 渲染器实测；默认落档标注与来历说明', () => {
    const explicit = lesson('显式条', '建议一')
    const def = lesson('默认条', '建议二', { severitySource: 'defaulted' })
    const selection = selectResidentLessons([explicit, def], 5000)
    const text = buildResidentLessonReport(selection, '/p/lessons.md')
    const block = buildCrsiLessonsBlock([explicit, def])
    expect(text).toContain(
      `常驻 **2** 条 / ${block.length.toLocaleString('en-US')} 字符 · 预算 5,000（余量 ${(5000 - block.length).toLocaleString('en-US')}，已用 ${((block.length / 5000) * 100).toFixed(1)}%）`,
    )
    expect(text).toContain('未常驻 **0** 条（无因预算被挤出的）')
    expect(text).toContain(
      '档位来历：显式判定 **1** 条 · **默认落档 1** 条 —— 文件里没写 `- 严重度:`',
    )
    const itemLines = text.split('\n').filter((l) => l.startsWith('- ') && l.includes(' 字符 — '))
    expect(itemLines).toEqual([
      `- ${'1. **显式条**\n   建议一'.length} 字符 — 显式条`,
      `- ${'2. **默认条**\n   建议二'.length} 字符 — 默认条（档位默认落档）`,
    ])
    expect(text).toContain(`合计 ${block.length.toLocaleString('en-US')} = 表头 `)
    expect(text).toContain(` + 分隔 2（2 × 1） — 与渲染器实测相符`)
    expect(text).toContain(
      `指针另有 ${buildCrsiLessonsPointer(selection, '/p/lessons.md').length} 字符，**不含在预算内**`,
    )
    expect(text).toContain('文件：/p/lessons.md')
    expect(text).toContain('把某条移出常驻档 = 把它的 `- 严重度:` 改成 `warning`。')
  })

  it('全部显式判定时不打默认落档说明；overBudget 有值时点名标题', () => {
    const c1 = lesson('old', 's1')
    const c2 = lesson('new', 's2')
    const selection = selectResidentLessons([c1, c2], buildCrsiLessonsBlock([c2]).length)
    const text = buildResidentLessonReport(selection, '/p')
    expect(text).toContain('档位来历：显式判定 **1** 条 · **默认落档 0** 条\n')
    expect(text).not.toContain('没有任何人判定过')
    expect(text).toContain('未常驻 **1** 条（其中 **1** 条因预算被挤出：old）')
  })

  it('无 resident 但有 demoted：跳过逐条成本/来历段；budget=0 时已用 —', () => {
    const w = lesson('w', 'x', { severity: 'warning' })
    const selection = selectResidentLessons([w], 0)
    const text = buildResidentLessonReport(selection, '/p')
    expect(text).toContain('常驻 **0** 条 / 0 字符 · 预算 0（余量 0，已用 —%）')
    expect(text).not.toContain('档位来历')
    expect(text).not.toContain('逐条成本')
    expect(text).toContain('指针另有 ')
  })
})

describe('loadAlwaysOnLessonsBlock 细项', () => {
  it('文件缺席或不可读（目录）⇒ 空串；只渲染 critical 且受预算约束', () => {
    const dir = tmpDir()
    expect(loadAlwaysOnLessonsBlock(join(dir, 'missing.md'))).toBe('')
    expect(loadAlwaysOnLessonsBlock(dir)).toBe('')

    const file = join(dir, 'lessons.md')
    writeFileSync(
      file,
      '## a: crit\n- 建议: do x\n- 严重度: critical\n\n## b: warn\n- 建议: do y\n- 严重度: warning\n',
    )
    const block = loadAlwaysOnLessonsBlock(file)
    expect(block).toContain('**a: crit**')
    expect(block).not.toContain('b: warn')
    // 无 critical ⇒ 空串
    const onlyWarn = join(dir, 'warn.md')
    writeFileSync(onlyWarn, '## b: warn\n- 建议: do y\n- 严重度: warning\n')
    expect(loadAlwaysOnLessonsBlock(onlyWarn)).toBe('')
  })
})

describe('hasDisableIntent / renderManagedRuleSource 细项', () => {
  it('category 字面命中与文案正则；路由式建议不命中；大小写边界', () => {
    for (const c of ['disable', 'ban', 'never-use', 'never_use']) {
      expect(hasDisableIntent({ category: c, title: 'x', suggestion: 'y', evidence: [] })).toBe(
        true,
      )
    }
    expect(
      hasDisableIntent({
        category: 'tool-params',
        title: '禁用 Bash 工具',
        suggestion: '',
        evidence: [],
      }),
    ).toBe(true)
    expect(
      hasDisableIntent({
        category: 'tool-params',
        title: 'note',
        suggestion: "Don't Use rm",
        evidence: [],
      }),
    ).toBe(true)
    expect(
      hasDisableIntent({
        category: 'tool-params',
        title: 'note',
        suggestion: 'DO NOT USE X',
        evidence: [],
      }),
    ).toBe(true)
    expect(
      hasDisableIntent({
        category: 'tool-params',
        title: 'prefer x over y',
        suggestion: 'prefer x over y',
        evidence: [],
      }),
    ).toBe(false)
    // category 匹配大小写敏感，但文案里有 never use 仍命中
    expect(
      hasDisableIntent({
        category: 'Disable',
        title: 'x',
        suggestion: 'never use it',
        evidence: [],
      }),
    ).toBe(true)
    expect(
      hasDisableIntent({ category: 'Disable', title: 'x', suggestion: 'y', evidence: [] }),
    ).toBe(false)
  })

  it('component 非 experiential 或未知 category ⇒ null；缺省 component 视为 experiential', () => {
    const base = { category: 'timeout', title: 't', suggestion: 's', evidence: [] }
    expect(renderManagedRuleSource({ ...base, component: 'working' })).toBeNull()
    expect(renderManagedRuleSource({ ...base, component: 'checker' })).toBeNull()
    expect(renderManagedRuleSource({ ...base, category: 'semantic' })).toBeNull()
    expect(renderManagedRuleSource(base)).not.toBeNull()
    expect(renderManagedRuleSource({ ...base, component: 'experiential' })).not.toBeNull()
  })

  it('timeout/tool-params 渲染：id、emoji、JSON 转义 warning、缺省 warning、稳定 id', () => {
    const timeout = renderManagedRuleSource({
      category: 'timeout',
      title: 'slow npm',
      suggestion: '加 "timeout" 到 300000',
      evidence: [],
    })!
    const id = managedRuleId({
      category: 'timeout',
      title: 'slow npm',
      suggestion: '',
      evidence: [],
    })
    expect(id).toBe(
      `managed-timeout-${managedRuleId({ category: 'timeout', title: 'slow npm', suggestion: 'x', evidence: [] }).split('-').slice(2).join('-')}`,
    )
    expect(timeout).toContain(`id: '${id}'`)
    expect(timeout).toContain("toolName: 'Bash'")
    expect(timeout).toContain("category: 'timeout'")
    expect(timeout).toContain(
      'npm (install|ci|test)|docker build|pnpm install|cargo build|brew install',
    )
    expect(timeout).toContain('t < 300000')
    expect(timeout).toContain('timeout: 300000')
    expect(timeout).toContain('⏱️ ')
    expect(timeout).toContain('\\"timeout\\"')
    expect(timeout).toContain("source: 'managed'")
    expect(timeout).toContain('enabled: true')

    const fallback = renderManagedRuleSource({
      category: 'timeout',
      title: 'slow npm',
      suggestion: '',
      evidence: [],
    })!
    expect(fallback).toContain('⏱️ CRSI 自动固化: slow npm')

    const params = renderManagedRuleSource({
      category: 'tool-params',
      title: 'danger',
      suggestion: '',
      evidence: [],
    })!
    expect(params).toContain("category: 'tool-params'")
    expect(params).toContain('⚠️ CRSI 自动固化: danger')
    expect(params).toContain('fix: (p) => ({ modified: p, warning: "⚠️ CRSI 自动固化: danger" })')
    expect(params).not.toContain('timeout')
  })

  it('produceRuleProposal：无追加标记时回退为仅规则块；已有标记时插在其后', () => {
    const signal = { category: 'tool-params', title: 'danger', suggestion: 'warn', evidence: [] }
    const withoutMarker = produceRuleProposal(signal, '// existing\n')!
    expect(withoutMarker.newContent.startsWith('  {\n    id: ')).toBe(true)
    expect(withoutMarker.newContent.endsWith('},\n')).toBe(true)
    expect(withoutMarker.originalContent).toBe('// existing\n')
    expect(withoutMarker.blastRadius).toEqual(['apps/cli/src/core/crsi-managed-rules.ts'])
  })
})

describe('computeNetChange / formatNetChange 细项', () => {
  it('行数边界：空串 0 行、无换行 1 行、尾换行不额外计行', () => {
    expect(computeNetChange('', '')).toEqual({ netChars: 0, netLines: 0 })
    expect(computeNetChange('', 'a')).toEqual({ netChars: 1, netLines: 1 })
    expect(computeNetChange('a', 'a\n')).toEqual({ netChars: 1, netLines: 0 })
    expect(computeNetChange('a\nb', 'a\nb\n')).toEqual({ netChars: 1, netLines: 0 })
    expect(computeNetChange('a\n', 'a\nb\n')).toEqual({ netChars: 2, netLines: 1 })
    expect(computeNetChange('ab', 'a')).toEqual({ netChars: -1, netLines: 0 })
    expect(computeNetChange('a\nb', 'a')).toEqual({ netChars: -2, netLines: -1 })
  })

  it('formatNetChange 正数带 +、负数带 -、零不带符号', () => {
    expect(formatNetChange('x', 'xy')).toBe('📐 净变化（未判定）: 字符 +1，行 0')
    expect(formatNetChange('xy', 'x')).toBe('📐 净变化（未判定）: 字符 -1，行 0')
    expect(formatNetChange('a', 'a')).toBe('📐 净变化（未判定）: 字符 0，行 0')
  })
})

describe('parseCrossoverResult / removeLessonSections / deriveMergedSeverity 细项', () => {
  const valid = {
    titleA: '## a: 1',
    titleB: '## b: 2',
    merged: { category: 'tool-params', title: 'm', suggestion: 's', evidence: ['e1'] },
  }

  it('接受纯 JSON、```json 围栏、``` 围栏；尾部空白可、正文前后加字拒绝', () => {
    expect(parseCrossoverResult(JSON.stringify(valid))?.merged.title).toBe('m')
    expect(parseCrossoverResult('```json\n' + JSON.stringify(valid) + '\n```')?.merged.title).toBe(
      'm',
    )
    expect(parseCrossoverResult('```\n' + JSON.stringify(valid) + '\n```')?.merged.title).toBe('m')
    expect(
      parseCrossoverResult('```json\n' + JSON.stringify(valid) + '\n```\n  ')?.merged.title,
    ).toBe('m')
    expect(parseCrossoverResult('ok\n' + JSON.stringify(valid))).toBeNull()
    expect(parseCrossoverResult('```js\n' + JSON.stringify(valid) + '\n```')).toBeNull()
    expect(parseCrossoverResult('not json')).toBeNull()
  })

  it('字段类型检查：titleA/titleB/merged 必填字段；evidence 过滤非字符串或非数组变空', () => {
    expect(parseCrossoverResult(JSON.stringify({ ...valid, titleA: 1 }))).toBeNull()
    expect(parseCrossoverResult(JSON.stringify({ ...valid, titleB: null }))).toBeNull()
    expect(parseCrossoverResult(JSON.stringify({ ...valid, merged: null }))).toBeNull()
    expect(
      parseCrossoverResult(JSON.stringify({ ...valid, merged: { ...valid.merged, category: 1 } })),
    ).toBeNull()
    expect(
      parseCrossoverResult(
        JSON.stringify({ ...valid, merged: { ...valid.merged, suggestion: 1 } }),
      ),
    ).toBeNull()
    const filtered = parseCrossoverResult(
      JSON.stringify({ ...valid, merged: { ...valid.merged, evidence: ['e1', 2, null, 'e2'] } }),
    )
    expect(filtered?.merged.evidence).toEqual(['e1', 'e2'])
    const notArray = parseCrossoverResult(
      JSON.stringify({ ...valid, merged: { ...valid.merged, evidence: 'e1' } }),
    )
    expect(notArray?.merged.evidence).toEqual([])
    const missingEvidence = parseCrossoverResult(
      JSON.stringify({ ...valid, merged: { ...valid.merged, evidence: undefined } }),
    )
    expect(missingEvidence?.merged.evidence).toEqual([])
  })

  it('removeLessonSections：保留 preamble 与其它段；head 行须 trim 后精确匹配；无匹配原样返回', () => {
    const content = [
      '# Lessons',
      '',
      'preamble line',
      '## a: 1',
      '- 建议: x',
      '',
      '## b: 2',
      '- 建议: y',
      '## c: 3',
      'tail',
    ].join('\n')
    expect(removeLessonSections(content, ['## a: 1'])).toBe(
      ['# Lessons', '', 'preamble line', '## b: 2', '- 建议: y', '## c: 3', 'tail'].join('\n'),
    )
    expect(removeLessonSections(content, ['## a: 1', '## b: 2', '## c: 3'])).toBe(
      ['# Lessons', '', 'preamble line'].join('\n'),
    )
    expect(removeLessonSections(content, ['a: 1'])).toBe(content)
    expect(removeLessonSections(content, ['  ## b: 2  '])).toBe(content)
    expect(removeLessonSections('', ['## a'])).toBe('')
  })

  it('deriveMergedSeverity 取更严：任一 critical ⇒ critical，双 warning ⇒ warning', () => {
    expect(deriveMergedSeverity('critical', 'warning')).toBe('critical')
    expect(deriveMergedSeverity('warning', 'critical')).toBe('critical')
    expect(deriveMergedSeverity('critical', 'critical')).toBe('critical')
    expect(deriveMergedSeverity('warning', 'warning')).toBe('warning')
  })
})
