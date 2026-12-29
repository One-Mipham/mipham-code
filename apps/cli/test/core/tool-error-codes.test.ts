import { describe, it, expect } from 'vitest'
import {
  appendErrorCode,
  classifyToolError,
  withInferredErrorCode,
} from '../../src/core/tool-error-codes'
import { ContextManager } from '../../src/core/context'
import { messageToEvents, deriveMessages } from '../../src/core/session-log'
import type { Message } from '../../src/shared/types'

describe('tool error codes', () => {
  it('classifies stable categories from error text', () => {
    expect(classifyToolError('Path rejected: "/x" is outside the project workspace.')).toBe(
      'path_outside_workspace',
    )
    expect(
      classifyToolError('Path rejected: resolves to a protected system directory (/etc).'),
    ).toBe('path_blocked')
    expect(
      classifyToolError('Path rejected: "\\\\server\\share" is a UNC or device-namespace path'),
    ).toBe('path_blocked')
    expect(classifyToolError('Permission denied: Write requires user approval')).toBe(
      'permission_denied',
    )
    expect(classifyToolError('Unknown tool: Nope\nTool "Nope" is not registered.')).toBe(
      'tool_not_found',
    )
    expect(classifyToolError('Grep timed out after 30s')).toBe('timeout')
    expect(classifyToolError('Operation aborted by user')).toBe('cancelled')
    expect(classifyToolError('File not found: /tmp/x', {})).toBe('not_found')
    expect(classifyToolError('old_string must not be empty')).toBe('invalid_input')
    expect(classifyToolError('something exploded')).toBe('execution_failed')
    expect(classifyToolError('anything', { outcome: 'unknown' })).toBe('unknown_outcome')
    expect(classifyToolError('anything', { notRun: true })).toBe('not_run')
  })

  it('fills missing codes on failures without overwriting explicit/success results', () => {
    expect(
      withInferredErrorCode({ success: false, content: '', error: 'File not found: x' }),
    ).toMatchObject({ errorCode: 'not_found' })
    expect(
      withInferredErrorCode({
        success: false,
        content: '',
        error: 'nope',
        errorCode: 'permission_denied',
      }),
    ).toMatchObject({ errorCode: 'permission_denied' })
    const ok = { success: true, content: 'fine' }
    expect(withInferredErrorCode(ok)).toBe(ok)
  })

  it('appends the provider-visible errorCode suffix idempotently', () => {
    expect(appendErrorCode('boom', 'timeout')).toBe('boom\n[errorCode: timeout]')
    expect(appendErrorCode('boom\n[errorCode: timeout]', 'timeout')).toBe(
      'boom\n[errorCode: timeout]',
    )
    expect(appendErrorCode('', 'not_found')).toBe('[errorCode: not_found]')
    expect(appendErrorCode('boom', undefined)).toBe('boom')
  })

  it('round-trips errorCode through session log events and derived messages', () => {
    const messages: Message[] = [
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_1',
            content: 'boom',
            is_error: true,
            errorCode: 'execution_failed',
          },
        ],
      },
    ]
    const events = messageToEvents(messages[0]!)
    const resultEvent = events.find((e) => e.type === 'tool/result')
    expect(resultEvent?.type === 'tool/result' && resultEvent.result.errorCode).toBe(
      'execution_failed',
    )
    const derived = deriveMessages(events)
    expect(derived[0]?.content).toEqual(messages[0]!.content)
    // Legacy failure without a code stays byte-shape identical (no errorCode key).
    const legacy = messageToEvents({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'c2', content: 'x', is_error: true }],
    })
    expect(deriveMessages(legacy)[0]?.content).toEqual([
      { type: 'tool_result', tool_use_id: 'c2', content: 'x', is_error: true },
    ])
  })

  it('ContextManager records errorCode on the projected tool_result block and log event', () => {
    const context = new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 })
    context.addToolResult('call_9', {
      success: false,
      content: '',
      error: 'Permission denied',
      errorCode: 'permission_denied',
    })
    const block = (
      context.getMessages()[0]!.content as unknown as Array<Record<string, unknown>>
    )[0]
    expect(block).toMatchObject({
      type: 'tool_result',
      tool_use_id: 'call_9',
      content: 'Permission denied',
      is_error: true,
      errorCode: 'permission_denied',
    })
  })
})
