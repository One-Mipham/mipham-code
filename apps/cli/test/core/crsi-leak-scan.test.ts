import { describe, it, expect } from 'vitest'
import {
  LEAK_COVERAGE_THRESHOLD,
  LEAK_SHINGLE_WORDS,
  buildTaskShingleIndex,
  renderLeakScanReport,
  scanTaskLeak,
} from '../../src/core/crsi-leak-scan'

const PROMPT_12 = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima'
const PROMPT_12_B = 'one two three four five six seven eight nine ten eleven twelve'

describe('crsi-leak-scan', () => {
  it('常量阈值：8 词 shingle、覆盖率阈值 0.5', () => {
    expect(LEAK_SHINGLE_WORDS).toBe(8)
    expect(LEAK_COVERAGE_THRESHOLD).toBe(0.5)
  })

  it('被 >3 道题共享的模板 shingle 先丢弃', () => {
    const boiler = 'common boilerplate words appear in every single task prompt here'
    const tasks = [1, 2, 3, 4].map((i) => ({
      id: `t${i}`,
      prompt: `${boiler} unique${i}a unique${i}b unique${i}c unique${i}d unique${i}e`,
    }))
    const index = buildTaskShingleIndex(tasks)
    expect(index.droppedSharedShingles).toBeGreaterThan(0)
    for (const t of index.perTask) {
      expect(t.shingles.size).toBeGreaterThan(0)
      for (const s of t.shingles)
        expect(s).not.toBe('common boilerplate words appear in every single task prompt')
    }
  })

  it('单文件覆盖某题 ≥50% shingle ⇒ 命中；<50% 不命中', () => {
    // 12 词题面 → 5 个 shingle；复制 10 词 → 3/5 = 0.6 命中；复制 9 词 → 2/5 = 0.4 不命中
    const hitSurface = {
      kind: 'lessons' as const,
      path: 'crsi-lessons.md',
      content: 'alpha bravo charlie delta echo foxtrot golf hotel india juliet',
    }
    const missSurface = {
      kind: 'skills' as const,
      path: 'skills/tdd/SKILL.md',
      content: 'alpha bravo charlie delta echo foxtrot golf hotel india',
    }
    const hit = scanTaskLeak([{ id: 't1', prompt: PROMPT_12 }], [hitSurface])
    expect(hit.hits).toHaveLength(1)
    expect(hit.hits[0]!.taskId).toBe('t1')
    expect(hit.hits[0]!.coverage).toBeCloseTo(0.6, 6)
    expect(hit.hits[0]!.matchedShingles).toBe(3)
    expect(hit.hits[0]!.taskShingles).toBe(5)
    expect(hit.clean).toBe(false)

    const miss = scanTaskLeak([{ id: 't1', prompt: PROMPT_12 }], [missSurface])
    expect(miss.hits).toHaveLength(0)
    expect(miss.clean).toBe(true)
  })

  it('题面不足 8 词 / 无写入面 ⇒ 未测得，不标干净', () => {
    const short = scanTaskLeak(
      [{ id: 't1', prompt: 'too short prompt' }],
      [{ kind: 'lessons', path: 'l.md', content: 'anything at all here' }],
    )
    expect(short.tasks).toBe(1)
    expect(short.tasksWithShingles).toBe(0)
    expect(short.clean).toBe(false)
    expect(short.reason).toMatch(/shingle/)
    expect(renderLeakScanReport(short)).toContain('未测得')

    const noSurface = scanTaskLeak([{ id: 't1', prompt: PROMPT_12 }], [])
    expect(noSurface.clean).toBe(false)
    expect(noSurface.reason).toMatch(/写入面/)
  })

  it('存在未测得写入面时零命中也不标干净', () => {
    const res = scanTaskLeak(
      [{ id: 't1', prompt: PROMPT_12 }],
      [{ kind: 'lessons', path: 'l.md', content: PROMPT_12_B }],
      { unmeasuredSurfaces: ['memory'] },
    )
    expect(res.hits).toHaveLength(0)
    expect(res.unmeasuredSurfaces).toEqual(['memory'])
    expect(res.clean).toBe(false)
    const text = renderLeakScanReport(res)
    expect(text).toContain('未测得: memory')
    expect(text).toContain('不标干净')
  })

  it('渲染不回显题面/正文，只报路径、题 id 与覆盖率', () => {
    const res = scanTaskLeak(
      [{ id: 't-secret', prompt: PROMPT_12 }],
      [{ kind: 'lessons', path: 'crsi-lessons.md', content: PROMPT_12 }],
    )
    expect(res.hits).toHaveLength(1)
    const text = renderLeakScanReport(res)
    expect(text).toContain('crsi-lessons.md')
    expect(text).toContain('t-secret')
    expect(text).toContain('100.0%')
    expect(text).not.toContain('alpha')
    expect(text).not.toContain('bravo')
  })
})
