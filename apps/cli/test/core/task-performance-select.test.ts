import { describe, it, expect } from 'vitest'
import type { Llm } from '../../src/providers/llm'
import {
  parseSelection,
  renderTaskPrompt,
  judgeTaskAnswer,
  taskOraclePasses,
  runTaskPerformance,
  countEmptySolutionPasses,
  composeFailureDigest,
  type SelectTask,
} from '../../src/core/task-performance'

const SELECT: SelectTask = {
  kind: 'select',
  id: 'sel-1',
  category: 'judgment',
  prompt: 'INTRO',
  visibleTestCode: 'VISIBLE_MARKER',
  testCode:
    "import { test, expect } from 'bun:test'\ntest('hidden', () => { expect(HIDDEN_SECRET_MARKER).toBe(1) })",
  options: [
    { label: 'A', code: 'OPTION_A_CODE' },
    { label: 'B', code: 'OPTION_B_CODE' },
  ],
  correct: 'B',
}

describe('parseSelection', () => {
  it('接受单个 label 与常见包装', () => {
    expect(parseSelection('A', ['A', 'B'])).toBe('A')
    expect(parseSelection('A.', ['A', 'B'])).toBe('A')
    expect(parseSelection('答案：B', ['A', 'B'])).toBe('B')
    expect(parseSelection('  b ', ['A', 'B'])).toBe('B')
  })
  it('带解释的正确答案可能判 null（已知假阴性，spec 从严：宁可判错也不猜）', () => {
    // 解释里的英文冠词 `a` 是独立字母，被当作第二个 label。提示词已要求「不要解释」；
    // 这个读数会让 judgment 捕获率偏低，属已知方向性偏差，不是实现走偏。
    expect(parseSelection('B. Because a Map reserves names', ['A', 'B'])).toBe(null)
  })
  it('多 label / 空串 / 不在选项里 ⇒ null（不猜）', () => {
    expect(parseSelection('AB', ['A', 'B'])).toBe(null)
    expect(parseSelection('A or B', ['A', 'B'])).toBe(null)
    expect(parseSelection('', ['A', 'B'])).toBe(null)
    expect(parseSelection('C', ['A', 'B'])).toBe(null)
  })
})

describe('renderTaskPrompt', () => {
  it('generate 原样返回题面', () => {
    expect(
      renderTaskPrompt({
        id: 'g',
        category: 'test-driven',
        prompt: 'P',
        testCode: 'T',
        oracleCode: 'O',
      }),
    ).toBe('P')
  })
  it('select 渲染可见测试与候选，且绝不包含隐藏套件', () => {
    const text = renderTaskPrompt(SELECT)
    expect(text).toContain('INTRO')
    expect(text).toContain('VISIBLE_MARKER')
    expect(text).toContain('OPTION_A_CODE')
    expect(text).toContain('OPTION_B_CODE')
    expect(text).not.toContain('HIDDEN_SECRET_MARKER')
  })
})

describe('judgeTaskAnswer', () => {
  it('选中正确 label ⇒ passed', () => {
    expect(judgeTaskAnswer(SELECT, 'B').passed).toBe(true)
  })
  it('选错 ⇒ 固定不透明 detail，不泄露答案', () => {
    const r = judgeTaskAnswer(SELECT, 'A')
    expect(r.passed).toBe(false)
    expect(r.detail).toBe('未选中正确候选')
    expect(r.detail).not.toContain('B')
  })
})

describe('taskOraclePasses', () => {
  it('正确候选能过隐藏套件 ⇒ true', () => {
    const ok: SelectTask = {
      ...SELECT,
      testCode: "test('x', () => { expect(1).toBe(1) })",
      options: [
        { label: 'A', code: '1' },
        { label: 'B', code: '2' },
      ],
      correct: 'A',
    }
    expect(taskOraclePasses(ok)).toBe(true)
  })
  it('correct 指向不合格候选 ⇒ false（守卫能咬人）', () => {
    const bad: SelectTask = { ...SELECT, correct: 'B' } // B 的 code 不是可运行测试解
    expect(taskOraclePasses(bad)).toBe(false)
  })
})

function answering(text: string, opts: { usage?: boolean; truncated?: boolean } = {}): Llm {
  return {
    async *chat() {
      if (opts.usage !== false) yield { type: 'usage', inputTokens: 5, outputTokens: 1 }
      yield { type: 'text', content: text }
      yield { type: 'stop', ...(opts.truncated ? { truncated: true } : {}) }
    },
  } as Llm
}

describe('runTaskPerformance: select', () => {
  it('选对 ⇒ 100；选错 ⇒ 0 且 detail 不透明', async () => {
    const ok = await runTaskPerformance(answering('B'), { tasks: [SELECT] })
    expect(ok.score).toBe(100)
    const bad = await runTaskPerformance(answering('A'), { tasks: [SELECT] })
    expect(bad.score).toBe(0)
    expect(bad.results[0]!.detail).toBe('未选中正确候选')
  })
  it('空输出但有 usage ⇒ 判错，不是仪器故障', async () => {
    const r = await runTaskPerformance(answering(''), { tasks: [SELECT] })
    expect(r.results[0]!.uncertain).toBeUndefined()
    expect(r.results[0]!.detail).toBe('未选中正确候选')
  })
  it('空输出且无 usage ⇒ uncertain，不计分', async () => {
    const r = await runTaskPerformance(answering('', { usage: false }), { tasks: [SELECT] })
    expect(r.results[0]!.uncertain).toBe(true)
    expect(r.measurable).toBe(false)
  })
  it('截断 ⇒ truncated，不计分', async () => {
    const r = await runTaskPerformance(answering('B', { truncated: true }), { tasks: [SELECT] })
    expect(r.results[0]!.truncated).toBe(true)
    expect(r.score).toBe(100)
    expect(r.measurable).toBe(false)
  })
})

describe('空答案闸', () => {
  it('select 不进 countEmptySolutionPasses（空套件也过也仍不算空模型缺口）', () => {
    // 隐藏套件对空解也通过 —— 若 select 稍后混进这个闸，它会被记成 failures[0]。
    const emptySafe: SelectTask = { ...SELECT, testCode: "test('x', () => {})" }
    expect(countEmptySolutionPasses([emptySafe]).failures).toEqual([])
    expect(countEmptySolutionPasses([emptySafe]).total).toBe(0) // 没检查的题不占分母
  })
})

describe('失败摘要不泄露答案', () => {
  it('判错 detail 固定；摘要只含 detail，不含正确 label / 候选代码 / 隐藏套件', () => {
    const verdict = judgeTaskAnswer(SELECT, 'A')
    expect(verdict.passed).toBe(false)
    const digest = composeFailureDigest([
      { id: SELECT.id, description: SELECT.id, passed: false, detail: verdict.detail },
    ])
    expect(digest).toBe(`${SELECT.id}: 未选中正确候选`)
    expect(digest).not.toContain(SELECT.correct)
    expect(digest).not.toContain('OPTION_A_CODE')
    expect(digest).not.toContain('OPTION_B_CODE')
    expect(digest).not.toContain('HIDDEN_SECRET_MARKER')
  })
})
