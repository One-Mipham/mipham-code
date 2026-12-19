import { describe, it, expect, beforeEach, vi } from 'vitest'
import { rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-crsi-direction-gaps` }
})

import {
  DIRECTION_BLOCK_MAX_CHARS,
  DIRECTION_MAX_ATTEMPTS,
  DIRECTION_MAX_CONSECUTIVE_REJECTIONS,
  deterministicDirectionId,
  diagnoseAttempt,
  diagnoseGateRejection,
  directionsPath,
  endDirection,
  ensureOpenDirection,
  findOpenDirection,
  formatDirectionLine,
  readDirections,
  recordDirectionAttempt,
  recordDirectionDecision,
  renderDirectionBlock,
  startDirection,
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

describe('directions ledger 读取与查找边界', () => {
  it('文件不存在返回空；坏行/空行/null/缺 id 跳过；同 id 最后一行胜出', () => {
    expect(readDirections()).toEqual([])
    const path = directionsPath()
    mkdirSync(dirname(path), { recursive: true })
    const d1 = startDirection({
      target: 't',
      correction: 'c',
      id: 'd1',
      now: '2026-01-01T00:00:00Z',
    })
    writeFileSync(
      path,
      [
        JSON.stringify(d1),
        'not json',
        '',
        'null',
        '[]',
        JSON.stringify({ target: 'no-id' }),
        JSON.stringify({ ...d1, correction: 'newer' }),
      ].join('\n'),
    )
    const got = readDirections()
    expect(got).toHaveLength(1)
    expect(got[0]!.correction).toBe('newer')
  })

  it('startDirection 缺省 filePath 不写键；随机 id 形如 dir-xxxxxxxx；落盘以换行结束', () => {
    const d = startDirection({
      target: 't',
      correction: 'c',
      now: '2026-01-01T00:00:00Z',
    })
    expect(d.id).toMatch(/^dir-[0-9a-f]{8}$/)
    expect('filePath' in d).toBe(false)
    expect(d.createdAt).toBe('2026-01-01T00:00:00Z')
    expect(d.updatedAt).toBe(d.createdAt)
    expect(readDirections().map((x) => x.id)).toEqual([d.id])
  })

  it('findOpenDirection 忽略 ended，filePath 缺省匹配任意文件，给定则严格相等，并取 updatedAt 最新', () => {
    const a = startDirection({
      target: 't',
      correction: 'a',
      filePath: 'a',
      id: 'a',
      now: '2026-01-01T00:00:00Z',
    })
    const b = startDirection({
      target: 't',
      correction: 'b',
      filePath: 'b',
      id: 'b',
      now: '2026-01-02T00:00:00Z',
    })
    startDirection({
      target: 't',
      correction: 'nf',
      id: 'nf',
      now: '2026-01-03T00:00:00Z',
    })
    const all = readDirections()
    expect(findOpenDirection(all, 't')?.id).toBe('nf')
    expect(findOpenDirection(all, 't', 'a')?.id).toBe('a')
    expect(findOpenDirection(all, 't', 'missing')).toBeUndefined()
    expect(findOpenDirection(all, 'other')).toBeUndefined()
    endDirection(a.id)
    expect(findOpenDirection(readDirections(), 't', 'a')).toBeUndefined()
    expect(findOpenDirection(readDirections(), 't', 'b')?.id).toBe('b')
    void b
  })

  it('ensureOpenDirection 无 filePath 时沿用同 target 的 open 方向；否则新建', () => {
    const open = startDirection({
      target: 't',
      correction: 'orig',
      id: 'open',
      now: '2026-01-01T00:00:00Z',
    })
    expect(ensureOpenDirection({ target: 't', correction: 'different' }).id).toBe(open.id)
    const created = ensureOpenDirection({ target: 'new', correction: 'c', id: 'made' })
    expect(created.id).toBe('made')
    expect(readDirections()).toHaveLength(2)
  })
})

describe('recordDirectionAttempt / recordDirectionDecision 边界', () => {
  it('未知 direction 返回 null', () => {
    expect(recordDirectionAttempt('missing', { proposalId: 'p' })).toBeNull()
    expect(recordDirectionDecision('missing', { proposalId: 'p', decision: 'approved' })).toBeNull()
    expect(endDirection('missing')).toBeNull()
  })

  it('更新 attempt 保留之前的 decision 字段；新 attempt 仅带有值字段', () => {
    const d = startDirection({ target: 't', correction: 'c', id: 'd1' })
    recordDirectionAttempt(d.id, { proposalId: 'p1', verdict: 'inconclusive' })
    recordDirectionDecision(d.id, { proposalId: 'p1', decision: 'rejected', reason: '理由' })
    const updated = recordDirectionAttempt(d.id, {
      proposalId: 'p1',
      verdict: 'improved',
      now: '2026-02-01T00:00:00Z',
    })!
    expect(updated.attempts[0]).toMatchObject({
      proposalId: 'p1',
      verdict: 'improved',
      decision: 'rejected',
      decisionReason: '理由',
      timestamp: '2026-02-01T00:00:00Z',
    })
    expect('deltaMean' in updated.attempts[0]!).toBe(false)
    expect('diagnosis' in updated.attempts[0]!).toBe(false)
  })

  it('达到 attempt 上限后保持 ended 且不再被结束逻辑覆盖', () => {
    const d = startDirection({ target: 't', correction: 'c', id: 'd1' })
    let cur = d
    for (let i = 1; i <= DIRECTION_MAX_ATTEMPTS; i++) {
      cur = recordDirectionAttempt(d.id, { proposalId: `p${i}` })!
    }
    expect(cur.status).toBe('ended')
    expect(cur.endReason).toBe('attempt-limit')
    const afterEnd = recordDirectionDecision(d.id, {
      proposalId: 'p1',
      decision: 'approved',
      outcome: 'merged',
    })!
    // merged 分支无条件 finish：已有结束方向会被改写为 merged
    expect(afterEnd.endReason).toBe('merged')
  })

  it('决策缺失对应 attempt 时补一条；reason 去空白并截断 200，空白 reason 不写', () => {
    const d = startDirection({ target: 't', correction: 'c', id: 'd1' })
    const long = '  ' + 'x'.repeat(250) + '  '
    const cur = recordDirectionDecision(d.id, {
      proposalId: 'ghost',
      decision: 'rejected',
      reason: long,
      now: '2026-03-01T00:00:00Z',
    })!
    expect(cur.attempts).toHaveLength(1)
    expect(cur.attempts[0]).toMatchObject({
      proposalId: 'ghost',
      decision: 'rejected',
      decisionReason: 'x'.repeat(200),
      timestamp: '2026-03-01T00:00:00Z',
    })
    recordDirectionAttempt(d.id, { proposalId: 'p2' })
    const blank = recordDirectionDecision(d.id, {
      proposalId: 'p2',
      decision: 'approved',
      outcome: 'merge-failed',
      reason: '   ',
    })!
    const p2 = blank.attempts.find((a) => a.proposalId === 'p2')!
    expect('decisionReason' in p2).toBe(false)
    expect(p2.decisionOutcome).toBe('merge-failed')
    expect(blank.consecutiveRejections).toBe(0)
  })

  it('拒绝达到上限后已结束方向不会重复改 endReason；随后批准合并清零拒绝', () => {
    const d = startDirection({ target: 't', correction: 'c', id: 'd1' })
    for (let i = 1; i <= DIRECTION_MAX_CONSECUTIVE_REJECTIONS; i++) {
      recordDirectionDecision(d.id, { proposalId: `p${i}`, decision: 'rejected' })
    }
    const cur = readDirections()[0]!
    expect(cur.status).toBe('ended')
    expect(cur.endReason).toBe('rejection-limit')
    const more = recordDirectionDecision(d.id, { proposalId: 'p4', decision: 'rejected' })!
    expect(more.consecutiveRejections).toBe(DIRECTION_MAX_CONSECUTIVE_REJECTIONS + 1)
    expect(more.endReason).toBe('rejection-limit')
    const ok = recordDirectionDecision(d.id, {
      proposalId: 'p5',
      decision: 'approved',
      outcome: 'merge-failed',
    })!
    expect(ok.consecutiveRejections).toBe(0)
    expect(ok.status).toBe('ended')
  })

  it('endDirection：自定义 reason、note 去空白截断 200、空 note 不写，重复结束不改原因', () => {
    const d = startDirection({ target: 't', correction: 'c', id: 'd1' })
    const first = endDirection(d.id, {
      reason: 'attempt-limit',
      note: '  ' + 'n'.repeat(250) + '  ',
      now: '2026-04-01T00:00:00Z',
    })!
    expect(first.endReason).toBe('attempt-limit')
    expect(first.endNote).toBe('n'.repeat(200))
    expect(first.endedAt).toBe('2026-04-01T00:00:00Z')
    const second = endDirection(d.id, {
      reason: 'merged',
      note: 'later',
      now: '2026-05-01T00:00:00Z',
    })!
    expect(second.endReason).toBe('attempt-limit')
    expect(second.endNote).toBe('n'.repeat(200))
    expect(second.endedAt).toBe('2026-04-01T00:00:00Z')
    expect(second.updatedAt).toBe('2026-05-01T00:00:00Z')

    const d2 = startDirection({ target: 't2', correction: 'c2', id: 'd2' })
    const noNote = endDirection(d2.id, { note: '   ' })!
    expect('endNote' in noNote).toBe(false)
  })
})

describe('diagnoseAttempt / diagnoseGateRejection 边界', () => {
  it('improved 总是 null；无有效 diff 的 regressed 仍判 unrealized（顺序）', () => {
    expect(
      diagnoseAttempt(record({ verdict: 'improved', brokenTasks: ['x'], nullModelGate: 'failed' })),
    ).toBeNull()
    expect(
      diagnoseAttempt(
        record({ verdict: 'regressed', attemptDiff: 'diff --git a b\nindex 1\n--- a\n+++ b\n' }),
      ),
    ).toBe('unrealized')
  })

  it('attemptDiff 只在出现 + / - 内容行时算有效（+++ / --- 头忽略）', () => {
    expect(diagnoseAttempt(record({ attemptDiff: '+++ b\n--- a\n+ x' }))).toBe('realized-unused')
    expect(diagnoseAttempt(record({ attemptDiff: '+++ b\n--- a\n-' }))).toBe('realized-unused')
    expect(diagnoseAttempt(record({ attemptDiff: '+only' }))).toBe('realized-unused')
    expect(diagnoseAttempt(record({ attemptDiff: '+++ b\n--- a' }))).toBe('unrealized')
    expect(diagnoseAttempt(record({ attemptDiff: '' }))).toBe('unrealized')
  })

  it('attemptDiff 缺席时不猜 unrealized；空 brokenTasks 不算 harmful', () => {
    expect(diagnoseAttempt(record({ verdict: 'inconclusive', attemptDiff: undefined }))).toBe(
      'realized-unused',
    )
    expect(
      diagnoseAttempt(record({ verdict: 'inconclusive', brokenTasks: [], attemptDiff: '+x' })),
    ).toBe('realized-unused')
  })

  it('nullModelGate failed 即使 route 非 instrument 也判 instrument', () => {
    expect(
      diagnoseAttempt(
        record({
          nullModelGate: 'failed',
          baselineComposition: { passed: 1, wrong: 1, truncated: 0, uncertain: 0, seen: 2 },
          postComposition: { passed: 1, wrong: 1, truncated: 0, uncertain: 0, seen: 2 },
        }),
      ),
    ).toBe('instrument')
  })

  it('gate 拒绝原因覆盖全部模式与大小写', () => {
    expect(diagnoseGateRejection('INSTRUMENT failure')).toBe('instrument')
    expect(diagnoseGateRejection('不可测')).toBe('instrument')
    expect(diagnoseGateRejection('Anchor Regression')).toBe('realized-harmful')
    expect(diagnoseGateRejection('reward regression')).toBe('realized-harmful')
    for (const s of [
      'sandbox tests failed',
      'Content Screen',
      'protected path',
      'out of scope',
      'frontmatter broken',
      'no-op change',
      'empty proposal',
      'blast radius too large',
      'merge convergence failed',
      'component mismatch',
      'apply failed',
    ]) {
      expect(diagnoseGateRejection(s), s).toBe('unrealized')
    }
    expect(diagnoseGateRejection('unknown reason')).toBeNull()
  })
})

describe('renderDirectionBlock / formatDirectionLine / deterministic id 细节', () => {
  it('ended 状态与无 filePath 行；只剩 3 条时无省略行，尝试序号从正确偏移起', () => {
    const d = startDirection({ target: 't', correction: 'c', id: 'd1' })
    for (let i = 1; i <= 3; i++) recordDirectionAttempt(d.id, { proposalId: `p${i}` })
    const open = readDirections()[0]!
    const block = renderDirectionBlock(open)
    expect(block).not.toContain('目标文件')
    expect(block).not.toContain('另有')
    expect(block).toContain('- #1 未测 决定=待定')
    expect(block).toContain('- #3 未测 决定=待定')
    expect(block).toContain('open（第 3 次尝试；连续拒绝 0/3）')

    endDirection(d.id, { reason: 'rejection-limit' })
    const endedBlock = renderDirectionBlock(readDirections()[0]!)
    expect(endedBlock).toContain('状态 ended(rejection-limit)')
  })

  it('尝试行完整渲染 delta 符号、诊断、四种决定形态与理由截断 80', () => {
    const d = startDirection({
      target: 't',
      correction: 'c',
      filePath: 'f.md',
      id: 'd1',
    })
    recordDirectionAttempt(d.id, {
      proposalId: 'p1',
      verdict: 'improved',
      deltaMean: 2.5,
      diagnosis: 'realized-unused',
    })
    recordDirectionDecision(d.id, {
      proposalId: 'p1',
      decision: 'approved',
      outcome: 'merged',
      reason: 'r'.repeat(100),
    })
    recordDirectionAttempt(d.id, { proposalId: 'p2', verdict: 'regressed', deltaMean: -30 })
    recordDirectionDecision(d.id, { proposalId: 'p2', decision: 'approved' })
    recordDirectionAttempt(d.id, { proposalId: 'p3', verdict: 'inconclusive', deltaMean: 0 })
    recordDirectionDecision(d.id, { proposalId: 'p3', decision: 'rejected' })
    const block = renderDirectionBlock(readDirections()[0]!)
    expect(block).toContain('- 目标文件: f.md')
    expect(block).toContain(
      `- #1 improved delta=+2.5 诊断=realized-unused 决定=批准(已合并)（${'r'.repeat(80)}）`,
    )
    expect(block).not.toContain('r'.repeat(81))
    expect(block).toContain('- #2 regressed delta=-30.0 决定=批准')
    expect(block).toContain('- #3 inconclusive delta=+0.0 决定=拒绝')
  })

  it('方向块超过 2000 字符时截断并以标记结尾', () => {
    const d = startDirection({ target: 't', correction: 'x'.repeat(3000), id: 'd1' })
    const block = renderDirectionBlock(d)
    expect(block.length).toBeLessThanOrEqual(DIRECTION_BLOCK_MAX_CHARS)
    expect(block.endsWith('…（已截断）')).toBe(true)
    expect(block).toContain('## Direction 延续')
  })

  it('formatDirectionLine：0 次尝试无上次、ended 缺省 explicit、只有 verdict 或只有诊断', () => {
    const d = startDirection({ target: 't', correction: 'c', id: 'd1' })
    expect(formatDirectionLine(d)).toBe('🧭 Direction d1: open（连续拒绝 0/3） · 0 次尝试')
    endDirection(d.id)
    expect(formatDirectionLine(readDirections()[0]!)).toBe(
      '🧭 Direction d1: ended(explicit) · 0 次尝试',
    )
    recordDirectionAttempt(d.id, { proposalId: 'p1', verdict: 'improved' })
    expect(formatDirectionLine(readDirections()[0]!)).toBe(
      '🧭 Direction d1: ended(explicit) · 1 次尝试 · 上次 improved',
    )
    recordDirectionAttempt(d.id, { proposalId: 'p2', diagnosis: 'unrealized' })
    expect(formatDirectionLine(readDirections()[0]!)).toBe(
      '🧭 Direction d1: ended(explicit) · 2 次尝试 · 上次诊断 unrealized',
    )
  })

  it('deterministicDirectionId 稳定、8 位十六进制，目标或修正不同即不同（用 NUL 分隔）', () => {
    const a = deterministicDirectionId('a', 'b')
    expect(a).toMatch(/^dir-[0-9a-f]{8}$/)
    expect(deterministicDirectionId('a', 'b')).toBe(a)
    expect(deterministicDirectionId('b', 'a')).not.toBe(a)
    expect(deterministicDirectionId('ab', 'c')).not.toBe(deterministicDirectionId('a', 'bc'))
  })
})
