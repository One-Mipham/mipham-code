/**
 * `/goal` 的接线判据：设了目标之后，下一轮真的走 `processWithGoal`。
 *
 * 此前 `/goal` 只写引擎字段，所有轮次都直接 `process()` —— 目标循环一次都没跑过，
 * 而 `/goal --verify-script` 承诺的验证脚本永远不会被执行。这里用假引擎钉住路由。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import type { StreamChunk } from '../../src/shared/types'
import { startTurn } from '../../src/ui/goal-turn'

function fakeEngine(goal?: string, hasGoalLoop = true) {
  const calls: string[] = []
  const make = (label: string) =>
    async function* (): AsyncGenerator<StreamChunk> {
      calls.push(label)
      yield { type: 'text', content: label } as StreamChunk
    }
  const engine: {
    process: (input: string, signal?: AbortSignal) => AsyncGenerator<StreamChunk>
    getGoalState?: () => { goal?: string }
    processWithGoal?: (input: string, signal?: AbortSignal) => AsyncGenerator<StreamChunk>
  } = { process: make('process') }
  engine.getGoalState = () => ({ goal })
  if (hasGoalLoop) engine.processWithGoal = make('processWithGoal')
  return { engine, calls }
}

async function drain(gen: AsyncGenerator<StreamChunk>): Promise<string[]> {
  const chunks: string[] = []
  for await (const chunk of gen) chunks.push(chunk.type)
  return chunks
}

describe('startTurn', () => {
  it('没有目标 ⇒ 单趟 process（正控：不是恒走 goal 循环）', async () => {
    const { engine, calls } = fakeEngine(undefined)
    await drain(startTurn(engine, 'hello'))
    expect(calls).toEqual(['process'])
  })

  it('设了目标 ⇒ 走 processWithGoal（execute → verify → repeat）', async () => {
    const { engine, calls } = fakeEngine('make the build green')
    await drain(startTurn(engine, 'hello'))
    expect(calls).toEqual(['processWithGoal'])
  })

  it('空串目标（/goal clear 之后）⇒ 回到单趟 process', async () => {
    const { engine, calls } = fakeEngine('')
    await drain(startTurn(engine, 'hello'))
    expect(calls).toEqual(['process'])
  })

  it('没有 goal 循环的引擎（attach 的 RemoteEngine）⇒ 单趟 process，不假装验证', async () => {
    const { engine, calls } = fakeEngine('anything', false)
    await drain(startTurn(engine, 'hello'))
    expect(calls).toEqual(['process'])
  })

  // 路由函数再对，没人调用它也等于没接。主界面 App 起不来（整条 engine/provider
  // 链 + 挂载期 IO，见 ctrl-c-guard.test.ts 的同一条说明），所以这里钉**形状**：
  // 回合入口必须是 startTurn —— 有人把它改回 engine.process() 时这条会红。
  it('落地：app.tsx 的回合入口用 startTurn，而不是直接 process()', () => {
    const src = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'ui', 'app.tsx'), 'utf-8')
    expect(src.length).toBeGreaterThan(1000) // 正控：探针读到了源文件
    expect(src).toContain('startTurn(engine, input, ctrl.signal)')
    expect(src).not.toMatch(/for await \(const chunk of engine\.process\(input, ctrl\.signal\)\)/)
  })
})
