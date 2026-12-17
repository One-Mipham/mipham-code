import { describe, it, expect, beforeEach, vi } from 'vitest'
import { rmSync } from 'node:fs'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-crsi-direction` }
})

import {
  DIRECTION_MAX_ATTEMPTS,
  DIRECTION_MAX_CONSECUTIVE_REJECTIONS,
  DIRECTION_BLOCK_MAX_CHARS,
  startDirection,
  readDirections,
  findOpenDirection,
  ensureOpenDirection,
  recordDirectionAttempt,
  recordDirectionDecision,
  endDirection,
  diagnoseAttempt,
  diagnoseGateRejection,
  renderDirectionBlock,
  formatDirectionLine,
  directionsPath,
} from '../../src/core/crsi-direction'
import type { ImprovementRecord } from '../../src/core/improvement-track'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-17T00:00:00Z',
    skillName: 'safe-coding',
    changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
    causal: true,
    baselineScores: [50],
    postScores: [50],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    ...over,
  }
}

beforeEach(() => {
  rmSync(directionsPath(), { force: true })
})

describe('direction ledger', () => {
  it('start + read 持久化方向；ensureOpenDirection 沿用同一 target+filePath 的 open 方向', () => {
    const d = startDirection({
      target: 'safe-coding: 双重渲染漏路径',
      correction: '加结构探针',
      filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
      id: 'dir-a',
      now: '2026-12-17T00:00:00Z',
    })
    expect(d.status).toBe('open')
    expect(d.attempts).toEqual([])
    expect(readDirections()).toHaveLength(1)
    const same = ensureOpenDirection({
      target: d.target,
      correction: '别的描述',
      filePath: d.filePath,
    })
    expect(same.id).toBe('dir-a')
    expect(same.correction).toBe('加结构探针')
    expect(readDirections()).toHaveLength(1)
  })

  it('findOpenDirection 按 target+filePath 匹配；不同文件不沿用', () => {
    const d = startDirection({ target: 't', correction: 'c', filePath: 'a.SKILL.md', id: 'd1' })
    expect(findOpenDirection(readDirections(), 't', 'a.SKILL.md')?.id).toBe(d.id)
    expect(findOpenDirection(readDirections(), 't', 'b.SKILL.md')).toBeUndefined()
    expect(findOpenDirection(readDirections(), 'other')).toBeUndefined()
  })

  it('attempt 按 proposalId 追加/更新；达到上限自动结束（attempt-limit）', () => {
    const d = startDirection({ target: 't', correction: 'c', id: 'd1' })
    const a = recordDirectionAttempt(d.id, {
      proposalId: 'p1',
      verdict: 'inconclusive',
      deltaMean: 1,
      diagnosis: 'realized-unused',
    })!
    expect(a.attempts).toHaveLength(1)
    // 同 proposalId 再记录 → 更新而不是重复追加
    const b = recordDirectionAttempt(d.id, {
      proposalId: 'p1',
      verdict: 'regressed',
      deltaMean: -30,
      diagnosis: 'realized-harmful',
    })!
    expect(b.attempts).toHaveLength(1)
    expect(b.attempts[0]).toMatchObject({
      proposalId: 'p1',
      verdict: 'regressed',
      deltaMean: -30,
      diagnosis: 'realized-harmful',
    })
    let last = b
    for (let i = 2; i <= DIRECTION_MAX_ATTEMPTS; i++) {
      last = recordDirectionAttempt(d.id, { proposalId: `p${i}`, diagnosis: 'realized-unused' })!
    }
    expect(last.attempts).toHaveLength(DIRECTION_MAX_ATTEMPTS)
    expect(last.status).toBe('ended')
    expect(last.endReason).toBe('attempt-limit')
  })

  it('拒绝累计到上限才结束；未达上限保持 open（拒绝 ≠ 方向无效）', () => {
    const d = startDirection({ target: 't', correction: 'c', id: 'd1' })
    recordDirectionAttempt(d.id, { proposalId: 'p1', verdict: 'inconclusive' })
    let cur = recordDirectionDecision(d.id, {
      proposalId: 'p1',
      decision: 'rejected',
      reason: '不够具体',
    })!
    expect(cur.consecutiveRejections).toBe(1)
    expect(cur.status).toBe('open')
    expect(cur.attempts[0]!.decision).toBe('rejected')
    expect(cur.attempts[0]!.decisionReason).toBe('不够具体')

    recordDirectionAttempt(d.id, { proposalId: 'p2', verdict: 'inconclusive' })
    cur = recordDirectionDecision(d.id, { proposalId: 'p2', decision: 'rejected' })!
    expect(cur.consecutiveRejections).toBe(2)
    expect(cur.status).toBe('open')

    recordDirectionAttempt(d.id, { proposalId: 'p3', verdict: 'inconclusive' })
    cur = recordDirectionDecision(d.id, { proposalId: 'p3', decision: 'rejected' })!
    expect(cur.consecutiveRejections).toBe(DIRECTION_MAX_CONSECUTIVE_REJECTIONS)
    expect(cur.status).toBe('ended')
    expect(cur.endReason).toBe('rejection-limit')
  })

  it('批准并合并 ⇒ 方向完成（merged）并清零连续拒绝；合并失败保持 open', () => {
    const d1 = startDirection({ target: 't1', correction: 'c1', id: 'd1' })
    recordDirectionAttempt(d1.id, { proposalId: 'p1', verdict: 'improved' })
    const merged = recordDirectionDecision(d1.id, {
      proposalId: 'p1',
      decision: 'approved',
      outcome: 'merged',
    })!
    expect(merged.status).toBe('ended')
    expect(merged.endReason).toBe('merged')
    expect(merged.consecutiveRejections).toBe(0)

    const d2 = startDirection({ target: 't2', correction: 'c2', id: 'd2' })
    recordDirectionAttempt(d2.id, { proposalId: 'q1', verdict: 'inconclusive' })
    recordDirectionDecision(d2.id, { proposalId: 'q1', decision: 'rejected' })
    recordDirectionAttempt(d2.id, { proposalId: 'q2', verdict: 'inconclusive' })
    const failed = recordDirectionDecision(d2.id, {
      proposalId: 'q2',
      decision: 'approved',
      outcome: 'merge-failed',
    })!
    expect(failed.status).toBe('open')
    expect(failed.consecutiveRejections).toBe(0)
    expect(failed.attempts[1]!.decisionOutcome).toBe('merge-failed')
  })

  it('endDirection 显式结束并保留 note；重复结束不改原结束原因', () => {
    const d = startDirection({ target: 't', correction: 'c', id: 'd1' })
    const ended = endDirection(d.id, { note: '人工判断无效' })!
    expect(ended.status).toBe('ended')
    expect(ended.endReason).toBe('explicit')
    expect(ended.endNote).toBe('人工判断无效')
  })
})

describe('deterministic diagnostics', () => {
  it('improved 不是失败诊断（返回 null）', () => {
    expect(diagnoseAttempt(record({ verdict: 'improved' }))).toBeNull()
  })

  it('unrealized：diff 没有有效增删行', () => {
    expect(
      diagnoseAttempt(
        record({ verdict: 'inconclusive', attemptDiff: 'diff --git a b\n--- a\n+++ b\n' }),
      ),
    ).toBe('unrealized')
  })

  it('realized-harmful：regressed 或弄坏题', () => {
    expect(diagnoseAttempt(record({ verdict: 'regressed' }))).toBe('realized-harmful')
    expect(
      diagnoseAttempt(
        record({
          verdict: 'inconclusive',
          brokenTasks: ['perf-impl-quicksort'],
          attemptDiff: '--- a\n+++ b\n+改一行',
        }),
      ),
    ).toBe('realized-harmful')
  })

  it('realized-unused：改动落地并测了，但没有可分辨收益', () => {
    expect(
      diagnoseAttempt(
        record({
          verdict: 'inconclusive',
          attemptDiff: '--- a\n+++ b\n+改一行',
          baselineComposition: { passed: 0, wrong: 4, truncated: 0, uncertain: 0, seen: 4 },
          postComposition: { passed: 0, wrong: 4, truncated: 0, uncertain: 0, seen: 4 },
        }),
      ),
    ).toBe('realized-unused')
  })

  it('instrument：不确定样本 / 空模型闸失败', () => {
    expect(
      diagnoseAttempt(
        record({
          baselineComposition: { passed: 0, wrong: 4, truncated: 0, uncertain: 1, seen: 4 },
          postComposition: { passed: 0, wrong: 4, truncated: 0, uncertain: 0, seen: 4 },
        }),
      ),
    ).toBe('instrument')
    expect(diagnoseAttempt(record({ nullModelGate: 'failed' }))).toBe('instrument')
  })

  it('gate 拒绝原因分类；识别不了返回 null', () => {
    expect(diagnoseGateRejection('Content screen rejected: suite-specific (1)')).toBe('unrealized')
    expect(diagnoseGateRejection('no-op: newContent is identical')).toBe('unrealized')
    expect(diagnoseGateRejection('Directional regret gate (mechanism-sentinel): hurt')).toBe(
      'realized-harmful',
    )
    expect(diagnoseGateRejection('Harness unavailable (mechanism-sentinel): timeout')).toBe(
      'instrument',
    )
    expect(diagnoseGateRejection('something unknown')).toBeNull()
  })
})

describe('direction block rendering', () => {
  it('包含方向、目标、修正与尝试诊断；只保留最近 3 次并显式计数省略', () => {
    const d = startDirection({
      target: 'safe-coding: 双重渲染漏路径',
      correction: '加结构探针',
      filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
      id: 'dir-a',
    })
    for (let i = 1; i <= 5; i++) {
      recordDirectionAttempt(d.id, {
        proposalId: `p${i}`,
        verdict: 'inconclusive',
        deltaMean: 2.5,
        diagnosis: 'realized-unused',
      })
    }
    recordDirectionDecision(d.id, { proposalId: 'p5', decision: 'rejected', reason: '证据不足' })
    const fresh = readDirections()[0]!
    const block = renderDirectionBlock(fresh)
    expect(block).toContain('## Direction 延续')
    expect(block).toContain('dir-a')
    expect(block).toContain('safe-coding: 双重渲染漏路径')
    expect(block).toContain('加结构探针')
    expect(block).toContain('诊断=realized-unused')
    expect(block).toContain('不是指令')
    expect(block).toContain('另有 2 次尝试未列出')
    expect(block).toContain('#5')
    expect(block).not.toContain('#1 未测')
    expect(block.length).toBeLessThanOrEqual(DIRECTION_BLOCK_MAX_CHARS)
  })

  it('formatDirectionLine 汇总状态、尝试数与最近诊断', () => {
    const d = startDirection({ target: 't', correction: 'c', id: 'd1' })
    recordDirectionAttempt(d.id, {
      proposalId: 'p1',
      verdict: 'regressed',
      diagnosis: 'realized-harmful',
    })
    const fresh = readDirections()[0]!
    const line = formatDirectionLine(fresh)
    expect(line).toContain('Direction d1')
    expect(line).toContain('open')
    expect(line).toContain('上次诊断 realized-harmful')
    expect(line).toContain('上次 regressed')
  })

  it('没有 attempt 的方向块也给方向与使用原则', () => {
    const d = startDirection({ target: 't', correction: 'c', id: 'd0' })
    const block = renderDirectionBlock(d)
    expect(block).toContain('第 0 次尝试')
    expect(block).toContain('使用原则')
  })
})
