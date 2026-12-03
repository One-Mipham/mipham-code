import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The review gate captures `engine.getSubAgentServices()` at wiring time. That
 * snapshot includes the PreInference DLP config, so the gate must be wired
 * **after** `setInferenceHookConfig` — otherwise every reviewer request is a
 * second, uninspected inference path.
 */

const CLI_DIR = join(import.meta.dirname, '..', '..')
const INDEX_SRC = join(CLI_DIR, 'src', 'index.tsx')

describe('review gate wiring order', () => {
  it('captures sub-agent services after the DLP hook is configured', () => {
    const src = readFileSync(INDEX_SRC, 'utf-8')
    const dlp = src.indexOf('engine.setInferenceHookConfig(')
    const gate = src.indexOf('engine.setReviewGate(')
    expect(dlp).toBeGreaterThan(-1)
    expect(gate).toBeGreaterThan(-1)
    expect(gate).toBeGreaterThan(dlp)
  })
})
