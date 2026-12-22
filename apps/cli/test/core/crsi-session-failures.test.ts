import { describe, it, expect } from 'vitest'
import type { SessionFailureClass } from '../../src/core/crsi-session-failures'
import {
  classifySessionFailure,
  extractSessionFailureSignals,
  renderSessionFailureReport,
  collectSessionFailureSignals,
  sessionFailureSignalsToInsights,
  isNonActionableSessionFailureClass,
  MAX_SESSION_FAILURE_ROWS,
} from '../../src/core/crsi-session-failures'
import { interruptedCallNotice, type SessionEvent } from '../../src/core/session-log'
import type { SessionInsightsInput } from '../../src/core/session-insights'

describe('classifySessionFailure', () => {
  it('按固定优先级区分真实会话失败类别', () => {
    expect(
      classifySessionFailure(
        'Bash',
        'Tool "Bash" requires approval under "default" mode. Press Shift+Tab to switch permission mode.',
      ),
    ).toBe('permission')
    expect(
      classifySessionFailure(
        'Bash',
        'Tool "Bash" was held back because the auto-mode classifier could not be reached or its answer could not be read',
      ),
    ).toBe('classifier-unreachable')
    expect(
      classifySessionFailure(
        'Write',
        'Tool execution failed: Path rejected: "/tmp/x" is outside the project workspace.',
      ),
    ).toBe('path-boundary')
    expect(classifySessionFailure('WebFetch', 'Request timed out (30s)')).toBe('timeout')
    expect(classifySessionFailure('Bash', 'Dangerous git command blocked: "config user.*"')).toBe(
      'safety-block',
    )
    expect(classifySessionFailure('Git', 'Git error (exit 128): fatal: not a repository')).toBe(
      'git',
    )
    expect(classifySessionFailure('mcp__x', 'Unknown tool: x')).toBe('missing-tool')
    expect(classifySessionFailure('Edit', 'old_string not found')).toBe('tool-error')
  })

  it('覆盖真实日志里的策略、网络、文件与命令失败模式', () => {
    const cases: Array<[string, string, SessionFailureClass]> = [
      [
        'Bash',
        'Tool "Bash" requires user approval (permission: ask). The tool was not executed.',
        'permission',
      ],
      [
        'Git',
        'Tool "Git" was blocked in auto mode by the permission classifier (Git push sends repository data)',
        'permission',
      ],
      ['Bash', 'Command rejected by security policy. Pattern matched: \\(...', 'safety-block'],
      ['Bash', 'Command "init" rejected by security policy.', 'safety-block'],
      [
        'Glob',
        "Tool execution failed: ENOENT: no such file or directory, open '/tmp/x'",
        'file-not-found',
      ],
      ['Read', 'File not found: /tmp/x', 'file-not-found'],
      ['Bash', 'Exit code 2: ls: invalid option', 'command-failed'],
      ['WebFetch', 'TLS/certificate failure: certificate has expired', 'network'],
      ['WebFetch', 'HTTP 404: Not Found', 'network'],
      [
        'Bash',
        'Constitutional principle "no-destructive-without-confirmation" blocked this operation.',
        'safety-block',
      ],
      [
        'Grep',
        'Search scope is the home directory / filesystem root (/Users/x) — too large and contains protected directories. Specify a project directory with "path", or cd into the project first.',
        'path-boundary',
      ],
      // 宪法警告附在普通失败上，不是拦截，不能算 safety-block。
      [
        'Edit',
        '⚖️ Constitution: minimal-change — 只修改被明确要求的文件和代码。 old_string is not unique in file.',
        'tool-error',
      ],
    ]
    for (const [tool, text, expected] of cases) {
      expect(classifySessionFailure(tool, text), `${tool}: ${text}`).toBe(expected)
    }
  })
})

describe('extractSessionFailureSignals', () => {
  const session = (name: string, events: SessionEvent[]): SessionInsightsInput => ({
    name,
    events,
  })

  it('配对事件与消息内嵌工具失败，聚合跨会话计数并排除未知结果', () => {
    const inputs = [
      session('a.jsonl', [
        { type: 'session/start', at: 1, sessionId: 'a' },
        { type: 'tool/call', at: 2, id: 'c1', name: 'Bash', input: {} },
        {
          type: 'tool/result',
          at: 3,
          id: 'c1',
          result: { success: false, content: '', error: 'Request timed out (30s)' },
        },
        { type: 'tool/call', at: 4, id: 'c2', name: 'Read', input: {} },
        {
          type: 'tool/result',
          at: 5,
          id: 'c2',
          result: { success: false, content: interruptedCallNotice() },
        },
        {
          type: 'assistant/message',
          at: 6,
          message: {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 'c3', name: 'Write', input: {} }],
          },
        },
        {
          type: 'user/message',
          at: 7,
          message: {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'c3',
                content: 'Tool execution failed: Path rejected: SECRET_TOKEN_LEAK',
                is_error: true,
              },
            ],
          },
        },
        {
          type: 'tool/outcome',
          at: 8,
          id: 'c4',
          name: 'Agent',
          success: false,
          outcome: 'unknown',
        },
        { type: 'tool/outcome', at: 9, id: 'c5', name: 'Agent', success: false },
        { type: 'tool/call', at: 10, id: 'ok', name: 'Grep', input: {} },
        { type: 'tool/result', at: 11, id: 'ok', result: { success: true, content: 'ok' } },
      ]),
      session('b.jsonl', [
        { type: 'tool/call', at: 1, id: 'x', name: 'Bash', input: {} },
        {
          type: 'tool/result',
          at: 2,
          id: 'x',
          result: { success: false, content: '', error: 'timeout after 5s' },
        },
        {
          type: 'tool/result',
          at: 3,
          id: 'ghost',
          result: { success: false, content: '', error: 'Unknown tool: ghost' },
        },
      ]),
    ]

    const report = extractSessionFailureSignals(inputs)
    expect(report.sessions).toBe(2)
    expect(report.affectedSessions).toBe(2)
    expect(report.failures).toBe(5)
    expect(report.unknownOutcomes).toBe(2)
    expect(
      report.signals.map((s) => [s.failureClass, s.toolName, s.count, s.sessionCount]),
    ).toEqual([
      ['timeout', 'Bash', 2, 2],
      ['missing-tool', '(unknown tool)', 1, 1],
      ['path-boundary', 'Write', 1, 1],
      ['tool-error', 'Agent', 1, 1],
    ])
    const top = report.signals[0]!
    expect(top.problemKey).toBe('session-failure:timeout:Bash')
    expect(top.title).toContain('Bash')
    expect(top.evidence).toEqual(['2 次失败 / 2 个会话'])
    expect(JSON.stringify(report)).not.toContain('SECRET_TOKEN_LEAK')
  })
})

describe('renderSessionFailureReport', () => {
  it('渲染只读段：计数、类别行、跳过文件与不泄密声明', () => {
    const inputs: SessionInsightsInput[] = [
      {
        name: 'a.jsonl',
        events: [
          { type: 'tool/call', at: 1, id: 'c1', name: 'Bash', input: {} },
          {
            type: 'tool/result',
            at: 2,
            id: 'c1',
            result: { success: false, content: '', error: 'SECRET_TOKEN_LEAK timed out' },
          },
        ],
      },
    ]
    const report = extractSessionFailureSignals(inputs)
    const text = renderSessionFailureReport(report, { skippedFiles: 1, skippedLines: 2 })
    expect(text).toContain('### 真实会话失败信号（只读 · 来自 session logs）')
    expect(text).toContain('读取 1 个会话：1 次失败信号（涉及 1 个会话；未知结果 0 不计）')
    expect(text).toContain('[timeout] Bash: 1 次 / 1 会话')
    expect(text).toContain('跳过: 1 个文件、2 行无法解析')
    expect(text).toContain('只读：不写入信号收件箱、不进任何闸门')
    expect(text).not.toContain('SECRET_TOKEN_LEAK')
  })

  it('超过行数上限时列出前 N 条并显式报省略数', () => {
    const events: SessionEvent[] = []
    for (let i = 0; i < MAX_SESSION_FAILURE_ROWS + 3; i++) {
      const id = `c${i}`
      const name = `Tool${String(i).padStart(2, '0')}`
      events.push({ type: 'tool/call', at: i * 2, id, name, input: {} })
      events.push({
        type: 'tool/result',
        at: i * 2 + 1,
        id,
        result: { success: false, content: '', error: 'boom' },
      })
    }
    const report = extractSessionFailureSignals([{ name: 'a.jsonl', events }])
    const text = renderSessionFailureReport(report, { skippedFiles: 0, skippedLines: 0 })
    expect(text).toContain(`另有 ${3} 条信号未列出`)
    expect(text).toContain(`[tool-error] Tool00: 1 次 / 1 会话`)
  })
})

describe('collectSessionFailureSignals', () => {
  it('从已加载日志汇总并保留跳过计数', () => {
    const result = collectSessionFailureSignals({
      inputs: [
        {
          name: 'a.jsonl',
          events: [
            { type: 'tool/call', at: 1, id: 'c1', name: 'Bash', input: {} },
            {
              type: 'tool/result',
              at: 2,
              id: 'c1',
              result: { success: false, content: '', error: 'Request timed out' },
            },
          ],
        },
      ],
      skippedFiles: 2,
      skippedLines: 3,
    })
    expect(result.report.failures).toBe(1)
    expect(result.report.signals[0]!.failureClass).toBe('timeout')
    expect(result.skippedFiles).toBe(2)
    expect(result.skippedLines).toBe(3)
  })
})

describe('sessionFailureSignalsToInsights', () => {
  it('映射为 autoApplicable insight 并保留 problemKey 与证据', () => {
    const insights = sessionFailureSignalsToInsights([
      {
        failureClass: 'file-not-found',
        toolName: 'Glob',
        count: 13,
        sessionCount: 1,
        problemKey: 'session-failure:file-not-found:Glob',
        title: '会话工具失败：Glob（file-not-found）',
        suggestion: '确认文件/路径存在，或先 Glob/Read 定位',
        evidence: ['13 次失败 / 1 个会话'],
      },
    ])
    expect(insights).toEqual([
      {
        category: 'session-failure',
        description: '会话工具失败：Glob（file-not-found）',
        severity: 'warning',
        suggestion: '确认文件/路径存在，或先 Glob/Read 定位',
        evidence: ['13 次失败 / 1 个会话'],
        autoApplicable: true,
        problemKey: 'session-failure:file-not-found:Glob',
      },
    ])
  })
})

describe('isNonActionableSessionFailureClass', () => {
  it('策略/正常非零类默认不可行动，其余类别可进入提议', () => {
    for (const cls of ['permission', 'path-boundary', 'safety-block', 'command-failed'] as const) {
      expect(isNonActionableSessionFailureClass(cls), cls).toBe(true)
    }
    for (const cls of [
      'file-not-found',
      'tool-error',
      'timeout',
      'network',
      'git',
      'missing-tool',
      'classifier-unreachable',
    ] as const) {
      expect(isNonActionableSessionFailureClass(cls), cls).toBe(false)
    }
  })
})
