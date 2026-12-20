/**
 * 295-056：正文渲染的行数上限。
 *
 * Ink 每次渲染都对**整段**正文排版，而流式回合在持续重渲染 —— 一条数万行的回复
 * （模型 dump 了个文件、跑飞了的循环）会让每个 chunk 都重排整段，~16fps。这里钉住
 * 「流式回合中超过上限就截断，且**明说**截了」；回合结束后完整正文必须全部可见
 * （用户读到的最终输出不再折叠）。
 *
 * 判据取自 ink 的帧（终端真正收到的那串），不是源码字符串 —— 同
 * `chat-control-chars.test.ts` 的理由：函数对 ≠ 函数在渲染路径上。
 */

import React from 'react'
import { render } from 'ink-testing-library'
import { describe, expect, it } from 'vitest'
import { ChatPanel } from '../../src/ui/chat'
import type { ChatMessage } from '../../src/ui/app'

function frameOf(content: string, turnActive = false): string {
  const msg: ChatMessage = { role: 'assistant', content }
  const { lastFrame, unmount } = render(
    React.createElement(ChatPanel, { messages: [msg], focusMode: false, turnActive }),
  )
  const frame = lastFrame() ?? ''
  unmount()
  return frame
}

const numbered = (n: number) => Array.from({ length: n }, (_, i) => `L${i + 1}`).join('\n')

describe('ChatPanel — 正文行数上限（仅流式回合中）', () => {
  it('短正文整段渲染（对照：上限不是把一切都砍了）', () => {
    const frame = frameOf(numbered(10), true)
    expect(frame).toContain('L1')
    expect(frame).toContain('L10')
    expect(frame).not.toContain('more line')
  })

  it('恰好 50 行不截 —— 边界是 > 而非 >=', () => {
    const frame = frameOf(numbered(50), true)
    expect(frame).toContain('L50')
    expect(frame).not.toContain('more line')
  })

  it('流式超长正文截到 50 行，并留下可见的「还有 N 行」', () => {
    const frame = frameOf(numbered(60), true)
    expect(frame).toContain('L1')
    expect(frame).toContain('L50')
    expect(frame).not.toContain('L60')
    expect(frame).toContain('10 more lines')
  })

  it('只多一行时说「1 more line」（复数形式随数量）', () => {
    expect(frameOf(numbered(51), true)).toContain('1 more line')
  })

  it('流式单行超长正文按字符截断，并说明丢了多少字符', () => {
    // 20,000 字符上限 + 1：行数上限对「一行 20k 字符」不起作用。
    const frame = frameOf('x'.repeat(20_001), true)
    expect(frame).toContain('1 more character')
    expect(frame).not.toContain('more line')
  })

  it('回合结束后展示完整正文，不再折叠（完成态不截断）', () => {
    const frame = frameOf(numbered(60), false)
    expect(frame).toContain('L1')
    expect(frame).toContain('L60')
    expect(frame).not.toContain('more line')
  })

  it('回合结束后的单行超长正文也完整展示', () => {
    const frame = frameOf('x'.repeat(20_001), false)
    expect(frame).not.toContain('more character')
    expect((frame.match(/x/g) ?? []).length).toBeGreaterThanOrEqual(20_001)
  })
})
