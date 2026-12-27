import { describe, it, expect, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  HASH_ANCHOR_DENOMINATOR,
  MAX_INBOX_STATS_ROWS,
  MAX_PENDING_LESSONS,
  MIN_SIGNAL_OCCURRENCES,
  appendSignals,
  belowThresholdSignals,
  belowThresholdStartupNotice,
  clearSignals,
  loadIgnoredSignalKeys,
  recordIgnoredSignals,
  refreshPendingLessons,
  signalKey,
  isDeclaredCritical,
  isHashAnchor,
  meetsSignalThreshold,
  pendingLessonsMarkdown,
  rankPendingSignals,
  readSignals,
  readySignals,
  renderInboxReport,
  signalIncidentKeys,
  signalOccurrences,
  signalPriorityHash,
  signalPriorityScore,
  signalSpreadEntropy,
} from '../../src/core/crsi-inbox'
import { revocationKeyForSignal } from '../../src/core/crsi-lesson-key'
import type { CrsiSignal } from '../../src/core/crsi-producer'

const sig = (over: Partial<CrsiSignal> = {}): CrsiSignal => ({
  category: 'timeout',
  title: 'Bash 超时',
  suggestion: '加 timeout',
  evidence: ['e1'],
  ...over,
})

const dirs: string[] = []
function tmpFile(name = 'inbox.jsonl'): string {
  const d = mkdtempSync(join(tmpdir(), 'crsi-inbox-gaps-'))
  dirs.push(d)
  return join(d, name)
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('信号门槛与发生次数细项', () => {
  it('occurrences 缺省为 1；显式 0 原样返回 0；meetsSignalThreshold 按阈值比较', () => {
    expect(signalOccurrences(sig())).toBe(1)
    expect(signalOccurrences(sig({ occurrences: 0 }))).toBe(0)
    expect(meetsSignalThreshold(sig({ occurrences: 1 }))).toBe(false)
    expect(meetsSignalThreshold(sig({ occurrences: 2 }))).toBe(true)
    expect(meetsSignalThreshold(sig({ occurrences: 2 }), 3)).toBe(false)
    expect(meetsSignalThreshold(sig({ occurrences: 0 }), 0)).toBe(true)
    expect(meetsSignalThreshold(sig({ occurrences: 1, severity: 'critical' }), 99)).toBe(true)
    expect(isDeclaredCritical(sig({ severity: 'critical' }))).toBe(true)
    expect(isDeclaredCritical(sig({ severity: 'warning' }))).toBe(false)
    expect(isDeclaredCritical(sig())).toBe(false)
    expect(MIN_SIGNAL_OCCURRENCES).toBe(2)
  })

  it('readySignals / belowThresholdSignals 自定义门槛与撤回过滤', () => {
    const single = sig({ title: 'one' })
    const twice = sig({ title: 'two', occurrences: 2 })
    const crit = sig({ title: 'crit', severity: 'critical' })
    expect(readySignals([single, twice, crit])).toEqual([twice, crit])
    expect(belowThresholdSignals([single, twice, crit], '')).toEqual([single])
    // 自定义门槛 3：twice（2 次）也算未达；critical 仍 ready
    expect(readySignals([single, twice, crit], 3)).toEqual([crit])
    expect(belowThresholdSignals([single, twice, crit], '', 3)).toEqual([single, twice])
    // 已并入标题排除（子串匹配标题）
    expect(belowThresholdSignals([single], '## timeout: one')).toEqual([])
    // 撤回集合排除
    const revoked = new Set([revocationKeyForSignal(single)])
    expect(belowThresholdSignals([single], '', 2, revoked)).toEqual([])
    expect(belowThresholdSignals([single, sig({ title: 'other' })], '', 2, revoked)).toEqual([
      sig({ title: 'other' }),
    ])
  })
})

describe('signalIncidentKeys 细项', () => {
  it('taskIds 优先：trim、去空、去重；空白 problemKey 忽略；退回规范化 category: title', () => {
    expect(
      signalIncidentKeys(sig({ taskIds: [' a ', 'a', '', '  ', 'b'], problemKey: 'pk' })),
    ).toEqual(['a', 'b'])
    expect(signalIncidentKeys(sig({ taskIds: [], problemKey: '  pk  ' }))).toEqual(['pk'])
    expect(signalIncidentKeys(sig({ problemKey: '   ' }))).toEqual(['timeout: bash 超时'])
    // 未先 trim category/title：规范化后冒号前保留一个空格
    expect(signalIncidentKeys(sig({ category: ' Timeout ', title: ' BASH  超时 ' }))).toEqual([
      'timeout : bash 超时',
    ])
  })
})

describe('readSignals / appendSignals 边界', () => {
  it('readSignals 过滤无效行与坏字段；occurrences 只认有限正数并取整；列表 trim 去重', () => {
    const path = tmpFile()
    writeFileSync(
      path,
      [
        '',
        '   ',
        '{bad',
        'null',
        '1',
        JSON.stringify({ category: 1, title: 'x' }),
        JSON.stringify({
          category: 'c',
          title: 't',
          occurrences: 2.9,
          taskIds: [' a ', '', 3],
          distinctTasks: ['d', ' d ', 'e'],
          evidence: ['ok', 1],
          severity: 7,
          suggestion: 9,
          problemKey: '  pk  ',
        }),
        JSON.stringify({
          category: 'c',
          title: 't2',
          occurrences: 0,
          taskIds: 'not-array',
          evidence: 'not-array',
        }),
        JSON.stringify({ category: 'c', title: 't3', occurrences: -3 }),
        JSON.stringify({ category: 'c', title: 't4', occurrences: Number.POSITIVE_INFINITY }),
      ].join('\n'),
    )
    const rows = readSignals(path)
    expect(rows).toHaveLength(4)
    expect(rows[0]).toEqual({
      category: 'c',
      title: 't',
      severity: undefined,
      suggestion: '',
      evidence: ['ok'],
      component: undefined,
      problemKey: 'pk',
      taskIds: ['a'],
      distinctTasks: ['d', 'e'],
      occurrences: 2,
    })
    expect(rows[1]).toEqual({
      category: 'c',
      title: 't2',
      severity: undefined,
      suggestion: '',
      evidence: [],
      component: undefined,
    })
    expect('occurrences' in rows[2]!).toBe(false)
    expect('taskIds' in rows[2]!).toBe(false)
    expect('occurrences' in rows[3]!).toBe(false)
  })

  it('appendSignals 空数组不建文件；批内同键去重并累加 occurrence 与 distinctKeys；返回新增键数', () => {
    const path = tmpFile()
    expect(appendSignals([], path)).toBe(0)
    const added = appendSignals(
      [sig({ taskIds: ['t1'] }), sig({ taskIds: ['t1', 't2'], distinctTasks: ['d1'] })],
      path,
    )
    expect(added).toBe(1)
    const rows = readSignals(path)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.occurrences).toBe(2)
    expect(rows[0]!.distinctTasks).toEqual(['t1', 't2', 'd1'])
    expect(statSync(path).mode & 0o777).toBe(0o600)

    // 已有记录再次出现：继承 prev.distinctTasks 并合并新键
    appendSignals([sig({ taskIds: ['t3'] })], path)
    const after = readSignals(path)[0]!
    expect(after.occurrences).toBe(3)
    expect(after.distinctTasks).toEqual(['t1', 't2', 'd1', 't3'])
  })

  it('appendSignals 写入失败（目标为目录）返回 0，不抛', () => {
    const dir = mkdtempSync(join(tmpdir(), 'crsi-inbox-gaps-dir-'))
    dirs.push(dir)
    expect(appendSignals([sig()], dir)).toBe(0)
  })

  it('appendSignals 重写时规范化已有文件内容（丢失非正 occurrences）', () => {
    const path = tmpFile()
    writeFileSync(
      path,
      JSON.stringify({
        category: 'c',
        title: 'old',
        suggestion: '',
        evidence: [],
        occurrences: 0,
      }) + '\n',
    )
    appendSignals([sig({ category: 'c', title: 'old' })], path)
    const raw = readFileSync(path, 'utf-8')
    const parsed = JSON.parse(raw.trim()) as CrsiSignal
    expect(parsed.occurrences).toBe(2)
  })
})

describe('优先级函数细项', () => {
  it('signalSpreadEntropy：缺席 null；空/重复/空白 0；n 个唯一 log2(n)', () => {
    expect(signalSpreadEntropy(sig())).toBeNull()
    expect(signalSpreadEntropy(sig({ distinctTasks: [] }))).toBe(0)
    expect(signalSpreadEntropy(sig({ distinctTasks: [' ', ''] }))).toBe(0)
    expect(signalSpreadEntropy(sig({ distinctTasks: ['a', ' a ', 'b'] }))).toBe(1)
    expect(signalSpreadEntropy(sig({ distinctTasks: ['a', 'b', 'c', 'd'] }))).toBe(2)
  })

  it('signalPriorityScore：严重度 3/2/1、occurrences log2(1+n)、熵、证据去重上限 +2', () => {
    // critical, occurrences 3 (log2 4 = 2), entropy missing 0, evidence ['e'] = 0.5
    expect(signalPriorityScore(sig({ severity: 'critical', occurrences: 3 }))).toBeCloseTo(
      9 + 2 + 0.5,
    )
    // warning, occurrences missing (=1 → log2 2 = 1), entropy ['a','b'] = 1, evidence 4 unique → capped 2
    expect(
      signalPriorityScore(
        sig({
          severity: 'warning',
          distinctTasks: ['a', 'b'],
          evidence: ['x', ' x ', 'y', 'z', 'w'],
        }),
      ),
    ).toBeCloseTo(6 + 1 + 1 + 2)
    // 其他 severity（权重 1）, occurrences 0 (log2 1 = 0), no evidence lines → 3
    expect(signalPriorityScore(sig({ occurrences: 0, evidence: ['  ', ''] }))).toBe(3)
    // 非字符串 severity 走 1 档
    expect(
      signalPriorityScore(sig({ severity: 'info' as never, occurrences: 0, evidence: [] })),
    ).toBe(3)
  })

  it('hash = sha256(category::title)；锚判定 = 前 8 hex 整除 5；确定性', () => {
    const s = sig({ category: 'cat', title: 'title' })
    const expected = createHash('sha256').update('cat::title').digest('hex')
    expect(signalPriorityHash(s)).toBe(expected)
    expect(isHashAnchor(s)).toBe(parseInt(expected.slice(0, 8), 16) % HASH_ANCHOR_DENOMINATOR === 0)
    expect(HASH_ANCHOR_DENOMINATOR).toBe(5)
    // 确定性：找出一锚一非锚
    const anchor = Array.from({ length: 200 }, (_, i) =>
      sig({ category: 'c', title: `t${i}` }),
    ).find((x) => isHashAnchor(x))!
    const nonAnchor = Array.from({ length: 200 }, (_, i) =>
      sig({ category: 'c', title: `t${i}` }),
    ).find((x) => !isHashAnchor(x))!
    expect(isHashAnchor(anchor)).toBe(true)
    expect(isHashAnchor(nonAnchor)).toBe(false)
  })

  it('rankPendingSignals：同分按 category 再 title 排序；max 0/负返回空；结果不含内部 hash', () => {
    const a = sig({ category: 'b', title: 'x' })
    const b = sig({ category: 'a', title: 'z' })
    const c = sig({ category: 'a', title: 'y' })
    const ranked = rankPendingSignals([a, b, c], 10)
    expect(ranked.map((r) => r.signal.title)).toEqual(['y', 'z', 'x'])
    expect('hash' in ranked[0]!).toBe(false)
    expect(rankPendingSignals([a], 0)).toEqual([])
    expect(rankPendingSignals([a], -1)).toEqual([])
    expect(rankPendingSignals([a], 1).map((r) => r.signal.title)).toEqual(['x'])
    expect(MAX_PENDING_LESSONS).toBe(10)
  })
})

describe('pendingLessonsMarkdown / renderInboxReport 细项', () => {
  it('证据全空白不计；已并入标题按子串排除；撤回键排除；阈值可降为 1', () => {
    const good = sig({ title: 'good', occurrences: 2 })
    const blankEvidence = sig({ title: 'blank', occurrences: 2, evidence: [' ', ''] })
    const merged = sig({ title: 'merged', occurrences: 2 })
    const revoked = sig({ title: 'revoked', occurrences: 2 })
    const md = pendingLessonsMarkdown(
      [good, blankEvidence, merged, revoked],
      'prefix ## timeout: merged suffix',
      '2026-01-01T00:00:00Z',
      { revoked: new Set([revocationKeyForSignal(revoked)]) },
    )
    expect(md).toContain('good')
    expect(md).not.toContain('blank')
    expect(md).not.toContain('merged')
    expect(md).not.toContain('revoked')

    const loose = pendingLessonsMarkdown([sig({ title: 'once' })], '', 't', {
      minOccurrences: 1,
    })
    expect(loose).toContain('once')
  })

  it('renderInboxReport：空态三行；distinctTasks 空/未测得/恰好 3/超 3 截断；边界 10 条', () => {
    const empty = renderInboxReport([])
    expect(empty.split('\n')).toEqual([
      '### 信号收件箱（只读 · 独立事故证据）',
      '暂无收件箱信号（信号收件箱为空）。',
      '只读：入库门槛（≥2 次复现）与逐字 critical 豁免不变；distinctTasks 只记录观察到的去重事故键，不改门槛、不进闸门。',
      '排序（只读）：--pending 按分歧/熵感知优先级排序，并保留 20% 哈希随机锚（门槛不变）。',
    ])

    const rows = [
      sig({ title: 'missing' }),
      sig({ title: 'empty', distinctTasks: [] }),
      sig({ title: 'three', distinctTasks: ['a', 'b', 'c'] }),
      sig({ title: 'four', distinctTasks: ['a', 'b', 'c', 'd'] }),
    ]
    const text = renderInboxReport(rows)
    expect(text).toContain(
      '信号 4 条：ready 0 · belowThreshold 4 · 带 distinctTasks 3 · 缺 distinctTasks 1（未测得，不当作 0）',
    )
    expect(text).toContain(
      '- [timeout] missing: occurrences 1 · distinctTasks 未测得 · belowThreshold',
    )
    expect(text).toContain('- [timeout] empty: occurrences 1 · distinctTasks 0 · belowThreshold')
    expect(text).toContain(
      '- [timeout] three: occurrences 1 · distinctTasks 3（a, b, c） · belowThreshold',
    )
    expect(text).toContain(
      '- [timeout] four: occurrences 1 · distinctTasks 4（a, b, c …） · belowThreshold',
    )

    const ten = Array.from({ length: MAX_INBOX_STATS_ROWS }, (_, i) =>
      sig({ title: `t${i}`, occurrences: 2 }),
    )
    const tenText = renderInboxReport(ten)
    expect(tenText).not.toContain('未列出')
    expect(tenText.split('\n').filter((l) => l.startsWith('- ['))).toHaveLength(10)
    const eleven = renderInboxReport([...ten, sig({ title: 'extra' })])
    expect(eleven).toContain('… 另有 1 条信号未列出')
  })
})

describe('显式忽略 / 清理信号', () => {
  it('recordIgnoredSignals 幂等写 0600；loadIgnoredSignalKeys 跳过坏行', () => {
    const path = tmpFile('ignored.jsonl')
    writeFileSync(path, '{bad\n')
    const one = sig({ title: 'one' })
    expect(recordIgnoredSignals([one, one], { path, at: '2026-01-01T00:00:00Z' })).toBe(1)
    expect(recordIgnoredSignals([one], { path })).toBe(0)
    expect([...loadIgnoredSignalKeys(path)]).toEqual([signalKey(one)])
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(loadIgnoredSignalKeys(join(path, 'missing.jsonl')).size).toBe(0)
  })

  it('belowThresholdSignals / pendingLessonsMarkdown / renderInboxReport 过滤 ignored', () => {
    const one = sig({ title: 'one' })
    const two = sig({ title: 'two', occurrences: 2 })
    const ignored = new Set([signalKey(one), signalKey(two)])
    expect(belowThresholdSignals([one, two], '', 2, undefined, ignored)).toEqual([])
    expect(pendingLessonsMarkdown([two], '', 'ts', { ignored })).toBe('')
    expect(pendingLessonsMarkdown([one], '', 'ts', { minOccurrences: 1, ignored })).toBe('')
    const empty = renderInboxReport([one], ignored)
    expect(empty).toContain('暂无未忽略的收件箱信号（已忽略 1 条；/crsi inbox 查看）')
    const mixed = renderInboxReport([one, two], new Set([signalKey(one)]))
    expect(mixed).toContain('信号 1 条：ready 1 · belowThreshold 0')
    expect(mixed).toContain('· 已忽略 1')
    expect(mixed).not.toContain('- [timeout] one')
    expect(mixed).toContain('- [timeout] two')
  })

  it('refreshPendingLessons 把已忽略信号排除在 belowThreshold 与 pending 之外', () => {
    const dir = mkdtempSync(join(tmpdir(), 'crsi-inbox-ignore-refresh-'))
    dirs.push(dir)
    const single = sig({ title: 'single' })
    const ignoredSingle = sig({ title: 'ignored' })
    const inboxPath = join(dir, 'inbox.jsonl')
    writeFileSync(
      inboxPath,
      [single, ignoredSingle].map((s) => JSON.stringify(s)).join('\n') + '\n',
    )
    const ignoredPath = join(dir, 'ignored.jsonl')
    recordIgnoredSignals([ignoredSingle], { path: ignoredPath })
    const pendingPath = join(dir, 'pending.md')
    const result = refreshPendingLessons(dir, {
      inboxPath,
      pendingPath,
      ignoredPath,
      revokedPath: join(dir, 'revoked.jsonl'),
      snapshotPath: join(dir, 'snapshot.json'),
      userLessonsPath: join(dir, 'lessons.md'),
      timestamp: '2026-01-01T00:00:00Z',
    })
    expect(result.belowThreshold).toBe(1)
    expect(existsSync(pendingPath)).toBe(false)
  })

  it('clearSignals 物理删除匹配键的信号并保留其他；无命中返回 0', () => {
    const path = tmpFile()
    const one = sig({ title: 'one' })
    const two = sig({ title: 'two' })
    writeFileSync(path, [one, two].map((s) => JSON.stringify(s)).join('\n') + '\n')
    expect(clearSignals(new Set([signalKey(one)]), path)).toBe(1)
    expect(readSignals(path).map((s) => s.title)).toEqual(['two'])
    expect(clearSignals(new Set([signalKey(one)]), path)).toBe(0)
    expect(clearSignals(new Set([signalKey(two)]), path)).toBe(1)
    expect(readSignals(path)).toEqual([])
    expect(readFileSync(path, 'utf-8')).toBe('')
  })

  it('belowThresholdStartupNotice 默认静音；仅 MIPHAM_DEBUG_CRSI=1 返回提示', () => {
    expect(belowThresholdStartupNotice(3, {})).toBeNull()
    expect(belowThresholdStartupNotice(0, { MIPHAM_DEBUG_CRSI: '1' })).toBeNull()
    const notice = belowThresholdStartupNotice(3, { MIPHAM_DEBUG_CRSI: '1' })
    expect(notice).toContain('3 条失败信号未达入库门槛')
    expect(notice).toContain(`需 ${MIN_SIGNAL_OCCURRENCES} 次`)
  })
})
