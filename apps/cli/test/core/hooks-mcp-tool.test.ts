import { describe, it, expect, vi, afterEach } from 'vitest'
import { executeHook } from '../../src/core/hooks-executor'
import { McpClient } from '../../src/mcp/client'
import type { HookContext } from '../../src/shared/index'
import type { ToolCallResult } from '../../src/mcp/types'

/**
 * `mcp_tool` was a declared hook type with nothing behind it: the executor
 * matched the case and returned "allow", whatever server and tool the hook
 * named. The operator's settings said they were guarded and nothing ran.
 *
 * The tool's answer is this hook's answer, read by the same contract a command
 * hook's stdout follows — a structured decision decides, plain text is context.
 * The wait is the other half: startup connects servers without blocking, so a
 * hook that fires alongside one has to wait for it rather than read "becoming
 * connected" as "not there".
 */

const text = (t: string, isError = false): ToolCallResult => ({
  content: [{ type: 'text', text: t }],
  ...(isError ? { isError: true } : {}),
})

function hook(
  overrides: Partial<{ mcpServer: string; mcpTool: string }> = {},
): Parameters<typeof executeHook>[0] {
  return { type: 'mcp_tool', mcpServer: 'guard', mcpTool: 'check', ...overrides }
}

function ctx(event: HookContext['event'] = 'PreToolUse'): HookContext {
  return { event, toolName: 'Bash', sessionId: 's' }
}

/** Spies on the singleton so the hook's two MCP calls are observable in order. */
function spyClient(result: ToolCallResult, ready = true) {
  const client = McpClient.getInstance()
  const calls: string[] = []
  vi.spyOn(client, 'waitUntilReady').mockImplementation(async () => {
    calls.push('wait')
    return ready
  })
  vi.spyOn(client, 'callTool').mockImplementation(async () => {
    calls.push('call')
    return result
  })
  return { client, calls }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('an mcp_tool hook calls the tool it names', () => {
  it('waits for the server, then calls the named tool with the event context', async () => {
    const { client, calls } = spyClient(text('ok'))

    await executeHook(hook(), ctx())

    expect(calls).toEqual(['wait', 'call'])
    expect(client.waitUntilReady).toHaveBeenCalledWith('guard')
    expect(client.callTool).toHaveBeenCalledWith(
      'guard',
      'check',
      expect.objectContaining({ event: 'PreToolUse', toolName: 'Bash', sessionId: 's' }),
    )
  })

  it('calls nothing when the hook names no server, or no tool', async () => {
    const { client } = spyClient(text('ok'))

    const noServer = await executeHook(hook({ mcpServer: undefined }), ctx('PostToolUse'))
    const noTool = await executeHook(hook({ mcpTool: undefined }), ctx('PostToolUse'))

    expect([noServer.allowed, noTool.allowed]).toEqual([true, true])
    expect(client.callTool).not.toHaveBeenCalled()
  })

  it('blocks a PreToolUse guard that names no server or no tool', async () => {
    spyClient(text('ok'))

    const noServer = await executeHook(hook({ mcpServer: undefined }), ctx())
    const noTool = await executeHook(hook({ mcpTool: undefined }), ctx())

    // A guard with no callable hook cannot decide, and "no answer" is not "allow".
    expect([noServer.allowed, noTool.allowed]).toEqual([false, false])
  })
})

describe('the tool’s answer is the hook’s answer', () => {
  it('lets a structured decision block the event', async () => {
    spyClient(text(JSON.stringify({ decision: 'block', reason: 'nope' })))

    const result = await executeHook(hook(), ctx())

    expect(result.allowed).toBe(false)
    expect(result.reason).toBe('nope')
  })

  it('carries a plain-text answer as context', async () => {
    spyClient(text('policy: prefer rg over grep'))

    const result = await executeHook(hook(), ctx())

    expect(result.allowed).toBe(true)
    expect(result.additionalContext).toBe('policy: prefer rg over grep')
  })

  it('reports an MCP error as context rather than deciding with it', async () => {
    // "the server refused" is a decision; "the call did not happen" is not. The
    // client reports the second as an isError result with a message, and a hook
    // that read that message as a verdict would turn every unreachable server
    // into a deny. A non-guard event has nothing left to refuse, so it stays context.
    spyClient(text('boom', true))

    const result = await executeHook(hook(), ctx('PostToolUse'))

    expect(result.allowed).toBe(true)
    expect(result.additionalContext).toContain('guard/check')
    expect(result.additionalContext).toContain('boom')
  })

  it('blocks a PreToolUse guard whose MCP call returned an error', async () => {
    // Same isError shape, different policy: before the tool runs, an answer that
    // did not arrive is an answer that did not arrive.
    spyClient(text('boom', true))

    const result = await executeHook(hook(), ctx())

    expect(result.allowed).toBe(false)
    expect(result.reason).toContain('guard/check')
    expect(result.additionalContext).toContain('boom')
  })
})

describe('a server that is still connecting', () => {
  it('says so, and does not call the tool', async () => {
    // Past the wait, calling anyway would report "not connected" — true of the
    // moment, and the wrong thing to tell the operator, whose server is on its way.
    const { client } = spyClient(text('ok'), false)

    const result = await executeHook(hook(), ctx('PostToolUse'))

    expect(result.allowed).toBe(true)
    expect(result.additionalContext).toContain('guard')
    expect(result.additionalContext).toContain('still connecting')
    expect(client.callTool).not.toHaveBeenCalled()
  })

  it('blocks a PreToolUse guard while its server is still connecting', async () => {
    const { client } = spyClient(text('ok'), false)

    const result = await executeHook(hook(), ctx())

    expect(result.allowed).toBe(false)
    expect(result.reason).toContain('still connecting')
    expect(client.callTool).not.toHaveBeenCalled()
  })
})

describe('onFailure: "continue" — the Claude Code spelling of fail-open', () => {
  it('opts a PreToolUse mcp_tool guard out of blocking when its server is lost', async () => {
    spyClient(text('boom', true))
    const result = await executeHook(
      { type: 'mcp_tool', mcpServer: 'guard', mcpTool: 'check', onFailure: 'continue' },
      ctx(),
    )
    expect(result.allowed).toBe(true)
    expect(result.additionalContext).toContain('boom')
  })

  it('carries the alias through loadHookConfigs into the definition the engine reads', async () => {
    const { loadHookConfigs } = await import('../../src/core/hooks-config')
    const defs = loadHookConfigs({
      PreToolUse: [
        {
          matcher: 'Bash',
          hooks: [
            {
              type: 'mcp_tool',
              mcpServer: 'guard',
              mcpTool: 'check',
              onFailure: 'continue',
            },
          ],
        },
      ],
    })
    expect(defs[0]!.failureMode).toBe('open')
  })

  it('an explicit failureMode still wins over the alias', async () => {
    const { loadHookConfigs } = await import('../../src/core/hooks-config')
    const defs = loadHookConfigs({
      PreToolUse: [
        {
          matcher: 'Bash',
          hooks: [
            {
              type: 'mcp_tool',
              mcpServer: 'guard',
              mcpTool: 'check',
              failureMode: 'closed',
              onFailure: 'continue',
            },
          ],
        },
      ],
    })
    expect(defs[0]!.failureMode).toBe('closed')
  })
})

describe('mcp_tool hook retries once after a lost transport (354-069/128)', () => {
  it('reconnects and retries when the connection was marked lost', async () => {
    const client = McpClient.getInstance()
    const calls: string[] = []
    vi.spyOn(client, 'waitUntilReady').mockResolvedValue(true)
    vi.spyOn(client, 'getConnection').mockReturnValue({ status: 'error' } as never)
    vi.spyOn(client, 'reconnect').mockImplementation(async () => {
      calls.push('reconnect')
    })
    const call = vi.spyOn(client, 'callTool')
    call
      .mockImplementationOnce(async () => {
        calls.push('call1')
        return text('session expired', true)
      })
      .mockImplementationOnce(async () => {
        calls.push('call2')
        return text('ok')
      })

    const result = await executeHook(hook(), ctx())

    expect(calls).toEqual(['call1', 'reconnect', 'call2'])
    expect(call).toHaveBeenCalledTimes(2)
    expect(result.allowed).toBe(true)
    expect(result.additionalContext).toBe('ok')
  })

  it('does not retry an ordinary tool error on a healthy connection', async () => {
    const client = McpClient.getInstance()
    vi.spyOn(client, 'waitUntilReady').mockResolvedValue(true)
    vi.spyOn(client, 'getConnection').mockReturnValue({ status: 'connected' } as never)
    const reconnect = vi.spyOn(client, 'reconnect').mockResolvedValue(undefined)
    const call = vi.spyOn(client, 'callTool').mockResolvedValue(text('denied by tool', true))

    const result = await executeHook(hook(), ctx())

    expect(call).toHaveBeenCalledTimes(1)
    expect(reconnect).not.toHaveBeenCalled()
    expect(result.allowed).toBe(false)
  })

  it('still blocks when the retry also fails (unless onFailure opts out)', async () => {
    const client = McpClient.getInstance()
    vi.spyOn(client, 'waitUntilReady').mockResolvedValue(true)
    vi.spyOn(client, 'getConnection').mockReturnValue({ status: 'error' } as never)
    vi.spyOn(client, 'reconnect').mockResolvedValue(undefined)
    const call = vi.spyOn(client, 'callTool').mockResolvedValue(text('still down', true))

    const blocked = await executeHook(hook(), ctx())
    expect(call).toHaveBeenCalledTimes(2)
    expect(blocked.allowed).toBe(false)
    expect(blocked.reason).toContain('still down')

    call.mockClear()
    const open = await executeHook(
      { type: 'mcp_tool', mcpServer: 'guard', mcpTool: 'check', onFailure: 'continue' },
      ctx(),
    )
    expect(open.allowed).toBe(true)
    expect(open.additionalContext).toContain('still down')
  })
})
