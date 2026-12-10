import { describe, it, expect } from 'vitest'
import {
  normalizeTitle,
  renderLessonsBlock,
  selectEligibleSignals,
} from '../../src/core/crsi-handoff'
import { loadAlwaysOnLessonsBlock } from '../../src/core/crsi-producer'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const sig = (category: string, title: string) => ({
  category,
  title,
  suggestion: 's',
  evidence: ['e'],
})

describe('normalizeTitle', () => {
  it('小写、去标点、压缩空白，保留中英文与数字', () => {
    expect(normalizeTitle('  Platform: C:\\Users\\ME! ')).toBe('platform c users me')
    expect(normalizeTitle('平台：路径 / 顺序')).toBe('平台 路径 顺序')
  })
})

describe('selectEligibleSignals', () => {
  const oldLessons = '## platform: a\n- 建议: x\n'
  const newLessons = '## platform: a\n- 建议: x\n\n## platform: b\n- 建议: y\n'

  it('标题在旧版或新版出现即排除；都未出现才入选', () => {
    const got = selectEligibleSignals(
      [sig('platform', 'a'), sig('platform', 'b'), sig('platform', 'c')],
      oldLessons,
      newLessons,
      3,
    )
    expect(got.map((s) => s.title)).toEqual(['c'])
  })

  it('规范化后命中（人工改写过标点/大小写）也排除', () => {
    const got = selectEligibleSignals([sig('platform', 'A！')], oldLessons, newLessons, 3)
    expect(got).toEqual([])
  })

  it('按文件倒序（新失败优先）取前 N，不补造', () => {
    const signals = [sig('x', 'one'), sig('x', 'two'), sig('x', 'three')]
    const got = selectEligibleSignals(signals, '', '', 2)
    expect(got.map((s) => s.title)).toEqual(['three', 'two'])
  })

  it('不足 N 条就返回现有的，不重复也不补', () => {
    expect(selectEligibleSignals([sig('x', 'one')], '', '', 3)).toHaveLength(1)
  })
})

describe('renderLessonsBlock', () => {
  it('与 loadAlwaysOnLessonsBlock 对同一内容逐字一致（择点唯一）', () => {
    const content =
      '## critical: a\n- 严重度: critical\n- 建议: x\n\n' +
      '## warning: b\n- 严重度: warning\n- 建议: y\n'
    const dir = mkdtempSync(join(tmpdir(), 'handoff-'))
    const file = join(dir, 'crsi-lessons.md')
    writeFileSync(file, content)
    expect(renderLessonsBlock(content)).toBe(loadAlwaysOnLessonsBlock(file))
  })
})
