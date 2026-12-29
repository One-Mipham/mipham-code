import React, { useState, useEffect, useRef, useMemo } from 'react'
import { Box, Text, useInput } from 'ink'
import { getCommandList, rankCommandMatches } from './commands.js'
import { CommandPicker } from './command-picker.js'
import { useI18n } from '../i18n-context'
import { discoverSessions } from '../agent/cross-session/discovery'
import { collectMentionHints } from './mention-suggestions'
import { requestSuggestion, shouldAutocomplete, type RecentMessage } from '../core/autocomplete'
import type { Llm } from '../providers/llm'
import { sanitizeInlineField } from '../shared/sanitize'

interface InputBarProps {
  onSubmit: (input: string) => void
  isLoading: boolean
  /** Ctrl+P → open model picker */
  onTogglePicker?: () => void
  /** Ctrl+F → toggle focus mode */
  onToggleFocus?: () => void
  /** Ctrl+O → expand last tool call */
  onToggleExpand?: () => void
  /** Ctrl+G → toggle agent view dashboard */
  onToggleAgentView?: () => void
  /** Shift+Tab → cycle permission mode */
  onCyclePermission?: () => void
  /** Escape → cancel loading / clear draft */
  onCancel?: () => void
  /** When false, don't auto-open the slash-command picker when typing `/`. */
  showCommandPicker?: boolean
  /**
   * ↑/↓ 翻历史用的已提交输入。**由调用方持有，不放本组件内** —— app.tsx 有三条路径把
   * InputBar 整个卸载（`pickerOpen` 三元 / `apiKeyPrompt` 早退 / Ctrl+G），
   * 放在这里会被卸载清空（ROADMAP D7）。
   */
  history: string[]
  /** 提交时把该条追加进 history（由调用方落 state）。 */
  onHistoryAppend: (value: string) => void
  /** LLM 续写建议所需的模型（app.tsx 传；RemoteEngine 下 undefined → 补全禁用）。 */
  llm?: Llm
  /** 最近对话上下文（供续写贴合）。 */
  recentMessages?: RecentMessage[]
  /** 默认 true；app.tsx 传 config.autocomplete?.enabled ?? true。 */
  autocompleteEnabled?: boolean
  /** 默认 400ms；app.tsx 传 config.autocomplete?.debounceMs ?? 400。 */
  autocompleteDebounceMs?: number
  /**
   * 草稿文本（由调用方持有）。本组件会被调用方卸载（模型选择器 / API-key 提示 /
   * Ctrl+G 面板），草稿若只活在这里会随卸载消失；调用方持有后，重新挂载时从
   * 这里取回。
   */
  draft?: string
  /** 每次草稿变化同步给调用方。 */
  onDraftChange?: (value: string) => void
  /** Additional workspace roots for @ file/dir suggestions. */
  workspaceDirs?: string[]
}

// ── Loading verb keys (i18n) ──

const LOADING_KEYS = [
  'ui.loading.doodling',
  'ui.loading.forging',
  'ui.loading.cerebrating',
  'ui.loading.recombobulating',
  'ui.loading.thinking',
  'ui.loading.computing',
  'ui.loading.processing',
  'ui.loading.analyzing',
  'ui.loading.generating',
  'ui.loading.dreaming',
  'ui.loading.pondering',
  'ui.loading.ruminating',
  'ui.loading.deliberating',
  'ui.loading.contemplating',
  'ui.loading.synthesizing',
  'ui.loading.calculating',
  'ui.loading.inferring',
  'ui.loading.optimizing',
  'ui.loading.compiling',
  'ui.loading.orchestrating',
  'ui.loading.harmonizing',
  'ui.loading.galvanizing',
  'ui.loading.illuminating',
  'ui.loading.manifesting',
  'ui.loading.transmogrifying',
  'ui.loading.actualizing',
]

const COMPLETED_KEYS = [
  'ui.loading.completed_brewed',
  'ui.loading.completed_churned',
  'ui.loading.completed_cooked',
  'ui.loading.completed_sauteed',
  'ui.loading.completed_cogitated',
  'ui.loading.completed_crunched',
]

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]!
}

/**
 * 归一化输入：多行粘贴折叠成单行（CR/LF/Tab → 空格）。
 * ink-text-input 是单行组件，嵌入的 \r 会拉回行首覆盖显示、\n 会 trap 光标。
 */
export function normalizeInput(input: string): string {
  return input.replace(/[\r\n\t]+/g, ' ')
}

/** Cursor-aware edit state — value plus the insertion point (0..value.length). */
export interface EditState {
  value: string
  cursor: number
}

/** A single editing keystroke, normalized away from Ink's key object for testability. */
export type EditAction =
  | { type: 'moveLeft' }
  | { type: 'moveRight' }
  | { type: 'backspace' }
  | { type: 'delete' }
  | { type: 'insert'; text: string }

const graphemeSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null

/**
 * Split a string into user-perceived characters (grapheme clusters), each with
 * its start offset in UTF-16 code units.
 *
 * The cursor used to count code units, so on macOS filesystem names — stored NFD,
 * where `é` is `e` + a combining accent — an arrow key could park the caret
 * *inside* a character, and Backspace deleted half of one. `Intl.Segmenter` is the
 * only thing that gets this right across emoji ZWJ sequences and combining marks;
 * `Array.from` (code-point split) is the fallback when the runtime lacks it, and
 * still beats splitting surrogates.
 */
function graphemes(value: string): Array<{ segment: string; index: number }> {
  if (graphemeSegmenter) {
    return Array.from(graphemeSegmenter.segment(value), (s) => ({
      segment: s.segment,
      index: s.index,
    }))
  }
  const out: Array<{ segment: string; index: number }> = []
  let index = 0
  for (const segment of value) {
    out.push({ segment, index })
    index += segment.length
  }
  return out
}

/** Start offset of the grapheme immediately before `cursor` (0 at the beginning). */
function prevGraphemeStart(value: string, cursor: number): number {
  let start = 0
  for (const { index } of graphemes(value)) {
    if (index >= cursor) break
    start = index
  }
  return start
}

/** End offset of the grapheme at or immediately after `cursor`. */
function nextGraphemeEnd(value: string, cursor: number): number {
  for (const { segment, index } of graphemes(value)) {
    if (index + segment.length > cursor) return index + segment.length
  }
  return value.length
}

/**
 * The grapheme starting exactly at `cursor`, or null when the cursor sits at the
 * end (or, defensively, mid-cluster). Used to draw one whole character under the
 * block cursor instead of a single code unit.
 */
export function graphemeAt(
  value: string,
  cursor: number,
): { segment: string; start: number; end: number } | null {
  for (const { segment, index } of graphemes(value)) {
    if (index === cursor) return { segment, start: index, end: index + segment.length }
    if (index > cursor) break
  }
  return null
}

/**
 * Pure cursor-editing transition. Returns a new state (or the same state when
 * the action is a no-op). The cursor always lands on a grapheme boundary, so a
 * step never splits a character the user sees as one.
 */
export function applyEdit(state: EditState, action: EditAction): EditState {
  const { value, cursor } = state
  switch (action.type) {
    case 'moveLeft': {
      const prev = prevGraphemeStart(value, cursor)
      return prev === cursor ? state : { value, cursor: prev }
    }
    case 'moveRight': {
      const next = nextGraphemeEnd(value, cursor)
      return next === cursor ? state : { value, cursor: next }
    }
    case 'backspace': {
      if (cursor === 0) return state
      const start = prevGraphemeStart(value, cursor)
      return {
        value: value.slice(0, start) + value.slice(cursor),
        cursor: start,
      }
    }
    case 'delete': {
      if (cursor >= value.length) return state
      const end = nextGraphemeEnd(value, cursor)
      return { value: value.slice(0, cursor) + value.slice(end), cursor }
    }
    case 'insert': {
      if (!action.text) return state
      return {
        value: value.slice(0, cursor) + action.text + value.slice(cursor),
        cursor: cursor + action.text.length,
      }
    }
  }
}

/**
 * Map an Ink key object + raw input to a cursor-editing action (null when the key
 * isn't an edit). Extracted from the MiphamTextInput useInput handler so the macOS
 * Backspace quirk is unit-testable.
 *
 * Ink 7 correctly distinguishes the physical Backspace key (terminal sends \x7f →
 * `key.backspace`) from the forward-Delete key (\x1b[3~ → `key.delete`). Ink 5.2.1
 * misparsed both as `key.delete`, which the old backspace fix worked around by
 * treating `key.delete` as backward-delete.
 */
export function keyToEditAction(
  key: { leftArrow?: boolean; rightArrow?: boolean; backspace?: boolean; delete?: boolean },
  input: string,
): EditAction | null {
  if (key.leftArrow) return { type: 'moveLeft' }
  if (key.rightArrow) return { type: 'moveRight' }
  if (key.backspace) return { type: 'backspace' }
  if (key.delete) return { type: 'delete' }
  const cleaned = normalizeInput(input)
  if (cleaned) return { type: 'insert', text: cleaned }
  return null
}

/** Browsing state for arrow-key history navigation. */
export interface HistoryNavState {
  history: string[]
  index: number // -1 = not browsing
  savedDraft: string // draft saved on first up-arrow
}

/**
 * Pure history-navigation transition. Returns the value to display plus the
 * updated browsing state, or null when the key is a no-op (empty history for up,
 * or not browsing for down).
 */
export function navigateHistory(
  state: HistoryNavState,
  dir: 'up' | 'down',
  draft: string,
): { index: number; savedDraft: string; value: string } | null {
  if (dir === 'up') {
    if (state.history.length === 0) return null
    const savedDraft = state.index === -1 ? draft : state.savedDraft
    const index = Math.min(state.index + 1, state.history.length - 1)
    return { index, savedDraft, value: state.history[state.history.length - 1 - index]! }
  }
  // down
  if (state.index === -1) return null
  const index = state.index - 1
  if (index === -1) {
    return { index, savedDraft: '', value: state.savedDraft }
  }
  return {
    index,
    savedDraft: state.savedDraft,
    value: state.history[state.history.length - 1 - index]!,
  }
}

/** True when typing a leading `/` should auto-open the slash-command picker. */
export function shouldAutoOpenPicker(value: string, prevValue: string, enabled: boolean): boolean {
  return enabled && value.startsWith('/') && !prevValue.startsWith('/')
}

/**
 * Mipham 自有的单行文本输入，替代 ink-text-input。
 *
 * 为什么不用 ink-text-input：它把粘贴按「光标偏移切片插入」逐块处理，而
 * cursorOffset 与受控 value 都来自渲染闭包——Ink 会把长粘贴按 stdin read()
 * 边界拆成多块，同一轮 synchronous flush 里后续块读到的仍是旧值，于是「覆盖
 * 前块 / 插到中段」，表现为粘贴内容乱序、丢失、冻住。
 *
 * 这里用 ref 做同步真值：每块按当前 ref 在光标处原子插入（默认光标在末尾），
 * 不依赖 React 渲染时序，分块粘贴自然累积成完整文本。
 */
function MiphamTextInput({
  value,
  onChange,
  onSubmit,
  placeholder = '',
  focus = true,
}: {
  value: string
  onChange: (next: string) => void
  onSubmit: (value: string) => void
  placeholder?: string
  focus?: boolean
}) {
  // 同步真值：valueRef 永远是最新文本；受控 value 仅在渲染时落后于 ref。
  const valueRef = useRef(value)
  // 光标插入点（0..value.length）：cursorRef 供 useInput 同步读，cursor state 驱动渲染。
  const [cursor, setCursor] = useState(value.length)
  const cursorRef = useRef(cursor)

  // 外部改动（箭头历史回填、提交/Esc 清空）时把真值对齐回受控 prop，光标归位到末尾。
  // 组件自身 edit 在 onChange 前已同步更新 valueRef，故 ref 与 prop 相等时跳过，
  // 避免把「中段插入」后的光标错误拉回末尾。
  useEffect(() => {
    if (valueRef.current !== value) {
      valueRef.current = value
      cursorRef.current = value.length
      setCursor(value.length)
    }
  }, [value])

  useInput(
    (input, key) => {
      if (!focus) return
      // 上行/下行/制表/Ctrl 由 InputBar 自己的 useInput 处理（历史导航、热键）。
      if (key.upArrow || key.downArrow || key.tab || (key.shift && key.tab) || key.ctrl) return

      if (key.return) {
        onSubmit(valueRef.current)
        return
      }

      // 把按键归一化为一次光标编辑：左/右移动，退格/删除，或光标处插入（打字/粘贴）。
      // macOS Backspace 发 \x7f，被 Ink 映射成 key.delete（非 key.backspace），
      // 故 keyToEditAction 里两者都按向后删处理。
      const state: EditState = { value: valueRef.current, cursor: cursorRef.current }
      const action = keyToEditAction(key, input)
      if (!action) return

      const next = applyEdit(state, action)
      valueRef.current = next.value
      cursorRef.current = next.cursor
      setCursor(next.cursor)
      // 纯移动不通知父组件（文本未变），只在文本变化时 onChange。
      if (next.value !== state.value) onChange(next.value)
    },
    { isActive: focus },
  )

  // 光标**两个分支都要画**。此前它只写在 placeholder 三元表达式的 else 里，而
  // `value.length === 0 && placeholder` 在真实使用中永远成立（placeholder 是
  // `t('ui.input.placeholder')` 或加载动词，从不是空串）⇒ 初始状态一个光标都没有，
  // 而那正是最常看到的状态。
  //
  // 方块是**显式白色**（`backgroundColor` + 黑字），不是 `inverse`：反显取的是终端
  // **前景色**，主题一换就变成别的颜色；而「白色直立长方形」是定死的形状要求。
  // 落在字符上时即「白块挖空一个黑字」；落在末尾时 `value[cursor]` 是 undefined，
  // 用空格补 —— 空格加背景色就是一整个实心方块。
  // The block covers one whole grapheme, not one code unit: `value[cursor]` on a
  // surrogate pair (emoji) or an NFD accent is half a character, and rendering a
  // lone surrogate puts a replacement glyph on screen.
  const atCursor = graphemeAt(value, cursor)
  // 回显是通往终端的**一道口**（chat.tsx 的 `display()` 管的是转录，不是这里）：
  // 从终端复制来的命令常带颜色转义（`\x1b[31m…`），而 value 除 `\r\n\t` 外不做净化
  // （见 `normalizeInput`）—— 原样渲染时终端把它当控制序列执行，而不是当文字显示。
  // 逐段过单行口，且**前缀与后缀分开净化**：方块的位置由净化后的前缀长度决定，
  // 整串先净化再按原 cursor 切会把方块挪到别的字上。
  const before = sanitizeInlineField(value.slice(0, cursor))
  const atChar = atCursor ? sanitizeInlineField(atCursor.segment) : ''
  const after = atCursor ? sanitizeInlineField(value.slice(atCursor.end)) : ''
  return (
    <Text>
      {before}
      <Text backgroundColor="white" color="black">
        {atChar || ' '}
      </Text>
      {after}
      {value.length === 0 && placeholder ? <Text dimColor>{placeholder}</Text> : null}
    </Text>
  )
}

export function InputBar({
  onSubmit,
  isLoading,
  onTogglePicker,
  onToggleFocus,
  onToggleExpand,
  onToggleAgentView,
  onCyclePermission,
  onCancel,
  showCommandPicker = true,
  history,
  onHistoryAppend,
  llm,
  recentMessages,
  autocompleteEnabled = true,
  autocompleteDebounceMs = 400,
  draft,
  onDraftChange,
  workspaceDirs,
}: InputBarProps) {
  const { t } = useI18n()
  // The draft is seeded from the caller's copy and mirrored back on every change.
  // `app.tsx` unmounts this component when the model picker / API-key prompt /
  // agent view opens; history was hoisted above for exactly that reason, and the
  // typed text was not — opening the picker mid-prompt silently ate it.
  const [value, setLocalValue] = useState(draft ?? '')
  const setValue = (next: string): void => {
    setLocalValue(next)
    onDraftChange?.(next)
  }
  // Ref mirror of value — used by useInput to read latest without stale closure.
  const valueRef = useRef(value)
  // Ref mirror of `pickerActive` for the same reason, and one more: the key
  // handler is declared before the picker state below, so it must not read that
  // variable directly.
  const pickerActiveRef = useRef(false)
  const [verb, setVerb] = useState(() => t(pick(LOADING_KEYS)))
  const [completionVerb, setCompletionVerb] = useState<string | null>(null)
  const prevLoading = useRef(isLoading)

  // ── Message history for arrow-key navigation (Claude Code parity) ──
  // `history` 由调用方持有（见 InputBarProps.history）：本组件不拥有它，因为
  // app.tsx 会卸载本组件，而卸载会清空组件内 state（ROADMAP D7）。
  // 下面两个 ref 是**浏览游标**、不是历史本体，随卸载重置才是对的。
  const historyIndexRef = useRef(-1) // -1 = not browsing history
  const savedDraftRef = useRef('') // saved user draft before browsing history
  // 被清空的草稿的**可恢复槽**：Escape 清空输入时落这里，下一次 Up（输入为空且未在
  // 翻历史）把它放回去。仅靠 history 不够 —— 半途写了一半的行从没进过 history，
  // 清掉就是没了。与 savedDraftRef 分开：那个槽的语义是「翻历史前的草稿」，会被
  // Down 一路用掉，混用会让 Up 第一下就落到更早的历史条目上。
  const clearedDraftRef = useRef('')

  // ── Ghost-text 自动补全 ──
  const [suggestion, setSuggestion] = useState<string | null>(null)
  const suggestionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const suggestionReqIdRef = useRef(0)

  // 统一清理：清 suggestion + 使在途/待发请求失效 + 取消防抖定时器。
  // Escape / handleSubmit / 翻历史 / **Tab 接受** 四处共用，避免各自手写漏掉某一环。
  // Tab 那一处原先只手写 `setSuggestion(null)`（ROADMAP D8 缺口③）：今天**不可达**
  // ——有建议显示就说明上次请求已结束、定时器早烧掉了——但「接受后继续续写」一加上，
  // 那个漏掉的环立刻变成洞。走同一入口，洞就不存在了。
  // （`onChange` 里另有一处内联的同样三步，**不共用**：那里要的是把 reqId 推成**新**的，
  // 与这里的「作废」是两件事。）
  const clearSuggestion = () => {
    setSuggestion(null)
    suggestionReqIdRef.current++
    if (suggestionTimerRef.current) {
      clearTimeout(suggestionTimerRef.current)
      suggestionTimerRef.current = null
    }
  }

  // Stabilize t ref — prevents stale closures in intervals and avoids
  // unnecessary effect re-runs when the i18n context value object changes.
  const tRef = useRef(t)
  tRef.current = t

  // ── Slash command hints ──
  const slashHints = useMemo(() => {
    if (!value.startsWith('/')) return []
    const allCommands = getCommandList()
    const filter = value.slice(1).toLowerCase()
    if (!filter) return allCommands.slice(0, 12) // show first 12 when just "/"
    // Match name OR description — the same rule the CommandPicker uses. A name-only
    // filter hid commands a user was plainly looking for ("fork" should surface a
    // command described as "fork the conversation"), so the two slash surfaces now
    // agree on one semantic.
    return rankCommandMatches(allCommands, filter).slice(0, 8)
  }, [value])
  const commandTotal = getCommandList().length
  // ── @mention hints (cross-session recipients + workspace files/dirs) ──
  const mentionHints = useMemo(() => {
    if (!value.startsWith('@')) return []
    return collectMentionHints(value, {
      sessionNames: discoverSessions().map((s) => s.name),
      cwd: process.cwd(),
      workspaceDirs,
    })
  }, [value, workspaceDirs])

  // Rotate gerunds while loading — use tRef to avoid re-running when i18n context re-renders
  useEffect(() => {
    if (!isLoading) return
    const interval = setInterval(() => {
      setVerb(tRef.current(pick(LOADING_KEYS)))
    }, 2000)
    return () => clearInterval(interval)
  }, [isLoading])

  // Pick a fresh gerund when loading starts
  useEffect(() => {
    if (isLoading) {
      setVerb(tRef.current(pick(LOADING_KEYS)))
      setCompletionVerb(null)
    }
  }, [isLoading])

  // Flash a past participle when loading stops
  useEffect(() => {
    if (prevLoading.current === true && isLoading === false) {
      setCompletionVerb(tRef.current(pick(COMPLETED_KEYS)))
      const timer = setTimeout(() => setCompletionVerb(null), 1500)
      prevLoading.current = isLoading
      return () => clearTimeout(timer)
    }
    prevLoading.current = isLoading
  }, [isLoading])

  useInput((input, key) => {
    // ── Escape: cancel loading → clear draft ──
    if (key.escape) {
      // While the command picker is open, Escape belongs to it. Ink 7 runs every
      // registered `useInput` listener for one keypress (no stopPropagation), so
      // without this the picker closes AND this branch wipes the draft — the exact
      // text the picker's `onClose` is written to preserve.
      if (pickerActive) return
      // Escape while loading → abort
      if (isLoading) {
        onCancel?.()
        return
      }
      // Idle → clear the draft (the intuitive "cancel"), keeping it recoverable:
      // Up from the now-empty input restores it (see the arrow-key branch).
      // While browsing history, the text on screen is a recalled entry, not the
      // user's draft — save the *draft* slot instead, or Escape overwrites the
      // only copy of what they were typing with an old prompt.
      if (historyIndexRef.current === -1) {
        if (valueRef.current) clearedDraftRef.current = valueRef.current
      } else if (savedDraftRef.current) {
        clearedDraftRef.current = savedDraftRef.current
      }
      historyIndexRef.current = -1
      savedDraftRef.current = ''
      setValue('')
      valueRef.current = ''
      clearSuggestion()
      return
    }

    // ── Global hotkeys ──
    // Shift+Tab → cycle permission mode.
    // The modifiers are excluded deliberately: Ink's parser reports
    // Ctrl+Shift+Tab (`\x1b[1;5Z`) and Alt+Shift+Tab (`\x1b[1;3Z`) as
    // `{tab:true, shift:true, ctrl/meta:true}` — without these guards those
    // combos would also cycle the mode, hijacking a chord the user did not ask for.
    if (key.shift && key.tab && !key.ctrl && !key.meta) {
      onCyclePermission?.()
      return
    }
    // Tab → 接受 ghost-text 建议（同样排除 ctrl/meta —— Ctrl+Tab / Alt+Tab 不是「接受」）
    if (key.tab && !key.shift && !key.ctrl && !key.meta && suggestion) {
      const next = valueRef.current + suggestion
      setValue(next)
      valueRef.current = next
      clearSuggestion()
      return
    }
    // Ctrl+P → toggle model picker
    // NOTE: Ink passes input=keypress.name (just 'p') when ctrl is true, not raw \x10.
    if (key.ctrl && input === 'p') {
      onTogglePicker?.()
      return
    }
    // Ctrl+F → toggle focus mode
    if (key.ctrl && input === 'f') {
      onToggleFocus?.()
      return
    }
    // Ctrl+O → expand/collapse last tool call
    if (key.ctrl && input === 'o') {
      onToggleExpand?.()
      return
    }
    // Ctrl+G → toggle agent view dashboard
    if (key.ctrl && input === 'g') {
      onToggleAgentView?.()
      return
    }

    // ── Arrow-key history navigation (Claude Code parity) ──
    if (key.upArrow || key.downArrow) {
      // History navigation changes value via setValue (no onChange) — clear any
      // ghost suggestion so a stale one isn't Tab-accepted onto a recalled entry.
      clearSuggestion()
      // Ignore only if the picker is actually active (the command picker handles
      // its own arrows). The old test was `value.startsWith('/')`, so after
      // recalling a slash command from history — picker off by default — the
      // Up/Down keys dead-ended and the rest of the history was unreachable.
      if (pickerActiveRef.current) return

      // A draft Escape cleared is still the user's text, and it is the *only*
      // copy: unlike a sent message or a slash command it never entered history.
      // Bring it back on the first Up from an empty input instead of walking into
      // history, whose first step would land on an older entry and leave this
      // text with nowhere to come back from.
      if (
        key.upArrow &&
        historyIndexRef.current === -1 &&
        valueRef.current === '' &&
        clearedDraftRef.current
      ) {
        const restored = clearedDraftRef.current
        clearedDraftRef.current = ''
        setValue(restored)
        return
      }

      // Editing a recalled entry ends browsing but must not destroy the text
      // that was there before the recall. Down brings that draft back instead of
      // being a no-op (the entry used to blank `savedDraft` on the first edit).
      if (key.downArrow && historyIndexRef.current === -1 && savedDraftRef.current) {
        const restored = savedDraftRef.current
        savedDraftRef.current = ''
        setValue(restored)
        return
      }

      const result = navigateHistory(
        {
          history,
          index: historyIndexRef.current,
          savedDraft: savedDraftRef.current,
        },
        key.upArrow ? 'up' : 'down',
        valueRef.current,
      )
      if (result) {
        historyIndexRef.current = result.index
        savedDraftRef.current = result.savedDraft
        setValue(result.value)
      }
    }
  })

  // ── Command picker state ──
  const [pickerActive, setPickerActive] = useState(false)
  const prevValueRef = useRef(value)

  // Auto-activate picker when user types "/" (unless disabled via showCommandPicker)
  useEffect(() => {
    if (shouldAutoOpenPicker(value, prevValueRef.current, showCommandPicker)) {
      setPickerActive(true)
    }
    // Dismiss picker when user clears the / prefix
    if (!value.startsWith('/') && pickerActive) {
      setPickerActive(false)
    }
    prevValueRef.current = value
  }, [value, showCommandPicker])

  // Keep valueRef in sync with state (so useInput handlers read latest value)
  useEffect(() => {
    valueRef.current = value
  }, [value])

  // Same for the picker: effects run before the next key event reads the ref.
  useEffect(() => {
    pickerActiveRef.current = pickerActive
  }, [pickerActive])

  const handleSubmit = (val: string) => {
    // Use the latest value from the ref; `val` is the value passed by MiphamTextInput.
    const finalValue = valueRef.current || val
    if (!finalValue.trim()) return
    // Submitting while a response streams interrupts it (Claude Code parity)
    // instead of silently dropping the input.
    if (isLoading) {
      onCancel?.()
    }
    // Save to message history for arrow-key navigation
    onHistoryAppend(finalValue)
    historyIndexRef.current = -1
    savedDraftRef.current = ''
    onSubmit(finalValue)
    setValue('')
    valueRef.current = ''
    setPickerActive(false)
    clearSuggestion()
  }

  // ── Picker mode: CommandPicker overlay ──
  if (pickerActive) {
    return (
      <Box flexDirection="column" marginTop={1}>
        <CommandPicker
          initialFilter={value}
          onSelect={(cmdName) => {
            // Fill the command name and submit
            onSubmit(cmdName)
            setValue('')
            setPickerActive(false)
          }}
          onClose={() => {
            setPickerActive(false)
            // Keep the current typed text so user can continue
          }}
        />
      </Box>
    )
  }

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box>
        <Box marginRight={1}>
          <Text color={isLoading ? 'yellow' : 'cyan'}>{'>'}</Text>
        </Box>
        <MiphamTextInput
          value={value}
          onChange={(val) => {
            // Reset history browsing when user starts typing. `savedDraft` is
            // deliberately kept: it is the only copy of what they were writing
            // before the recall, and Down restores it (see the arrow branch).
            if (historyIndexRef.current !== -1) {
              historyIndexRef.current = -1
            }
            // ── Ghost-text 自动补全：每次输入清 suggestion + 重排防抖 ──
            setSuggestion(null)
            const suggestionReqId = ++suggestionReqIdRef.current
            if (suggestionTimerRef.current) {
              clearTimeout(suggestionTimerRef.current)
              suggestionTimerRef.current = null
            }
            if (llm && autocompleteEnabled && shouldAutocomplete(val, isLoading, pickerActive)) {
              suggestionTimerRef.current = setTimeout(() => {
                requestSuggestion(
                  llm,
                  recentMessages ?? [],
                  val,
                  () => suggestionReqId !== suggestionReqIdRef.current,
                )
                  .then((completion) => {
                    if (completion) setSuggestion(completion)
                  })
                  .catch(() => {
                    // 补全失败非关键——静默忽略
                  })
              }, autocompleteDebounceMs)
            }
            valueRef.current = val
            setValue(val)
          }}
          onSubmit={handleSubmit}
          placeholder={
            isLoading ? `${verb}...` : completionVerb ? completionVerb : t('ui.input.placeholder')
          }
        />
        {suggestion && <Text dimColor>{sanitizeInlineField(suggestion)}</Text>}
      </Box>
      {/* Slash command hints — shown when typing / (only when picker is NOT active) */}
      {slashHints.length > 0 && !pickerActive && (
        <Box marginTop={1} flexDirection="column" gap={1}>
          <Text dimColor>{t('ui.slash_hints.label')} </Text>
          {slashHints.map((cmd, _i) => (
            <Text key={cmd.name} color="cyan">
              {sanitizeInlineField(cmd.name)}
            </Text>
          ))}
          <Text dimColor>
            (
            {slashHints.length === commandTotal
              ? t('ui.slash_hints.all')
              : t('ui.slash_hints.count', {
                  shown: String(slashHints.length),
                  total: String(commandTotal),
                })}
            )
          </Text>
        </Box>
      )}
      {/* @mention hints — active sessions (cross-session messaging) */}
      {mentionHints.length > 0 && !pickerActive && (
        <Box marginTop={1} flexDirection="column" gap={1}>
          <Text dimColor>{t('ui.mention_hints.label')} </Text>
          {mentionHints.map((name) => (
            <Text key={name} color="green">
              {sanitizeInlineField(name)}
            </Text>
          ))}
        </Box>
      )}
    </Box>
  )
}
