/**
 * 测试代码不得直接调用 `process.chdir()`。
 *
 * Stryker 的 `@stryker-mutator/vitest-runner` 把测试跑在 **worker 线程**里
 * （`pool: 'threads'` 写死在 runner 源码，无覆盖入口），而 Node 的 worker 里
 * `process.chdir()` 直接抛 `not supported in workers`。任何一条测试踩到它，
 * 变异测试的**初始预跑**就失败 —— 不是这一个文件红，而是整趟 dry run 在
 * 测试变异体之前退出，周日定时任务连续两周拿不到分数。
 *
 * 需要换 cwd 的测试用：
 *   - 只让被测代码读 `process.cwd()`：`vi.spyOn(process, 'cwd').mockReturnValue(dir)`
 *   - 被测代码自己会 `chdir`（如 `/cd`）：同时 mock `process.chdir`，让它只改一个
 *     局部变量，再让 `process.cwd()` 返回那个变量。
 *
 * 判据用 TypeScript AST 而不是文本 grep：注释与字符串里合法地提到
 * `process.chdir()`（workaround 说明、`/cd` 源码断言）不能被误报。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'

const TEST_ROOT = join(import.meta.dirname, '..')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFiles(path))
    else if (entry.isFile() && /\.tsx?$/.test(entry.name)) out.push(path)
  }
  return out
}

/** `process.chdir(...)` 调用所在行号（1-based）。注释和字符串不会出现在 AST 调用里。 */
function chdirCallLines(file: string): number[] {
  const source = readFileSync(file, 'utf-8')
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const lines: number[] = []
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'process' &&
      node.expression.name.text === 'chdir'
    ) {
      lines.push(sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return lines
}

describe('测试代码不得直接调用 process.chdir（Stryker worker 线程不支持）', () => {
  // CI 的 coverage 跑下解析 481 个测试文件会超过默认 5s（本机约 0.7s）。
  // 这是同一份源码的墙钟差异 —— 只放宽这一条，不缩短扫描范围。
  it('全量测试源码里零调用；需要换 cwd 的用 cwd/chdir spy', { timeout: 60_000 }, () => {
    const problems = sourceFiles(TEST_ROOT).flatMap((file) =>
      chdirCallLines(file).map((line) => `${relative(TEST_ROOT, file)}:${line}`),
    )

    expect(
      problems,
      `以下测试直接调用了 process.chdir()：\n${problems.join('\n')}\n\n` +
        `Stryker 的 vitest-runner 在 worker 线程里跑测试，chdir 会抛 ` +
        `"process.chdir() is not supported in workers"，整趟变异预跑因此失败。` +
        `改用 vi.spyOn(process, 'cwd')（被测代码自己 chdir 时再 mock process.chdir）。`,
    ).toEqual([])
  })
})
