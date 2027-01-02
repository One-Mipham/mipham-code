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
  findRepoLessonsFile,
  readPendingLessons,
  pendingToInsights,
  insightsToSignals,
  splitLessonBlocks,
  readySignals,
  belowThresholdSignals,
  signalOccurrences,
  MIN_SIGNAL_OCCURRENCES,
  MAX_PENDING_LESSONS,
  MAX_INBOX_STATS_ROWS,
  signalIncidentKeys,
  renderInboxReport,
  isHashAnchor,
  rankPendingSignals,
  signalPriorityScore,
  signalSpreadEntropy,
} from '../../src/core/crsi-inbox'
import { LESSONS_FILE, type CrsiSignal } from '../../src/core/crsi-producer'
import { revocationKeyForSignal } from '../../src/core/crsi-lesson-key'
import { loadRevoked } from '../../src/core/crsi-revocation'
import { validateProposalContent } from '../../src/core/crsi-screener'
import { loadPerformanceTasks } from '../../src/core/task-performance'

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

  it('newLessons 只统计相对上次 pending 文件的新候选（启动提示去重）', () => {
    const root = makeRepo('# Lessons\n')
    appendSignals([signal('timeout', 'A')], inbox())
    appendSignals([signal('timeout', 'A')], inbox())
    const first = refreshPendingLessons(root, {
      ...stateOpts(),
      timestamp: '2026-11-26T00:00:00.000Z',
    })
    expect(first.total).toBe(1)
    expect(first.newLessons).toBe(1)

    // 同一批候选换了时间戳再启动：总数还在，但没有新增提示。
    const second = refreshPendingLessons(root, {
      ...stateOpts(),
      timestamp: '2026-11-27T00:00:00.000Z',
    })
    expect(second.total).toBe(1)
    expect(second.newLessons).toBe(0)

    appendSignals([signal('search', 'B')], inbox())
    appendSignals([signal('search', 'B')], inbox())
    const third = refreshPendingLessons(root, {
      ...stateOpts(),
      timestamp: '2026-11-28T00:00:00.000Z',
    })
    expect(third.total).toBe(2)
    expect(third.newLessons).toBe(1)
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

  it('不在 mipham-code 仓库里且无信号 ⇒ 零产出，不创建 pending 或用户级 lessons', () => {
    const userLessons = join(dir, 'user', 'lessons.md')
    const result = refreshPendingLessons(dir, {
      ...stateOpts(),
      userLessonsPath: userLessons,
    })
    expect(result.total).toBe(0)
    expect(result.scope).toBe('user')
    expect(result.lessonsPath).toBe(userLessons)
    expect(existsSync(pending())).toBe(false)
    expect(existsSync(userLessons)).toBe(false)
  })

  it('不在 mipham-code 仓库里（安装版用户）⇒ 信号仍渲染成 pending，目标为用户级 lessons', () => {
    const userLessons = join(dir, 'user', 'lessons.md')
    appendSignals([signal('timeout', 'A')], inbox())
    appendSignals([signal('timeout', 'A')], inbox())
    const result = refreshPendingLessons(dir, {
      ...stateOpts(),
      userLessonsPath: userLessons,
      timestamp: '2026-11-26T00:00:00.000Z',
    })
    expect(result.total).toBe(1)
    expect(result.scope).toBe('user')
    expect(result.lessonsPath).toBe(userLessons)
    expect(readPendingLessons(pending())).toContain('## timeout: A')
    // 产出 ≠ 合并：用户级教训文件仍未被自动写入。
    expect(existsSync(userLessons)).toBe(false)
  })

  it('findLessonsFile 从子目录向上找到仓库根', () => {
    const root = makeRepo('# Lessons\n')
    expect(findRepoLessonsFile(join(root, 'apps', 'cli'))).toBe(
      join(root, 'apps', 'cli', 'crsi-lessons.md'),
    )
    expect(findLessonsFile(join(root, 'apps', 'cli'))).toBe(
      join(root, 'apps', 'cli', 'crsi-lessons.md'),
    )
  })

  it('findLessonsFile 无仓库文件时回退到存在的用户级 lessons', () => {
    const userLessons = join(dir, 'user-lessons.md')
    writeFileSync(userLessons, '# CRSI Lessons\n')
    expect(findLessonsFile(dir, { userPath: userLessons })).toBe(userLessons)
    expect(findLessonsFile(dir, { userPath: join(dir, 'missing.md') })).toBeNull()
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

describe('S1-8 独立事故证据（distinctTasks）', () => {
  it('appendSignals 记录 distinctTasks：无更细键时退回 category|title 规范化键，重复出现仍只算 1', () => {
    expect(appendSignals([signal('timeout', 'A')], inbox())).toBe(1)
    expect(appendSignals([signal('timeout', 'A')], inbox())).toBe(0)
    const s = readSignals(inbox())[0]!
    expect(s.occurrences).toBe(2)
    expect(s.distinctTasks).toEqual(['timeout: a'])
  })

  it('不同 taskIds 跨出现累计去重；相同 taskId 不重复计数', () => {
    const withTasks = (title: string, taskIds: string[]): CrsiSignal => ({
      ...signal('timeout', title),
      taskIds,
    })
    appendSignals([withTasks('A', ['task-1'])], inbox())
    appendSignals([withTasks('A', ['task-1'])], inbox())
    appendSignals([withTasks('A', ['task-2', 'task-3'])], inbox())
    const s = readSignals(inbox())[0]!
    expect(s.occurrences).toBe(3)
    expect(s.distinctTasks).toEqual(['task-1', 'task-2', 'task-3'])
  })

  it('有 problemKey 且无 taskIds 时用 problemKey；taskIds 优先于 problemKey', () => {
    const withPk: CrsiSignal = { ...signal('timeout', 'A'), problemKey: 'timeout: npm' }
    appendSignals([withPk], inbox())
    appendSignals([withPk], inbox())
    expect(readSignals(inbox())[0]!.distinctTasks).toEqual(['timeout: npm'])

    const second = join(dir, 'second.jsonl')
    appendSignals(
      [{ ...signal('timeout', 'B'), problemKey: 'timeout: npm', taskIds: ['perf-a'] }],
      second,
    )
    expect(readSignals(second)[0]!.distinctTasks).toEqual(['perf-a'])
  })

  it('旧记录没有 distinctTasks ⇒ 读出缺席；再次出现时开始累计（不回填旧出现）', () => {
    writeFileSync(
      inbox(),
      JSON.stringify({
        category: 'timeout',
        title: 'old',
        severity: 'warning',
        suggestion: 's',
        evidence: [],
        occurrences: 4,
      }) + '\n',
      { mode: 0o600 },
    )
    expect('distinctTasks' in readSignals(inbox())[0]!).toBe(false)
    appendSignals([signal('timeout', 'old')], inbox())
    const s = readSignals(inbox())[0]!
    expect(s.occurrences).toBe(5)
    expect(s.distinctTasks).toEqual(['timeout: old'])
  })

  it('门槛与逐字 critical 豁免不变：distinctTasks 不参与入库判断', () => {
    const oneKey = (title: string, occurrences: number, critical = false): CrsiSignal => ({
      ...signal('timeout', title, critical ? 'critical' : 'warning', occurrences),
      distinctTasks: ['only-one'],
    })
    expect(readySignals([oneKey('two', 2)])).toHaveLength(1)
    expect(readySignals([oneKey('one', 1)])).toHaveLength(0)
    expect(readySignals([oneKey('crit', 1, true)])).toHaveLength(1)
  })

  it('signalIncidentKeys 的优先级与空值处理', () => {
    expect(signalIncidentKeys({ ...signal('timeout', 'A'), taskIds: [' t1 ', 't1', ''] })).toEqual([
      't1',
    ])
    expect(
      signalIncidentKeys({ ...signal('timeout', 'A'), problemKey: '  timeout: pk  ' }),
    ).toEqual(['timeout: pk'])
    expect(signalIncidentKeys(signal('timeout', 'A'))).toEqual(['timeout: a'])
  })

  it('readSignals 解析 taskIds / problemKey / distinctTasks 并过滤非法项', () => {
    writeFileSync(
      inbox(),
      JSON.stringify({
        category: 'timeout',
        title: 'A',
        suggestion: 's',
        evidence: [],
        problemKey: ' timeout: a ',
        taskIds: ['t1', 3, '  ', 't2'],
        distinctTasks: ['t1', 't1', '', 't2'],
      }) + '\n',
      { mode: 0o600 },
    )
    const s = readSignals(inbox())[0]!
    expect(s.problemKey).toBe('timeout: a')
    expect(s.taskIds).toEqual(['t1', 't2'])
    expect(s.distinctTasks).toEqual(['t1', 't2'])
  })

  it('insightsToSignals / pendingToInsights 透传 problemKey 与 taskIds（缺席不写键）', () => {
    const sig = insightsToSignals([
      {
        category: 'timeout',
        description: 'D',
        severity: 'warning',
        suggestion: 'S',
        evidence: ['e'],
        autoApplicable: true,
        problemKey: 'pk',
        taskIds: ['t1'],
      },
    ])[0]!
    expect(sig.problemKey).toBe('pk')
    expect(sig.taskIds).toEqual(['t1'])
    const ins = pendingToInsights([sig])[0]!
    expect(ins.problemKey).toBe('pk')
    expect(ins.taskIds).toEqual(['t1'])
  })

  it('pendingLessonsMarkdown 渲染 distinctTasks 行；缺席的旧信号不出现该行', () => {
    const withDistinct: CrsiSignal = {
      ...signal('timeout', 'A', 'warning', 2),
      distinctTasks: ['task-1', 'task-2'],
    }
    const without: CrsiSignal = signal('search', 'B', 'warning', 2)
    const md = pendingLessonsMarkdown([withDistinct, without], '', '2026-12-18T00:00:00.000Z')
    expect(md).toContain('- 独立事故 (distinctTasks): 2（task-1, task-2）')
    const withoutLines = md.split('## search: B')[1]!
    expect(withoutLines).not.toContain('distinctTasks')
  })

  it('pendingLessonsMarkdown 对超过 5 个去重键显示前 5 个与省略号', () => {
    const many: CrsiSignal = {
      ...signal('timeout', 'A', 'warning', 2),
      distinctTasks: ['k1', 'k2', 'k3', 'k4', 'k5', 'k6'],
    }
    const md = pendingLessonsMarkdown([many], '', 'ts')
    expect(md).toContain('- 独立事故 (distinctTasks): 6（k1, k2, k3, k4, k5 …）')
  })
})

describe('内容闸兼容：pending 教训不携带基准标识与判题私有片段', () => {
  it('distinctTasks 的基准题 id 与含任务 id 的证据不进入教训文本，且整体过内容闸', () => {
    const taskId = loadPerformanceTasks({ pool: 'all' })[0]!.id
    const sig: CrsiSignal = {
      category: 'validation',
      title: '外部输入契约',
      severity: 'warning',
      suggestion: '在 safe-coding 规则中补充外部输入契约',
      evidence: [`${taskId} baseline 0/1`, 'off 臂失败 2 道 gate 题'],
      distinctTasks: [taskId, 'other-incident-key'],
      occurrences: 2,
    }
    const md = pendingLessonsMarkdown([sig], '', '2026-12-25T00:00:00.000Z')
    expect(md).not.toContain(taskId)
    expect(md).toContain('- 独立事故 (distinctTasks): 2')
    // 安全证据行照常保留（不是一刀切丢证据），只省略触发内容闸的那一行
    expect(md).toContain('- off 臂失败 2 道 gate 题')
    expect(md).toContain('另有 1 条原始证据含内容闸敏感片段')
    expect(md).toContain('signal-inbox.jsonl')

    const original = '# CRSI Lessons\n'
    const newContent = `${original.trimEnd()}\n\n${md}`
    expect(
      validateProposalContent({ filePath: LESSONS_FILE, newContent, originalContent: original }),
    ).toBeNull()
  })

  it('安全证据与安全键仍按原样渲染（不是一刀切删证据）', () => {
    const sig: CrsiSignal = {
      ...signal('timeout', '安全键', 'warning', 2),
      evidence: ['通用观察行'],
      distinctTasks: ['safe-key-a'],
    }
    const md = pendingLessonsMarkdown([sig], '', '2026-12-25T00:00:00.000Z')
    expect(md).toContain('- 通用观察行')
    expect(md).toContain('（safe-key-a）')
  })
})

describe('renderInboxReport（/crsi stats 只读段）', () => {
  it('空收件箱渲染空态与只读脚注', () => {
    const out = renderInboxReport([])
    expect(out).toContain('### 信号收件箱（只读 · 独立事故证据）')
    expect(out).toContain('暂无收件箱信号')
    expect(out).toContain('门槛（≥2 次复现）与逐字 critical 豁免不变')
  })

  it('汇总结论、逐信号 occurrences/distinctTasks 与状态', () => {
    const signals: CrsiSignal[] = [
      { ...signal('timeout', 'A', 'warning', 3), distinctTasks: ['task-a', 'task-b'] },
      { ...signal('search', 'B', 'critical', 1) },
    ]
    const out = renderInboxReport(signals)
    expect(out).toContain(
      '信号 2 条：ready 2 · belowThreshold 0 · 带 distinctTasks 1 · 缺 distinctTasks 1（未测得，不当作 0）',
    )
    expect(out).toContain('[timeout] A: occurrences 3 · distinctTasks 2（task-a, task-b） · ready')
    expect(out).toContain('[search] B: occurrences 1 · distinctTasks 未测得 · ready')
  })

  it('distinctTasks 超过 3 个键时截断显示并省略，超过 10 条信号时报告余量', () => {
    const many = Array.from({ length: MAX_INBOX_STATS_ROWS + 2 }, (_, i) => ({
      ...signal('timeout', `S${i}`, 'warning', 2),
      distinctTasks: ['k1', 'k2', 'k3', 'k4'],
    }))
    const out = renderInboxReport(many)
    expect(out).toContain('distinctTasks 4（k1, k2, k3 …）')
    expect(out).toContain(`另有 2 条信号未列出`)
    expect(out.match(/^- \[/gm)).toHaveLength(MAX_INBOX_STATS_ROWS)
  })
})

describe('E7 分歧/熵感知的信号优先级（--pending 排序 + 20% 哈希锚；只读排序、门槛不变）', () => {
  it('独立事故熵：distinctTasks 缺席 = null（未测得），1 个 = 0，4 个 = 2 bits', () => {
    expect(signalSpreadEntropy(signal('timeout', 'A', 'warning', 2))).toBeNull()
    expect(
      signalSpreadEntropy({ ...signal('timeout', 'A', 'warning', 2), distinctTasks: [] }),
    ).toBe(0)
    expect(
      signalSpreadEntropy({ ...signal('timeout', 'A', 'warning', 2), distinctTasks: ['t1'] }),
    ).toBe(0)
    expect(
      signalSpreadEntropy({
        ...signal('timeout', 'A', 'warning', 2),
        distinctTasks: ['t1', 't2', 't3', 't4'],
      }),
    ).toBe(2)
  })

  it('优先级分数：严重度、复现次数、事故熵、证据分歧度都参与；缺席熵不冒充高熵', () => {
    const base = signal('timeout', 'A', 'warning', 2)
    const critical = { ...base, severity: 'critical' }
    const moreOccurrences = { ...base, occurrences: 8 }
    const spread = { ...base, distinctTasks: ['t1', 't2', 't3', 't4'] }
    const moreEvidence = { ...base, evidence: ['e1', 'e2', 'e3'] }
    expect(signalPriorityScore(critical)).toBeGreaterThan(signalPriorityScore(base))
    expect(signalPriorityScore(moreOccurrences)).toBeGreaterThan(signalPriorityScore(base))
    expect(signalPriorityScore(spread)).toBeGreaterThan(signalPriorityScore(base))
    expect(signalPriorityScore(moreEvidence)).toBeGreaterThan(signalPriorityScore(base))
    // 缺席 distinctTasks 不加熵分（不当作 0 已测得，也不当作高熵）
    expect(signalPriorityScore({ ...base, distinctTasks: ['t1'] })).toBe(signalPriorityScore(base))
  })

  it('pendingLessonsMarkdown 按优先级排序（不是入箱顺序），门槛不变', () => {
    const low = signal('search', 'low', 'warning', 2)
    const high = { ...signal('timeout', 'high', 'critical', 5), evidence: ['e1', 'e2', 'e3'] }
    const single = signal('tool-params', 'single', 'warning', 1)
    const md = pendingLessonsMarkdown([low, single, high], '', 'ts')
    expect(md.indexOf('## timeout: high')).toBeLessThan(md.indexOf('## search: low'))
    expect(md).not.toContain('## tool-params: single')
  })

  it('hash 锚 ~20% 且确定性：同名同键结果稳定', () => {
    const signals = Array.from({ length: 200 }, (_, i) =>
      signal('timeout', `H${String(i).padStart(3, '0')}`, 'warning', 2),
    )
    const anchors = signals.filter(isHashAnchor)
    expect(anchors.length).toBeGreaterThan(20)
    expect(anchors.length).toBeLessThan(70)
    // 确定性：重复调用结果逐项相同
    expect(signals.map(isHashAnchor)).toEqual(signals.map(isHashAnchor))
  })

  it('rankPendingSignals 保留 20% 哈希锚槽位（低分锚也能进前 max 条），输出仍按分数排序', () => {
    // 构造 15 个非锚高分信号 + 5 个锚低分信号（哈希由 category::title 决定，测试里确定性挑选）
    const nonAnchors: Array<{ s: CrsiSignal; seed: number }> = []
    const anchors: Array<{ s: CrsiSignal; seed: number }> = []
    let seed = 0
    while (nonAnchors.length < 15 || anchors.length < 5) {
      const s = signal('e7', `K${seed}`, 'warning', 1)
      if (isHashAnchor(s)) {
        if (anchors.length < 5) anchors.push({ s, seed })
      } else if (nonAnchors.length < 15) {
        nonAnchors.push({ s, seed })
      }
      seed++
    }
    const candidates: CrsiSignal[] = [
      ...nonAnchors.map(({ s, seed: n }) => ({
        ...s,
        occurrences: 20 + n,
        evidence: ['e1', 'e2', 'e3'],
      })),
      ...anchors.map(({ s }) => ({ ...s, occurrences: 2 })),
    ]
    const ranked = rankPendingSignals(candidates, 10)
    expect(ranked).toHaveLength(10)
    const chosenAnchor = ranked.filter((r) => r.anchor)
    expect(chosenAnchor).toHaveLength(2)
    // 选中的 2 个锚来自低分锚，而 8 个非锚来自高分池
    expect(ranked.filter((r) => !r.anchor)).toHaveLength(8)
    expect(ranked.every((r, i) => i === 0 || ranked[i - 1]!.score >= r.score)).toBe(true)
    // 锚标识可复核
    for (const r of ranked) expect(r.anchor).toBe(isHashAnchor(r.signal))
  })

  it('小列表（<5）不占锚槽位；max 小于列表时仍按分数截断', () => {
    const a = signal('timeout', 'A', 'critical', 2)
    const b = signal('search', 'B', 'warning', 2)
    const ranked = rankPendingSignals([b, a], 2)
    expect(ranked.map((r) => r.signal.title)).toEqual(['A', 'B'])
    const rankedOne = rankPendingSignals([b, a], 1)
    expect(rankedOne.map((r) => r.signal.title)).toEqual(['A'])
  })

  it('/crsi stats 收件箱段说明排序只读且门槛不变', () => {
    const out = renderInboxReport([signal('timeout', 'A', 'warning', 2)])
    expect(out).toContain('排序（只读）')
    expect(out).toContain('20% 哈希随机锚')
    expect(out).toContain('门槛不变')
  })
})
