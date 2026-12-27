/**
 * 安装版用户在线自学习闭环（无 mipham-code 仓库）：
 * 失败信号 → 收件箱 → pending → `/crsi propose --pending` → 用户级待批准提案
 * → `/crsi modify --approve` 写入 `~/.mipham/crsi/lessons.md` → `/crsi lessons` 可见。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const home = vi.hoisted(() => ({ current: '' }))
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => home.current }
})
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execSync: vi.fn(() => {
      throw new Error('not a git repository')
    }),
  }
})
vi.mock('../../src/core/session-store', () => ({
  SessionStore: {
    getLatest: vi.fn(() => null),
    load: vi.fn(() => null),
    list: vi.fn(() => []),
    delete: vi.fn(() => false),
  },
}))

const { getCommand } = await import('../../src/ui/commands')
const { appendSignals, refreshPendingLessons } = await import('../../src/core/crsi-inbox')
const { userLessonsPath } = await import('../../src/core/crsi-files')
const { hasPending, rejectPending } = await import('../../src/core/crsi-modify')

type Cmd = (ctx: unknown, args: string[]) => Promise<{ content: string }>

let root: string
let project: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'crsi-user-ui-'))
  home.current = join(root, 'home')
  project = join(root, 'project')
  mkdirSync(home.current, { recursive: true })
  mkdirSync(project, { recursive: true })
})
afterEach(() => {
  if (hasPending()) rejectPending()
  rmSync(root, { recursive: true, force: true })
})

const ctx = () => ({ engine: {}, cwd: project })
const sig = (title: string, severity = 'warning') => ({
  category: 'timeout',
  title,
  severity,
  suggestion: '加 timeout',
  evidence: ['observed'],
})

describe('/crsi installed-user flow', () => {
  it('pending → propose --pending → modify --approve writes user lessons and /crsi lessons reads it', async () => {
    const inbox = join(home.current, '.mipham', 'crsi', 'signal-inbox.jsonl')
    appendSignals([sig('slow build', 'critical')], inbox)
    appendSignals([sig('slow build', 'critical')], inbox)
    const refreshed = refreshPendingLessons(project)
    expect(refreshed.scope).toBe('user')
    expect(refreshed.total).toBe(1)

    const proposed = await (getCommand('/crsi')! as Cmd)(ctx(), ['propose', '--pending'])
    expect(proposed.content).toContain('用户级待批准提案')
    expect(proposed.content).toContain('slow build')

    const reload = vi.fn(() => true)
    const approved = await (getCommand('/crsi')! as Cmd)(
      { engine: { reloadInstructions: reload }, cwd: project },
      ['modify', '--approve'],
    )
    expect(approved.content).toContain('已写入用户级教训文件')
    expect(approved.content).toContain('已热刷新系统提示')
    expect(reload).toHaveBeenCalledWith(project)
    const target = userLessonsPath()
    expect(existsSync(target)).toBe(true)
    expect(statSync(target).mode & 0o777).toBe(0o600)
    expect(readFileSync(target, 'utf-8')).toContain('## timeout: slow build')

    const lessons = await (getCommand('/crsi')! as Cmd)(ctx(), ['lessons'])
    expect(lessons.content).toContain('slow build')
    expect(lessons.content).toContain(target)
  })

  it('default /crsi propose also stages user-level lessons when no repo lessons file exists', async () => {
    const inbox = join(home.current, '.mipham', 'crsi', 'signal-inbox.jsonl')
    appendSignals([sig('slow test')], inbox)
    appendSignals([sig('slow test')], inbox)

    const proposed = await (getCommand('/crsi propose')! as Cmd)(ctx(), [])
    expect(proposed.content).toContain('用户级教训待批准提案')
    expect(proposed.content).toContain('slow test')

    const approved = await (getCommand('/crsi')! as Cmd)(ctx(), ['modify', '--approve'])
    expect(approved.content).toContain('已写入用户级教训文件')
    expect(approved.content).toContain('下一次会话生效')
    expect(readFileSync(userLessonsPath(), 'utf-8')).toContain('## timeout: slow test')
  })
})
