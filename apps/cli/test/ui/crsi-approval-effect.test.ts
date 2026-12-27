/**
 * `/crsi modify --approve` 的生效语义：skill 被当前会话钉住（PinnedSkills），
 * 其它源码/规则文件也不在会话内重载 —— 回执必须明说下一次会话生效，而不是默默
 * 让用户以为已经热应用。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const home = vi.hoisted(() => ({ current: '' }))
const pending = vi.hoisted(() => ({ current: null as unknown }))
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
vi.mock('../../src/core/crsi-modify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/crsi-modify')>()
  return {
    ...actual,
    getPendingModification: () => pending.current,
    getPendingDecisionTarget: () => undefined,
    approvePending: () => ({ success: true, message: '✅ merged' }),
  }
})
vi.mock('../../src/core/improvement-track', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/improvement-track')>()
  return {
    ...actual,
    getPendingMeasurement: () => ({ verdict: 'improved' }),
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
type Cmd = (ctx: unknown, args: string[]) => Promise<{ content: string }>

let root: string
let cwd: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'crsi-approval-effect-'))
  home.current = join(root, 'home')
  cwd = join(root, 'project')
  mkdirSync(home.current, { recursive: true })
  mkdirSync(cwd, { recursive: true })
})
afterEach(() => {
  pending.current = null
  rmSync(root, { recursive: true, force: true })
})

const ctx = () => ({ engine: { reloadInstructions: () => true }, cwd })

describe('/crsi modify --approve effect notice', () => {
  it('skill edits say the pinned session skill takes effect next session', async () => {
    pending.current = {
      id: 'p1',
      description: 'edit skill',
      filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
      originalContent: 'old skill',
      newContent: 'new skill',
      timestamp: '2026-12-27T00:00:00Z',
    }
    const res = await (getCommand('/crsi')! as Cmd)(ctx(), ['modify', '--approve'])
    expect(res.content).toContain('skill 内容已写入磁盘')
    expect(res.content).toContain('下一次会话生效')
  })

  it('other file edits say next session or restart, not a hot refresh', async () => {
    pending.current = {
      id: 'p2',
      description: 'edit module',
      filePath: 'apps/cli/src/core/crsi-managed-rules.ts',
      originalContent: 'old',
      newContent: 'new',
      timestamp: '2026-12-27T00:00:00Z',
    }
    const res = await (getCommand('/crsi')! as Cmd)(ctx(), ['modify', '--approve'])
    expect(res.content).toContain('不重载已加载模块/缓存')
    expect(res.content).toContain('下一次会话或重启后生效')
  })
})
