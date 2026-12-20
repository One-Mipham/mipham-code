/**
 * The Ink side of the interactive approval prompt.
 *
 * The engine tests prove *what* is allowed; this file proves the human can
 * actually answer. The judgement is the argument `onChoose` receives — not the
 * frame — because the failure mode of a keyed picker is "the arrow moved the
 * cursor but Enter chose the old row" (the same bug `/copy` had). Reading the
 * rendered closure instead of `useKeyState.read()` reproduces it exactly.
 */
import React from 'react'
import { describe, it, expect } from 'vitest'
import { render } from 'ink-testing-library'
import { ApprovalPrompt } from '../../src/ui/approval-prompt'
import type { ApprovalRequest } from '../../src/core/approval-prompt'
import { I18nProvider } from '../../src/i18n-context'
import { createT } from '../../src/i18n-core/t'
import enUS from '../../src/i18n-core/locales/en-US.json'
import type { TranslationMap } from '../../src/i18n-core/types'

const t = createT(enUS as TranslationMap, enUS as TranslationMap)

const DOWN = '\x1b[B'
const ENTER = '\r'
const ESC = '\x1b'

const settle = (ms = 40): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function request(over: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    tool: 'Bash',
    input: { command: 'npm install' },
    mode: 'default',
    reason: 'tool-default',
    rule: 'Bash(npm install)',
    ...over,
  }
}

function mount(req: ApprovalRequest) {
  const chosen: string[] = []
  const r = render(
    React.createElement(I18nProvider, {
      locale: 'en-US',
      t,
      children: React.createElement(ApprovalPrompt, {
        request: req,
        onChoose: (choice) => chosen.push(choice),
      }),
    }),
  )
  return { ...r, chosen }
}

describe('ApprovalPrompt', () => {
  it('shows the tool, the exact command, and every option (positive control)', async () => {
    const { lastFrame } = mount(request())
    await settle()
    const frame = lastFrame() ?? ''

    expect(frame).toContain('Permission required')
    expect(frame).toContain('Bash')
    expect(frame).toContain('npm install')
    expect(frame).toContain('Allow once')
    expect(frame).toContain('Always allow')
    expect(frame).toContain('Bash(npm install)')
    expect(frame).toContain('Deny')
  })

  it('Enter on the default row allows once', async () => {
    const { stdin, chosen } = mount(request())
    await settle()
    stdin.write(ENTER)
    await settle()
    expect(chosen).toEqual(['allow-once'])
  })

  it('↓ then Enter allows always — the second row, with the rule on screen', async () => {
    const { stdin, chosen } = mount(request())
    await settle()
    stdin.write(DOWN + ENTER)
    await settle()
    expect(chosen).toEqual(['allow-always'])
  })

  it('Esc denies without choosing anything else', async () => {
    const { stdin, chosen } = mount(request())
    await settle()
    stdin.write(ESC)
    await settle()
    expect(chosen).toEqual(['deny'])
  })

  it('shows the working directory for a standalone relative `rm -r`', async () => {
    const { lastFrame } = mount(
      request({ input: { command: 'rm -rf build' }, cwd: '/repo/project' }),
    )
    await settle()
    const frame = lastFrame() ?? ''
    expect(frame).toContain('rm -rf build')
    expect(frame).toContain('/repo/project')
  })

  it('does not show the directory for ordinary or absolute commands', async () => {
    const ordinary = mount(request({ cwd: '/repo/project' }))
    await settle()
    expect(ordinary.lastFrame() ?? '').not.toContain('/repo/project')

    const absolute = mount(
      request({ input: { command: 'rm -rf /tmp/build' }, cwd: '/repo/project' }),
    )
    await settle()
    expect(absolute.lastFrame() ?? '').not.toContain('/repo/project')
  })

  it('no derivable rule ⇒ no "always" row, and ↓ lands on Deny', async () => {
    const { lastFrame, stdin, chosen } = mount(request({ rule: undefined }))
    await settle()
    expect(lastFrame() ?? '').not.toContain('Always allow')

    stdin.write(DOWN + ENTER)
    await settle()
    expect(chosen).toEqual(['deny'])
  })
})
