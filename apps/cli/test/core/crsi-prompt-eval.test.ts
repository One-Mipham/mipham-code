import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  countUnfrozenPromptRecords,
  freezePromptSamples,
  loadFrozenPromptSamples,
  renderPromptEvalReport,
  sampleFromImprovement,
  scorePromptVersions,
  type PromptEvalSample,
} from '../../src/core/crsi-prompt-eval'
import type { ImprovementRecord } from '../../src/core/improvement-track'

const dirs: string[] = []
function tmpFile(name = 'samples.jsonl'): string {
  const dir = mkdtempSync(join(tmpdir(), 'crsi-prompt-eval-'))
  dirs.push(dir)
  return join(dir, name)
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function rec(overrides: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-01-01T00:00:00Z',
    skillName: 'research',
    changeSet: ['apps/cli/skills/standard/research.SKILL.md'],
    causal: true,
    baselineScores: [50],
    postScores: [55],
    deltaMean: 5,
    noise: 1,
    minEffect: 2,
    verdict: 'improved',
    promptVersion: '1.14.0',
    ...overrides,
  } as ImprovementRecord
}

describe('sampleFromImprovement', () => {
  it('只抽带 promptVersion 的记录，保留可选读数；缺席字段不补 0', () => {
    expect(sampleFromImprovement(rec({ promptVersion: undefined }))).toBeNull()
    expect(sampleFromImprovement(rec({ promptVersion: '   ' }))).toBeNull()
    const s = sampleFromImprovement(rec({ predictionHit: false, netLines: -3, predictedDelta: 5 }))
    expect(s).toEqual({
      id: 'r1',
      promptVersion: '1.14.0',
      verdict: 'improved',
      skillName: 'research',
      deltaMean: 5,
      expectedEffect: 5,
      predictionHit: false,
      netLines: -3,
      timestamp: '2026-01-01T00:00:00Z',
    })
    const bare = sampleFromImprovement(
      rec({
        deltaMean: undefined,
        netLines: undefined,
        netChars: undefined,
        skillName: undefined,
        timestamp: undefined,
      }),
    )!
    expect('deltaMean' in bare).toBe(false)
    expect('netLines' in bare).toBe(false)
    expect('predictionHit' in bare).toBe(false)
  })

  it('无效 id 或 verdict 跳过', () => {
    expect(sampleFromImprovement(rec({ id: '' }))).toBeNull()
    expect(sampleFromImprovement(rec({ verdict: 'bogus' as never }))).toBeNull()
  })
})

describe('freezePromptSamples —— 冻结历史样本（同 id 只写一次、0600、坏行跳过）', () => {
  it('首次冻结写入新样本，重复冻结幂等；已冻结内容不受后续台账变化影响', () => {
    const path = tmpFile()
    const first = freezePromptSamples(
      [
        rec({ id: 'a' }),
        rec({ id: 'b', verdict: 'regressed', deltaMean: -2 }),
        rec({ id: 'c', promptVersion: undefined }),
      ],
      { path },
    )
    expect(first).toEqual({ added: 2, total: 2, addedIds: ['a', 'b'] })
    expect(statSync(path).mode & 0o777).toBe(0o600)

    const before = readFileSync(path, 'utf-8')
    // 同 id 结果变了（模拟台账后续改写）—— 已冻结样本不变
    const second = freezePromptSamples([rec({ id: 'a', verdict: 'regressed' }), rec({ id: 'b' })], {
      path,
    })
    expect(second).toEqual({ added: 0, total: 2, addedIds: [] })
    expect(readFileSync(path, 'utf-8')).toBe(before)

    // 新样本追加，旧样本字节不变
    const third = freezePromptSamples([rec({ id: 'd', promptVersion: '1.15.0' })], { path })
    expect(third.added).toBe(1)
    expect(third.total).toBe(3)
    expect(readFileSync(path, 'utf-8').startsWith(before)).toBe(true)
    expect(loadFrozenPromptSamples(path).map((s) => s.id)).toEqual(['a', 'b', 'd'])
  })

  it('读侧跳过坏行与重复 id；无文件返回空数组', () => {
    const path = tmpFile('bad.jsonl')
    expect(loadFrozenPromptSamples(path)).toEqual([])
    writeFileSync(
      path,
      [
        'not json',
        JSON.stringify({ targetId: 'x' }),
        JSON.stringify({ id: 'ok', promptVersion: '1.0', verdict: 'improved' }),
        JSON.stringify({ id: 'ok', promptVersion: '9.9', verdict: 'regressed' }),
        JSON.stringify({ id: 'bad-verdict', promptVersion: '1.0', verdict: 'nope' }),
        '',
      ].join('\n'),
    )
    const loaded = loadFrozenPromptSamples(path)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]).toMatchObject({ id: 'ok', promptVersion: '1.0', verdict: 'improved' })
  })

  it('countUnfrozenPromptRecords 统计实时台账里尚未冻结的 id（去重）', () => {
    const path = tmpFile()
    freezePromptSamples([rec({ id: 'a' })], { path })
    const samples = loadFrozenPromptSamples(path)
    const records = [
      rec({ id: 'a' }),
      rec({ id: 'b' }),
      rec({ id: 'b' }),
      rec({ id: 'c', promptVersion: undefined }),
    ]
    expect(countUnfrozenPromptRecords(records, samples)).toBe(1)
  })
})

describe('scorePromptVersions —— 确定性评分（不调 LLM）', () => {
  const samples: PromptEvalSample[] = [
    {
      id: '1',
      promptVersion: '1.13.0',
      verdict: 'improved',
      deltaMean: 6,
      predictionHit: true,
      netLines: -2,
    },
    {
      id: '2',
      promptVersion: '1.13.0',
      verdict: 'improved',
      deltaMean: 4,
      predictionHit: false,
      netLines: 1,
    },
    { id: '3', promptVersion: '1.13.0', verdict: 'inconclusive' },
    {
      id: '4',
      promptVersion: '1.14.0',
      verdict: 'improved',
      deltaMean: 5,
      predictionHit: true,
      netLines: -3,
    },
    { id: '5', promptVersion: '1.14.0', verdict: 'regressed', deltaMean: -1 },
  ]

  it('按版本分组计算 improved/regressed/inconclusive 与确定性分数', () => {
    const scores = scorePromptVersions(samples)
    const v114 = scores.find((s) => s.promptVersion === '1.14.0')!
    const v113 = scores.find((s) => s.promptVersion === '1.13.0')!
    expect(v113.samples).toBe(3)
    expect(v113.improved).toBe(2)
    expect(v113.inconclusive).toBe(1)
    expect(v113.deterministicScore).toBe(Math.round((2 / 3) * 100))
    expect(v113.meanDelta).toBe(5)
    expect(v113.deltaMeasured).toBe(2)
    expect(v113.predictionHitRate).toBe(0.5)
    expect(v113.meanNetLines).toBe(-0.5)

    expect(v114.deterministicScore).toBe(0)
    expect(v114.improved).toBe(1)
    expect(v114.regressed).toBe(1)
    // 缺席的 predictionHit / netLines 记未测得：分母只算测得的
    expect(v114.predictionJudged).toBe(1)
    expect(v114.predictionHitRate).toBe(1)
    expect(v114.netLinesMeasured).toBe(1)
    expect(v114.meanNetLines).toBe(-3)
    // 分数降序：1.13.0 (67) 在 1.14.0 (0) 前
    expect(scores.map((s) => s.promptVersion)).toEqual(['1.13.0', '1.14.0'])
  })

  it('空均值/无样本逐项为 null（未测得，不补 0）', () => {
    const only = scorePromptVersions([{ id: 'x', promptVersion: 'v', verdict: 'inconclusive' }])[0]!
    expect(only.meanDelta).toBeNull()
    expect(only.predictionHitRate).toBeNull()
    expect(only.meanNetLines).toBeNull()
    expect(scorePromptVersions([])).toEqual([])
  })

  it('renderPromptEvalReport：空态/有样本/未冻结计数与只读脚注', () => {
    expect(renderPromptEvalReport([])).toContain('暂无冻结样本')
    expect(renderPromptEvalReport([])).toContain('不做 LLM 闸')
    const out = renderPromptEvalReport(samples, { unfrozenCount: 2 })
    expect(out).toContain(
      '### producer 提示词离线评估（A6 / InBand 式 · 冻结样本 · 确定性评分 · 只读）',
    )
    expect(out).toContain('冻结样本 5 条 · 提示词版本 2 个 · 另有 2 条实时 prose 记录未冻结')
    expect(out).toContain('v1.13.0: n=3 · improved/regressed/inconclusive=2/0/1')
    expect(out).toContain('meanDelta 2.0（2/2 条测得）')
    expect(out).toContain('不做 LLM 闸')
  })
})
