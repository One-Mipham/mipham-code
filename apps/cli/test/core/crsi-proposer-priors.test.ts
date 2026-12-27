import { describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  PROPOSER_PRIOR_BLOCKS,
  ablateProposerPriors,
  buildProposerPriors,
  describeProposerPriors,
  parseProposerPriorBlocks,
} from '../../src/core/crsi-proposer-priors'
import type { CrsiDirection } from '../../src/core/crsi-direction'
import type { ImprovementRecord } from '../../src/core/improvement-track'
import type { ProseTargetContext } from '../../src/core/crsi-producer'
import { loadPerformanceTasks } from '../../src/core/task-performance'

function fullTarget(over: Partial<ProseTargetContext> = {}): ProseTargetContext {
  return {
    simBlock: 'SIM',
    taskIds: ['t1'],
    directionBlock: 'DIR',
    failureTracesBlock: 'TRACE',
    failureMapBlock: 'MAP',
    peerMemoryBlock: 'PEER',
    rubricsBlock: 'RUB',
    errorBookBlock: 'ERR',
    gapBoardBlock: 'GAP',
    ...over,
  }
}

describe('parseProposerPriorBlocks', () => {
  it('缺省/空串 ⇒ 全部八块（规范顺序）', () => {
    expect(parseProposerPriorBlocks(undefined)).toEqual({
      ok: true,
      blocks: [...PROPOSER_PRIOR_BLOCKS],
    })
    expect(parseProposerPriorBlocks('')).toEqual({
      ok: true,
      blocks: [...PROPOSER_PRIOR_BLOCKS],
    })
    expect(PROPOSER_PRIOR_BLOCKS).toEqual([
      'sim',
      'direction',
      'failureTraces',
      'failureMap',
      'peerMemory',
      'rubrics',
      'errorBook',
      'gapBoard',
    ])
  })

  it('按逗号解析并规范排序；未知名字 / 空清单报错（不静默忽略）', () => {
    expect(parseProposerPriorBlocks('rubrics,failureMap')).toEqual({
      ok: true,
      blocks: ['failureMap', 'rubrics'],
    })
    const bad = parseProposerPriorBlocks('failureMap,nope')
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toContain('nope')
    expect(parseProposerPriorBlocks(',').ok).toBe(false)
  })
})

describe('ablateProposerPriors / describeProposerPriors', () => {
  it('缺省屏蔽全部块：sim 置空、可选块删键、taskIds 保留', () => {
    const off = ablateProposerPriors(fullTarget())
    expect(off).toEqual({ simBlock: '', taskIds: ['t1'] })
  })

  it('只屏蔽指定块：其余块原样保留（顺序/内容不动）', () => {
    const off = ablateProposerPriors(fullTarget(), ['failureMap', 'peerMemory'])
    expect(off.simBlock).toBe('SIM')
    expect(off.directionBlock).toBe('DIR')
    expect(off.failureTracesBlock).toBe('TRACE')
    expect(off.rubricsBlock).toBe('RUB')
    expect(off.errorBookBlock).toBe('ERR')
    expect(off.gapBoardBlock).toBe('GAP')
    expect('failureMapBlock' in off).toBe(false)
    expect('peerMemoryBlock' in off).toBe(false)
    expect(off.taskIds).toEqual(['t1'])
  })

  it('describeProposerPriors 报各块字符数（缺席 = 0）', () => {
    const chars = describeProposerPriors({ simBlock: 'abc', taskIds: [], failureMapBlock: '12' })
    expect(chars).toEqual({
      sim: 3,
      direction: 0,
      failureTraces: 0,
      failureMap: 2,
      peerMemory: 0,
      rubrics: 0,
      errorBook: 0,
      gapBoard: 0,
    })
  })
})

describe('buildProposerPriors（共享组装，与生产 prose 路径同一份）', () => {
  const skillPath = 'apps/cli/skills/standard/tdd.SKILL.md'
  const skillContent = '---\nname: tdd\ndescription: test-driven development\n---\n\nBody\n'
  const signal = { category: 'timeout', title: 'Bash 超时', suggestion: '删掉卡死命令' }

  function setup() {
    const root = mkdtempSync(join(tmpdir(), 'crsi-priors-'))
    mkdirSync(join(root, 'apps/cli'), { recursive: true })
    writeFileSync(join(root, 'apps/cli/crsi-lessons.md'), '# lessons\n')
    const task = loadPerformanceTasks().find((t) => t.skill === 'tdd')!
    const record: ImprovementRecord = {
      id: 'r1',
      timestamp: '2026-12-01T00:00:00.000Z',
      skillName: 'tdd',
      changeSet: [skillPath],
      causal: true,
      baselineScores: [50],
      postScores: [50],
      deltaMean: 0,
      noise: 0,
      minEffect: 20,
      verdict: 'inconclusive',
      origin: 'prose',
      taskEvidence: [{ id: task.id, basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 }],
      postFailureTraces: [
        { id: task.id, output: 'export function bad() {}', detail: 'expected 1' },
      ],
    }
    return { root, task, record }
  }

  it('产出 taskIds 与各先验块；空块不写键', () => {
    const { root, task, record } = setup()
    const direction: CrsiDirection = {
      id: 'd1',
      target: 'timeout: Bash 超时',
      correction: 'x',
      filePath: skillPath,
      status: 'open',
      consecutiveRejections: 0,
      attempts: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    }
    const target = buildProposerPriors({
      root,
      filePath: skillPath,
      originalContent: skillContent,
      signal,
      targetKey: 'timeout: Bash 超时',
      continuedDirection: direction,
      model: 'deepseek-flash',
      deps: {
        readDirections: () => [direction],
        readImprovements: () => [record],
        readDecisions: () => [],
        readSignals: () => [
          {
            category: signal.category,
            title: signal.title,
            suggestion: signal.suggestion,
            evidence: ['e'],
          },
        ],
        readRubrics: () => [],
      },
    })
    expect(target.taskIds).toContain(task.id)
    expect(target.directionBlock).toContain('## Direction 延续')
    expect(target.failureTracesBlock).toContain('失败轨迹摘录')
    expect(target.failureMapBlock).toContain('失败机制地图')
    expect(target.peerMemoryBlock).toContain('同伴记忆')
    // rubrics 块可由台账/方向派生（stored 为空不等于无 rubric）；非空才写键
    expect(target.rubricsBlock).toBeTruthy()
    expect(target.rubricsBlock).toContain('rubric')
    expect(target.errorBookBlock).toContain('ErrorBook')
    expect(target.errorBookBlock).toContain('gains')
    expect(target.gapBoardBlock).toContain('能力缺口榜')
    expect(target.gapBoardBlock).toContain(task.id)
    // simBlock 由台账渲染（无决策/命中时可为空串）—— 只要求是字符串且计数一致
    expect(typeof target.simBlock).toBe('string')

    const chars = describeProposerPriors(target)
    expect(chars.sim).toBe(target.simBlock.length)
    expect(chars.direction).toBe(target.directionBlock!.length)
    expect(chars.failureMap).toBe(target.failureMapBlock!.length)
    expect(chars.errorBook).toBe(target.errorBookBlock!.length)
    expect(chars.gapBoard).toBe(target.gapBoardBlock!.length)

    // 消融全部块后只剩 taskIds；消融单块只去那一块
    expect(ablateProposerPriors(target)).toEqual({ simBlock: '', taskIds: target.taskIds })
    const partial = ablateProposerPriors(target, ['failureMap'])
    expect('failureMapBlock' in partial).toBe(false)
    expect(partial.directionBlock).toBe(target.directionBlock)
    expect(partial.taskIds).toEqual(target.taskIds)
  })

  it('非 skill 文件 ⇒ taskIds 空、无 skill 绑定块', () => {
    const { root } = setup()
    const target = buildProposerPriors({
      root,
      filePath: 'apps/cli/notes.md',
      originalContent: 'notes',
      signal,
      targetKey: 'timeout: Bash 超时',
      deps: {
        readDirections: () => [],
        readImprovements: () => [],
        readDecisions: () => [],
        readSignals: () => [],
        readRubrics: () => [],
      },
    })
    expect(target.taskIds).toEqual([])
    expect('failureTracesBlock' in target).toBe(false)
    expect('peerMemoryBlock' in target).toBe(false)
    expect('directionBlock' in target).toBe(false)
    expect('rubricsBlock' in target).toBe(false)
    expect('errorBookBlock' in target).toBe(false)
    expect('gapBoardBlock' in target).toBe(false)
  })
})
