/**
 * `/crsi inbox` 的 CLI 接线：列出收件箱、--ignore 持久忽略、--clear 物理清理。
 * 核心台账逻辑在 test/core/crsi-inbox-gaps.test.ts；这里钉命令面的端到端行为。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const { getCommand } = (await import('../../src/ui/commands')) as unknown as {
  getCommand: (
    name: string,
  ) => ((ctx: unknown, args: string[]) => Promise<{ content: string }>) | undefined
}
const {
  ignoredSignalsPath,
  loadIgnoredSignalKeys,
  pendingLessonsPath,
  readSignals,
  signalInboxPath,
  signalKey,
} = await import('../../src/core/crsi-inbox')

const inbox = () => getCommand('/crsi inbox')!
const ctx = (cwd: string) => ({ cwd }) as unknown

let workDir: string

const sig = (title: string, over: Record<string, unknown> = {}) => ({
  category: 'validation',
  title,
  severity: 'warning',
  suggestion: `建议 ${title}`,
  evidence: ['e1'],
  occurrences: 1,
  ...over,
})

beforeEach(() => {
  // vitest.setup.ts already isolates homedir() per worker; reset CRSI state per test.
  rmSync(dirname(signalInboxPath()), { recursive: true, force: true })
  workDir = mkdtempSync(join(tmpdir(), 'crsi-inbox-work-'))
})

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true })
})

function seed(signals: unknown[]): void {
  const path = signalInboxPath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, signals.map((s) => JSON.stringify(s)).join('\n') + '\n')
}

describe('/crsi inbox', () => {
  it('默认列出未忽略信号（序号 / 状态 / occurrences）与用法', async () => {
    seed([sig('A'), sig('B'), sig('C', { occurrences: 2 })])
    const { content } = await inbox()(ctx(workDir), [])
    expect(content).toContain('未忽略 3 条（ready 1 · belowThreshold 2）')
    expect(content).toContain('1. [belowThreshold] [validation] A · occurrences 1')
    expect(content).toContain('2. [belowThreshold] [validation] B · occurrences 1')
    expect(content).toContain('3. [ready] [validation] C · occurrences 2')
    expect(content).toContain('--ignore <序号...|below|all>')
    expect(content).toContain('--clear <序号...|below|all>')
  })

  it('--ignore below 持久忽略未达门槛信号：原行保留、台账 0600、pending 排除', async () => {
    seed([sig('A'), sig('B'), sig('C', { occurrences: 2 })])
    const { content } = await inbox()(ctx(workDir), ['--ignore', 'below'])
    expect(content).toContain('✅ 已忽略 2 条信号（后续复现也不再提示）')
    expect(content).toContain('- [validation] A')
    expect(content).toContain('- [validation] B')
    expect(content).toContain(ignoredSignalsPath())

    const ignored = loadIgnoredSignalKeys()
    expect(ignored).toEqual(new Set([signalKey(sig('A')), signalKey(sig('B'))]))
    expect(readSignals()).toHaveLength(3)

    const listed = await inbox()(ctx(workDir), [])
    expect(listed.content).toContain('未忽略 1 条（ready 1 · belowThreshold 0）')
    expect(listed.content).toContain('已忽略 2 条')
    expect(listed.content).toContain('- [validation] A')
    expect(listed.content).not.toContain('1. [belowThreshold]')

    const pending = readFileSync(pendingLessonsPath(), 'utf-8')
    expect(pending).toContain('C')
    expect(pending).not.toContain('## validation: A')
    expect(pending).not.toContain('## validation: B')
  })

  it('--ignore 支持编号 + 逗号；重复忽略幂等；无效编号不改台账', async () => {
    seed([sig('A'), sig('B'), sig('C')])
    const first = await inbox()(ctx(workDir), ['--ignore', '2,3'])
    expect(first.content).toContain('✅ 已忽略 2 条信号')
    expect([...loadIgnoredSignalKeys()].sort()).toEqual(
      [signalKey(sig('B')), signalKey(sig('C'))].sort(),
    )

    const again = await inbox()(ctx(workDir), ['--ignore', '1'])
    expect(again.content).toContain('✅ 已忽略')
    const bad = await inbox()(ctx(workDir), ['--ignore', '9'])
    expect(bad.content).toContain('❌ 序号 9 超出范围')
    const nonsense = await inbox()(ctx(workDir), ['--ignore', 'nope'])
    expect(nonsense.content).toContain('❌ 无效选择「nope」')
    const usage = await inbox()(ctx(workDir), ['--wat'])
    expect(usage.content).toContain('用法：/crsi inbox')
  })

  it('--clear 物理删除收件箱行并刷新 pending；不写忽略台账', async () => {
    seed([sig('A'), sig('B', { occurrences: 2 })])
    const { content } = await inbox()(ctx(workDir), ['--clear', '1'])
    expect(content).toContain('✅ 已从收件箱清理 1 条信号（后续复现会重新计数）')
    expect(readSignals().map((s) => s.title)).toEqual(['B'])
    expect(existsSync(ignoredSignalsPath())).toBe(false)
    expect(loadIgnoredSignalKeys().size).toBe(0)
    expect(existsSync(pendingLessonsPath())).toBe(true)
    expect(readFileSync(pendingLessonsPath(), 'utf-8')).toContain('B')

    const all = await inbox()(ctx(workDir), ['--clear', 'all'])
    expect(all.content).toContain('✅ 已从收件箱清理 1 条信号')
    expect(readSignals()).toEqual([])
  })

  it('空收件箱列空态；--clear 空收件箱无匹配', async () => {
    const empty = await inbox()(ctx(workDir), [])
    expect(empty.content).toContain('收件箱为空')
    seed([sig('A')])
    await inbox()(ctx(workDir), ['--clear', '1'])
    const cleared = await inbox()(ctx(workDir), ['--clear', 'below'])
    expect(cleared.content).toBe('没有匹配的未忽略信号可处理。')
  })
})
