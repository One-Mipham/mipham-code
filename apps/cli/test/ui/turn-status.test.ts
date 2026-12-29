import React from 'react'
import { render } from 'ink-testing-library'
import { describe, expect, it } from 'vitest'
import { AgentFooter } from '../../src/ui/agent-footer'
import {
  TIP_KEYS,
  TurnStatus,
  activityVerbKey,
  formatActivitySummary,
  formatStatusDuration,
  formatStatusTokens,
  visibleTipKeys,
} from '../../src/ui/turn-status'
import { I18nProvider } from '../../src/i18n-context'
import { createT } from '../../src/i18n-core/t'
import enUS from '../../src/i18n-core/locales/en-US.json'
import zhCN from '../../src/i18n-core/locales/zh-CN.json'
import type { TranslationMap } from '../../src/i18n-core/types'
import { getCommand } from '../../src/ui/commands'
import { DEFERRED_TOOL_NAMES } from '../../src/core/deferred-tools'

const t = createT(enUS as TranslationMap, enUS as TranslationMap)

function renderEn(node: React.ReactNode): string {
  const { lastFrame, unmount } = render(
    React.createElement(I18nProvider, { locale: 'en-US', t, children: node }),
  )
  const frame = lastFrame() ?? ''
  unmount()
  return frame
}

describe('TurnStatus — spinner summary formatting', () => {
  it('formats durations as seconds, minutes, and hours', () => {
    expect(formatStatusDuration(0)).toBe('0s')
    expect(formatStatusDuration(38)).toBe('38s')
    expect(formatStatusDuration(123)).toBe('2m 3s')
    expect(formatStatusDuration(1 * 3600 + 26 * 60 + 38)).toBe('1h 26m 38s')
  })

  it('formats token counts compactly', () => {
    expect(formatStatusTokens(999)).toBe('999')
    expect(formatStatusTokens(53_800)).toBe('53.8k')
    expect(formatStatusTokens(1_200_000)).toBe('1.2M')
  })

  it('builds elapsed · tokens · thinking summary and omits unknown values', () => {
    const now = 10_000_000
    expect(
      formatActivitySummary({
        startTime: now - (1 * 3600 + 26 * 60 + 38) * 1000,
        tokens: 53_800,
        thinking: { startedAt: now - 25_000, finishedMs: 2000 },
        now,
      }),
    ).toBe('(1h 26m 38s · ↓ 53.8k tokens · thinking 25s · thought for 2s)')

    expect(
      formatActivitySummary({
        startTime: now,
        tokens: 0,
        thinking: { startedAt: null, finishedMs: 0 },
        now,
      }),
    ).toBe('(0s)')
  })

  it('rotates loading verbs every two ticks', () => {
    const first = activityVerbKey(0)
    expect(activityVerbKey(1)).toBe(first)
    expect(activityVerbKey(2)).not.toBe(first)
  })

  it('includes the Warping and Deliberating verbs', () => {
    const seen = new Set(Array.from({ length: 40 }, (_, tick) => activityVerbKey(tick)))
    expect(seen.has('ui.loading.warping')).toBe(true)
    expect(seen.has('ui.loading.deliberating')).toBe(true)
  })
})

describe('TurnStatus — footer tips', () => {
  it('shows three translated tips with the first marked by ⎿ and the rest by or', () => {
    const frame = renderEn(
      React.createElement(TurnStatus, { startTime: Date.now() - 5000, tick: 0, tokens: 1234 }),
    )
    expect(frame).toContain('✻ Spinning…')
    expect(frame).toContain('(5s · ↓ 1.2k tokens)')
    expect(frame).toContain('⎿  Tip: Use /rewind')
    expect(frame).toContain('or Tip: Press Ctrl+G')
    expect(frame).toContain('or Tip: Press Ctrl+F')
    expect((frame.match(/Tip:/g) ?? []).length).toBe(3)
  })

  it('all tip keys resolve in both locales (no raw dotted keys reach users)', () => {
    for (const locale of [enUS as TranslationMap, zhCN as TranslationMap]) {
      const translate = createT(locale, locale)
      for (const key of TIP_KEYS) {
        const value = translate(key)
        expect(value, key).not.toBe(key)
        expect(value.length, key).toBeGreaterThan(0)
      }
    }
  })

  it('visibleTipKeys wraps deterministically', () => {
    expect(visibleTipKeys(0, 2)).toEqual([TIP_KEYS[0], TIP_KEYS[1]])
    expect(visibleTipKeys(TIP_KEYS.length, 2)).toEqual([TIP_KEYS[0], TIP_KEYS[1]])
    expect(visibleTipKeys(1, 2)).toEqual([TIP_KEYS[1], TIP_KEYS[2]])
  })

  it('adds worktree, permission-rule and low-effort review tips', () => {
    for (const key of [
      'ui.tips.worktrees',
      'ui.tips.permission_rules',
      'ui.tips.code_review_low',
    ]) {
      expect(TIP_KEYS).toContain(key)
    }
    const translate = createT(enUS as TranslationMap, enUS as TranslationMap)
    expect(translate('ui.tips.worktrees')).toContain('git worktrees')
    expect(translate('ui.tips.permission_rules')).toContain('/permissions')
    expect(translate('ui.tips.code_review_low')).toContain('/code-review low')
  })

  it('every feature advertised by the new tips is wired in this CLI', () => {
    expect(getCommand('/permissions')).toBeDefined()
    expect(getCommand('/code-review')).toBeDefined()
    expect(DEFERRED_TOOL_NAMES).toContain('EnterWorktree')
    expect(getCommand('/fork')).toBeDefined()
  })

  it('adds plan-mode and looping-prompt tips', () => {
    for (const key of ['ui.tips.plan_mode', 'ui.tips.loop_repeat']) {
      expect(TIP_KEYS).toContain(key)
    }
    const translate = createT(enUS as TranslationMap, enUS as TranslationMap)
    expect(translate('ui.tips.plan_mode')).toContain('plan mode')
    expect(translate('ui.tips.plan_mode')).toContain('shift+tab')
    expect(translate('ui.tips.loop_repeat')).toContain('/loop')
    expect(getCommand('/loop')).toBeDefined()
  })

  it('showTip=false omits the tip block', () => {
    const frame = renderEn(
      React.createElement(TurnStatus, {
        startTime: Date.now(),
        tick: 0,
        showTip: false,
      }),
    )
    expect(frame).toContain('✻ Spinning…')
    expect(frame).not.toContain('Tip:')
  })
})

describe('AgentFooter — spinner and tips sit below the active tool line', () => {
  it('renders Bash line, then spinner summary, then tips in that order', () => {
    const now = Date.now()
    const frame = renderEn(
      React.createElement(AgentFooter, {
        agents: [],
        tick: 0,
        activeTool: { name: 'Bash', detail: 'ls -la', startTime: now - 2000 },
        turnStatus: {
          startTime: now - 5000,
          tokens: 53800,
          thinking: { startedAt: now - 25000, finishedMs: 2000 },
        },
      }),
    )
    const bashAt = frame.indexOf('[Bash ls -la')
    const spinnerAt = frame.indexOf('✻ Spinning…')
    const tipAt = frame.indexOf('⎿  Tip:')
    expect(bashAt).toBeGreaterThanOrEqual(0)
    expect(spinnerAt).toBeGreaterThan(bashAt)
    expect(tipAt).toBeGreaterThan(spinnerAt)
    expect(frame).toContain('↓ 53.8k tokens')
    expect(frame).toContain('thinking 25s')
    expect(frame).toContain('thought for 2s')
  })

  it('hides tips when statusline hints are disabled but keeps the spinner', () => {
    const frame = renderEn(
      React.createElement(AgentFooter, {
        agents: [],
        tick: 0,
        turnStatus: { startTime: Date.now() - 1000 },
        showTip: false,
      }),
    )
    expect(frame).toContain('✻ Spinning…')
    expect(frame).not.toContain('Tip:')
  })
})
