import { describe, it, expect, afterEach, vi } from 'vitest'

// Isolate session log storage to a temp homedir (same pattern as cron.test.ts)
// so tests never touch the developer's real ~/.mipham/sessions/.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    homedir: () => `${actual.tmpdir()}/mipham-test-session-log`,
  }
})

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import {
  messageToEvents,
  deriveMessages,
  SessionLog,
  assertModelVisible,
  replayMessages,
  replayChunks,
  forkEvents,
  resumeMessages,
  sanitizeSessionName,
  setAssertModelVisibleDebug,
  isAssertModelVisibleDebug,
  isValidEvent,
} from '../../src/core/session-log'
import type { Message } from '../../src/shared/types'
import type { SessionEvent } from '../../src/core/session-log'

describe('messageToEvents ↔ deriveMessages round-trip', () => {
  const samples: Message[] = [
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'Hi there!', reasoning_content: 'thinking...' },
    {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 't1', name: 'read', input: { file_path: '/a' } }],
      reasoning_content: '',
    },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'file body' }] },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '…' },
        { type: 'text', text: 'done' },
      ],
    },
  ]

  it('round-trips each sample byte-identically', () => {
    for (const m of samples) {
      expect(deriveMessages(messageToEvents(m))).toEqual([m])
    }
  })

  it('round-trips a full turn sequence preserving order', () => {
    const seq = samples
    const events = seq.flatMap((m) => messageToEvents(m, 1000))
    expect(deriveMessages(events)).toEqual(seq)
  })

  it('round-trips tool_use without reasoning_content (sub-agent shape) byte-identically', () => {
    const m: Message = {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 't2', name: 'read', input: { file_path: '/b' } }],
    }
    expect(deriveMessages(messageToEvents(m))).toEqual([m])
  })

  it('round-trips a multi-tool_use message without changing boundaries', () => {
    const m: Message = {
      role: 'assistant',
      content: [
        { type: 'tool_use', id: 'a', name: 'x', input: {} },
        { type: 'tool_use', id: 'b', name: 'y', input: {} },
      ],
      reasoning_content: '',
    }
    expect(deriveMessages(messageToEvents(m))).toEqual([m])
  })
})

const HOME = homedir()
const LOG_DIR = join(HOME, '.mipham', 'sessions')

describe('SessionLog append-only', () => {
  const name = `test-log-${Date.now()}`
  afterEach(() => {
    rmSync(join(LOG_DIR, `${name}.jsonl`), { force: true })
  })

  it('appends events and returns an immutable snapshot', () => {
    const log = new SessionLog(name)
    const a = { type: 'user/message', at: 1, message: { role: 'user', content: 'hi' } } as const
    log.append(a)
    const snap = log.events()
    expect(snap).toHaveLength(1)
    snap.push(a) // mutation of the snapshot must not affect the log
    expect(log.events()).toHaveLength(1)
  })

  it('persists to JSONL and reopens byte-identically', () => {
    const log = new SessionLog(name)
    log.append({ type: 'session/start', at: 1, sessionId: name })
    log.append({ type: 'user/message', at: 1, message: { role: 'user', content: 'hi' } })
    log.append(messageToEvents({ role: 'assistant', content: 'ok' }, 1)[0]!)
    log.save()

    expect(existsSync(join(LOG_DIR, `${name}.jsonl`))).toBe(true)
    const reopened = SessionLog.open(name)
    expect(reopened.events()).toEqual(log.events())
  })

  it('append 即落盘：非正常退出不丢最近回合（325-009）', () => {
    const log = new SessionLog(name)
    log.append({ type: 'session/start', at: 1, sessionId: name })
    log.append({ type: 'user/message', at: 2, message: { role: 'user', content: 'survive' } })

    // No `save()` call: the durability boundary is the append itself, because
    // the exit-time save never runs when the process is killed.
    const raw = readFileSync(join(LOG_DIR, `${name}.jsonl`), 'utf-8')
    expect(raw).toContain('survive')
  })

  it('save is idempotent — double save does not duplicate events', () => {
    const log = new SessionLog(name)
    log.append({ type: 'user/message', at: 1, message: { role: 'user', content: 'hi' } })
    log.save()
    log.save()

    const reopened = SessionLog.open(name)
    expect(reopened.events()).toHaveLength(1)
    expect(reopened.events()).toEqual(log.events())
  })

  it('open on missing file returns empty log', () => {
    const log = SessionLog.open('test-log-nonexistent-xyz')
    expect(log.events()).toEqual([])
  })

  it('closes a partial tail before appending, so the first post-crash event survives', () => {
    mkdirSync(LOG_DIR, { recursive: true })
    const path = join(LOG_DIR, `${name}.jsonl`)
    // A writer killed mid-append leaves a line with no trailing newline.
    writeFileSync(path, '{"type":"user/message","at":1,"message":{"role":"user","content":"lost')

    const log = new SessionLog(name)
    const afterCrash = {
      type: 'user/message',
      at: 2,
      message: { role: 'user', content: 'after crash' },
    } as const
    log.append(afterCrash)
    log.save()

    // The partial line stays isolated (still corrupt, still skipped)…
    const lines = readFileSync(path, 'utf-8').split('\n').filter(Boolean)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('lost')
    // …and the new event is parseable instead of being glued onto it.
    expect(SessionLog.open(name).events()).toContainEqual(afterCrash)
  })
})

describe('assertModelVisible', () => {
  const ev = (m: Message) => messageToEvents(m, 0)

  it('passes when messages are a subsequence of the derived log', () => {
    const log = [
      ...ev({ role: 'user', content: 'a' }),
      ...ev({ role: 'assistant', content: 'b' }),
      ...ev({ role: 'user', content: 'c' }),
    ]
    expect(() =>
      assertModelVisible(log, [
        { role: 'user', content: 'a' },
        { role: 'user', content: 'c' },
      ]),
    ).not.toThrow()
  })

  it('throws when a message is not logged', () => {
    const log = ev({ role: 'user', content: 'a' })
    expect(() => assertModelVisible(log, [{ role: 'user', content: 'NOT-LOGGED' }])).toThrow(
      /not logged/,
    )
  })

  it('exempts compaction summaries', () => {
    const log = ev({ role: 'user', content: 'a' })
    expect(() =>
      assertModelVisible(log, [{ role: 'user', content: '[Earlier conversation summary]: …' }]),
    ).not.toThrow()
  })
})

describe('replay / fork / resume', () => {
  const turn = (at: number): SessionEvent[] => [
    { type: 'user/message', at, message: { role: 'user', content: 'q' } },
    { type: 'assistant/message', at, message: { role: 'assistant', content: 'a' } },
  ]

  it('replayMessages derives the full message history from a log', () => {
    const log = new SessionLog('replay-test')
    turn(1).forEach((e) => log.append(e))
    turn(2).forEach((e) => log.append(e))
    expect(replayMessages(log)).toEqual([
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'a' },
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'a' },
    ])
  })

  it('forkEvents truncates the log at a prefix index', () => {
    const events = [...turn(1), ...turn(2)]
    expect(forkEvents(events, 2)).toEqual(turn(1))
  })

  it('resumeMessages equals replayMessages (alias for streaming resume)', () => {
    const log = new SessionLog('resume-test')
    turn(1).forEach((e) => log.append(e))
    expect(resumeMessages(log)).toEqual(replayMessages(log))
  })
})

describe('sanitizeSessionName', () => {
  it('replaces path-special chars with underscores', () => {
    expect(sanitizeSessionName('../etc/passwd')).toBe('___etc_passwd')
  })

  it('hashes over-long names deterministically', () => {
    const long = 'x'.repeat(120)
    const a = sanitizeSessionName(long)
    const b = sanitizeSessionName(long)
    expect(a).toBe(b)
    expect(a.length).toBeLessThan(100)
  })
})

describe('assertModelVisible debug gating', () => {
  afterEach(() => setAssertModelVisibleDebug(false))

  it('defaults to off', () => {
    expect(isAssertModelVisibleDebug()).toBe(false)
  })

  it('toggles on and off', () => {
    setAssertModelVisibleDebug(true)
    expect(isAssertModelVisibleDebug()).toBe(true)
    setAssertModelVisibleDebug(false)
    expect(isAssertModelVisibleDebug()).toBe(false)
  })
})

describe('compaction/summary stream position', () => {
  it('replaces the dropped prefix with the summary at its position', () => {
    const events: SessionEvent[] = [
      { type: 'user/message', at: 1, message: { role: 'user', content: 'm1' } },
      { type: 'assistant/message', at: 2, message: { role: 'assistant', content: 'm2' } },
      { type: 'user/message', at: 3, message: { role: 'user', content: 'm3' } },
      { type: 'assistant/message', at: 4, message: { role: 'assistant', content: 'm4' } },
      { type: 'compaction/summary', at: 5, summary: 'S', replacedCount: 3 },
    ]
    expect(deriveMessages(events)).toEqual([
      { role: 'user', content: '[Earlier conversation summary]: S' },
      { role: 'assistant', content: 'm4' },
    ])
  })

  it('old summary events (no replacedCount) still append at end', () => {
    const events = [
      { type: 'user/message', at: 1, message: { role: 'user', content: 'm1' } },
      { type: 'compaction/summary', at: 2, summary: 'S' },
    ] as unknown as SessionEvent[] // 模拟旧 JSONL 解析（无 replacedCount）
    expect(deriveMessages(events)).toEqual([
      { role: 'user', content: 'm1' },
      { role: 'user', content: '[Earlier conversation summary]: S' },
    ])
  })
})

describe('compaction/rewrite stream position', () => {
  it('replaces the whole projection with the snapshot and continues appending', () => {
    const events: SessionEvent[] = [
      { type: 'user/message', at: 1, message: { role: 'user', content: 'm1' } },
      { type: 'assistant/message', at: 2, message: { role: 'assistant', content: 'm2' } },
      {
        type: 'compaction/rewrite',
        at: 3,
        messages: [
          { role: 'user', content: 'kept-a' },
          { role: 'assistant', content: 'kept-b' },
        ],
      },
      { type: 'user/message', at: 4, message: { role: 'user', content: 'after' } },
    ]
    expect(deriveMessages(events)).toEqual([
      { role: 'user', content: 'kept-a' },
      { role: 'assistant', content: 'kept-b' },
      { role: 'user', content: 'after' },
    ])
  })

  it('does not alias the stored snapshot (mutating the derived array leaves the log intact)', () => {
    const snapshot: Message[] = [{ role: 'user', content: 'x' }]
    const events: SessionEvent[] = [{ type: 'compaction/rewrite', at: 1, messages: snapshot }]
    const derived = deriveMessages(events)
    derived.push({ role: 'user', content: 'y' })
    expect(snapshot).toEqual([{ role: 'user', content: 'x' }])
  })
})

describe('rewind stream position', () => {
  it('replaces the whole projection with the snapshot and continues appending', () => {
    const events: SessionEvent[] = [
      { type: 'user/message', at: 1, message: { role: 'user', content: 'm1' } },
      { type: 'assistant/message', at: 2, message: { role: 'assistant', content: 'm2' } },
      { type: 'rewind', at: 3, messages: [{ role: 'user', content: 'm1' }] },
      { type: 'user/message', at: 4, message: { role: 'user', content: 'after' } },
    ]
    // 回退掉的那一轮（m2）必须**不在**投影里 —— 这正是它与追加型事件的区别
    expect(deriveMessages(events)).toEqual([
      { role: 'user', content: 'm1' },
      { role: 'user', content: 'after' },
    ])
  })

  it('does not alias the stored snapshot (mutating the derived array leaves the log intact)', () => {
    const snapshot: Message[] = [{ role: 'user', content: 'x' }]
    const events: SessionEvent[] = [{ type: 'rewind', at: 1, messages: snapshot }]
    const derived = deriveMessages(events)
    derived.push({ role: 'user', content: 'y' })
    expect(snapshot).toEqual([{ role: 'user', content: 'x' }])
  })
})

describe('tool/result carries full ToolResult', () => {
  it('messageToEvents treats an absent is_error as success (legacy messages)', () => {
    const m: Message = {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't1', content: 'body' }],
    }
    expect(messageToEvents(m)).toEqual([
      { type: 'tool/result', at: 0, id: 't1', result: { success: true, content: 'body' } },
    ])
    expect(deriveMessages(messageToEvents(m))).toEqual([m])
  })

  it('messageToEvents reads is_error instead of fabricating success', () => {
    const m: Message = {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't1', content: 'boom', is_error: true }],
    }
    expect(messageToEvents(m)).toEqual([
      { type: 'tool/result', at: 0, id: 't1', result: { success: false, content: 'boom' } },
    ])
  })

  it('round-trips a failed tool_result block byte-identically', () => {
    const m: Message = {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't1', content: 'boom', is_error: true }],
    }
    expect(deriveMessages(messageToEvents(m))).toEqual([m])
  })

  it('deriveMessages reproduces error content for a failed tool', () => {
    const events: SessionEvent[] = [
      {
        type: 'tool/result',
        at: 1,
        id: 't1',
        result: { success: false, content: 'partial', error: 'boom' },
      },
    ]
    expect(deriveMessages(events)).toEqual([
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 't1', content: 'boom', is_error: true }],
      },
    ])
  })

  it('deriveMessages reproduces content for a successful tool', () => {
    const events: SessionEvent[] = [
      { type: 'tool/result', at: 1, id: 't1', result: { success: true, content: 'ok' } },
    ]
    expect(deriveMessages(events)).toEqual([
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
    ])
  })

  it('deriveMessages carries is_error for a failed tool and omits it for a successful one', () => {
    const events: SessionEvent[] = [
      {
        type: 'tool/result',
        at: 1,
        id: 'f',
        result: { success: false, content: 'partial', error: 'boom' },
      },
      { type: 'tool/result', at: 2, id: 's', result: { success: true, content: 'ok' } },
    ]
    const derived = deriveMessages(events)
    expect(derived[0]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'f', content: 'boom', is_error: true }],
    })
    // 成功路径保持逐字节不变：该键「不存在」，而不是被写成 false
    const okBlock = (derived[1]!.content as unknown as Array<Record<string, unknown>>)[0]!
    expect('is_error' in okBlock).toBe(false)
  })

  it('backward-compat: old tool/result with content:string still derives', () => {
    const events = [
      { type: 'tool/result', at: 1, id: 't1', content: 'legacy' },
    ] as unknown as SessionEvent[]
    expect(deriveMessages(events)).toEqual([
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'legacy' }] },
    ])
  })
})

describe('assistant/chunk stream replay', () => {
  it('replayChunks extracts raw chunk strings in order', () => {
    const log = new SessionLog('chunk-test')
    log.append({ type: 'assistant/chunk', at: 1, chunk: 'Hel' })
    log.append({ type: 'assistant/chunk', at: 2, chunk: 'lo ' })
    log.append({ type: 'assistant/chunk', at: 3, chunk: 'world' })
    log.append({
      type: 'assistant/message',
      at: 4,
      message: { role: 'assistant', content: 'Hello world' },
    })
    expect(replayChunks(log)).toEqual(['Hel', 'lo ', 'world'])
  })

  it('deriveMessages ignores chunks (message comes from assistant/message)', () => {
    const events: SessionEvent[] = [
      { type: 'assistant/chunk', at: 1, chunk: 'Hel' },
      { type: 'assistant/chunk', at: 2, chunk: 'lo' },
      { type: 'assistant/message', at: 3, message: { role: 'assistant', content: 'Hello' } },
    ]
    expect(deriveMessages(events)).toEqual([{ role: 'assistant', content: 'Hello' }])
  })
})

describe('checker/decision (Recuris C 组件)', () => {
  it('deriveMessages ignores checker/decision — 决策只记证据，不进投影（M1 字节级可逆）', () => {
    const events: SessionEvent[] = [
      { type: 'user/message', at: 1, message: { role: 'user', content: 'hi' } },
      { type: 'assistant/message', at: 2, message: { role: 'assistant', content: 'ok' } },
      {
        type: 'checker/decision',
        at: 3,
        toolName: 'Bash',
        decision: {
          verdict: 'rejected',
          checkerId: 'bash-exit',
          reason: 'post-condition failed (bash-exit)',
        },
      },
      { type: 'assistant/message', at: 4, message: { role: 'assistant', content: 'done' } },
    ]
    expect(deriveMessages(events)).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'ok' },
      { role: 'assistant', content: 'done' },
    ])
  })

  it('assertModelVisible passes when a checker/decision sits between logged messages', () => {
    const log = new SessionLog('checker-decision-test')
    log.append({ type: 'user/message', at: 1, message: { role: 'user', content: 'run it' } })
    log.append({
      type: 'checker/decision',
      at: 2,
      toolName: 'Bash',
      decision: { verdict: 'supported', checkerId: 'bash-exit' },
    })
    log.append({ type: 'assistant/message', at: 3, message: { role: 'assistant', content: 'ran' } })
    assertModelVisible(log.events(), [
      { role: 'user', content: 'run it' },
      { role: 'assistant', content: 'ran' },
    ])
  })
})

// ============================================================
// 合法 JSON ≠ 合法事件。
//
// `open()` 原先只 catch `JSON.parse`，于是 `null`、`{"type":"user/message"}`（无
// message）、`{"type":"compaction/rewrite"}`（无 messages）这些**能过 JSON.parse**
// 的行走进了 buf，而 `deriveMessages` 对它们直接解引用 —— 一条垃圾行就让整份历史
// 投影抛 TypeError。落盘路径（append/flush）是可信的，坏行来自手写、拼接、半截重排，
// 所以门槛放在磁盘→内存那唯一一个入口上。
// ============================================================

describe('open() 丢弃结构不合法的行', () => {
  const SESSIONS_DIR = join(homedir(), '.mipham', 'sessions')

  function writeLines(name: string, lines: string[]): string {
    mkdirSync(SESSIONS_DIR, { recursive: true })
    const path = join(SESSIONS_DIR, `${sanitizeSessionName(name)}.jsonl`)
    writeFileSync(path, lines.map((l) => l + '\n').join(''), 'utf-8')
    return path
  }

  function cleanup(name: string): void {
    const path = join(SESSIONS_DIR, `${sanitizeSessionName(name)}.jsonl`)
    if (existsSync(path)) rmSync(path)
  }

  it('正控：合法行一条都不丢', () => {
    const name = 'open-valid-control'
    writeLines(name, [
      '{"type":"user/message","at":1,"message":{"role":"user","content":"hi"}}',
      '{"type":"assistant/chunk","at":2,"chunk":"He"}',
      '{"type":"assistant/message","at":3,"message":{"role":"assistant","content":"Hello"}}',
      '{"type":"tool/call","at":4,"id":"t1","name":"Read","input":{"path":"a.ts"}}',
    ])
    try {
      const events = SessionLog.open(name).events()
      expect(events).toHaveLength(4)
      expect(deriveMessages(events)).toEqual([
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'Hello' },
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { path: 'a.ts' } }],
          reasoning_content: '',
        },
      ])
    } finally {
      cleanup(name)
    }
  })

  it('null / 非对象行被丢弃，其余事件照常派生', () => {
    const name = 'open-nonobject-lines'
    writeLines(name, [
      '{"type":"user/message","at":1,"message":{"role":"user","content":"hi"}}',
      'null',
      '42',
      '"just a string"',
      '[1,2]',
      '{"type":"assistant/message","at":6,"message":{"role":"assistant","content":"ok"}}',
    ])
    try {
      const log = SessionLog.open(name)
      expect(log.events()).toHaveLength(2)
      expect(deriveMessages(log.events())).toEqual([
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'ok' },
      ])
    } finally {
      cleanup(name)
    }
  })

  it('缺 payload 的事件行被丢弃 —— 不把 undefined 推进历史', () => {
    const name = 'open-missing-payload'
    writeLines(name, [
      '{"type":"user/message","at":1}',
      '{"type":"assistant/message","at":2,"message":"不是对象"}',
      '{"type":"context/inject","at":3}',
      '{"type":"tool/result","at":4}',
      '{"type":"compaction/summary","at":5}',
      '{"type":"user/message","at":6,"message":{"role":"user","content":"survivor"}}',
    ])
    try {
      const log = SessionLog.open(name)
      expect(log.events()).toHaveLength(1)
      expect(deriveMessages(log.events())).toEqual([{ role: 'user', content: 'survivor' }])
    } finally {
      cleanup(name)
    }
  })

  it('compaction/rewrite 缺 messages 被丢弃 —— 投影不被抹成 undefined', () => {
    const name = 'open-rewrite-missing-messages'
    writeLines(name, [
      '{"type":"user/message","at":1,"message":{"role":"user","content":"before"}}',
      '{"type":"compaction/rewrite","at":2}',
      '{"type":"user/message","at":3,"message":{"role":"user","content":"after"}}',
    ])
    try {
      const log = SessionLog.open(name)
      expect(deriveMessages(log.events())).toEqual([
        { role: 'user', content: 'before' },
        { role: 'user', content: 'after' },
      ])
    } finally {
      cleanup(name)
    }
  })

  it('合法的 compaction/rewrite 仍然整体替换投影（守住正控的另一半）', () => {
    const name = 'open-rewrite-valid'
    writeLines(name, [
      '{"type":"user/message","at":1,"message":{"role":"user","content":"before"}}',
      '{"type":"compaction/rewrite","at":2,"messages":[{"role":"user","content":"snapshot"}]}',
    ])
    try {
      const log = SessionLog.open(name)
      expect(deriveMessages(log.events())).toEqual([{ role: 'user', content: 'snapshot' }])
    } finally {
      cleanup(name)
    }
  })

  it('rewind 缺 messages 被丢弃 —— 投影不被抹成 undefined', () => {
    const name = 'open-rewind-missing-messages'
    writeLines(name, [
      '{"type":"user/message","at":1,"message":{"role":"user","content":"before"}}',
      '{"type":"rewind","at":2}',
      '{"type":"user/message","at":3,"message":{"role":"user","content":"after"}}',
    ])
    try {
      const log = SessionLog.open(name)
      expect(deriveMessages(log.events())).toEqual([
        { role: 'user', content: 'before' },
        { role: 'user', content: 'after' },
      ])
    } finally {
      cleanup(name)
    }
  })

  it('合法的 rewind 整体替换投影（正控：上一条红不是因为 rewind 一律被丢）', () => {
    const name = 'open-rewind-valid'
    writeLines(name, [
      '{"type":"user/message","at":1,"message":{"role":"user","content":"before"}}',
      '{"type":"rewind","at":2,"messages":[{"role":"user","content":"snapshot"}]}',
    ])
    try {
      const log = SessionLog.open(name)
      expect(deriveMessages(log.events())).toEqual([{ role: 'user', content: 'snapshot' }])
    } finally {
      cleanup(name)
    }
  })
})

// ============================================================
// 并发 append 的尾部半行。
//
// `save()` 每次 append `JSON.stringify(e) + '\n'`，所以文件末尾**没有换行**的那一段
// 只可能是「还在写的一行」。原实现把它当损坏行 `catch` 掉 —— 一条已经写过的事件被
// 静默丢掉，表现为「保存中的会话被 resume，历史少一轮」。修法是等一小会有界重试再读。
//
// 时序无法用同进程写入器构造：`open()` 是同步的，它睡在 `Atomics.wait` 里，同一条
// 事件循环上的 `setTimeout` 根本不会触发。所以写入方必须是**另一个进程**。
// ============================================================

describe('open() 与并发写入的尾部半行', () => {
  const SESSIONS_DIR = join(homedir(), '.mipham', 'sessions')
  const complete = '{"type":"user/message","at":1,"message":{"role":"user","content":"hi"}}\n'
  const head = '{"type":"assistant/message","at":2,"message":{"role":"assistant"'
  const tail = ',"content":"ok"}}\n'

  function paths(name: string): {
    path: string
    tailFile: string
    readyFile: string
    triggerFile: string
  } {
    const base = sanitizeSessionName(name)
    return {
      path: join(SESSIONS_DIR, `${base}.jsonl`),
      tailFile: join(SESSIONS_DIR, `${base}.tail.tmp`),
      readyFile: join(SESSIONS_DIR, `${base}.ready.tmp`),
      triggerFile: join(SESSIONS_DIR, `${base}.trigger.tmp`),
    }
  }

  function cleanup(name: string): void {
    const { path, tailFile, readyFile, triggerFile } = paths(name)
    for (const f of [path, tailFile, readyFile, triggerFile]) {
      if (existsSync(f)) rmSync(f)
    }
  }

  it('写入方在重试窗口内补完最后一行 —— 该行不丢', () => {
    const name = 'open-tail-completes'
    cleanup(name)
    mkdirSync(SESSIONS_DIR, { recursive: true })
    const { path, tailFile, readyFile, triggerFile } = paths(name)
    // 盘上：一条完整行 + 半行（正写到一半）。
    writeFileSync(path, complete + head, 'utf-8')
    // 写入子进程先启动并等到就绪（ready），再由 trigger 放行 —— 不能把 shell
    // 启动延迟算进 5×20ms 的重试窗口：CI 上 loader 里 spawn 一次 `sh` 本身就可能
    // 超过 100ms，旧版 `sleep 0.02; cat …` 因此是竞态。就绪后用纯内建命令
    // （read + printf，不再 fork cat）把半行补完。
    writeFileSync(tailFile, tail, 'utf-8')
    const q = JSON.stringify
    const child = spawn(
      'sh',
      [
        '-c',
        `: > ${q(readyFile)}; while [ ! -f ${q(triggerFile)} ]; do :; done; ` +
          `IFS= read -r t < ${q(tailFile)}; printf '%s\\n' "$t" >> ${q(path)}`,
      ],
      { stdio: 'ignore' },
    )
    try {
      const deadline = Date.now() + 5000
      while (!existsSync(readyFile) && Date.now() < deadline) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
      }
      expect(existsSync(readyFile)).toBe(true)
      writeFileSync(triggerFile, '', 'utf-8')
      const log = SessionLog.open(name)
      expect(deriveMessages(log.events())).toEqual([
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'ok' },
      ])
    } finally {
      child.kill()
      cleanup(name)
    }
  })

  it('半行始终没写完 —— 有界重试后放弃，半行不当作事件收下', () => {
    const name = 'open-tail-never-completes'
    cleanup(name)
    mkdirSync(SESSIONS_DIR, { recursive: true })
    const { path } = paths(name)
    writeFileSync(path, complete + head, 'utf-8')
    try {
      // 会阻塞 ~100ms（重试窗口）后放弃：判据既要「不挂死」也要「半行不进历史」。
      const log = SessionLog.open(name)
      expect(deriveMessages(log.events())).toEqual([{ role: 'user', content: 'hi' }])
    } finally {
      cleanup(name)
    }
  })

  it('空文件不空转重试窗口（正控：无半行可等）', () => {
    const name = 'open-tail-empty'
    cleanup(name)
    mkdirSync(SESSIONS_DIR, { recursive: true })
    const { path } = paths(name)
    writeFileSync(path, '', 'utf-8')
    try {
      const t0 = Date.now()
      const log = SessionLog.open(name)
      expect(log.events()).toEqual([])
      // 若误把空文件也当半行，会白等 5×20ms。
      expect(Date.now() - t0).toBeLessThan(80)
    } finally {
      cleanup(name)
    }
  })
})

/**
 * 投影的产物要**是**一条合法消息，不是「大致像」。
 *
 * `tool_result.content` 的类型是 `string`，而 `JSON.stringify` 会把值为
 * `undefined` 的键整个抹掉 —— 所以 `content: undefined` 在投影里看不出来，
 * 到了请求体上就变成「这个 tool_result 没有 content」。判据取
 * `JSON.parse(JSON.stringify(block))`：那正是出网前的形状。
 */
describe('deriveMessages — tool_result 的 content 永远是字符串', () => {
  const project = (events: unknown[]): Record<string, unknown> => {
    const msgs = deriveMessages(events as SessionEvent[])
    return JSON.parse(JSON.stringify(msgs[0])) as Record<string, unknown>
  }

  it('事件里没有 content（`{"success":true}`）时投影出空串，而不是丢键', () => {
    // 盘上真的会有这种事件：写它的时候是 `{success: true, content: undefined}`。
    const block = (
      project([{ type: 'tool/result', at: 1, id: 't1', result: { success: true } }])
        .content as Array<Record<string, unknown>>
    )[0]!
    expect(block).toHaveProperty('content')
    expect(block.content).toBe('')
  })

  it('失败且 error 与 content 都没有时同样是空串', () => {
    const block = (
      project([{ type: 'tool/result', at: 1, id: 't1', result: { success: false } }])
        .content as Array<Record<string, unknown>>
    )[0]!
    expect(block.content).toBe('')
    expect(block.is_error).toBe(true)
  })

  it('有内容的成功结果逐字还原（正控：上面的判据不是恒真的）', () => {
    const block = (
      project([
        { type: 'tool/result', at: 1, id: 't1', result: { success: true, content: '12 files' } },
      ]).content as Array<Record<string, unknown>>
    )[0]!
    expect(block).toEqual({ type: 'tool_result', tool_use_id: 't1', content: '12 files' })
  })

  it('贯通两端：content 缺失的 tool_result 块落盘再读出来仍是字符串', () => {
    // 模拟真实来路 —— 引擎构造的块少了 content（类型上不该发生，线上会发生）。
    const m = {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't1' }],
    } as unknown as Message

    const onDisk = JSON.parse(JSON.stringify(messageToEvents(m))) as SessionEvent[]
    const block = (project(onDisk).content as Array<Record<string, unknown>>)[0]!
    expect(block.content).toBe('')
    expect(block.tool_use_id).toBe('t1')
  })
})

describe('SessionLog 轮转（daemon 审计日志用）', () => {
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'mipham-log-rotate-'))
    mkdirSync(dir, { recursive: true })
    return dir
  }

  const readLines = (path: string): SessionEvent[] =>
    readFileSync(path, 'utf-8')
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l) as SessionEvent)

  it('达到阈值后把当前文件轮转为 .1；新事件进新文件，两代合起来不丢事件', () => {
    const dir = makeDir()
    try {
      const log = new SessionLog('daemon-rot', dir, { rotateAtBytes: 300 })
      const events: SessionEvent[] = Array.from({ length: 12 }, (_, i) => ({
        type: 'session/start',
        at: i,
        sessionId: 's',
      }))
      for (const e of events) log.append(e)

      const rotated = join(dir, 'daemon-rot.1.jsonl')
      const current = join(dir, 'daemon-rot.jsonl')
      expect(existsSync(rotated)).toBe(true)

      const older = readLines(rotated)
      const newer = readLines(current)
      expect(older.length + newer.length).toBe(events.length)
      // The rotated generation holds the older events; the current file continues.
      const lastOlder = older.at(-1)!.at
      const firstNewer = newer[0]!.at
      expect(firstNewer).toBeGreaterThan(lastOlder)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('默认不轮转（CLI 的会话历史不受影响）', () => {
    const dir = makeDir()
    try {
      const log = new SessionLog('cli-session', dir)
      for (let i = 0; i < 50; i++) {
        log.append({ type: 'session/start', at: i, sessionId: 's' })
      }
      expect(existsSync(join(dir, 'cli-session.1.jsonl'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('isValidEvent — usage/snapshot', () => {
  // 折叠侧会解引用 `usage` 的每个桶；校验若放行「有 type 没 usage」的行，
  // 一份被截断的日志会让审计在读取时崩，而不是少算这一轮。
  it('认带 usage 对象的快照', () => {
    expect(
      isValidEvent({
        type: 'usage/snapshot',
        at: 1,
        usage: {
          apiInputTokens: 1,
          apiOutputTokens: 1,
          apiCacheReadTokens: 0,
          apiCacheWriteTokens: 0,
          estimatedTokens: 0,
          tools: {},
        },
      }),
    ).toBe(true)
  })

  it('拒绝缺 usage 的快照', () => {
    expect(isValidEvent({ type: 'usage/snapshot', at: 1 })).toBe(false)
  })
})

describe('SessionLog save failures (354-032)', () => {
  it('warns once naming the folder, keeps events buffered, and writes them after recovery', () => {
    const root = mkdtempSync(join(tmpdir(), 'mipham-session-save-'))
    const dir = join(root, 'sessions')
    writeFileSync(dir, 'not a directory')
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      const log = new SessionLog('save-failure', dir)
      expect(() =>
        log.append({ type: 'session/start', at: 1, sessionId: 'save-failure' }),
      ).not.toThrow()
      const warnings = stderr.mock.calls
        .map((c) => String(c[0]))
        .filter((s) => s.includes('could not save conversation'))
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain(dir)
      expect(existsSync(join(dir, 'save-failure.jsonl'))).toBe(false)

      // The path recovers; the buffered event is written on the next save.
      rmSync(dir)
      mkdirSync(dir, { recursive: true })
      log.save()
      expect(existsSync(join(dir, 'save-failure.jsonl'))).toBe(true)
      expect(readFileSync(join(dir, 'save-failure.jsonl'), 'utf-8')).toContain('"session/start"')

      // No repeat warning on later saves.
      stderr.mockClear()
      log.append({ type: 'session/start', at: 2, sessionId: 'save-failure' })
      expect(
        stderr.mock.calls.filter((c) => String(c[0]).includes('could not save conversation')),
      ).toHaveLength(0)
    } finally {
      stderr.mockRestore()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
