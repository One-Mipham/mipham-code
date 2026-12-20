import { describe, it, expect } from 'vitest'
import type { ToolDefinition } from '../../src/shared/index.ts'
import {
  deriveAllowRule,
  isPromptable,
  isRelativeRecursiveRm,
} from '../../src/core/approval-prompt'

/**
 * The interactive approval prompt is the missing half of CC parity: Mipham's
 * `default` mode used to answer every `ask` with a flat refusal, because it had
 * no channel to ask. These two pure helpers decide **when** that channel is
 * consulted and **what standing rule** "always allow" would write; both are
 * security-relevant, so they are pinned here rather than exercised only through
 * the engine.
 */

function tool(name: string): Pick<ToolDefinition, 'name'> {
  return { name }
}

const KNOWN = new Set(['Bash', 'Edit', 'Write', 'Read', 'MCP'])

describe('isPromptable — which asks may become a prompt', () => {
  it('prompts for the ordinary asks in default / acceptEdits', () => {
    for (const mode of ['default', 'acceptEdits'] as const) {
      expect(isPromptable(mode, 'tool-default')).toBe(true)
      expect(isPromptable(mode, 'mode-baseline')).toBe(true)
      expect(isPromptable(mode, 'system-default')).toBe(true)
      expect(isPromptable(mode, 'ask-rule')).toBe(true)
      expect(isPromptable(mode, 'legacy-rule')).toBe(true)
    }
  })

  it('never prompts for a decision a human already wrote down or a structural gate', () => {
    // A deny rule is not an approval request; asking would let the user
    // override the one rule that is supposed to outrank every mode.
    expect(isPromptable('default', 'deny-rule')).toBe(false)
    // These two are refusals of the *outcome*: no allow rule can bound them,
    // and the classifier already may not rule on them.
    expect(isPromptable('default', 'dangerous-rm')).toBe(false)
    expect(isPromptable('default', 'dangerous-find')).toBe(false)
    expect(isPromptable('default', 'world-writable-chmod')).toBe(false)
    expect(isPromptable('default', 'classifier-deny')).toBe(false)
    expect(isPromptable('default', undefined)).toBe(false)
  })

  it('leaves plan / auto / bypassPermissions exactly as they were', () => {
    // plan is a read-only mode, not a prompt; auto's gate is the classifier;
    // bypass grants outright. Prompting in any of them would be a new behaviour.
    expect(isPromptable('plan', 'mode-baseline')).toBe(false)
    expect(isPromptable('auto', 'tool-default')).toBe(false)
    expect(isPromptable('bypassPermissions', 'tool-default')).toBe(false)
  })
})

describe('deriveAllowRule — what "always allow" would actually write', () => {
  it('Bash: a simple command becomes an exact-command rule', () => {
    expect(deriveAllowRule(tool('Bash'), { command: 'npm test' }, KNOWN)).toBe('Bash(npm test)')
  })

  it('Bash: compound / redirected commands get no standing rule', () => {
    // `Bash(cat:*)` does not cover `cat x | jq .` (an allow rule must match
    // every segment), and a full-line pattern matches no segment at all. A rule
    // that cannot grant the call it was derived from is an inert rule; offer
    // "once" instead of a lie.
    for (const command of [
      'cat x | jq .',
      'npm test && npm run build',
      'echo hi > out.txt',
      'x=$(rm -rf build)',
      'npm test; rm -rf build',
    ]) {
      expect(deriveAllowRule(tool('Bash'), { command }, KNOWN)).toBeUndefined()
    }
  })

  it('Bash: empty command gets no rule', () => {
    expect(deriveAllowRule(tool('Bash'), {}, KNOWN)).toBeUndefined()
    expect(deriveAllowRule(tool('Bash'), { command: '   ' }, KNOWN)).toBeUndefined()
  })

  it('file tools: the exact path when one was named, the whole tool otherwise', () => {
    expect(deriveAllowRule(tool('Edit'), { file_path: '/tmp/a.txt' }, KNOWN)).toBe(
      'Edit(/tmp/a.txt)',
    )
    expect(deriveAllowRule(tool('Edit'), {}, KNOWN)).toBe('Edit')
    expect(deriveAllowRule(tool('Write'), { file_path: '/tmp/a.txt' }, KNOWN)).toBe(
      'Write(/tmp/a.txt)',
    )
  })

  it('MCP tools: exact name when the grammar accepts it, otherwise no standing rule', () => {
    // Hyphenated server names are exactly where a full tool name is not a valid
    // rule pattern. Broadening to `mcp__figma-genable` (every tool on that
    // server) is a decision for the user, not something "always allow" should
    // infer from one call — so the prompt offers "once" only.
    expect(deriveAllowRule(tool('mcp__figma-genable__get_selection'), {}, KNOWN)).toBeUndefined()
    expect(deriveAllowRule(tool('mcp__notebooklm__upload'), {}, KNOWN)).toBe(
      'mcp__notebooklm__upload',
    )
  })

  it('a tool the permission system does not know gets no rule', () => {
    // An unknown name would be accepted only because the caller withheld the
    // known-tools set; the prompt must not write a rule that can never match.
    expect(deriveAllowRule(tool('MadeUp'), {}, KNOWN)).toBeUndefined()
  })
})

describe('isRelativeRecursiveRm — when the prompt shows the working directory', () => {
  it('flags a standalone recursive rm on relative paths', () => {
    for (const cmd of [
      'rm -rf build',
      'rm -r build',
      'rm -fr ./dist',
      'rm --recursive src/tmp',
      'rm -rf build/ cache',
      'rm -R build',
      '  rm -rf "my dir"  ',
    ]) {
      expect(isRelativeRecursiveRm(cmd), cmd).toBe(true)
    }
  })

  it('stays quiet for non-rm, non-recursive, absolute or compound commands', () => {
    for (const cmd of [
      'npm install',
      'rm build',
      'rm -f build',
      'rm -rf /tmp/build',
      'rm -rf ~/build',
      'rm -rf $DIR/build',
      'rm -rf "$(pwd)/build"',
      'rm -rf build && npm test',
      'rm -rf build | cat',
      'echo x; rm -rf build',
      'sudo rm -rf build',
    ]) {
      expect(isRelativeRecursiveRm(cmd), cmd).toBe(false)
    }
  })
})
