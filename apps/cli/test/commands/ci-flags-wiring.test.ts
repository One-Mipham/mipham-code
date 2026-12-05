import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * CI 编排四个 flag 的**链路**断言：argv → runApp → 引擎/打印器。
 *
 * 为什么是源码级：成功路径会进 Ink 或真的读 stdin，无 TTY 的测试环境里
 * 没有可观察面（`resume-flag.test.ts` 已记下同一理由）。行为面由
 * `arg-validation.test.ts`（解析）、`print-stream.test.ts`（多轮执行）、
 * `engine-max-turns.test.ts`（预算）分别覆盖；这里只证明**接线存在且搬的是同一个值**。
 */

const CLI_ROOT = join(dirname(import.meta.dirname), '..')
const BIN_SRC = readFileSync(join(CLI_ROOT, 'bin', 'mipham.ts'), 'utf-8')
const INDEX_SRC = readFileSync(join(CLI_ROOT, 'src', 'index.tsx'), 'utf-8')
const ARG_SRC = readFileSync(join(CLI_ROOT, 'src', 'shared', 'arg-validation.ts'), 'utf-8')

/** 从 marker 起取第一个（或最后一个）配平的 `{…}` 块；越过注释/字符串的花括号。 */
function blockAfter(src: string, marker: string, last = false): string {
  const at = last ? src.lastIndexOf(marker) : src.indexOf(marker)
  if (at === -1) return ''
  let depth = 0
  let quote: string | null = null
  for (let i = src.indexOf('{', at); i < src.length; i++) {
    const c = src[i]
    if (quote !== null) {
      if (c === '\\') i++
      else if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') quote = c
    else if (c === '/' && src[i + 1] === '/') i = src.indexOf('\n', i)
    else if (c === '/' && src[i + 1] === '*') i = src.indexOf('*/', i) + 1
    else if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return src.slice(at, i + 1)
    }
  }
  return ''
}

describe('扫描判据本身有判别力（正对照）', () => {
  it('三个源码文件都读到了，且 blockAfter 停在该块末尾', () => {
    expect(BIN_SRC).toContain('async function main()')
    expect(INDEX_SRC).toContain('export async function runApp')
    expect(ARG_SRC).toContain('export function detectUnknownArgument')

    // The interactive path is the **last** `runApp` call; `attach` has its own.
    const runAppBlock = blockAfter(BIN_SRC, 'await runApp({', true)
    expect(runAppBlock.length).toBeGreaterThan(100)
    expect(runAppBlock.length).toBeLessThan(BIN_SRC.length)
    expect(runAppBlock).not.toContain('void main()')
    expect(runAppBlock).toContain('print,')
  })
})

describe('arg-validation 认得这四个 flag', () => {
  it('KNOWN_FLAGS', () => {
    for (const flag of ['--continue', '--max-turns', '--input-format', '--cwd']) {
      expect(ARG_SRC, flag).toMatch(
        new RegExp(`KNOWN_FLAGS[\\s\\S]{0,600}'${flag.replace(/-/g, '\\-')}'`),
      )
    }
  })

  it('取值 flag 在 VALUE_FLAGS 里（值不会被当成命令）', () => {
    for (const flag of ['--max-turns', '--input-format', '--cwd']) {
      expect(ARG_SRC, flag).toMatch(
        new RegExp(`VALUE_FLAGS\\s*=\\s*\\[[^\\]]*'${flag.replace(/-/g, '\\-')}'`),
      )
    }
    // --continue 是布尔 flag：放进 VALUE_FLAGS 会把它后面那个 flag 当值吞掉。
    expect(ARG_SRC).not.toMatch(/VALUE_FLAGS\s*=\s*\[[^\]]*'--continue'/)
  })
})

describe('bin 把 flag 交给 runApp', () => {
  it('--continue 解析为最近会话的名字', () => {
    expect(BIN_SRC).toContain('parseContinueFlag(')
    expect(BIN_SRC).toContain('SessionStore.getLatest()')
    expect(BIN_SRC).toMatch(/resumeName\s*=\s*latest\.name/)
  })

  it('--max-turns 进 RunOptions', () => {
    expect(BIN_SRC).toContain('parseMaxTurnsFlag(')
    const runAppBlock = blockAfter(BIN_SRC, 'await runApp({', true)
    expect(runAppBlock).toContain('maxTurns:')
  })

  it('--input-format 进 options.print，且 stream-json 不先读 stdin 当单条 prompt', () => {
    expect(BIN_SRC).toContain('parseInputFormat(')
    expect(BIN_SRC).toMatch(/print\s*=\s*\{[\s\S]*?inputFormat,/)
    // 该分支必须在 `readStdinPrompt()` 之前 —— 否则 NDJSON 会被读成一整条 prompt。
    const streamGuard = BIN_SRC.indexOf("Format === 'stream-json'")
    const readStdin = BIN_SRC.indexOf('await readStdinPrompt()')
    expect(streamGuard).toBeGreaterThan(-1)
    expect(readStdin).toBeGreaterThan(-1)
    expect(streamGuard).toBeLessThan(readStdin)
  })

  it('--cwd 在 runApp 之前真的 chdir', () => {
    expect(BIN_SRC).toContain('parseCwdFlag(')
    const chdirAt = BIN_SRC.indexOf('process.chdir(resolvedCwd)')
    const runAppAt = BIN_SRC.lastIndexOf('await runApp({')
    expect(chdirAt).toBeGreaterThan(-1)
    expect(runAppAt).toBeGreaterThan(-1)
    expect(chdirAt).toBeLessThan(runAppAt)
  })
})

describe('runApp 侧的接线', () => {
  it('maxTurns 交给引擎', () => {
    const engineBlock = blockAfter(INDEX_SRC, 'new QueryEngine(')
    expect(engineBlock).toContain('options.maxTurns')
  })

  it('stream-json 输入走 runPrintStream + NDJSON 读取器', () => {
    expect(INDEX_SRC).toContain('runPrintStream')
    expect(INDEX_SRC).toContain('readStreamJsonPrompts')
    expect(INDEX_SRC).toContain("options.print.inputFormat === 'stream-json'")
  })
})
