import React from 'react'
import { Box, Text, useInput } from 'ink'
import { useI18n } from '../i18n-context'
import { useKeyState } from './use-key-state'
import { isRelativeRecursiveRm } from '../core/approval-prompt'
import type { ApprovalChoice, ApprovalRequest } from '../core/approval-prompt'

const wrap = (i: number, len: number) => ((i % len) + len) % len

/**
 * A compact, non-JSON rendering of the call under review. The prompt is a
 * decision, not a debugger: the command line or the target path is what the
 * user needs to see, and the exact rule "always allow" would write is printed
 * next to that option.
 */
function detailFor(request: ApprovalRequest): string {
  const input = request.input
  if (typeof input.command === 'string') return `$ ${input.command}`
  if (typeof input.file_path === 'string') return input.file_path
  try {
    return JSON.stringify(input)
  } catch {
    return ''
  }
}

function truncate(text: string, max = 200): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

/**
 * The permission prompt itself — CC's missing half in Mipham.
 *
 * Key handling goes through `useKeyState.read()`, not the rendered closure:
 * remote/paste bursts deliver "↓ Enter" in one chunk, and reading `.value`
 * would choose the row *before* the arrow — the exact bug `/copy` had.
 *
 * `onChoose` is the only output. The engine owns what the choice means
 * (persist a rule, run once, or refuse); this component never touches the
 * permission system, so the same UI cannot drift from the gate's semantics.
 */
export function ApprovalPrompt({
  request,
  onChoose,
}: {
  request: ApprovalRequest
  onChoose: (choice: ApprovalChoice) => void
}) {
  const { t } = useI18n()
  const options: ApprovalChoice[] = request.rule
    ? ['allow-once', 'allow-always', 'deny']
    : ['allow-once', 'deny']
  const idx = useKeyState(0)

  useInput((_input, key) => {
    if (key.escape) {
      onChoose('deny')
      return
    }
    if (key.return) {
      const choice = options[Math.min(idx.read(), options.length - 1)]
      if (choice) onChoose(choice)
      return
    }
    if (key.upArrow) idx.set((prev) => wrap(prev - 1, options.length))
    if (key.downArrow) idx.set((prev) => wrap(prev + 1, options.length))
  })

  const label = (choice: ApprovalChoice): string => {
    switch (choice) {
      case 'allow-once':
        return t('ui.approval.allow_once')
      case 'allow-always':
        return t('ui.approval.allow_always', { rule: request.rule ?? '' })
      case 'deny':
        return t('ui.approval.deny')
    }
  }

  const selected = Math.min(idx.value, options.length - 1)
  const command = typeof request.input.command === 'string' ? request.input.command : null
  const showCwd = command !== null && request.cwd !== undefined && isRelativeRecursiveRm(command)

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="yellow" padding={1}>
      <Box marginBottom={1}>
        <Text bold color="yellow">
          {t('ui.approval.title')}
        </Text>
        <Text dimColor> {t('ui.approval.hint')}</Text>
      </Box>
      <Box marginBottom={1} flexDirection="column">
        <Text bold>{request.tool}</Text>
        <Text dimColor>{truncate(detailFor(request))}</Text>
        {showCwd && <Text dimColor> {t('ui.approval.runs_in', { cwd: request.cwd ?? '' })}</Text>}
      </Box>
      {options.map((choice, i) => {
        const isSelected = i === selected
        return (
          <Box key={choice} flexDirection="column">
            <Text color={isSelected ? 'yellow' : 'white'} bold={isSelected}>
              {isSelected ? '▶ ' : '  '}
              {label(choice)}
            </Text>
            {choice === 'allow-always' && <Text dimColor> {t('ui.approval.persist_note')}</Text>}
          </Box>
        )
      })}
    </Box>
  )
}
