import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Message } from '../../src/shared/types'

const { HOME } = vi.hoisted(() => ({
  HOME: `${(process.env.TMPDIR || '/tmp').replace(/\/$/, '')}/mipham-test-session-import-home`,
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => HOME }
})

import { importSessionsFromSource, parseSessionImport } from '../../src/core/session-import'
import { SessionStore } from '../../src/core/session-store'
import { getCommand } from '../../src/ui/commands'

function writeJsonl(path: string, lines: unknown[]) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
}

beforeEach(() => rmSync(HOME, { recursive: true, force: true }))
afterEach(() => rmSync(HOME, { recursive: true, force: true }))

describe('session import parsing', () => {
  it('parses Claude Code JSONL including tool blocks', () => {
    const parsed = parseSessionImport(
      [
        JSON.stringify({
          type: 'summary',
          summary: 'Debug login flow',
        }),
        JSON.stringify({
          type: 'user',
          cwd: '/tmp/project',
          message: { role: 'user', content: 'why does login fail?' },
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            role: 'assistant',
            model: 'claude-sonnet-4',
            content: [
              { type: 'thinking', thinking: 'check logs' },
              { type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: 'a.ts' } },
            ],
          },
        }),
        JSON.stringify({
          type: 'user',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'file body' }],
          },
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'The session cookie is missing.' }],
          },
        }),
      ].join('\n'),
    )
    expect(parsed.format).toBe('claude')
    expect(parsed.name).toBe('Debug login flow')
    expect(parsed.cwd).toBe('/tmp/project')
    expect(parsed.model).toBe('claude-sonnet-4')
    expect(parsed.messages).toHaveLength(4)
    const toolUse = parsed.messages[1]!.content as Array<{ type: string; name?: string }>
    expect(toolUse.some((b) => b.type === 'tool_use' && b.name === 'Read')).toBe(true)
    const toolResult = parsed.messages[2]!.content as Array<{ type: string; content?: string }>
    expect(toolResult[0]).toMatchObject({
      type: 'tool_result',
      tool_use_id: 'tu_1',
      content: 'file body',
    })
  })

  it('parses Codex rollout JSONL with function calls', () => {
    const parsed = parseSessionImport(
      [
        JSON.stringify({
          type: 'session_meta',
          payload: { id: 'codex-session-1', cwd: '/work/repo', model_provider: 'openai' },
        }),
        JSON.stringify({
          type: 'turn_context',
          payload: { model: 'gpt-5-codex' },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'fix the test' }],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'function_call',
            call_id: 'call_1',
            name: 'list_dir',
            arguments: '{"path":"src"}',
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'function_call_output', call_id: 'call_1', output: 'a.ts' },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Done.' }],
          },
        }),
      ].join('\n'),
    )
    expect(parsed.format).toBe('codex')
    expect(parsed.name).toBe('codex-session-1')
    expect(parsed.cwd).toBe('/work/repo')
    expect(parsed.model).toBe('gpt-5-codex')
    expect(parsed.provider).toBe('openai')
    expect(parsed.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(parsed.messages[1]!.content).toEqual([
      { type: 'tool_use', id: 'call_1', name: 'list_dir', input: { path: 'src' } },
    ])
  })

  it('parses Mipham / DSH event logs', () => {
    const parsed = parseSessionImport(
      [
        JSON.stringify({
          type: 'session/start',
          at: 100,
          sessionId: 'dsh-like',
          provider: 'deepseek',
          model: 'deepseek-v4',
          cwd: '/dsh',
        }),
        JSON.stringify({
          type: 'user/message',
          at: 101,
          message: { role: 'user', content: 'hello' },
        }),
        JSON.stringify({
          type: 'assistant/message',
          at: 102,
          message: { role: 'assistant', content: 'hi' },
        }),
      ].join('\n'),
    )
    expect(parsed.format).toBe('mipham')
    expect(parsed.messages).toHaveLength(2)
    expect(parsed.provider).toBe('deepseek')
    expect(parsed.cwd).toBe('/dsh')
  })
})

describe('session import sources and store integration', () => {
  it('discovers and imports Claude sessions, dry-run does not write, duplicates get unique names', () => {
    const source = join(HOME, '.claude', 'projects', '-tmp-demo', 'abc.jsonl')
    writeJsonl(source, [
      { type: 'summary', summary: 'Fix login bug' },
      { type: 'user', cwd: '/tmp/demo', message: { role: 'user', content: 'login broken' } },
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          model: 'claude-sonnet-4',
          content: [{ type: 'text', text: 'patched the cookie check' }],
        },
      },
    ])

    const dry = importSessionsFromSource('claude', { dryRun: true })
    expect(dry.filesScanned).toBe(1)
    expect(dry.outcomes[0]?.ok).toBe(true)
    expect(dry.outcomes[0]?.name).toBe('Fix_login_bug')
    expect(SessionStore.list()).toHaveLength(0)

    const first = importSessionsFromSource('claude')
    expect(first.outcomes[0]?.ok).toBe(true)
    const imported = SessionStore.load('Fix_login_bug')
    expect(imported?.messages).toEqual([
      { role: 'user', content: 'login broken' },
      { role: 'assistant', content: 'patched the cookie check' },
    ] as Message[])
    expect(imported?.metadata.provider).toBe('anthropic')
    expect(imported?.metadata.model).toBe('claude-sonnet-4')
    expect(imported?.metadata.cwd).toBe('/tmp/demo')

    const second = importSessionsFromSource('claude')
    expect(second.outcomes[0]?.name).toBe('Fix_login_bug-2')
    expect(SessionStore.load('Fix_login_bug-2')).not.toBeNull()
  })

  it('imports Codex and explicit/path sources', () => {
    const codexFile = join(HOME, '.codex', 'sessions', '2026', '11', '01', 'rollout-x.jsonl')
    writeJsonl(codexFile, [
      {
        type: 'session_meta',
        payload: { id: 'codex-abc', cwd: '/work', model_provider: 'openai' },
      },
      { type: 'turn_context', payload: { model: 'gpt-5-codex' } },
      {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'codex question' }],
        },
      },
    ])
    const codex = importSessionsFromSource('codex')
    expect(codex.outcomes[0]?.name).toBe('codex-abc')
    expect(SessionStore.load('codex-abc')?.metadata.model).toBe('gpt-5-codex')

    const custom = join(HOME, 'custom-dir', 'generic.jsonl')
    writeJsonl(custom, [
      { role: 'user', content: 'from generic' },
      { role: 'assistant', content: 'generic answer' },
    ])
    const viaPath = importSessionsFromSource('path', {
      explicitPath: custom,
      explicitName: 'my import',
    })
    expect(viaPath.outcomes[0]?.ok).toBe(true)
    expect(viaPath.outcomes[0]?.name).toBe('my_import')
    expect(SessionStore.load('my_import')?.messages).toHaveLength(2)
  })

  it('/session import command runs dry-run and real import', async () => {
    const source = join(HOME, '.dsh', 'sessions', 'dsh-session.jsonl')
    writeJsonl(source, [
      { type: 'session/start', at: 1, sessionId: 'dsh-one', provider: 'deepseek', model: 'm' },
      { type: 'user/message', at: 2, message: { role: 'user', content: 'dsh hello' } },
      { type: 'assistant/message', at: 3, message: { role: 'assistant', content: 'dsh hi' } },
    ])
    const handler = getCommand('/session')!
    const ctx = { cwd: HOME, t: (key: string) => key } as never
    const usage = await handler(ctx, [])
    expect((usage as { content: string }).content).toContain('Usage: /session import')

    const dry = await handler(ctx, ['import', 'dsh', '--dry-run'])
    expect((dry as { content: string }).content).toContain('Dry run')
    expect(SessionStore.list()).toHaveLength(0)

    const real = await handler(ctx, ['import', 'dsh'])
    expect((real as { content: string }).content).toContain('Imported 1 session')
    expect(SessionStore.load('dsh-one')?.messages).toHaveLength(2)
    expect(existsSync(join(HOME, '.mipham', 'sessions', 'dsh-one.jsonl'))).toBe(true)
  })
})
