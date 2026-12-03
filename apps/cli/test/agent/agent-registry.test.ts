import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { AgentRegistry } from '../../src/agent/agent-registry'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const TEST_DIR = join(tmpdir(), 'mipham-agent-test-' + Date.now())

function writeAgent(dir: string, name: string, body: string) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${name}.md`), body, 'utf-8')
}

beforeEach(() => {
  rmSync(TEST_DIR, { recursive: true, force: true })
})

afterEach(() => {
  rmSync(TEST_DIR, { recursive: true, force: true })
})

describe('AgentRegistry', () => {
  it('loads a valid agent markdown file', () => {
    writeAgent(
      TEST_DIR,
      'test-agent',
      `---
name: test-agent
description: A test agent for unit tests.
tools: Read, Grep
model: haiku
---

You are a test agent. Do test things.`,
    )

    const registry = new AgentRegistry()
    registry.loadDirectory(TEST_DIR, 'project')

    const agent = registry.get('test-agent')
    expect(agent).toBeDefined()
    expect(agent!.name).toBe('test-agent')
    expect(agent!.description).toBe('A test agent for unit tests.')
    expect(agent!.tools).toBe('Read, Grep')
    expect(agent!.model).toBe('haiku')
    expect(agent!.source).toBe('project')
    expect(agent!.systemPrompt).toContain('You are a test agent.')
  })

  it('loads an agent markdown file with a UTF-8 BOM prefix', () => {
    const body = `---
name: bom-agent
description: Has a BOM.
---
You are a BOM-prefixed agent.`
    mkdirSync(TEST_DIR, { recursive: true })
    // Prepend a UTF-8 BOM (U+FEFF) — a BOM must not cause the file to be
    // silently ignored (regression for the parseFrontmatter BOM strip).
    writeFileSync(join(TEST_DIR, 'bom-agent.md'), '\uFEFF' + body, 'utf-8')

    const registry = new AgentRegistry()
    registry.loadDirectory(TEST_DIR, 'project')

    const agent = registry.get('bom-agent')
    expect(agent).toBeDefined()
    expect(agent!.name).toBe('bom-agent')
    expect(agent!.systemPrompt).toContain('You are a BOM-prefixed agent.')
  })

  it('loads an agent file with CRLF line endings', () => {
    const body =
      '---\r\n' +
      'name: crlf-agent\r\n' +
      'description: Written on Windows.\r\n' +
      'tools: Read\r\n' +
      '---\r\n' +
      'You are a CRLF agent.\r\n'
    mkdirSync(TEST_DIR, { recursive: true })
    writeFileSync(join(TEST_DIR, 'crlf-agent.md'), body, 'utf-8')

    const registry = new AgentRegistry()
    registry.loadDirectory(TEST_DIR, 'project')

    const agent = registry.get('crlf-agent')
    expect(agent).toBeDefined()
    expect(agent!.name).toBe('crlf-agent')
    expect(agent!.description).toBe('Written on Windows.')
    expect(agent!.systemPrompt).toContain('You are a CRLF agent.')
  })

  it('returns undefined for unknown agent', () => {
    const registry = new AgentRegistry()
    expect(registry.get('nonexistent')).toBeUndefined()
  })

  it('lists all loaded agents', () => {
    writeAgent(
      TEST_DIR,
      'agent-a',
      `---
name: agent-a
description: First agent.
---
Body A`,
    )

    writeAgent(
      TEST_DIR,
      'agent-b',
      `---
name: agent-b
description: Second agent.
---
Body B`,
    )

    const registry = new AgentRegistry()
    registry.loadDirectory(TEST_DIR, 'project')

    const list = registry.list()
    expect(list).toHaveLength(2)
    expect(list.map((a) => a.name).sort()).toEqual(['agent-a', 'agent-b'])
  })

  it('applies defaults for missing frontmatter fields', () => {
    writeAgent(
      TEST_DIR,
      'minimal',
      `---
name: minimal
description: Minimal agent.
---
Minimal body.`,
    )

    const registry = new AgentRegistry()
    registry.loadDirectory(TEST_DIR, 'project')

    const agent = registry.get('minimal')!
    expect(agent.model).toBe('inherit')
    expect(agent.permissionMode).toBe('inherit')
    expect(agent.background).toBeUndefined()
    expect(agent.tools).toBeUndefined()
  })

  it('project agents override user agents with same name', () => {
    const projectDir = join(TEST_DIR, 'project')
    const userDir = join(TEST_DIR, 'user')

    writeAgent(
      projectDir,
      'same-name',
      `---
name: same-name
description: Project version.
---
Project body.`,
    )

    writeAgent(
      userDir,
      'same-name',
      `---
name: same-name
description: User version.
---
User body.`,
    )

    const registry = new AgentRegistry()
    registry.loadDirectory(userDir, 'user')
    registry.loadDirectory(projectDir, 'project')

    const agent = registry.get('same-name')!
    expect(agent.description).toBe('Project version.')
  })

  it('handles empty directory gracefully', () => {
    mkdirSync(TEST_DIR, { recursive: true })
    const registry = new AgentRegistry()
    registry.loadDirectory(TEST_DIR, 'project')
    expect(registry.list()).toHaveLength(0)
  })

  it('skips files without .md extension', () => {
    writeAgent(
      TEST_DIR,
      'agent',
      `---
name: agent
description: Test.
---
Body`,
    )
    writeFileSync(join(TEST_DIR, 'readme.txt'), 'not an agent', 'utf-8')

    const registry = new AgentRegistry()
    registry.loadDirectory(TEST_DIR, 'project')

    expect(registry.list()).toHaveLength(1)
  })

  // `autoCompactWindow: 200k` 是**声明**，不是注释：人手写 "200k" 的频率比 200000 高，
  // 而旧解析只吃 number，字符串被静默丢成 undefined —— 代理从不收缩，也没人被告知。
  it('parses a suffixed autoCompactWindow (200k / 1M) instead of dropping it', () => {
    writeAgent(
      TEST_DIR,
      'compact',
      `---
name: compact
description: Has a window.
autoCompactWindow: 200k
---
Body.`,
    )
    writeAgent(
      TEST_DIR,
      'big',
      `---
name: big
description: Has a bigger window.
autoCompactWindow: 1M
---
Body.`,
    )

    const registry = new AgentRegistry()
    registry.loadDirectory(TEST_DIR, 'project')

    expect(registry.get('compact')!.autoCompactWindow).toBe(200_000)
    expect(registry.get('big')!.autoCompactWindow).toBe(1_000_000)
  })

  it('keeps a numeric autoCompactWindow unchanged (positive control)', () => {
    writeAgent(
      TEST_DIR,
      'plain',
      `---
name: plain
description: Numeric window.
autoCompactWindow: 64000
---
Body.`,
    )

    const registry = new AgentRegistry()
    registry.loadDirectory(TEST_DIR, 'project')

    expect(registry.get('plain')!.autoCompactWindow).toBe(64_000)
  })

  it('resolves builtin agents when no custom agent matches', () => {
    const registry = new AgentRegistry()
    const def = registry.resolve('explore')
    expect(def).toBeDefined()
    expect(def!.name).toBe('explore')
    expect(def!.source).toBe('builtin')
  })

  it('builtin explore 带只读工具清单（描述说 Read-only，授权也必须是）', () => {
    const registry = new AgentRegistry()
    expect(registry.resolve('explore')!.tools).toBe('Read,Grep,Glob')
    // 对照：其他内建代理不加这份清单 —— 否则这条断言可能只是读到了默认值。
    expect(registry.resolve('general')!.tools).toBeUndefined()
  })
})
