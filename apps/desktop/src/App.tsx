import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type {
  AgentRecord,
  BootstrapResult,
  DaemonMessage,
  DesktopConfig,
  PermissionMode,
  ProviderInfo,
  Session,
  TimelineItem,
} from './env.d'

let idCounter = 0
const uid = () => `item-${++idCounter}`

interface Stats {
  estimatedTokens: number
  maxTokens: number
  compactionThreshold: number
  messageCount: number
  checkpointCount: number
  cachedTokens: number
  usage?: {
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
  }
}

interface Usage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

const AGENT_PERMISSION_MODES: Array<{ value: PermissionMode; label: string; hint: string }> = [
  { value: 'default', label: 'Ask first', hint: 'Risky calls ask for approval in this window' },
  { value: 'acceptEdits', label: 'Accept edits', hint: 'File edits run without asking' },
  { value: 'bypassPermissions', label: 'Bypass', hint: 'All permission prompts are skipped' },
]

function normalizeHistory(messages: unknown[]): TimelineItem[] {
  const items: TimelineItem[] = []
  const toolIndex = new Map<string, number>()
  let n = 0

  for (const raw of messages) {
    if (!raw || typeof raw !== 'object') continue
    const m = raw as { role?: string; content?: unknown }
    const role = m.role ?? 'system'
    if (typeof m.content === 'string') {
      const text = m.content
      if (!text.trim()) continue
      if (role === 'user') items.push({ kind: 'user', id: uid(), text })
      else if (role === 'assistant')
        items.push({ kind: 'assistant', id: uid(), text, streaming: false })
      else if (role === 'tool')
        items.push({
          kind: 'tool',
          id: uid(),
          toolId: `hist-${n++}`,
          name: 'tool',
          input: null,
          result: text,
          done: true,
        })
      else items.push({ kind: 'system', id: uid(), text })
      continue
    }
    if (!Array.isArray(m.content)) continue
    for (const block of m.content) {
      if (!block || typeof block !== 'object') continue
      const b = block as Record<string, unknown>
      if (b.type === 'text' && typeof b.text === 'string') {
        if (!b.text.trim()) continue
        if (role === 'user') items.push({ kind: 'user', id: uid(), text: b.text })
        else items.push({ kind: 'assistant', id: uid(), text: b.text, streaming: false })
      } else if (b.type === 'tool_use') {
        const toolId = typeof b.id === 'string' ? b.id : `hist-${n++}`
        toolIndex.set(toolId, items.length)
        items.push({
          kind: 'tool',
          id: uid(),
          toolId,
          name: typeof b.name === 'string' ? b.name : 'tool',
          input: b.input ?? {},
          done: false,
        })
      } else if (b.type === 'tool_result') {
        const toolId = typeof b.tool_use_id === 'string' ? b.tool_use_id : ''
        const content =
          typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? '', null, 2)
        const idx = toolIndex.get(toolId)
        if (idx !== undefined) {
          const item = items[idx]
          if (item && item.kind === 'tool') {
            items[idx] = {
              ...item,
              result: content,
              isError: Boolean(b.is_error),
              done: true,
            }
          }
        } else {
          items.push({
            kind: 'tool',
            id: uid(),
            toolId,
            name: 'tool result',
            input: null,
            result: content,
            isError: Boolean(b.is_error),
            done: true,
          })
        }
      }
    }
  }
  return items
}

function summarizeInput(name: string, input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const obj = input as Record<string, unknown>
  if (typeof obj.command === 'string') return obj.command
  if (typeof obj.file_path === 'string') return obj.file_path
  if (typeof obj.path === 'string') return obj.path
  if (typeof obj.pattern === 'string') return obj.pattern
  if (typeof obj.query === 'string') return obj.query
  if (typeof obj.prompt === 'string') return obj.prompt.slice(0, 100)
  const keys = Object.keys(obj)
  return keys.length ? keys.join(', ') : name
}

function shortPath(p: string, home: string): string {
  if (home && p.startsWith(home)) return `~${p.slice(home.length)}`
  return p
}

function basename(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? p
}

const Icon = ({ children, size = 16 }: { children: ReactNode; size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
)

const Icons = {
  plus: (
    <Icon>
      <path d="M12 5v14M5 12h14" />
    </Icon>
  ),
  search: (
    <Icon size={14}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </Icon>
  ),
  folder: (
    <Icon size={14}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </Icon>
  ),
  send: (
    <Icon size={15}>
      <path d="m4 12 16-8-6 16-2.5-6.5z" />
    </Icon>
  ),
  stop: (
    <Icon size={14}>
      <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />
    </Icon>
  ),
  trash: (
    <Icon size={14}>
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12h10l1-12M9 7V4h6v3" />
    </Icon>
  ),
  terminal: (
    <Icon size={14}>
      <path d="m5 7 5 5-5 5M12 17h7" />
    </Icon>
  ),
  shield: (
    <Icon size={14}>
      <path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z" />
    </Icon>
  ),
  spark: (
    <Icon size={14}>
      <path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8" />
    </Icon>
  ),
  refresh: (
    <Icon size={14}>
      <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />
    </Icon>
  ),
  chevron: (
    <Icon size={14}>
      <path d="m6 9 6 6 6-6" />
    </Icon>
  ),
  x: (
    <Icon size={14}>
      <path d="M6 6l12 12M18 6 6 18" />
    </Icon>
  ),
  bot: (
    <Icon size={14}>
      <rect x="4" y="8" width="16" height="11" rx="2" />
      <path d="M12 4v4M8 13h.01M16 13h.01M9 16h6" />
    </Icon>
  ),
  file: (
    <Icon size={14}>
      <path d="M6 3h8l4 4v14H6zM14 3v4h4" />
    </Icon>
  ),
  check: (
    <Icon size={14}>
      <path d="m5 12 5 5L20 7" />
    </Icon>
  ),
  alert: (
    <Icon size={14}>
      <path d="M12 4 3 20h18zM12 10v4M12 17h.01" />
    </Icon>
  ),
}

export default function App() {
  const desktop = window.miphamDesktop
  const [boot, setBoot] = useState<BootstrapResult | null>(null)
  const [bootError, setBootError] = useState<string | null>(null)
  const [sessions, setSessions] = useState<Session[]>([])
  const [query, setQuery] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)
  const activeIdRef = useRef<string | null>(null)
  const [timeline, setTimeline] = useState<TimelineItem[]>([])
  const [stats, setStats] = useState<Stats | null>(null)
  const [usage, setUsage] = useState<Usage | null>(null)
  const [mode, setMode] = useState<PermissionMode>('default')
  const [sessionMeta, setSessionMeta] = useState<{
    provider: string
    model: string
    turnCount: number
  } | null>(null)
  const [agents, setAgents] = useState<AgentRecord[]>([])
  const [streaming, setStreaming] = useState(false)
  const streamingRef = useRef(false)
  const [input, setInput] = useState('')
  const [panelTab, setPanelTab] = useState<'context' | 'agents' | 'activity'>('context')
  const [modalOpen, setModalOpen] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const setStreamingSafe = useCallback((value: boolean) => {
    streamingRef.current = value
    setStreaming(value)
  }, [])

  const showToast = useCallback((message: string) => {
    setToast(message)
    window.setTimeout(() => setToast((current) => (current === message ? null : current)), 4000)
  }, [])

  const refreshSessions = useCallback(async () => {
    try {
      const data = (await desktop.api('GET', '/api/v1/sessions')) as { sessions?: Session[] }
      setSessions(data.sessions ?? [])
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }, [desktop, showToast])

  const refreshAgents = useCallback(
    async (sessionId: string) => {
      try {
        const data = (await desktop.api(
          'GET',
          `/api/v1/agents?session=${encodeURIComponent(sessionId)}`,
        )) as { agents?: AgentRecord[] }
        setAgents(data.agents ?? [])
      } catch {
        setAgents([])
      }
    },
    [desktop],
  )

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const result = await desktop.bootstrap()
        if (cancelled) return
        setBoot(result)
        if (result.daemon.running) {
          const data = (await desktop.api('GET', '/api/v1/sessions')) as { sessions?: Session[] }
          if (cancelled) return
          setSessions(data.sessions ?? [])
        }
      } catch (err) {
        if (!cancelled) setBootError(err instanceof Error ? err.message : String(err))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [desktop])

  const handleMessage = useCallback(
    (message: DaemonMessage) => {
      switch (message.type) {
        case 'session_state': {
          const state = message as Extract<DaemonMessage, { type: 'session_state' }>
          setMode(state.mode)
          setSessionMeta({
            provider: state.provider,
            model: state.model,
            turnCount: state.turnCount,
          })
          setTimeline((prev) => {
            if (prev.length > 0 || streamingRef.current) return prev
            return normalizeHistory(Array.isArray(state.messages) ? state.messages : [])
          })
          break
        }
        case 'text': {
          const chunk = (message as { content?: string }).content ?? ''
          if (!chunk) break
          setTimeline((prev) => {
            const next = prev.map((item) =>
              item.kind === 'assistant' && item.streaming ? { ...item, streaming: false } : item,
            )
            const last = next[next.length - 1]
            if (last && last.kind === 'assistant' && last.id.startsWith('live-')) {
              next[next.length - 1] = { ...last, text: last.text + chunk, streaming: true }
              return next
            }
            next.push({ kind: 'assistant', id: `live-${uid()}`, text: chunk, streaming: true })
            return next
          })
          break
        }
        case 'tool_use': {
          const tool = message as Extract<DaemonMessage, { type: 'tool_use' }>
          setTimeline((prev) => [
            ...prev.map((item) =>
              item.kind === 'assistant' && item.streaming ? { ...item, streaming: false } : item,
            ),
            {
              kind: 'tool',
              id: uid(),
              toolId: tool.toolId,
              name: tool.toolName,
              input: tool.toolInput,
              done: false,
            },
          ])
          break
        }
        case 'tool_result': {
          const result = message as Extract<DaemonMessage, { type: 'tool_result' }>
          setTimeline((prev) =>
            prev.map((item) =>
              item.kind === 'tool' && item.toolId === result.toolId
                ? { ...item, result: result.content, isError: Boolean(result.isError), done: true }
                : item,
            ),
          )
          break
        }
        case 'permission_request': {
          const req = message as Extract<DaemonMessage, { type: 'permission_request' }>
          setTimeline((prev) => [
            ...prev,
            {
              kind: 'permission',
              id: uid(),
              requestId: req.requestId,
              tool: req.tool,
              input: req.input,
              reason: req.reason,
              mode: req.mode,
              rule: req.rule,
              cwd: req.cwd,
            },
          ])
          break
        }
        case 'usage': {
          const u = message as Extract<DaemonMessage, { type: 'usage' }>
          setUsage({
            inputTokens: u.inputTokens ?? 0,
            outputTokens: u.outputTokens ?? 0,
            cacheReadTokens: u.cacheReadTokens ?? 0,
            cacheWriteTokens: u.cacheWriteTokens ?? 0,
          })
          break
        }
        case 'stats': {
          setStats(message as unknown as Stats)
          break
        }
        case 'mode': {
          setMode((message as { mode: PermissionMode }).mode)
          break
        }
        case 'error': {
          const text = (message as { message?: string }).message ?? 'Unknown error'
          setTimeline((prev) => [...prev, { kind: 'error', id: uid(), text }])
          setStreamingSafe(false)
          break
        }
        case 'done': {
          setTimeline((prev) =>
            prev.map((item) =>
              item.kind === 'assistant' && item.streaming ? { ...item, streaming: false } : item,
            ),
          )
          setStreamingSafe(false)
          void refreshSessions()
          if (activeIdRef.current) void refreshAgents(activeIdRef.current)
          break
        }
        case 'agent_lifecycle': {
          const evt = (message as { event?: { agent?: AgentRecord } }).event
          if (evt?.agent) {
            setAgents((prev) => {
              const rest = prev.filter((a) => a.id !== evt.agent?.id)
              return [evt.agent as AgentRecord, ...rest]
            })
          }
          break
        }
        case 'task_notification': {
          const note = message as { taskId: string; status: string }
          setTimeline((prev) => [
            ...prev,
            { kind: 'system', id: uid(), text: `Task ${note.taskId}: ${note.status}` },
          ])
          break
        }
        case 'ws_closed': {
          if (streamingRef.current) {
            setTimeline((prev) => [
              ...prev,
              {
                kind: 'error',
                id: uid(),
                text: 'The daemon stopped — this turn did not finish. Restart the daemon and reopen the session.',
              },
            ])
          }
          setStreamingSafe(false)
          break
        }
        default:
          break
      }
    },
    [refreshAgents, refreshSessions, setStreamingSafe],
  )

  useEffect(() => {
    return desktop.onEvent(({ sessionId, message }) => {
      if (sessionId !== activeIdRef.current) return
      handleMessage(message)
    })
  }, [desktop, handleMessage])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [timeline])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [input])

  const openSession = useCallback(
    async (id: string) => {
      if (activeIdRef.current === id) return
      if (activeIdRef.current) void desktop.unsubscribe(activeIdRef.current)
      activeIdRef.current = id
      setActiveId(id)
      setTimeline([])
      setStats(null)
      setUsage(null)
      setAgents([])
      setSessionMeta(null)
      setMode('default')
      setStreamingSafe(false)
      setPanelTab('context')
      try {
        await desktop.subscribe(id)
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err))
      }
      try {
        const detail = (await desktop.api('GET', `/api/v1/sessions/${encodeURIComponent(id)}`)) as {
          session?: Session
        }
        if (activeIdRef.current === id && detail.session) {
          setSessionMeta({
            provider: detail.session.provider,
            model: detail.session.model,
            turnCount: detail.session.turnCount ?? 0,
          })
        }
      } catch {
        // Detail is best-effort; the WS snapshot still carries metadata.
      }
      try {
        const messages = (await desktop.api(
          'GET',
          `/api/v1/sessions/${encodeURIComponent(id)}/messages?limit=200`,
        )) as { messages?: Array<{ role?: string; content?: unknown }> }
        if (activeIdRef.current === id && !streamingRef.current) {
          const normalized = normalizeHistory(messages.messages ?? [])
          if (normalized.length > 0) {
            setTimeline((prev) => (prev.length === 0 ? normalized : prev))
          }
        }
      } catch {
        // History is best-effort; live frames still render.
      }
      void refreshAgents(id)
    },
    [desktop, refreshAgents, setStreamingSafe, showToast],
  )

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeId) ?? null,
    [sessions, activeId],
  )

  const filteredSessions = useMemo(() => {
    const q = query.trim().toLowerCase()
    const sorted = [...sessions].sort((a, b) => {
      const aTime = a.updatedAt ?? a.createdAt ?? ''
      const bTime = b.updatedAt ?? b.createdAt ?? ''
      return bTime.localeCompare(aTime)
    })
    if (!q) return sorted
    return sorted.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.cwd.toLowerCase().includes(q) ||
        s.model.toLowerCase().includes(q),
    )
  }, [sessions, query])

  const filteredAgents = useMemo(
    () => (activeId ? agents.filter((a) => !a.sessionId || a.sessionId === activeId) : agents),
    [agents, activeId],
  )

  const toolActivity = useMemo(
    () =>
      timeline.filter(
        (item): item is Extract<TimelineItem, { kind: 'tool' }> => item.kind === 'tool',
      ),
    [timeline],
  )

  const submit = useCallback(async () => {
    const text = input.trim()
    if (!text || !activeId || streamingRef.current) return
    setInput('')
    setTimeline((prev) => [...prev, { kind: 'user', id: uid(), text }])
    setStreamingSafe(true)
    try {
      await desktop.send(activeId, { type: 'prompt', prompt: text })
    } catch (err) {
      setStreamingSafe(false)
      showToast(err instanceof Error ? err.message : String(err))
    }
  }, [desktop, input, activeId, setStreamingSafe, showToast])

  const interrupt = useCallback(() => {
    if (!activeId) return
    void desktop.send(activeId, { type: 'interrupt' }).catch(() => undefined)
  }, [activeId, desktop])

  const requestMode = useCallback(
    (next: PermissionMode) => {
      if (!activeId) return
      setMode(next)
      void desktop.send(activeId, { type: 'set_mode', mode: next }).catch((err) => {
        showToast(err instanceof Error ? err.message : String(err))
      })
    },
    [activeId, desktop, showToast],
  )

  const respondPermission = useCallback(
    (
      item: Extract<TimelineItem, { kind: 'permission' }>,
      decision: 'allow-once' | 'allow-always' | 'deny',
    ) => {
      if (!activeId) return
      void desktop
        .send(activeId, { type: 'permission_response', requestId: item.requestId, decision })
        .then(() => {
          setTimeline((prev) =>
            prev.map((x) => (x.kind === 'permission' && x.id === item.id ? { ...x, decision } : x)),
          )
        })
        .catch((err) => showToast(err instanceof Error ? err.message : String(err)))
    },
    [activeId, desktop, showToast],
  )

  const deleteSession = useCallback(
    async (session: Session) => {
      if (!window.confirm(`Close session "${session.name}"?`)) return
      try {
        await desktop.api('DELETE', `/api/v1/sessions/${encodeURIComponent(session.id)}`)
        if (activeIdRef.current === session.id) {
          activeIdRef.current = null
          setActiveId(null)
          setTimeline([])
          setStats(null)
          setAgents([])
        }
        await refreshSessions()
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err))
      }
    },
    [desktop, refreshSessions, showToast],
  )

  if (bootError) {
    return (
      <div className="boot-screen">
        <div className="boot-card">
          <div className="brand-mark">M</div>
          <h1>Mipham Code</h1>
          <p className="boot-error">Could not connect to the desktop shell.</p>
          <pre>{bootError}</pre>
        </div>
      </div>
    )
  }

  if (!boot) {
    return (
      <div className="boot-screen">
        <div className="boot-card">
          <div className="brand-mark pulse">M</div>
          <h1>Mipham Code</h1>
          <p>Starting the local daemon…</p>
        </div>
      </div>
    )
  }

  const isChatMode = mode === 'plan'
  const pct =
    stats && stats.maxTokens > 0
      ? Math.min(100, Math.round((stats.estimatedTokens / stats.maxTokens) * 100))
      : 0

  return (
    <div className="app-shell">
      <aside className={`sidebar ${sidebarOpen ? '' : 'collapsed'}`}>
        <div className="sidebar-drag" />
        <div className="sidebar-head">
          <div className="brand">
            <div className="brand-mark small">M</div>
            <div className="brand-text">
              <strong>Mipham Code</strong>
              <span>Desktop</span>
            </div>
          </div>
          <button
            className="icon-btn"
            title="Toggle sidebar"
            onClick={() => setSidebarOpen((v) => !v)}
          >
            <Icon>
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M9 4v16" />
            </Icon>
          </button>
        </div>

        <button className="new-session-btn" onClick={() => setModalOpen(true)}>
          <span className="new-icon">{Icons.plus}</span>
          <span>New session</span>
          <kbd>⌘N</kbd>
        </button>

        <div className="search-wrap">
          <span className="search-icon">{Icons.search}</span>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search sessions"
            aria-label="Search sessions"
          />
        </div>

        <div className="sessions-label">
          <span>Sessions</span>
          <span>{filteredSessions.length}</span>
        </div>

        <div className="session-list">
          {filteredSessions.length === 0 && (
            <p className="empty-list">
              {sessions.length === 0 ? 'No sessions yet.' : 'No matching sessions.'}
            </p>
          )}
          {filteredSessions.map((session) => (
            <div
              key={session.id}
              className={`session-row ${session.id === activeId ? 'active' : ''}`}
              onClick={() => void openSession(session.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void openSession(session.id)
              }}
            >
              <span className={`status-dot ${session.status}`} />
              <div className="session-main">
                <div className="session-name">{session.name}</div>
                <div className="session-sub">
                  {basename(session.cwd)} · {session.model}
                </div>
              </div>
              <button
                className="row-action"
                title="Close session"
                onClick={(e) => {
                  e.stopPropagation()
                  void deleteSession(session)
                }}
              >
                {Icons.trash}
              </button>
            </div>
          ))}
        </div>

        <div className="sidebar-foot">
          <div className="daemon-status">
            <span className={`status-dot ${boot.daemon.running ? 'active' : 'closed'}`} />
            <div>
              <strong>{boot.daemon.running ? 'Daemon running' : 'Daemon offline'}</strong>
              <span>127.0.0.1:{boot.daemon.port}</span>
            </div>
          </div>
          <div className="foot-meta">
            <span>v{boot.desktopVersion}</span>
            <span title={boot.home}>~/.mipham</span>
          </div>
        </div>
      </aside>

      <main className={`main ${sidebarOpen ? '' : 'sidebar-off'}`}>
        {!sidebarOpen && (
          <button
            className="icon-btn sidebar-reopen"
            title="Show sidebar"
            onClick={() => setSidebarOpen(true)}
          >
            <Icon>
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M9 4v16" />
            </Icon>
          </button>
        )}
        {!activeSession ? (
          <WelcomeView
            config={boot.config}
            workspaces={boot.workspaces}
            running={boot.daemon.running}
            onNew={() => setModalOpen(true)}
            onQuickStart={(workspace, provider, model) => {
              setModalOpen(true)
              // Modal reads initial values from its own state; quick prompts go through the modal.
              void workspace
              void provider
              void model
            }}
          />
        ) : (
          <>
            <header className="topbar">
              <div className="topbar-left">
                <div className="session-title">
                  <h2>{activeSession.name}</h2>
                  <span className="path-chip" title={activeSession.cwd}>
                    {Icons.folder} <span>{shortPath(activeSession.cwd, boot.home)}</span>
                  </span>
                </div>
              </div>
              <div className="topbar-right">
                <div className="mode-switch" title="Session mode">
                  <button
                    className={!isChatMode ? 'on' : ''}
                    onClick={() => requestMode('default')}
                    title="Agent Mode: tools run with your permission policy (default)"
                  >
                    Agent Mode
                  </button>
                  <button
                    className={isChatMode ? 'on' : ''}
                    onClick={() => requestMode('plan')}
                    title="Chat: read-only plan mode, no file changes"
                  >
                    Chat
                  </button>
                </div>
                {!isChatMode && (
                  <label className="select-wrap" title="Permission policy">
                    <select
                      value={mode}
                      onChange={(e) => requestMode(e.target.value as PermissionMode)}
                    >
                      {AGENT_PERMISSION_MODES.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                    {Icons.chevron}
                  </label>
                )}
                <div className="model-chip" title="Provider / model">
                  <span className="model-dot" />
                  <span>
                    {sessionMeta?.provider ?? activeSession.provider} /{' '}
                    {sessionMeta?.model ?? activeSession.model}
                  </span>
                </div>
              </div>
            </header>

            <div className="workspace">
              <section className="chat-pane">
                <div className="timeline" ref={scrollRef}>
                  {timeline.length === 0 && (
                    <div className="empty-chat">
                      <div className="welcome-glyph">{Icons.spark}</div>
                      <h3>{activeSession.name}</h3>
                      <p>
                        Agent Mode is on. Describe what to build, fix, or investigate in{' '}
                        <code>{shortPath(activeSession.cwd, boot.home)}</code>.
                      </p>
                      <div className="suggestion-row">
                        {[
                          'Explore this codebase and summarize its architecture',
                          'Find a failing test and fix it',
                          'Review my uncommitted changes',
                          'Write a plan for the next feature',
                        ].map((text) => (
                          <button key={text} onClick={() => setInput(text)}>
                            {text}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {timeline.map((item) => (
                    <TimelineRow
                      key={item.id}
                      item={item}
                      onPermission={respondPermission}
                      onUsePrompt={(text) => {
                        setInput(text)
                        textareaRef.current?.focus()
                      }}
                    />
                  ))}
                </div>

                <div className="composer-wrap">
                  <div className={`composer ${streaming ? 'busy' : ''}`}>
                    <textarea
                      ref={textareaRef}
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault()
                          void submit()
                        }
                      }}
                      placeholder={
                        isChatMode
                          ? 'Ask a question — Chat mode is read-only…'
                          : 'Describe a task for Mipham Code…'
                      }
                      rows={1}
                      aria-label="Message composer"
                    />
                    <div className="composer-bar">
                      <div className="composer-hints">
                        <span className="hint-pill">
                          {isChatMode ? 'Chat · read-only' : 'Agent Mode'}
                        </span>
                        <span className="hint-text">Enter to send · Shift+Enter newline</span>
                      </div>
                      {streaming ? (
                        <button className="stop-btn" onClick={interrupt} title="Stop">
                          {Icons.stop} Stop
                        </button>
                      ) : (
                        <button
                          className="send-btn"
                          disabled={!input.trim()}
                          onClick={() => void submit()}
                          title="Send"
                        >
                          {Icons.send}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </section>

              <aside className="inspector">
                <div className="tabs">
                  <button
                    className={panelTab === 'context' ? 'on' : ''}
                    onClick={() => setPanelTab('context')}
                  >
                    Context
                  </button>
                  <button
                    className={panelTab === 'agents' ? 'on' : ''}
                    onClick={() => {
                      setPanelTab('agents')
                      void refreshAgents(activeSession.id)
                    }}
                  >
                    Agents
                    {filteredAgents.length > 0 && (
                      <span className="tab-count">{filteredAgents.length}</span>
                    )}
                  </button>
                  <button
                    className={panelTab === 'activity' ? 'on' : ''}
                    onClick={() => setPanelTab('activity')}
                  >
                    Activity
                    {toolActivity.length > 0 && (
                      <span className="tab-count">{toolActivity.length}</span>
                    )}
                  </button>
                </div>

                {panelTab === 'context' && (
                  <div className="panel-body">
                    <div className="panel-block">
                      <div className="panel-label">Context window</div>
                      <div className="meter">
                        <div className="meter-fill" style={{ width: `${pct}%` }} />
                      </div>
                      <div className="panel-row">
                        <span>{stats ? stats.estimatedTokens.toLocaleString() : '—'} tokens</span>
                        <span>{stats ? `${pct}%` : '—'}</span>
                      </div>
                      <div className="panel-row muted">
                        <span>Window</span>
                        <span>{stats ? stats.maxTokens.toLocaleString() : '—'}</span>
                      </div>
                      <div className="panel-row muted">
                        <span>Compact at</span>
                        <span>{stats ? Math.round(stats.compactionThreshold * 100) : '—'}%</span>
                      </div>
                    </div>

                    <div className="panel-block">
                      <div className="panel-label">Session</div>
                      <div className="panel-row muted">
                        <span>Provider</span>
                        <span>{sessionMeta?.provider ?? activeSession.provider}</span>
                      </div>
                      <div className="panel-row muted">
                        <span>Model</span>
                        <span>{sessionMeta?.model ?? activeSession.model}</span>
                      </div>
                      <div className="panel-row muted">
                        <span>Turns</span>
                        <span>{sessionMeta?.turnCount ?? activeSession.turnCount ?? 0}</span>
                      </div>
                      <div className="panel-row muted">
                        <span>Messages</span>
                        <span>{stats?.messageCount ?? '—'}</span>
                      </div>
                      <div className="panel-row muted">
                        <span>Mode</span>
                        <span>{isChatMode ? 'Chat (plan)' : mode}</span>
                      </div>
                    </div>

                    <div className="panel-block">
                      <div className="panel-label">Token usage</div>
                      <div className="panel-row muted">
                        <span>Input</span>
                        <span>{(usage ?? stats?.usage)?.inputTokens.toLocaleString() ?? '—'}</span>
                      </div>
                      <div className="panel-row muted">
                        <span>Output</span>
                        <span>{(usage ?? stats?.usage)?.outputTokens.toLocaleString() ?? '—'}</span>
                      </div>
                      <div className="panel-row muted">
                        <span>Cache read</span>
                        <span>
                          {(usage ?? stats?.usage)?.cacheReadTokens.toLocaleString() ?? '—'}
                        </span>
                      </div>
                      <div className="panel-row muted">
                        <span>Cache write</span>
                        <span>
                          {(usage ?? stats?.usage)?.cacheWriteTokens.toLocaleString() ?? '—'}
                        </span>
                      </div>
                    </div>

                    <div className="panel-block">
                      <div className="panel-label">Workspace</div>
                      <code className="workspace-path">{activeSession.cwd}</code>
                    </div>
                  </div>
                )}

                {panelTab === 'agents' && (
                  <div className="panel-body">
                    <div className="panel-head-row">
                      <span className="panel-label">Background agents</span>
                      <button
                        className="icon-btn"
                        title="Refresh agents"
                        onClick={() => void refreshAgents(activeSession.id)}
                      >
                        {Icons.refresh}
                      </button>
                    </div>
                    {filteredAgents.length === 0 ? (
                      <p className="empty-panel">
                        No agents yet. Subagents and background tasks appear here.
                      </p>
                    ) : (
                      filteredAgents.map((agent) => (
                        <div key={agent.id} className="agent-card">
                          <div className="agent-head">
                            <span>{Icons.bot}</span>
                            <strong>{agent.agentType ?? agent.type ?? 'agent'}</strong>
                            <span className={`agent-status ${agent.status ?? ''}`}>
                              {agent.status ?? 'unknown'}
                            </span>
                          </div>
                          {agent.description && <p>{agent.description}</p>}
                          <code>{agent.id}</code>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {panelTab === 'activity' && (
                  <div className="panel-body">
                    <div className="panel-label">Tool calls</div>
                    {toolActivity.length === 0 ? (
                      <p className="empty-panel">No tool calls in this session yet.</p>
                    ) : (
                      toolActivity.map((tool) => (
                        <div key={tool.id} className="activity-row">
                          <span
                            className={`tool-status ${tool.isError ? 'error' : tool.done ? 'done' : 'running'}`}
                          />
                          <div>
                            <strong>{tool.name}</strong>
                            <span>{summarizeInput(tool.name, tool.input)}</span>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </aside>
            </div>
          </>
        )}
      </main>

      {modalOpen && (
        <NewSessionModal
          config={boot.config}
          workspaces={boot.workspaces}
          home={boot.home}
          onClose={() => setModalOpen(false)}
          onCreated={async (session) => {
            setModalOpen(false)
            await refreshSessions()
            await openSession(session.id)
          }}
          onToast={showToast}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

function TimelineRow({
  item,
  onPermission,
  onUsePrompt,
}: {
  item: TimelineItem
  onPermission: (
    item: Extract<TimelineItem, { kind: 'permission' }>,
    decision: 'allow-once' | 'allow-always' | 'deny',
  ) => void
  onUsePrompt: (text: string) => void
}) {
  if (item.kind === 'user') {
    return (
      <div className="row user-row">
        <div className="bubble user-bubble">{item.text}</div>
      </div>
    )
  }
  if (item.kind === 'assistant') {
    return (
      <div className="row assistant-row">
        <div className="avatar">{Icons.spark}</div>
        <div className="bubble assistant-bubble">
          <div className="assistant-text">
            {item.text}
            {item.streaming && <span className="cursor-blink" />}
          </div>
        </div>
      </div>
    )
  }
  if (item.kind === 'tool') {
    return (
      <div className="row tool-row">
        <div className="tool-card">
          <details open={!item.done || undefined}>
            <summary>
              <span
                className={`tool-status ${item.isError ? 'error' : item.done ? 'done' : 'running'}`}
              />
              <span className="tool-name">{item.name}</span>
              <span className="tool-summary">{summarizeInput(item.name, item.input)}</span>
              <span className="tool-state">
                {item.isError ? 'error' : item.done ? 'done' : 'running…'}
              </span>
            </summary>
            {item.input !== null && item.input !== undefined && (
              <div className="tool-section">
                <div className="tool-section-label">Input</div>
                <pre>{JSON.stringify(item.input, null, 2)}</pre>
              </div>
            )}
            {item.result !== undefined && (
              <div className="tool-section">
                <div className="tool-section-label">{item.isError ? 'Error' : 'Result'}</div>
                <pre className={item.isError ? 'error-text' : ''}>{item.result}</pre>
              </div>
            )}
          </details>
        </div>
      </div>
    )
  }
  if (item.kind === 'permission') {
    return (
      <div className="row permission-row">
        <div className="permission-card">
          <div className="permission-head">
            <span className="permission-icon">{Icons.shield}</span>
            <div>
              <strong>Permission required: {item.tool}</strong>
              <span>
                {item.reason} · mode {item.mode}
              </span>
            </div>
          </div>
          <pre className="permission-input">{JSON.stringify(item.input, null, 2)}</pre>
          {item.rule && <div className="permission-rule">Remember as: {item.rule}</div>}
          {item.cwd && <div className="permission-rule">Directory: {item.cwd}</div>}
          {item.decision ? (
            <div className={`permission-decision ${item.decision}`}>
              {item.decision === 'deny'
                ? 'Denied'
                : item.decision === 'allow-always'
                  ? 'Allowed (always)'
                  : 'Allowed once'}
            </div>
          ) : (
            <div className="permission-actions">
              <button className="primary-btn" onClick={() => onPermission(item, 'allow-once')}>
                Allow once
              </button>
              {item.rule && (
                <button className="ghost-btn" onClick={() => onPermission(item, 'allow-always')}>
                  Always allow
                </button>
              )}
              <button className="danger-btn" onClick={() => onPermission(item, 'deny')}>
                Deny
              </button>
            </div>
          )}
        </div>
      </div>
    )
  }
  if (item.kind === 'error') {
    return (
      <div className="row error-row">
        <div className="error-card">
          <span>{Icons.alert}</span>
          <div>
            <strong>Request failed</strong>
            <p>{item.text}</p>
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="row system-row">
      <span>{item.text}</span>
      <button className="link-btn" onClick={() => onUsePrompt(item.text)}>
        Use
      </button>
    </div>
  )
}

function WelcomeView({
  config,
  workspaces,
  running,
  onNew,
}: {
  config: DesktopConfig | null
  workspaces: string[]
  running: boolean
  onNew: () => void
  onQuickStart: (workspace: string, provider: string, model: string) => void
}) {
  return (
    <div className="welcome-view">
      <div className="welcome-glow" />
      <div className="welcome-inner">
        <div className="welcome-badge">{Icons.spark} Mipham Code · Desktop</div>
        <h1>
          Agent Mode,
          <br />
          ready when you are.
        </h1>
        <p>
          A native window over the Mipham daemon. Start a session in a trusted workspace, watch tool
          calls stream in, and approve risky actions right in the conversation.
        </p>
        <div className="welcome-actions">
          <button className="primary-btn big" onClick={onNew} disabled={!running}>
            {Icons.plus} New session
          </button>
          {!running && (
            <span className="warn-text">Daemon is offline — restart the app to retry.</span>
          )}
        </div>
        <div className="welcome-grid">
          <div className="welcome-card">
            <div className="welcome-card-icon">{Icons.terminal}</div>
            <strong>Agent Mode by default</strong>
            <span>
              Tools run with your permission policy; switch to Chat for read-only plan mode.
            </span>
          </div>
          <div className="welcome-card">
            <div className="welcome-card-icon">{Icons.shield}</div>
            <strong>Inline approvals</strong>
            <span>Permission requests arrive as cards with Allow once, Always allow, or Deny.</span>
          </div>
          <div className="welcome-card">
            <div className="welcome-card-icon">{Icons.folder}</div>
            <strong>
              {workspaces.length > 0
                ? `${workspaces.length} trusted workspace${workspaces.length === 1 ? '' : 's'}`
                : 'Trusted workspaces'}
            </strong>
            <span>
              {workspaces[0]
                ? `${basename(workspaces[0])}${workspaces.length > 1 ? ` +${workspaces.length - 1} more` : ''}`
                : config
                  ? `${config.defaultProvider} / ${config.defaultModel}`
                  : 'Add a folder when creating a session.'}
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}

function NewSessionModal({
  config,
  workspaces,
  home,
  onClose,
  onCreated,
  onToast,
}: {
  config: DesktopConfig | null
  workspaces: string[]
  home: string
  onClose: () => void
  onCreated: (session: Session) => void | Promise<void>
  onToast: (message: string) => void
}) {
  const desktop = window.miphamDesktop
  const [name, setName] = useState('')
  const [cwd, setCwd] = useState(workspaces[0] ?? '')
  const [knownWorkspaces, setKnownWorkspaces] = useState(workspaces)
  const [provider, setProvider] = useState(config?.defaultProvider ?? 'deepseek')
  const [model, setModel] = useState(config?.defaultModel ?? 'deepseek-flash')
  const [creating, setCreating] = useState(false)

  const providers: ProviderInfo[] = config?.providers ?? []
  const models = providers.find((p) => p.id === provider)?.models ?? []

  const pickFolder = async () => {
    try {
      const chosen = await desktop.pickFolder()
      if (!chosen) return
      const dirs = await desktop.trustWorkspace(chosen)
      setKnownWorkspaces(dirs)
      setCwd(chosen)
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err))
    }
  }

  const create = async () => {
    const directory = cwd.trim()
    if (!directory) {
      onToast('Choose a workspace folder first.')
      return
    }
    setCreating(true)
    try {
      if (!knownWorkspaces.includes(directory)) {
        const dirs = await desktop.trustWorkspace(directory)
        setKnownWorkspaces(dirs)
      }
      const data = (await desktop.api('POST', '/api/v1/sessions', {
        name: name.trim() || basename(directory) || 'New session',
        cwd: directory,
        provider: provider || config?.defaultProvider || 'deepseek',
        model: model || config?.defaultModel || 'deepseek-flash',
      })) as { session: Session }
      await onCreated(data.session)
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err))
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="modal-head">
          <div>
            <h2>New session</h2>
            <p>Pick a trusted workspace and the model to start with.</p>
          </div>
          <button className="icon-btn" onClick={onClose} title="Close">
            {Icons.x}
          </button>
        </div>

        <label className="field">
          <span>Session name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={cwd ? basename(cwd) : 'New session'}
            autoFocus
          />
        </label>

        <div className="field">
          <span>Workspace folder</span>
          <div className="folder-row">
            <input
              value={cwd}
              onChange={(e) => setCwd(e.target.value)}
              placeholder="/path/to/project"
            />
            <button className="ghost-btn" onClick={() => void pickFolder()}>
              {Icons.folder} Browse…
            </button>
          </div>
          {knownWorkspaces.length > 0 && (
            <div className="chip-row">
              {knownWorkspaces.slice(0, 6).map((dir) => (
                <button
                  key={dir}
                  className={`chip ${dir === cwd ? 'on' : ''}`}
                  title={dir}
                  onClick={() => setCwd(dir)}
                >
                  {shortPath(dir, home)}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="field-grid">
          <label className="field">
            <span>Provider</span>
            <select
              value={provider}
              onChange={(e) => {
                const next = e.target.value
                setProvider(next)
                const first = providers.find((p) => p.id === next)?.models?.[0]?.id
                if (first) setModel(first)
              }}
            >
              {providers.length === 0 && <option value={provider}>{provider}</option>}
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name || p.id}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Model</span>
            <select value={model} onChange={(e) => setModel(e.target.value)}>
              {models.length === 0 && <option value={model}>{model}</option>}
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name || m.id}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="modal-foot">
          <span className="modal-hint">Starts in Agent Mode · inline approval cards enabled</span>
          <div className="modal-actions">
            <button className="ghost-btn" onClick={onClose} disabled={creating}>
              Cancel
            </button>
            <button className="primary-btn" onClick={() => void create()} disabled={creating}>
              {creating ? 'Creating…' : 'Create session'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
