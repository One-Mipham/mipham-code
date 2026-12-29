import React from 'react'
import { render } from 'ink-testing-library'
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ openTerminalWindow: vi.fn() }))

vi.mock('../../src/core/terminal-window', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/terminal-window')>()),
  openTerminalWindow: h.openTerminalWindow,
}))

import { TerminalWindowBar, terminalWindowStatusLabel } from '../../src/ui/terminal-window-bar'
import { getCommand, getCommandNames } from '../../src/ui/commands'

describe('TerminalWindowBar — 终端窗口顶部横条', () => {
  it('renders title (Mipham), yellow dot ⌘ 1, cwd and Mipham.exe working', () => {
    const { lastFrame, unmount } = render(
      React.createElement(TerminalWindowBar, {
        title: 'Megasystem 路线图与模块化优化',
        cwd: '/Users/sarvadya/Rismed_Ronxin_Capital/One_Mipham_Corporation/megasystem',
        working: true,
      }),
    )
    const frame = lastFrame() ?? ''
    unmount()
    expect(frame).toContain('Megasystem 路线图与模块化优化 (Mipham)')
    expect(frame).toContain('●')
    expect(frame).toContain('⌘ 1')
    expect(frame).toContain(
      '/Users/sarvadya/Rismed_Ronxin_Capital/One_Mipham_Corporation/megasystem',
    )
    expect(frame).toContain('Mipham.exe working')
    expect(frame).not.toContain('Claude')
    // 横向长条框：圆角边框
    expect(frame).toContain('╭')
    expect(frame).toContain('╰')
  })

  it('shows the live session title and idle process state', () => {
    const { lastFrame, unmount } = render(
      React.createElement(TerminalWindowBar, {
        title: 'Mipham Code CLI Tips and CoEvo-RSI',
        cwd: '/Users/sarvadya/Rismed_Ronxin_Capital/One_Mipham_Corporation/mipham-code',
        working: false,
      }),
    )
    const frame = lastFrame() ?? ''
    unmount()
    expect(frame).toContain('Mipham Code CLI Tips and CoEvo-RSI (Mipham)')
    expect(frame).toContain(
      '/Users/sarvadya/Rismed_Ronxin_Capital/One_Mipham_Corporation/mipham-code',
    )
    expect(frame).toContain('Mipham.exe idle')
    expect(terminalWindowStatusLabel(true)).toBe('Mipham.exe working')
    expect(terminalWindowStatusLabel(false)).toBe('Mipham.exe idle')
  })

  it('registers /window and rejects unknown subcommands without spawning', async () => {
    const cmd = getCommand('/window')
    expect(cmd).toBeDefined()
    expect(getCommandNames()).toContain('/window')
    const result = await cmd!({} as never, ['bogus'])
    expect(result.content).toContain('Usage: /window')
    expect(h.openTerminalWindow).not.toHaveBeenCalled()
  })

  it('/window + spawns a new OS terminal window and shows the bar in the original window', async () => {
    h.openTerminalWindow.mockReturnValueOnce({
      ok: true,
      plan: { kind: 'darwin-iterm', command: 'osascript', args: [], env: {} },
    })
    const setBar = vi.fn()
    const result = await getCommand('/window')!(
      { cwd: '/Users/me/proj', setTerminalWindowBar: setBar } as never,
      ['+'],
    )
    expect(h.openTerminalWindow).toHaveBeenCalledWith({ cwd: '/Users/me/proj' })
    expect(setBar).toHaveBeenCalledWith(true)
    expect(result.content).toContain('Opened new terminal window')
    expect(result.content).toContain('darwin-iterm')
  })

  it('/window failure reports the error and does not reveal the bar', async () => {
    h.openTerminalWindow.mockReturnValueOnce({ ok: false, error: 'no supported terminal' })
    const setBar = vi.fn()
    const result = await getCommand('/window')!(
      { cwd: '/Users/me/proj', setTerminalWindowBar: setBar } as never,
      ['new'],
    )
    expect(result.content).toContain('Could not open a new terminal window')
    expect(setBar).not.toHaveBeenCalled()
  })
})
