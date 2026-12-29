import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const { HOME } = vi.hoisted(() => ({
  HOME: `${(process.env.TMPDIR || '/tmp').replace(/\/$/, '')}/mipham-test-status-home`,
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => HOME }
})

import { getCommand } from '../../src/ui/commands'
import { taskTool, getTasks, clearTasks } from '../../src/tools/exec/task'
import { getBackgroundAgentRegistry } from '../../src/agent/background-registry'

let workDir: string
const SESSION = 'status-extended-session'

function makeCtx(isRemote = false) {
  return {
    engine: {
      isRemote,
      getTools: () => new Map([['Read', {}]]),
      getContext: () => ({
        getMessages: () => [],
        getMessageCount: () => 3,
        getEstimatedTokens: () => 120,
        getMaxTokens: () => 200_000,
        getCheckpoints: () => [],
      }),
      getRegistry: () => undefined,
      getPermission: () => ({ getMode: () => 'default' }),
      getWorkspaceDirs: () => ['/tmp/extra-workspace'],
      setGoal: vi.fn(),
    },
    config: { providers: [] },
    cwd: workDir,
    sessionId: SESSION,
    providerId: 'test',
    modelId: 'model',
    version: '0.0.0',
    setSessionTitle: vi.fn(),
    setEffort: vi.fn(),
    setFocusMode: vi.fn(),
    setGoal: vi.fn(),
    t: (key: string) => key,
  } as never
}

beforeEach(() => {
  rmSync(HOME, { recursive: true, force: true })
  workDir = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-status-')))
  clearTasks(SESSION)
})

afterEach(() => {
  clearTasks(SESSION)
  rmSync(workDir, { recursive: true, force: true })
  rmSync(HOME, { recursive: true, force: true })
})

describe('/status extended rows', () => {
  it('shows workspaces, task counts/blockers, background agents, MCP and storage', async () => {
    const taskCtx = { cwd: workDir, sessionId: SESSION, provider: 'test', model: 'm' } as never
    await taskTool.execute({ action: 'create', subject: 'First task' }, taskCtx)
    const [first] = getTasks(SESSION)
    await taskTool.execute(
      { action: 'create', subject: 'Blocked task', addBlockedBy: [first!.id] },
      taskCtx,
    )
    await taskTool.execute({ action: 'update', taskId: first!.id, status: 'in_progress' }, taskCtx)

    let finish!: (value: string) => void
    const pending = new Promise<string>((resolve) => {
      finish = resolve
    })
    const bgId = getBackgroundAgentRegistry().spawn(
      'review auth module',
      'code-review',
      () => pending,
    )
    expect(bgId).toBeTruthy()
    try {
      const res = (await getCommand('/status')!(makeCtx(), [])) as { content: string }
      expect(res.content).toContain('Workspaces')
      expect(res.content).toContain('/tmp/extra-workspace')
      expect(res.content).toContain('Tasks')
      expect(res.content).toContain('2 open (1 in progress, 1 blocked)')
      expect(res.content).toContain('First task')
      expect(res.content).toContain('Background agents')
      expect(res.content).toContain('review auth module')
      expect(res.content).toContain('MCP')
      expect(res.content).toContain('Session storage')
      expect(res.content).toContain('jsonl')
    } finally {
      finish('done')
      await pending
    }
  })

  it('marks daemon-owned rows as unavailable in attached mode without throwing', async () => {
    const res = (await getCommand('/status')!(makeCtx(true), [])) as { content: string }
    expect(res.content).toContain('daemon-owned; not visible from this terminal')
    expect(res.content).not.toContain('2 open')
  })
})
