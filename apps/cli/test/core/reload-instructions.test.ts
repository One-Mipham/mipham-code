/**
 * `Engine.reloadInstructions`（334-036）—— `/cd` 之后指令链必须跟着搬。
 *
 * 装载器在启动时锚定 cwd，系统提示是从它拼出来的。只换 `process.cwd()` 而不
 * 重锚装载器，模型手里就还是上一个目录的 CLAUDE.md —— 而 `/cd` 的输出看起来
 * 像已经切过去了。
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { QueryEngine } from '../../src/core/engine'
import { InstructionsLoader } from '../../src/core/instructions'
import type { ContextManager } from '../../src/core/context'

function mkEngine(loader: InstructionsLoader | undefined) {
  let prompt = ''
  let rebuilder: (() => string) | null = null
  let refreshes = 0
  const context = {
    setSystemPromptRebuilder: (fn: (() => string) | null) => {
      rebuilder = fn
    },
    refreshSystemPrompt: () => {
      if (!rebuilder) return false
      refreshes++
      prompt = rebuilder()
      return true
    },
    getSystemPrompt: () => prompt,
    getLog: () => null,
  } as unknown as ContextManager

  const engine = new QueryEngine({} as never, context, new Map())
  if (loader) {
    loader.loadAll(TMP_A)
    engine.setInstructions(loader)
    // 启动时的形状：基础提示 + 会话级 extra，重建器只换基础那一段。
    context.setSystemPromptRebuilder(() => loader.buildSystemPrompt() + '\n\nEXTRA')
    context.refreshSystemPrompt()
  }
  return { engine, prompt: () => prompt, refreshes: () => refreshes }
}

const TMP_A = mkdtempSync(join(tmpdir(), 'mipham-instr-a-'))
const TMP_B = mkdtempSync(join(tmpdir(), 'mipham-instr-b-'))
writeFileSync(join(TMP_A, 'CLAUDE.md'), 'MARKER-A rules\n')
writeFileSync(join(TMP_B, 'CLAUDE.md'), 'MARKER-B rules\n')

describe('Engine.reloadInstructions', () => {
  it('重新锚定指令链并重刷系统提示，extra 原样保留', () => {
    const { engine, prompt } = mkEngine(new InstructionsLoader())
    expect(prompt()).toContain('MARKER-A')

    expect(engine.reloadInstructions(TMP_B)).toBe(true)

    expect(prompt()).toContain('MARKER-B')
    expect(prompt()).not.toContain('MARKER-A')
    expect(prompt()).toContain('EXTRA')
  })

  it('没有装载器时返回 false（daemon/attach 归属宿主）', () => {
    const { engine } = mkEngine(undefined)
    expect(engine.reloadInstructions(TMP_B)).toBe(false)
  })
})
