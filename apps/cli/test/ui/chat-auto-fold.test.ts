/**
 * 默认视图的自动折叠：连续 ≥3 个工具调用折成一条组摘要。
 *
 * 没有这条时，一次「看看是否正常启动」会在终端滚出十几行 `⏺ Bash (...)` +
 * `⎿ output`，而其中大多数探测对用户没有阅读价值；focus 视图能折，但要每次
 * 启动重按 Ctrl+F。默认视图只在 ≥3 条连续工具时折，1–2 条的普通操作保持逐条。
 */
import React from 'react'
import { render } from 'ink-testing-library'
import { describe, expect, it } from 'vitest'
import { ChatPanel } from '../../src/ui/chat'
import type { ChatMessage } from '../../src/ui/app'

function toolMsg(name: string, input: string, output = 'ok'): ChatMessage {
  return {
    role: 'system',
    content: '',
    toolMeta: { name, input, output, collapsed: true },
  }
}

function frameOf(messages: ChatMessage[], opts: { autoFold?: boolean } = {}): string {
  const { lastFrame, unmount } = render(
    React.createElement(ChatPanel, {
      messages,
      focusMode: false,
      ...(opts.autoFold === undefined ? {} : { autoFold: opts.autoFold }),
    }),
  )
  const frame = lastFrame() ?? ''
  unmount()
  return frame
}

describe('ChatPanel — 默认视图自动折叠连续工具调用', () => {
  it('3 条连续工具调用折成一条组摘要，并显示工具名', () => {
    const frame = frameOf([
      toolMsg('Bash', 'ls -la /tmp/first'),
      toolMsg('Read', 'cat /tmp/second'),
      toolMsg('Grep', 'rg third'),
    ])
    expect(frame).toContain('tools (3)')
    expect(frame).toContain('Bash')
    expect(frame).toContain('Read')
    expect(frame).not.toContain('ls -la /tmp/first')
    expect(frame).not.toContain('rg third')
  })

  it('正对照：2 条连续工具调用保持逐条显示', () => {
    const frame = frameOf([
      toolMsg('Bash', 'ls -la /tmp/first'),
      toolMsg('Bash', 'cat /tmp/second'),
    ])
    expect(frame).not.toContain('tools (2)')
    expect(frame).toContain('ls -la /tmp/first')
    expect(frame).toContain('cat /tmp/second')
  })

  it('被文本消息隔开的两组各折各的，不并成一组', () => {
    const frame = frameOf([
      toolMsg('Bash', 'a1'),
      toolMsg('Bash', 'a2'),
      toolMsg('Bash', 'a3'),
      { role: 'assistant', content: '中间一段回答' },
      toolMsg('Read', 'b1'),
      toolMsg('Read', 'b2'),
      toolMsg('Read', 'b3'),
    ])
    expect(frame.match(/tools \(3\)/g)).toHaveLength(2)
  })

  it('autoFold={false}（Ctrl+O 展开后的渲染面）恢复逐条显示', () => {
    const frame = frameOf(
      [
        toolMsg('Bash', 'ls -la /tmp/first'),
        toolMsg('Read', 'cat /tmp/second'),
        toolMsg('Grep', 'rg third'),
      ],
      { autoFold: false },
    )
    expect(frame).not.toContain('tools (3)')
    expect(frame).toContain('ls -la /tmp/first')
    expect(frame).toContain('cat /tmp/second')
    expect(frame).toContain('rg third')
  })
})
