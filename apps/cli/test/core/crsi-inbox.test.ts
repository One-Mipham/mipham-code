import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendSignals,
  readSignals,
  pendingLessonsMarkdown,
  refreshPendingLessons,
  findLessonsFile,
  readPendingLessons,
  pendingToInsights,
  insightsToSignals,
  splitLessonBlocks,
  readySignals,
  belowThresholdSignals,
  signalOccurrences,
  MIN_SIGNAL_OCCURRENCES,
  MAX_PENDING_LESSONS,
} from '../../src/core/crsi-inbox'
import type { CrsiSignal } from '../../src/core/crsi-producer'
import { revocationKeyForSignal } from '../../src/core/crsi-lesson-key'
import { loadRevoked } from '../../src/core/crsi-revocation'

function signal(
  category: string,
  title: string,
  severity = 'warning',
  occurrences?: number,
): CrsiSignal {
  return {
    category,
    title,
    severity,
    suggestion: `fix ${title}`,
    evidence: [`evidence: ${title}`],
    ...(occurrences !== undefined ? { occurrences } : {}),
  }
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'crsi-inbox-'))
})

const inbox = () => join(dir, 'signal-inbox.jsonl')
const pending = () => join(dir, 'pending-lessons.md')

describe('appendSignals —— 自动采集、幂等且计数', () => {
  it('按 category|title 去重，返回本次新增条数', () => {
    expect(appendSignals([signal('timeout', 'A'), signal('tool-params', 'B')], inbox())).toBe(2)

    // 同一信号再来一次不重复；新信号照收。
    expect(appendSignals([signal('timeout', 'A'), signal('search', 'C')], inbox())).toBe(1)
    expect(readSignals(inbox()).map((s) => s.title)).toEqual(['A', 'B', 'C'])
  })

  it('重复信号原地递增 occurrences，不新增行（返回 0 个新键）', () => {
    expect(appendSignals([signal('timeout', 'A')], inbox())).toBe(1)
    expect(appendSignals([signal('timeout', 'A')], inbox())).toBe(0)
    expect(appendSignals([signal('timeout', 'A')], inbox())).toBe(0)

    const signals = readSignals(inbox())
    expect(signals).toHaveLength(1)
    expect(signalOccurrences(signals[0]!)).toBe(3)
    expect(readFileSync(inbox(), 'utf-8').trim().split('\n')).toHaveLength(1)
  })

  it('旧记录没有 occurrences ⇒ 按 1 计（不是 0）', () => {
    writeFileSync(
      inbox(),
      JSON.stringify({
        category: 'timeout',
        title: 'old',
        severity: 'warning',
        suggestion: 's',
        evidence: [],
      }) + '\n',
      { mode: 0o600 },
    )
    expect(signalOccurrences(readSignals(inbox())[0]!)).toBe(1)
  })

  it('文件权限 0600 —— 信号里带工具错误原文', () => {
    appendSignals([signal('timeout', 'A')], inbox())
    expect(statSync(inbox()).mode & 0o777).toBe(0o600)
  })

  it('读侧跳过坏行，不让一行损坏拖垮整个收件箱', () => {
    appendSignals([signal('timeout', 'A')], inbox())
    writeFileSync(inbox(), `not json\n${readFileSync(inbox(), 'utf-8')}`, { mode: 0o600 })
    expect(readSignals(inbox()).map((s) => s.title)).toEqual(['A'])
  })

  it('收件箱不存在时读回空数组', () => {
    expect(readSignals(join(dir, 'nope.jsonl'))).toEqual([])
  })
})

describe('pendingLessonsMarkdown —— 派生视图（单次观测不渲染）', () => {
  it('已并入 lessons 的教训不再出现，其余按入箱顺序渲染', () => {
    const md = pendingLessonsMarkdown(
      [signal('timeout', 'A', 'warning', 2), signal('search', 'B', 'warning', 2)],
      '## timeout: A\n\n- 建议: 已并入\n',
      '2026-11-26T00:00:00.000Z',
    )
    expect(md).not.toContain('## timeout: A')
    expect(md).toContain('## search: B')
    expect(md).toContain('- 建议: fix B')
    expect(md).toContain('CRSI inbox (auto-collected)')
  })

  it('单次观测不渲染；达到门槛才渲染', () => {
    const md = pendingLessonsMarkdown(
      [signal('timeout', 'single'), signal('search', 'twice', 'warning', 2)],
      '',
      '2026-11-26T00:00:00.000Z',
    )
    expect(md).not.toContain('## timeout: single')
    expect(md).toContain('## search: twice')
  })

  it('声明 critical 的单次观测豁免门槛；档位缺席不豁免', () => {
    // 档位缺席在 normalizeLessonSeverity 里 fail-open 落 critical —— 豁免只能认**逐字声明**，
    // 否则「没人写过档位」会被读成「有人判过它紧急」，门槛对绝大多数信号失效。
    const declared: CrsiSignal = {
      category: 'timeout',
      title: 'declared',
      severity: 'critical',
      suggestion: 's',
      evidence: ['observed'],
    }
    const defaulted: CrsiSignal = {
      category: 'timeout',
      title: 'defaulted',
      suggestion: 's',
      evidence: ['observed'],
    }
    const md = pendingLessonsMarkdown([declared, defaulted], '', '2026-11-26T00:00:00.000Z')
    expect(md).toContain('## timeout: declared')
    expect(md).not.toContain('## timeout: defaulted')
  })

  it('显式 minOccurrences: 1 可让单次观测通过（人工/测试路径）', () => {
    const md = pendingLessonsMarkdown(
      [signal('timeout', 'single')],
      '',
      '2026-11-26T00:00:00.000Z',
      {
        minOccurrences: 1,
      },
    )
    expect(md).toContain('## timeout: single')
  })

  it('同一标题重复出现只渲染一次', () => {
    const md = pendingLessonsMarkdown(
      [signal('timeout', 'A', 'warning', 2), signal('timeout', 'A', 'warning', 2)],
      '',
      '2026-11-26T00:00:00.000Z',
    )
    expect(md.match(/## timeout: A/g)).toHaveLength(1)
  })

  it(`单次最多 ${MAX_PENDING_LESSONS} 条`, () => {
    const many = Array.from({ length: MAX_PENDING_LESSONS + 3 }, (_, i) =>
      signal('timeout', `T${i}`, 'warning', 2),
    )
    const md = pendingLessonsMarkdown(many, '', '2026-11-26T00:00:00.000Z')
    expect(md.match(/^## /gm)).toHaveLength(MAX_PENDING_LESSONS)
  })

  it('不渲染没有证据的教训 —— 一条可引用的证据是门槛', () => {
    const bare = { ...signal('tool-params', 'rm -rf', 'critical'), evidence: [] }
    const blank = { ...bare, evidence: ['  '] }

    expect(pendingLessonsMarkdown([bare], '', 'ts')).toBe('')
    expect(pendingLessonsMarkdown([blank], '', 'ts')).toBe('')
    // 控制组：同一条信号有证据时正常渲染。
    expect(
      pendingLessonsMarkdown([signal('tool-params', 'rm -rf', 'critical')], '', 'ts'),
    ).toContain('## tool-params: rm -rf')
  })

  it('不渲染用户已撤回的教训 —— 同内容改名也不行', () => {
    const s = signal('tool-params', 'rm -rf', 'critical')
    const revoked = new Set([revocationKeyForSignal(s)])

    expect(pendingLessonsMarkdown([s], '', 'ts', { revoked })).toBe('')
    // 控制组：没有撤回时同一条信号正常渲染。
    expect(pendingLessonsMarkdown([s], '', 'ts')).toContain('## tool-params: rm -rf')
  })

  it('没有新信号时产出空串（不是一段空壳 markdown）', () => {
    expect(pendingLessonsMarkdown([], '', '2026-11-26T00:00:00.000Z')).toBe('')
  })
})

describe('refreshPendingLessons —— 启动时自动生成，无需人操作', () => {
  function makeRepo(withLessons: string): string {
    const root = join(dir, 'repo')
    mkdirSync(join(root, 'apps', 'cli'), { recursive: true })
    writeFileSync(join(root, 'apps', 'cli', 'crsi-lessons.md'), withLessons)
    return root
  }

  // Revocation state lives under `miphamHome` in production; every test call must
  // point it at the temp dir, or the suite revokes lessons in the real CRSI ledger.
  const stateOpts = () => ({
    inboxPath: inbox(),
    pendingPath: pending(),
    revokedPath: join(dir, 'revoked.jsonl'),
    snapshotPath: join(dir, 'snapshot.json'),
  })

  it('把达到门槛的收件箱信号渲染成 pending；并入后再跑会收缩', () => {
    const root = makeRepo('# Lessons\n')
    appendSignals([signal('timeout', 'A')], inbox())
    appendSignals([signal('timeout', 'A')], inbox())
    appendSignals([signal('search', 'B')], inbox())
    appendSignals([signal('search', 'B')], inbox())

    const first = refreshPendingLessons(root, {
      ...stateOpts(),
      timestamp: '2026-11-26T00:00:00.000Z',
    })
    expect(first.total).toBe(2)
    expect(first.belowThreshold).toBe(0)
    expect(readPendingLessons(pending())).toContain('## timeout: A')

    // 人批准合并了 A：下一次启动重新派生，只剩 B。
    writeFileSync(
      join(root, 'apps', 'cli', 'crsi-lessons.md'),
      '# Lessons\n\n## timeout: A\n\n- 建议: 已并入\n',
    )
    const second = refreshPendingLessons(root, {
      ...stateOpts(),
      timestamp: '2026-11-26T00:00:00.000Z',
    })
    expect(second.total).toBe(1)
    expect(readPendingLessons(pending())).not.toContain('## timeout: A')
    expect(readPendingLessons(pending())).toContain('## search: B')
  })

  it('单次观测不进 pending；belowThreshold 计数（不是静默丢弃）', () => {
    const root = makeRepo('# Lessons\n')
    appendSignals([signal('timeout', 'A')], inbox())

    const result = refreshPendingLessons(root, {
      ...stateOpts(),
      timestamp: '2026-11-26T00:00:00.000Z',
    })
    expect(result.total).toBe(0)
    expect(result.belowThreshold).toBe(1)
    expect(readPendingLessons(pending())).not.toContain('## timeout: A')
  })

  it('删掉已并入的教训后，同一个信号不会再自动回填（user-revoked）', () => {
    const root = makeRepo('# Lessons\n\n## tool-params: rm -rf\n\n- 建议: 先确认目标\n')
    // The signal must carry the same suggestion the lesson was built from; the
    // revocation key is title + advice, so a different advice is a different lesson.
    const s = { ...signal('tool-params', 'rm -rf', 'critical'), suggestion: '先确认目标' }
    appendSignals([s], inbox())
    const opts = { ...stateOpts(), timestamp: '2026-11-26T00:00:00.000Z' }

    // 第一次：信号已并入 → 没有 pending；同时把 snapshot 种下。
    expect(refreshPendingLessons(root, opts).total).toBe(0)

    // 用户把这条教训删掉。
    writeFileSync(join(root, 'apps', 'cli', 'crsi-lessons.md'), '# Lessons\n')

    const after = refreshPendingLessons(root, opts)
    expect(after.total).toBe(0)
    expect(readPendingLessons(pending())).not.toContain('## tool-params: rm -rf')
    expect(loadRevoked(opts.revokedPath)).toEqual(new Set([revocationKeyForSignal(s)]))
  })

  // P2 的安全不变量：自动化的是**产出**，不是**合并**。刷新只读 lessons 文件做去重，
  // 任何自动路径都不许改它 —— 合并必须经过沙箱 + 人类批准。
  it('refresh 不碰 crsi-lessons.md（产出 ≠ 合并）', () => {
    const original = '# Lessons\n\n## 已有: 老教训\n'
    const root = makeRepo(original)
    appendSignals([signal('timeout', 'A')], inbox())
    refreshPendingLessons(root, stateOpts())

    expect(readFileSync(join(root, 'apps', 'cli', 'crsi-lessons.md'), 'utf-8')).toBe(original)
  })

  it('不在 mipham-code 仓库里（无 lessons 文件）⇒ 零产出，不写垃圾', () => {
    const result = refreshPendingLessons(dir, {
      ...stateOpts(),
    })
    expect(result.total).toBe(0)
    expect(existsSync(pending())).toBe(false)
  })

  it('findLessonsFile 从子目录向上找到仓库根', () => {
    const root = makeRepo('# Lessons\n')
    expect(findLessonsFile(join(root, 'apps', 'cli'))).toBe(
      join(root, 'apps', 'cli', 'crsi-lessons.md'),
    )
  })
})

describe('insightsToSignals / splitLessonBlocks', () => {
  it('insight 落盘为信号时保留 建议/证据/档位', () => {
    const signals = insightsToSignals([
      {
        category: 'timeout',
        description: 'Bash 失败: timeout',
        severity: 'critical',
        suggestion: '加 timeout',
        evidence: ['e1'],
        autoApplicable: true,
      },
    ])
    expect(signals).toEqual([
      {
        category: 'timeout',
        title: 'Bash 失败: timeout',
        severity: 'critical',
        suggestion: '加 timeout',
        evidence: ['e1'],
      },
    ])
  })

  it('splitLessonBlocks 按顶层 `## ` 切块，前言不混进教训', () => {
    const blocks = splitLessonBlocks('preamble\n\n## a: A\n\n- 建议: x\n\n## b: B\n\n- 建议: y\n')
    expect(blocks).toHaveLength(2)
    expect(blocks[0]!.trimEnd()).toBe('## a: A\n\n- 建议: x')
    expect(blocks[1]!.trimEnd()).toBe('## b: B\n\n- 建议: y')
  })
})

describe('readySignals / belowThresholdSignals —— 入库门槛的纯函数', () => {
  it('occurrences 缺席按 1 计；默认门槛 2', () => {
    const all = [
      signal('timeout', 'one'),
      signal('search', 'two', 'warning', 2),
      signal('tool-params', 'three', 'warning', 3),
    ]
    expect(MIN_SIGNAL_OCCURRENCES).toBe(2)
    expect(readySignals(all).map((s) => s.title)).toEqual(['two', 'three'])
    expect(belowThresholdSignals(all, '').map((s) => s.title)).toEqual(['one'])
  })

  it('belowThresholdSignals 排除已并入 lessons 的标题', () => {
    const all = [signal('timeout', 'one'), signal('search', 'two')]
    expect(belowThresholdSignals(all, '## timeout: one\n')).toEqual([all[1]])
  })

  it('声明 critical 的单次观测即为 ready，且不算 belowThreshold', () => {
    const declared: CrsiSignal = {
      category: 'timeout',
      title: 'crit',
      severity: 'critical',
      suggestion: '',
      evidence: [],
    }
    const defaulted: CrsiSignal = {
      category: 'timeout',
      title: 'default',
      suggestion: '',
      evidence: [],
    }
    const warning: CrsiSignal = signal('search', 'warn', 'warning')

    expect(readySignals([declared]).map((s) => s.title)).toEqual(['crit'])
    expect(readySignals([defaulted, warning])).toEqual([])
    expect(belowThresholdSignals([declared, defaulted, warning], '').map((s) => s.title)).toEqual([
      'default',
      'warn',
    ])
  })
})

describe('pendingToInsights', () => {
  it('收件箱信号可按 insight 形状喂回 /crsi propose（重启后仍能学习）', () => {
    const insights = pendingToInsights([signal('timeout', 'A', 'critical')])
    expect(insights).toEqual([
      {
        category: 'timeout',
        description: 'A',
        severity: 'critical',
        suggestion: 'fix A',
        evidence: ['evidence: A'],
        autoApplicable: true,
      },
    ])
  })
})
