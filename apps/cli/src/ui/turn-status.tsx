import React, { useEffect, useState } from 'react'
import { Box, Text } from 'ink'
import { useI18n } from '../i18n-context'

export interface ThinkingTiming {
  /** When the current reasoning segment began, or null when not thinking. */
  startedAt: number | null
  /** Total finished reasoning time this turn (milliseconds). */
  finishedMs: number
}

export interface TurnStatusProps {
  startTime: number
  /** Tokens reported for this turn so far. 0/undefined ⇒ omitted, never printed as 0. */
  tokens?: number
  thinking?: ThinkingTiming | null
  /** Tick counter from App — drives the verb rotation and elapsed-time refresh. */
  tick: number
  /** Show rotating footer tips under the spinner. */
  showTip?: boolean
}

const VERB_KEYS = [
  'ui.loading.spinning',
  'ui.loading.thinking',
  'ui.loading.pondering',
  'ui.loading.cerebrating',
  'ui.loading.contemplating',
  'ui.loading.deliberating',
  'ui.loading.warping',
  'ui.loading.analyzing',
  'ui.loading.synthesizing',
  'ui.loading.orchestrating',
  'ui.loading.computing',
  'ui.loading.processing',
] as const

/** Every tip advertises a feature that is actually wired in this CLI. */
export const TIP_KEYS = [
  'ui.tips.rewind',
  'ui.tips.agents',
  'ui.tips.focus',
  'ui.tips.expand',
  'ui.tips.loop',
  'ui.tips.permissions',
  'ui.tips.interrupt',
  'ui.tips.resume',
  'ui.tips.statusline',
  'ui.tips.model',
  'ui.tips.worktrees',
  'ui.tips.permission_rules',
  'ui.tips.code_review_low',
  'ui.tips.plan_mode',
  'ui.tips.loop_repeat',
] as const

const TIP_COUNT = 3
const TIP_ROTATE_MS = 12_000

/** Pick a rotating loading verb key (changes every 2 ticks, same pace as the input placeholder). */
export function activityVerbKey(tick: number): string {
  const i = Math.floor(Math.max(0, tick) / 2) % VERB_KEYS.length
  return VERB_KEYS[i]!
}

/** Format seconds like `38s`, `2m 3s`, `1h 26m 38s`. */
export function formatStatusDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const rem = s % 60
  if (m < 60) return `${m}m ${rem}s`
  const h = Math.floor(m / 60)
  return `${h}h ${m % 60}m ${rem}s`
}

/** Compact token count: 999 → "999", 53_800 → "53.8k", 1_200_000 → "1.2M". */
export function formatStatusTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

/** Build the parenthesised summary after the spinner verb: `(elapsed · ↓ tokens · thinking/thought for)`. */
export function formatActivitySummary({
  startTime,
  tokens,
  thinking,
  now,
}: {
  startTime: number
  tokens?: number
  thinking?: ThinkingTiming | null
  now: number
}): string {
  const parts: string[] = [formatStatusDuration((now - startTime) / 1000)]
  if (typeof tokens === 'number' && tokens > 0) {
    parts.push(`↓ ${formatStatusTokens(tokens)} tokens`)
  }
  if (thinking && thinking.startedAt !== null) {
    parts.push(`thinking ${formatStatusDuration((now - thinking.startedAt) / 1000)}`)
  }
  if (thinking && thinking.finishedMs > 0) {
    parts.push(`thought for ${formatStatusDuration(thinking.finishedMs / 1000)}`)
  }
  return `(${parts.join(' · ')})`
}

/** Deterministic window of tip keys for a rotation offset. */
export function visibleTipKeys(window: number, count: number = TIP_COUNT): string[] {
  const n = TIP_KEYS.length
  const start = ((Math.floor(window) % n) + n) % n
  const take = Math.min(Math.max(0, count), n)
  return Array.from({ length: take }, (_, i) => TIP_KEYS[(start + i) % n]!)
}

export function TurnStatus({ startTime, tokens, thinking, tick, showTip = true }: TurnStatusProps) {
  const { t } = useI18n()
  const [tipWindow, setTipWindow] = useState(0)

  useEffect(() => {
    if (!showTip) return
    const timer = setInterval(() => setTipWindow((w) => w + 1), TIP_ROTATE_MS)
    return () => clearInterval(timer)
  }, [showTip])

  const summary = formatActivitySummary({ startTime, tokens, thinking, now: Date.now() })
  const tips = showTip ? visibleTipKeys(tipWindow) : []

  return (
    <Box flexDirection="column">
      <Box>
        <Text color="#FFA500">
          {'  '}✻ {t(activityVerbKey(tick))}…
        </Text>
        <Text dimColor> {summary}</Text>
      </Box>
      {tips.map((key, i) => (
        <Box key={key}>
          <Text dimColor>{i === 0 ? '  ⎿  ' : '    or '}</Text>
          <Text color={i === 0 ? 'cyan' : undefined} dimColor={i > 0}>
            Tip:{' '}
          </Text>
          <Text dimColor>{t(key)}</Text>
        </Box>
      ))}
    </Box>
  )
}
