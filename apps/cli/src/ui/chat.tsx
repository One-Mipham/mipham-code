import React, { useMemo } from 'react'
import { Box, Text } from 'ink'
import { useI18n } from '../i18n-context'
import type { ChatMessage } from './app'
import {
  decodeDisplayEntities,
  safeSliceWithEllipsis,
  sanitizeInlineField,
  stripControlCharsForDisplay,
} from '../shared/sanitize'
import { homedir } from 'node:os'
import { isCompactionSummary } from '../core/session-log'
import type { UpdateStatus } from '../shared/update'

interface ChatPanelProps {
  messages: ChatMessage[]
  focusMode?: boolean
  /** Fold runs of ≥3 consecutive tool calls in the default view (Ctrl+O flips it). */
  autoFold?: boolean
  /** A turn is in flight — the moment the focus tip is worth offering. */
  turnActive?: boolean
  /** Current CLI version, shown in the startup banner title ("Mipham Code v0.85.46"). */
  version?: string
  /** Startup update check result, surfaced in the banner so the opening window shows the pending version too. */
  updateStatus?: UpdateStatus | null
}

/**
 * The port untrusted **multi-line** text takes to terminal output.
 *
 * Tool arguments, tool output and model prose pass through here; `\n` is kept
 * because those are legitimately multi-line. Control characters in them are not
 * visible content; they are terminal instructions (CR overwrites the row, ESC
 * starts a sequence), so they are removed rather than shown. See
 * `stripControlCharsForDisplay` for what is kept and why.
 *
 * **One-line fields do not come through here.** A tool *name* is rendered on a row
 * of its own, where the `\n` this function keeps forges an extra row — so names go
 * through `sanitizeInlineField` (the same recipe minus `\n`), the way
 * `agent-footer.tsx` and `input.tsx` already do. The name below used to be
 * interpolated raw, on the theory that this function was the only way in; it is not.
 * The same holds for the `↳ name1 ↳ name2` line `summarizeToolGroup` composes: one
 * line, names straight off the model's `tool_use`, so the single-line gate.
 */
function display(text: string): string {
  return stripControlCharsForDisplay(text)
}

/**
 * Render at most this many lines of a message body.
 *
 * Ink lays out the *whole* string on every render, and a streamed turn re-renders
 * continuously — so a model answer of tens of thousands of lines (a dumped file,
 * a runaway loop) makes every chunk reflow the entire body, at ~16 fps. The tail
 * is dropped with a visible count rather than silently: the model may well have
 * written something worth scrolling to, and a truncated view that says so lets
 * the user ask for the rest instead of believing they saw all of it.
 *
 * Applied to every non-tool body (user pastes hit the same wall).
 */
const MAX_RENDERED_LINES = 50

/**
 * Render at most this many characters of a single message body.
 *
 * The line cap above does not bound a *single* enormous line — a resumed
 * message carrying a data URL or a minified blob renders whole, and Ink lays it
 * out on every streamed chunk. Say how much was dropped rather than pretending
 * the view is complete (CC 2.1.334-018).
 */
const MAX_RENDERED_CHARS = 20_000

function capRenderedLines(text: string): string {
  if (text.length > MAX_RENDERED_CHARS) {
    const hidden = text.length - MAX_RENDERED_CHARS
    return (
      text.slice(0, MAX_RENDERED_CHARS) +
      `\n… ${hidden.toLocaleString('en-US')} more character${hidden === 1 ? '' : 's'}`
    )
  }
  let newlines = 0
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) newlines++
  if (newlines < MAX_RENDERED_LINES) return text
  const lines = text.split('\n')
  const hidden = lines.length - MAX_RENDERED_LINES
  return (
    lines.slice(0, MAX_RENDERED_LINES).join('\n') +
    `\n… ${hidden} more line${hidden === 1 ? '' : 's'}`
  )
}

/** Format cwd for display: replace HOME with ~, truncate if too long */
function displayCwd(): string {
  const cwd = process.cwd()
  const home = homedir()
  const shown = home && cwd.startsWith(home) ? '~' + cwd.slice(home.length) : cwd
  // A folder name can contain a newline or an escape sequence (they are just
  // bytes on every filesystem this runs on). The header is one line and is
  // written to the terminal verbatim, so the same inline strip the tool name
  // gets applies here — otherwise the "header" can split into lines or carry a
  // raw SGR the user cannot see.
  return sanitizeInlineField(shown)
}

/** Map tool names to dot colors — Claude Code parity */
function toolColor(name: string): string {
  switch (name) {
    case 'Bash':
    case 'Read':
    case 'Glob':
    case 'Grep':
      return 'white'
    case 'Write':
    case 'Edit':
    case 'Update':
      return 'red'
    case 'Agent':
    case 'Task':
    case 'Skill':
    case 'Workflow':
      return 'magenta'
    case 'WebSearch':
    case 'WebFetch':
      return 'blue'
    default:
      return 'white'
  }
}

/**
 * Memoized single message row — skips re-render when content hasn't changed.
 * This prevents O(n) re-renders of the entire chat history on every streaming chunk.
 * The custom comparator returns true (skip render) when content, role, and collapse
 * state are identical to the previous render.
 */
const MessageRow = React.memo(
  function MessageRow({
    msg,
    streaming,
  }: {
    msg: ChatMessage
    isLast: boolean
    /** True only for the message currently being streamed. */
    streaming?: boolean
  }) {
    const { t } = useI18n()
    return (
      <Box
        flexDirection="column"
        marginTop={msg.toolMeta ? 0 : 1}
        marginBottom={msg.toolMeta ? 0 : 1}
      >
        {msg.toolMeta ? (
          <Box flexDirection="column">
            {/* Tool call line: ⏺ ToolName(detail) — Claude Code parity */}
            {msg.toolMeta.name ? (
              <Text color={toolColor(msg.toolMeta.name)}>
                {msg.toolMeta.collapsed ? '⏺' : '⏺ ▼'} {sanitizeInlineField(msg.toolMeta.name)}
                {msg.toolMeta.input
                  ? ` (${safeSliceWithEllipsis(display(msg.toolMeta.input), 120)})`
                  : ''}
              </Text>
            ) : null}
            {/* Tool result line: ⎿  summary text */}
            {msg.toolMeta.notRun ? (
              // Held back by the auto-mode classifier: it never ran, so the text
              // below is the *reason*, not output. Labelling it keeps a held-back
              // call from reading as a tool that ran and returned this (296-056).
              <Text dimColor>
                {'  ⎿  '}
                {t('ui.tool.not_run')}
                {msg.toolMeta.output
                  ? ` — ${safeSliceWithEllipsis(display(msg.toolMeta.output), 300)}`
                  : ''}
              </Text>
            ) : msg.toolMeta.noResult ? (
              // The call ended without output. Saying so is the point: an empty
              // result line is indistinguishable from a call that is still
              // running (323-079).
              <Text dimColor>
                {'  ⎿  '}
                {t('ui.tool.no_result_recorded')}
              </Text>
            ) : msg.toolMeta.output ? (
              <Text dimColor>
                {'  ⎿  '}
                {safeSliceWithEllipsis(display(msg.toolMeta.output), 300)}
              </Text>
            ) : msg.content && !msg.toolMeta.collapsed ? (
              <Text dimColor>{display(msg.content)}</Text>
            ) : null}
          </Box>
        ) : (
          <>
            {isCompactionSummary(msg) ? (
              // The summary is stored as a user message (that is the role the
              // model reads it in), but showing it under the user label made a
              // resumed session claim the user had typed the whole thing.
              <Text bold color="yellow">
                ⚑ {t('ui.compaction.role_label')}:
              </Text>
            ) : msg.role === 'user' ? (
              <Text bold color="green">
                ▸ {displayCwd()}:
              </Text>
            ) : msg.role === 'assistant' ? (
              <Text bold color="magenta">
                ◆ {t('ui.assistant.role_label')}:
              </Text>
            ) : msg.role === 'system' ? (
              <Text bold color="yellow">
                ⚠ {t('ui.system.role_label')}:
              </Text>
            ) : null}
            <Text>
              {streaming
                ? capRenderedLines(display(decodeDisplayEntities(msg.content)))
                : display(decodeDisplayEntities(msg.content))}
            </Text>
          </>
        )}
      </Box>
    )
  },
  (prev, next) =>
    prev.msg.content === next.msg.content &&
    prev.msg.role === next.msg.role &&
    prev.msg.toolMeta?.collapsed === next.msg.toolMeta?.collapsed &&
    prev.streaming === next.streaming,
)

export function ChatPanel({
  messages,
  focusMode,
  autoFold = true,
  turnActive,
  version,
  updateStatus,
}: ChatPanelProps) {
  const { t } = useI18n()
  // Memoize display message computation to avoid O(n) compact on every render.
  // During streaming, messages changes on every chunk; without memoization,
  // compactToolGroups/compactForFocus re-iterates the full message list on each
  // chunk, saturating the event loop at 20-50 chunks/sec.
  const displayMessages = useMemo(
    () => (focusMode ? compactForFocus(messages) : compactToolGroups(messages, autoFold)),
    [messages, focusMode, autoFold],
  )

  return (
    <Box flexDirection="column" marginY={1} flexGrow={1}>
      {focusMode && messages.length > 0 && (
        <Box marginBottom={1}>
          <Text dimColor>
            🔍 {t('ui.chat.focus_hint')} — {countHidden(messages, displayMessages, t)} ·{' '}
            {t('ui.chat.toggle_focus_hint')} · {t('ui.chat.expand_hint')}
          </Text>
        </Box>
      )}
      {/*
        Offer focus while a turn is running — that is when the transcript grows
        fastest and when someone is most likely to want it — rather than only
        documenting it in the idle banner, where it is read before there is
        anything to focus on. Shown only outside focus mode, and the text names
        the way back so trying it cannot strand anyone.
      */}
      {turnActive && !focusMode && messages.length > 0 && (
        <Box marginBottom={1}>
          <Text dimColor>{t('ui.chat.try_focus_tip')}</Text>
        </Box>
      )}
      {messages.length === 0 && (
        <Box flexDirection="column">
          <Box marginBottom={1}>
            <Text color="cyan" bold>
              {t('ui.banner.title')}
              {version ? ` v${version}` : ''}
            </Text>
            <Text dimColor> — {t('ui.banner.subtitle')}</Text>
          </Box>
          <Text dimColor>{t('ui.banner.tagline')}</Text>
          {updateStatus && (
            <Box marginTop={1}>
              <Text color="green">
                {updateStatus.state === 'installed'
                  ? `✔ ${t('ui.status.update_installed_restart')}`
                  : `✔ ${t('ui.status.update_available', { version: updateStatus.latest })}`}
              </Text>
            </Box>
          )}
          <Box marginTop={1}>
            <Text dimColor>{t('ui.banner.start_message')}</Text>
          </Box>
          <Box marginTop={1}>
            <Text dimColor>{t('ui.banner.controls_hint')}</Text>
          </Box>
          <Box marginTop={1}>
            <Text dimColor>{t('ui.banner.tip_clear')}</Text>
          </Box>
        </Box>
      )}
      {displayMessages.map((msg, i) => (
        <MessageRow
          key={`${i}-${msg.role}-${typeof msg.content === 'string' ? msg.content.length : 0}`}
          msg={msg}
          isLast={i === displayMessages.length - 1}
          streaming={Boolean(turnActive) && i === displayMessages.length - 1}
        />
      ))}
    </Box>
  )
}

/**
 * Pair each tool_use message with its following tool_result message(s),
 * showing every tool individually with its name, detail, and output.
 *
 * Claude Code parity: each tool renders as:
 *   ⏺ ToolName (detail)        ← colored per tool type
 *     ⎿  output summary          ← dimmed below
 *
 * Only true duplicates (same tool name + same detail) are collapsed
 * into a single entry with a count.
 */
function compactToolGroups(messages: ChatMessage[], autoFold = true): ChatMessage[] {
  const result: ChatMessage[] = []
  let current: ChatMessage | null = null

  for (const msg of messages) {
    // Tool call with a name → flush previous, start a new one
    if (msg.toolMeta?.name && !msg.toolMeta.name.startsWith('tools (')) {
      if (current) result.push(current)
      current = { ...msg }
      continue
    }

    // Tool result (no name, has output or records its ending) → merge into
    // the current tool. `noResult` rows carry no output, so a merge condition
    // that only looked at `output` left them as separate nameless rows.
    if (msg.toolMeta && !msg.toolMeta.name && (msg.toolMeta.output || msg.toolMeta.noResult)) {
      if (current) {
        current = {
          ...current,
          content: msg.content,
          toolMeta: {
            ...current.toolMeta!,
            output: msg.toolMeta.output,
            // 结果行上的标记必须跟着合并走：合并把结果行的 toolMeta 并进工具调用行，
            // 漏掉它，`notRun` 就停在**没人渲染的那一份**上（296-056）。
            ...(msg.toolMeta.notRun ? { notRun: true } : {}),
            ...(msg.toolMeta.noResult ? { noResult: true } : {}),
          },
        }
      }
      // Orphan tool result (no preceding tool_use) → skip
      continue
    }

    // Already-grouped message (from a previous compact cycle) or non-tool
    if (current) {
      result.push(current)
      current = null
    }
    // Skip orphan tool-result messages without a preceding tool_use
    if (msg.toolMeta && !msg.toolMeta.name && (msg.toolMeta.output || msg.toolMeta.noResult)) {
      continue
    }
    result.push(msg)
  }

  // Flush any remaining tool
  if (current) result.push(current)
  return autoFold ? foldLongToolRuns(result) : result
}

/**
 * In the default (non-focus) view, a run of at least this many consecutive tool
 * calls is folded into one summary row (`tools (N)` with the tool names). A
 * quick startup probe used to scroll a dozen `⏺ Bash` rows; two or fewer tools
 * stay itemised. Ctrl+O expands the folded row, Ctrl+F switches to full focus.
 */
const AUTO_FOLD_TOOL_THRESHOLD = 3

function foldLongToolRuns(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = []
  let run: ChatMessage[] = []
  const flush = (): void => {
    if (run.length >= AUTO_FOLD_TOOL_THRESHOLD) out.push(summarizeToolGroup(run))
    else out.push(...run)
    run = []
  }
  for (const msg of messages) {
    // Already-grouped rows are a boundary, not something to fold again.
    if (msg.toolMeta?.name && !msg.toolMeta.name.startsWith('tools (')) {
      run.push(msg)
      continue
    }
    flush()
    out.push(msg)
  }
  flush()
  return out
}

/**
 * Compact messages for focus view:
 * - Groups consecutive tool calls into [▶ N tools] ↳ name1 ↳ name2 summary lines
 * - Keeps all user, assistant, and system messages intact
 */
function compactForFocus(messages: ChatMessage[]): ChatMessage[] {
  const result: ChatMessage[] = []
  let toolGroup: ChatMessage[] = []

  for (const msg of messages) {
    if (msg.toolMeta) {
      toolGroup.push(msg)
    } else {
      // Flush pending tool group
      if (toolGroup.length > 0) {
        result.push(summarizeToolGroup(toolGroup))
        toolGroup = []
      }
      result.push(msg)
    }
  }
  // Flush remaining
  if (toolGroup.length > 0) {
    result.push(summarizeToolGroup(toolGroup))
  }

  return result
}

/**
 * Summarize a group of tool calls into a single compact message.
 *
 * Exported for `test/ui/chat-control-chars.test.ts`, which pins the composition
 * itself: names come from the model's `tool_use`, and this line is a **one-line**
 * display string, so each name goes through the single-line gate rather than
 * `display()` — the latter keeps `\n` for legitimately multi-line bodies, and a
 * `\n` in a name forges a row here just as it did on the tool-call row.
 *
 * That line is not rendered by today's `MessageRow` (the `toolMeta` branch is
 * taken, where `output` wins and `collapsed: true` blocks the `content`
 * fallback) — so this is hardening the composed value, not fixing an observed
 * leak. It keeps the string safe under whichever renderer reads it next.
 */
export function summarizeToolGroup(tools: ChatMessage[]): ChatMessage {
  const names = tools.map((t) => t.toolMeta!.name)
  const uniqueNames = [...new Set(names)]
  const toolList = uniqueNames.map((n) => `↳ ${sanitizeInlineField(n)}`).join('  ')
  return {
    role: 'system',
    content: `[▶ ${tools.length} tool${tools.length > 1 ? 's' : ''}]  ${toolList}`,
    toolMeta: {
      name: `tools (${tools.length})`,
      input: toolList,
      output: tools.map((t) => t.content).join('\n'),
      collapsed: true,
    },
  }
}

/** Count how many messages are hidden in focus mode. */
function countHidden(
  all: ChatMessage[],
  compacted: ChatMessage[],
  t: (key: string, params?: Record<string, string>) => string,
): string {
  const toolCount = all.filter((m) => m.toolMeta).length
  const hidden = all.length - compacted.length
  if (hidden <= 0) return t('ui.chat.showing_all', { count: String(all.length) })
  return t('ui.chat.tool_outputs_folded', { hidden: String(hidden), toolCount: String(toolCount) })
}
