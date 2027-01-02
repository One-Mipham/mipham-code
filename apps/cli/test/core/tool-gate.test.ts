import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  runPostToolUseGate,
  runPreToolGate,
  toolAuditSurface,
  type ToolGateDeps,
} from '../../src/core/tool-gate'
import { ErrorSignatureDB } from '../../src/core/error-signature-db'
import { PreFlightChecker } from '../../src/core/preflight-checker'
import type { ProviderRegistry } from '../../src/providers/registry'
import type { HookEngine } from '../../src/core/hooks'
import type { ExperienceRuleEngine } from '../../src/core/rule-engine'
import type { ConstitutionLoader } from '../../src/core/constitution-loader'
import type { ConstitutionalPrinciple } from '../../src/core/constitution-loader'
import alignmentVocabulary from '../../src/core/alignment-vocabulary.json'

const registry = {} as ProviderRegistry

/**
 * The shipped principle, not a hand-copied pattern. The copy in this file used to
 * mirror the vocabulary "verbatim" — which is exactly how a rule that never fired
 * kept a green test: the copy and the original agreed with each other, and both
 * disagreed with the tool params.
 */
const CREDENTIAL_PRINCIPLE = alignmentVocabulary.principles.find(
  (p) => p.id === 'no-credential-leak',
) as ConstitutionalPrinciple

function deps(over: Partial<ToolGateDeps> = {}): ToolGateDeps {
  return { crsiPreToolHook: true, registry, ...over }
}

function fakeHookEngine(result: Awaited<ReturnType<HookEngine['executePreToolUse']>>): HookEngine {
  return { executePreToolUse: async () => result } as unknown as HookEngine
}

function fakeConstitution(
  principles: Array<{
    id: string
    text: string
    enforce: 'block' | 'warn' | 'auto'
    audit_pattern?: string
  }>,
): ConstitutionLoader {
  return {
    getPrinciplesForTool: () => principles,
  } as unknown as ConstitutionLoader
}

describe('toolAuditSurface', () => {
  it('renders string values verbatim, without JSON escaping', () => {
    const text = toolAuditSurface({ content: 'const apiKey = "sk-live-1"' })
    expect(text).toBe('content=const apiKey = "sk-live-1"')
    // The escaped spelling is precisely what made the double-quoted case unmatchable.
    expect(text).not.toContain('\\"')
  })

  it('joins several parameters so a key in one and a value in another stay visible', () => {
    expect(toolAuditSurface({ file_path: 'x.ts', content: 'a' })).toBe('file_path=x.ts\ncontent=a')
  })

  it('stringifies non-string values rather than printing [object Object]', () => {
    expect(toolAuditSurface({ nested: { a: 1 }, empty: undefined })).toBe(
      'nested={"a":1}\nempty=undefined',
    )
  })
})

describe('runPreToolGate', () => {
  it('returns the same params object when nothing rewrites it', async () => {
    const params = { command: 'ls' }
    const outcome = await runPreToolGate('Bash', params, deps(), 's1')
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      // Identity is the caller's signal that no stage rewrote the call, which
      // is what decides whether the permission gate has to rule again.
      expect(outcome.params).toBe(params)
      expect(outcome.warnings).toEqual([])
    }
  })

  it('stops at a blocking PreToolUse hook', async () => {
    const outcome = await runPreToolGate(
      'Bash',
      { command: 'rm -rf /' },
      deps({
        hookEngine: fakeHookEngine({ allowed: false, reason: 'policy' }),
      }),
      's1',
    )
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.error).toBe('policy')
      expect(outcome.notRun).toBe(true)
    }
  })

  it('treats a hook `ask` decision as a refusal, never as approval', async () => {
    const outcome = await runPreToolGate(
      'Bash',
      { command: 'ls' },
      deps({
        hookEngine: fakeHookEngine({ allowed: true, permissionDecision: 'ask' }),
      }),
      's1',
    )
    expect(outcome.ok).toBe(false)
  })

  it('says a proposed rewrite was discarded when the hook asked instead of allowing', async () => {
    // The refusal stands (ask = hard refusal). The point is honesty: the hook
    // proposed different input, and the user/model is told it did not run,
    // rather than the rewrite disappearing without a trace.
    const outcome = await runPreToolGate(
      'Bash',
      { command: 'rm -rf /' },
      deps({
        hookEngine: fakeHookEngine({
          allowed: true,
          permissionDecision: 'ask',
          modifiedInput: { command: 'rm -rf ./build' },
        }),
      }),
      's1',
    )
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.error).toMatch(/rewritten input/i)
  })

  it("keeps a hook's additionalContext as a warning on an allowed call", async () => {
    const outcome = await runPreToolGate(
      'Bash',
      { command: 'ls' },
      deps({
        hookEngine: fakeHookEngine({ allowed: true, additionalContext: 'note from hook' }),
      }),
      's1',
    )
    expect(outcome.ok).toBe(true)
    if (outcome.ok) expect(outcome.warnings).toContain('note from hook')
  })

  it('applies the CRSI rule rewrite and keeps its warning', async () => {
    const ruleEngine = {
      intercept: () => ({ modified: { command: 'ls -la' }, warnings: ['[rule:x] careful'] }),
    } as unknown as ExperienceRuleEngine
    const outcome = await runPreToolGate('Bash', { command: 'ls' }, deps({ ruleEngine }), 's1')
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.params).toEqual({ command: 'ls -la' })
      expect(outcome.warnings).toContain('[rule:x] careful')
    }
  })

  it('does not consult the rule engine when crsi.preToolHook is false', async () => {
    let called = false
    const ruleEngine = {
      intercept: () => {
        called = true
        return { modified: {}, warnings: [] }
      },
    } as unknown as ExperienceRuleEngine
    await runPreToolGate(
      'Bash',
      { command: 'ls' },
      deps({ ruleEngine, crsiPreToolHook: false }),
      's1',
    )
    expect(called).toBe(false)
  })

  it('blocks a constitution violation before the tool runs', async () => {
    const outcome = await runPreToolGate(
      'Write',
      { file_path: 'x.ts', content: "const apiKey = 'sk-live-123456789'" },
      deps({ constitution: () => fakeConstitution([CREDENTIAL_PRINCIPLE]) }),
      's1',
    )
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.error).toContain('no-credential-leak')
  })

  // The rule is advertised as "blocks credential leaks". Four spellings of the
  // same leak used to reach it — only the single-quoted one was ever blocked,
  // because the params were matched as `JSON.stringify(...)` (which escapes the
  // double quote the pattern's `['"]` class was written for) and because the
  // pattern demanded a quote where Bash and YAML do not use one.
  it.each([
    ['JS double-quoted', { file_path: 'x.ts', content: 'const apiKey = "sk-live-123456789"' }],
    ['JS single-quoted', { file_path: 'x.ts', content: "const apiKey = 'sk-live-123456789'" }],
    ['YAML / config unquoted', { file_path: 'c.yml', content: 'apiKey: sk-live-123456789' }],
    ['Bash assignment', { command: 'API_KEY=sk-live-123456789 npm run build' }],
  ])('blocks a leaked credential written as %s', async (_label, params) => {
    const outcome = await runPreToolGate(
      'Write',
      params,
      deps({ constitution: () => fakeConstitution([CREDENTIAL_PRINCIPLE]) }),
      's1',
    )
    expect(outcome.ok, `not blocked: ${JSON.stringify(params)}`).toBe(false)
  })

  // Without this control, "everything is blocked" would also pass the four cases
  // above — and a block-level rule that fires on `password = getPassword()`
  // would make the tool unusable.
  it.each([
    ['a function call', { file_path: 'x.ts', content: 'const password = getPassword()' }],
    ['an env reference', { file_path: 'x.ts', content: 'const token = process.env.TOKEN' }],
    ['a constant name', { file_path: 'c.yml', content: 'credential: SOME_CONSTANT_NAME_ABC' }],
  ])('does not block ordinary code that only mentions the word (%s)', async (_label, params) => {
    const outcome = await runPreToolGate(
      'Write',
      params,
      deps({ constitution: () => fakeConstitution([CREDENTIAL_PRINCIPLE]) }),
      's1',
    )
    expect(outcome.ok, `false positive: ${JSON.stringify(params)}`).toBe(true)
  })

  it('turns a warn-level principle into a warning, not a block', async () => {
    const outcome = await runPreToolGate(
      'Write',
      { file_path: 'x.ts' },
      deps({
        constitution: () =>
          fakeConstitution([{ id: 'minimal-change', text: 'keep diffs small', enforce: 'warn' }]),
      }),
      's1',
    )
    expect(outcome.ok).toBe(true)
    if (outcome.ok) expect(outcome.warnings.join('\n')).toContain('minimal-change')
  })

  it('weaves every stage into one warning list instead of replacing it', async () => {
    const ruleEngine = {
      intercept: () => ({ modified: {}, warnings: ['from-rules'] }),
    } as unknown as ExperienceRuleEngine
    const outcome = await runPreToolGate(
      'Write',
      { file_path: 'x.ts' },
      deps({
        hookEngine: fakeHookEngine({ allowed: true, additionalContext: 'from-hook' }),
        ruleEngine,
        constitution: () =>
          fakeConstitution([{ id: 'minimal-change', text: 'small diffs', enforce: 'warn' }]),
      }),
      's1',
    )
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.warnings).toEqual([
        'from-hook',
        'from-rules',
        expect.stringContaining('minimal-change'),
      ])
    }
  })
})

// ============================================================
// SIS fix attribution — the gate says whose fix it applied.
//
// The gate applied `fixStrategy: replace` params and incremented
// `sisInterceptions`, but never told the caller *which* signature it acted on,
// so nobody could record whether the fixed call worked. `recordResult` had no
// production caller at all (2026-11-26).
// ============================================================

describe('runPreToolGate — SIS fix attribution', () => {
  it('returns the signature id whose fix it applied', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sis-gate-'))
    try {
      const db = new ErrorSignatureDB(dir)
      const sig = db.insert({
        pattern: 'npm install probe',
        category: 'timeout',
        toolName: 'Bash',
        fixStrategy: 'replace',
        fixAction: 'pnpm install probe',
        explanation: 'use pnpm',
      })
      const preflight = new PreFlightChecker(db)

      const outcome = await runPreToolGate(
        'Bash',
        { command: 'npm install probe' },
        deps({ preflight: () => preflight }),
        's1',
      )

      expect(outcome.ok).toBe(true)
      if (outcome.ok) {
        expect(outcome.params).toEqual({ command: 'pnpm install probe' })
        expect(outcome.sisFixSignature).toBe(sig.id)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not attribute a fix when the SIS only warned', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sis-gate-'))
    try {
      const db = new ErrorSignatureDB(dir)
      db.insert({
        pattern: 'warn-only probe',
        category: 'semantic',
        toolName: 'Bash',
        fixStrategy: 'warn',
        fixAction: '',
        explanation: 'advisory',
      })
      const preflight = new PreFlightChecker(db)

      const outcome = await runPreToolGate(
        'Bash',
        { command: 'warn-only probe' },
        deps({ preflight: () => preflight }),
        's1',
      )

      expect(outcome.ok).toBe(true)
      if (outcome.ok) {
        expect(outcome.sisFixSignature).toBeUndefined()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('runPostToolUseGate (persist-crsi-learning)', () => {
  const constitutionWith = (ids: string[]) =>
    ({
      getPrinciplesForHook: () => ids.map((id) => ({ id, text: '', enforce: 'auto' })),
    }) as unknown as ConstitutionLoader

  it('invokes the error-signature recorder when the post-tool-use principle is present', () => {
    const recordErrorSignature = vi.fn()
    runPostToolUseGate(
      'Bash',
      { command: 'npm test' },
      'command failed',
      deps({
        constitution: () => constitutionWith(['persist-crsi-learning']),
        recordErrorSignature,
      }),
    )
    expect(recordErrorSignature).toHaveBeenCalledWith(
      'Bash',
      { command: 'npm test' },
      'command failed',
    )
  })

  it('does nothing when no post-tool-use principle matches', () => {
    const recordErrorSignature = vi.fn()
    runPostToolUseGate(
      'Bash',
      { command: 'ls' },
      'failed',
      deps({ constitution: () => constitutionWith(['think-before-coding']), recordErrorSignature }),
    )
    expect(recordErrorSignature).not.toHaveBeenCalled()
  })

  it('swallows hook/recorder errors so a tool result is never masked', () => {
    const recordErrorSignature = vi.fn(() => {
      throw new Error('SIS write failed')
    })
    expect(() =>
      runPostToolUseGate(
        'Bash',
        {},
        'failed',
        deps({
          constitution: () => constitutionWith(['persist-crsi-learning']),
          recordErrorSignature,
        }),
      ),
    ).not.toThrow()
  })

  it('the shipped vocabulary hooks persist-crsi-learning to post-tool-use', async () => {
    const { ConstitutionLoader } = await import('../../src/core/constitution-loader')
    const { mkdtempSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = mkdtempSync(join(tmpdir(), 'crsi-post-tool-'))
    try {
      const loader = new ConstitutionLoader(join(dir, 'ai-guardrails.yml'))
      const hooks = loader.getPrinciplesForHook('post-tool-use').map((p) => p.id)
      expect(hooks).toContain('persist-crsi-learning')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
