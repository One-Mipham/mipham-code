import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  countUnfrozenPromptRecords,
  freezePromptSamples,
  loadFrozenPromptSamples,
  promptEvalSamplesPath,
  renderPromptEvalReport,
  sampleFromImprovement,
  scorePromptVersions,
  type PromptEvalSample,
} from '../../src/core/crsi-prompt-eval'
import type { ImprovementRecord } from '../../src/core/improvement-track'

const dirs: string[] = []
function tmpFile(name = 'samples.jsonl'): string {
  const dir = mkdtempSync(join(tmpdir(), 'crsi-prompt-eval-gaps-'))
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

describe('sampleFromImprovement 字段过滤与边界', () => {
  it('冻结样本路径固定在 ~/.mipham/crsi/prompt-eval-samples.jsonl', () => {
    expect(
      promptEvalSamplesPath().endsWith(join('.mipham', 'crsi', 'prompt-eval-samples.jsonl')),
    ).toBe(true)
  })

  it('id / promptVersion 必须是去空白后非空的字符串', () => {
    expect(sampleFromImprovement(rec({ id: '   ' }))).toBeNull()
    expect(sampleFromImprovement(rec({ id: 123 as never }))).toBeNull()
    expect(sampleFromImprovement(rec({ promptVersion: 5 as never }))).toBeNull()
    expect(sampleFromImprovement(rec({ promptVersion: '   ' }))).toBeNull()
    expect(sampleFromImprovement(rec({ promptVersion: ' 1.2 ' }))!.promptVersion).toBe('1.2')
  })

  it('非有限数字字段与非法 predictionHit 均缺席，不补 0', () => {
    const s = sampleFromImprovement(
      rec({
        deltaMean: Number.NaN,
        predictedDelta: Number.POSITIVE_INFINITY,
        netLines: 'x' as never,
        netChars: Number.NaN,
        predictionHit: 'yes' as never,
      }),
    )!
    expect('deltaMean' in s).toBe(false)
    expect('expectedEffect' in s).toBe(false)
    expect('netLines' in s).toBe(false)
    expect('netChars' in s).toBe(false)
    expect('predictionHit' in s).toBe(false)
  })

  it('netChars 与 problemKey 在有效时保留；空字符串字段省略', () => {
    const s = sampleFromImprovement(
      rec({
        netChars: -8,
        problemKey: 'pk1',
        skillName: '',
        timestamp: '',
      }),
    )!
    expect(s.netChars).toBe(-8)
    expect(s.problemKey).toBe('pk1')
    expect('skillName' in s).toBe(false)
    expect('timestamp' in s).toBe(false)
  })
})

describe('loadFrozenPromptSamples 字段校验与去重', () => {
  it('跳过无效 id / promptVersion / verdict，重复 id 只保留第一条', () => {
    const path = tmpFile()
    writeFileSync(
      path,
      [
        JSON.stringify({ id: '  ', promptVersion: '1', verdict: 'improved' }),
        JSON.stringify({ id: 'a', promptVersion: '  ', verdict: 'improved' }),
        JSON.stringify({ id: 'a', promptVersion: 1, verdict: 'improved' }),
        JSON.stringify({ id: 'a', promptVersion: '1.0', verdict: 'bogus' }),
        JSON.stringify({ id: 'good', promptVersion: ' 1.2 ', verdict: 'regressed' }),
        JSON.stringify({ id: 'good', promptVersion: '9.9', verdict: 'improved' }),
        '',
      ].join('\n'),
    )
    const loaded = loadFrozenPromptSamples(path)
    expect(loaded).toEqual([{ id: 'good', promptVersion: '1.2', verdict: 'regressed' }])
  })

  it('加载时过滤非法可选字段并保留有效数字/布尔', () => {
    const path = tmpFile()
    writeFileSync(
      path,
      JSON.stringify({
        id: 'x',
        promptVersion: 'v1',
        verdict: 'improved',
        skillName: 42,
        problemKey: null,
        deltaMean: '3',
        expectedEffect: 2.5,
        predictionHit: 'true',
        netLines: -4,
        netChars: 100,
        timestamp: 99,
      }) + '\n',
    )
    expect(loadFrozenPromptSamples(path)).toEqual([
      {
        id: 'x',
        promptVersion: 'v1',
        verdict: 'improved',
        expectedEffect: 2.5,
        netLines: -4,
        netChars: 100,
      },
    ])
  })

  it('忽略空白行、损坏 JSON 与不存在的文件', () => {
    const path = tmpFile()
    writeFileSync(
      path,
      [
        '',
        '   ',
        '{bad',
        JSON.stringify({ id: 'ok', promptVersion: '1', verdict: 'inconclusive' }),
      ].join('\n'),
    )
    expect(loadFrozenPromptSamples(path).map((s) => s.id)).toEqual(['ok'])
    expect(loadFrozenPromptSamples(join(tmpdir(), 'definitely-missing-prompt-eval.jsonl'))).toEqual(
      [],
    )
  })
})

describe('freezePromptSamples 幂等与写盘细节', () => {
  it('输入内重复 id 只冻结一次；addedIds 保持首次出现顺序', () => {
    const path = tmpFile()
    const res = freezePromptSamples(
      [rec({ id: 'b' }), rec({ id: 'a' }), rec({ id: 'b' }), rec({ id: 'bad', promptVersion: '' })],
      { path },
    )
    expect(res).toEqual({ added: 2, total: 2, addedIds: ['b', 'a'] })
    const lines = readFileSync(path, 'utf-8').trimEnd().split('\n')
    expect(lines.map((l) => JSON.parse(l).id)).toEqual(['b', 'a'])
    expect(readFileSync(path, 'utf-8').endsWith('\n')).toBe(true)
    expect(statSync(path).mode & 0o777).toBe(0o600)
  })

  it('无新增样本时不创建文件、也不改写已有文件', () => {
    const missing = tmpFile('missing.jsonl')
    expect(freezePromptSamples([], { path: missing })).toEqual({ added: 0, total: 0, addedIds: [] })
    expect(() => statSync(missing)).toThrow()

    const path = tmpFile()
    writeFileSync(path, '{bad line\n')
    expect(freezePromptSamples([rec({ promptVersion: undefined })], { path })).toEqual({
      added: 0,
      total: 0,
      addedIds: [],
    })
    expect(readFileSync(path, 'utf-8')).toBe('{bad line\n')
  })

  it('追加时只保留已解析的有效旧样本，坏行被重写掉', () => {
    const path = tmpFile()
    writeFileSync(
      path,
      ['{bad', JSON.stringify({ id: 'old', promptVersion: '1.0', verdict: 'improved' })].join(
        '\n',
      ) + '\n',
    )
    const res = freezePromptSamples([rec({ id: 'new' })], { path })
    expect(res).toEqual({ added: 1, total: 2, addedIds: ['new'] })
    const loaded = loadFrozenPromptSamples(path)
    expect(loaded.map((s) => s.id)).toEqual(['old', 'new'])
  })
})

describe('countUnfrozenPromptRecords 去重', () => {
  it('同一未冻结 id 只计一次，声明缺 promptVersion 或 verdict 无效的不计', () => {
    const samples: PromptEvalSample[] = [{ id: 'frozen', promptVersion: '1', verdict: 'improved' }]
    expect(
      countUnfrozenPromptRecords(
        [
          rec({ id: 'frozen' }),
          rec({ id: 'new' }),
          rec({ id: 'new' }),
          rec({ id: 'no-ver', promptVersion: undefined }),
          rec({ id: 'bad-verdict', verdict: 'bogus' as never }),
        ],
        samples,
      ),
    ).toBe(1)
  })
})

describe('scorePromptVersions 排序与统计边界', () => {
  it('负分四舍五入、improvedRate、netWins 与空分母 null', () => {
    const scores = scorePromptVersions([
      { id: 'a', promptVersion: 'neg', verdict: 'improved' },
      { id: 'b', promptVersion: 'neg', verdict: 'regressed' },
      { id: 'c', promptVersion: 'neg', verdict: 'regressed' },
      { id: 'd', promptVersion: 'zero', verdict: 'inconclusive' },
    ])
    const neg = scores.find((s) => s.promptVersion === 'neg')!
    expect(neg.deterministicScore).toBe(-33)
    expect(neg.improvedRate).toBeCloseTo(1 / 3)
    expect(neg.netWins).toBe(-1)
    expect(neg.meanDelta).toBeNull()
    expect(neg.predictionHitRate).toBeNull()
    expect(neg.meanNetLines).toBeNull()
    expect(neg.deltaMeasured).toBe(0)
    expect(neg.predictionJudged).toBe(0)
    expect(neg.netLinesMeasured).toBe(0)
    const zero = scores.find((s) => s.promptVersion === 'zero')!
    expect(zero.deterministicScore).toBe(0)
    expect(zero.improvedRate).toBe(0)
  })

  it('非有限值不计入均值/命中分母；true/false 计入预测分母', () => {
    const s = scorePromptVersions([
      {
        id: '1',
        promptVersion: 'v',
        verdict: 'improved',
        deltaMean: Number.NaN,
        netLines: Number.POSITIVE_INFINITY,
        predictionHit: true,
      },
      {
        id: '2',
        promptVersion: 'v',
        verdict: 'regressed',
        deltaMean: 4,
        netLines: -6,
        predictionHit: false,
      },
      { id: '3', promptVersion: 'v', verdict: 'inconclusive', predictionHit: 'yes' as never },
    ])[0]!
    expect(s.deltaMeasured).toBe(1)
    expect(s.meanDelta).toBe(4)
    expect(s.netLinesMeasured).toBe(1)
    expect(s.meanNetLines).toBe(-6)
    expect(s.predictionJudged).toBe(2)
    expect(s.predictionHits).toBe(1)
    expect(s.predictionHitRate).toBe(0.5)
  })

  it('排序：分数降序 → samples 降序 → 版本号升序；全 null 时按 samples → 版本', () => {
    const mk = (promptVersion: string, verdict: PromptEvalSample['verdict'], n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `${promptVersion}-${i}`,
        promptVersion,
        verdict,
      }))
    const samples: PromptEvalSample[] = [
      ...mk('2.0', 'improved', 1),
      ...mk('1.0', 'inconclusive', 1),
      { id: 'x1', promptVersion: 'b', verdict: 'improved' },
      { id: 'x2', promptVersion: 'a', verdict: 'improved' },
      { id: 'y1', promptVersion: 'z', verdict: 'improved' },
      { id: 'y2', promptVersion: 'z', verdict: 'regressed' },
      { id: 'y3', promptVersion: 'm', verdict: 'improved' },
      { id: 'y4', promptVersion: 'm', verdict: 'inconclusive' },
    ]
    const versions = scorePromptVersions(samples).map((s) => s.promptVersion)
    // 2.0 与 a、b 同为 100 分：b(1 样本), a(1), 2.0(1) 按 samples → 版本升序：2.0, a, b
    // z 与 m 同为 0 分：z 2 样本在 m 2 样本前（版本 z > m 但 samples 平后版本升序 → m 先?）
    expect(versions.indexOf('2.0')).toBeLessThan(versions.indexOf('a'))
    expect(versions.indexOf('a')).toBeLessThan(versions.indexOf('b'))
    expect(versions.indexOf('b')).toBeLessThan(versions.indexOf('m'))
    expect(versions.indexOf('m')).toBeLessThan(versions.indexOf('z'))
    expect(versions.indexOf('z')).toBeLessThan(versions.indexOf('1.0'))
  })
})

describe('renderPromptEvalReport 边界', () => {
  it('空样本报告不带未冻结计数，含冻结命令提示与脚注', () => {
    const out = renderPromptEvalReport([], { unfrozenCount: 9 })
    expect(out).toContain('暂无冻结样本')
    expect(out).toContain('/crsi eval --freeze-prose-samples')
    expect(out).not.toContain('另有 9 条')
    expect(out).toContain('只读：不重跑模型、不做 LLM 闸、不改 verdict / 任何闸门。')
  })

  it('有样本且无未冻结记录时不出现「另有」；有则出现', () => {
    const samples: PromptEvalSample[] = [
      { id: '1', promptVersion: 'v', verdict: 'improved', deltaMean: 2, netLines: -1 },
    ]
    expect(renderPromptEvalReport(samples)).not.toContain('另有')
    expect(renderPromptEvalReport(samples, { unfrozenCount: 3 })).toContain('另有 3 条')
  })

  it('逐版本行展示全部统计，未测得均值显示未测得，负均值带符号', () => {
    const out = renderPromptEvalReport([
      {
        id: '1',
        promptVersion: '1.0',
        verdict: 'improved',
        deltaMean: 2,
        netLines: -1,
        predictionHit: true,
      },
      {
        id: '2',
        promptVersion: '1.0',
        verdict: 'regressed',
        deltaMean: -4,
        netLines: 3,
        predictionHit: false,
      },
      { id: '3', promptVersion: '2.0', verdict: 'inconclusive' },
    ])
    expect(out).toContain(
      '- v1.0: n=2 · improved/regressed/inconclusive=1/1/0 · 确定性分数 0（(improved−regressed)/n×100，未判定） · meanDelta -1.0（2/2 条测得） · 预测命中 1/2 · meanNetLines 1.0（2/2 条测得）',
    )
    expect(out).toContain(
      '- v2.0: n=1 · improved/regressed/inconclusive=0/0/1 · 确定性分数 0（(improved−regressed)/n×100，未判定） · meanDelta 未测得（0/1 条测得） · 预测命中 0/0 · meanNetLines 未测得（0/1 条测得）',
    )
    expect(out).toContain(
      '只读：不重跑模型、不做 LLM 闸、不改 verdict / 任何闸门；冻结样本同 id 只写入一次，缺席字段记未测得。',
    )
  })
})
