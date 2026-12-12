import { describe, it, expect } from 'vitest'
import {
  parseSelection,
  renderTaskPrompt,
  judgeTaskAnswer,
  taskOraclePasses,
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
