import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * `SessionStart` 钩子新建的 `CLAUDE.md` / `AGENTS.md` 必须进入本次会话的提示。
 *
 * 缺陷形态是「按顺序读，但读早了」：指令链在 `index.tsx` 启动时 `loadAll`，
 * 而 `SessionStart` 钩子在整条初始化之后才跑。钩子写下的文件因此对本次会话
 * 完全不可见（`InstructionsLoader.refresh()` 刻意不发现新文件，它只回读已加载的）。
 * 修复是**钩子跑完后重走一次链**，再重建提示。
 *
 * 这是源码级断言（入口脚本没有可观察的测试面），判据是：把这两行删掉，它就红。
 */
const INDEX_SRC = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'index.tsx'), 'utf-8')

describe('SessionStart → 指令链重读（345-024）', () => {
  it('钩子完成后重新 loadAll 并重建系统提示', () => {
    // SessionStart 经 Vajra serial 事件契约派发：监听者在 'session/start' 上执行
    // 钩子并重建提示，派发以 .catch 收尾；把监听者里的重读/重建删掉即红。
    const at = INDEX_SRC.indexOf("on('session/start'")
    expect(at, 'SessionStart 的事件监听还在').toBeGreaterThan(-1)

    const catchAt = INDEX_SRC.indexOf('.catch(', at)
    expect(catchAt, '事件派发以 .catch 收尾').toBeGreaterThan(at)
    const block = INDEX_SRC.slice(at, catchAt)

    expect(block).toContain('executeSessionStart(')
    expect(block).toContain('instructions.loadAll(process.cwd())')
    expect(block).toContain('context.refreshSystemPrompt()')
  })
})
