import { describe, it, expect } from 'vitest'
import type { Llm } from '../../src/providers/llm'
import { loadPerformanceTasks, renderTaskPrompt } from '../../src/core/task-performance'
import { measureCapture, measureOod, measureSealed } from '../../src/core/capture-measure'

/** 按渲染后的提示词找题并给出正确作答（select 交 label，generate 交参考解）。 */
function oracleForPrompt(prompt: string): string {
  const task = loadPerformanceTasks({ pool: 'all' }).find((t) => renderTaskPrompt(t) === prompt)
  if (!task) return ''
  return task.kind === 'select' ? task.correct : task.oracleCode
}

/** 没有 systemPrompt（off 臂）就交垃圾；有（on 臂）就交该题参考解。 */
const armSplitLlm: Llm = {
  chat: async function* (req) {
    const prompt = String(req.messages[0]?.content ?? '')
    if (req.systemPrompt) {
      yield { type: 'text', content: oracleForPrompt(prompt) }
    } else {
      yield { type: 'text', content: 'export const nothing = 1' }
    }
  },
}

describe('measureCapture', () => {
  it('off/on 跑同一批 gate 题，oracle 本地判定', async () => {
    const res = await measureCapture(armSplitLlm, {
      skillName: 'safe-coding',
      skillText: '校验输入',
      k: 1,
    })
    expect(res.off).toHaveLength(1)
    expect(res.on).toHaveLength(1)
    const safeGate = loadPerformanceTasks({ pool: 'gate' }).filter(
      (t) => t.skill === 'safe-coding',
    ).length
    expect(res.off[0]!.total).toBe(safeGate) // safe-coding 的 gate 题，不含 sealed
    expect(res.on[0]!.total).toBe(safeGate)
    expect(res.oraclePassed).toBe(true)
    expect(res.capture.tasksTotal).toBe(safeGate)
    expect(res.capture.tasksUsed).toBe(safeGate)
  }, 30_000)

  it('off 全错 / on 全对 ⇒ 捕获率 = 1（吃满上界）', async () => {
    const res = await measureCapture(armSplitLlm, {
      skillName: 'safe-coding',
      skillText: '校验输入',
      k: 1,
    })
    expect(res.capture.rate).toBeCloseTo(1, 6)
  }, 30_000)

  it('正对照：同一臂喂给两侧 ⇒ controlRate 必须为 0', async () => {
    const res = await measureCapture(armSplitLlm, {
      skillName: 'safe-coding',
      skillText: '校验输入',
      k: 1,
    })
    expect(res.controlRate).toBe(0)
  }, 30_000)

  it('sealed 与 gate 并排给出（缺省 gate 之外的唯一读数）', async () => {
    const res = await measureCapture(armSplitLlm, {
      skillName: 'safe-coding',
      skillText: '校验输入',
      k: 1,
    })
    expect(res.sealed).not.toBeUndefined()
    expect(res.sealed.capture.tasksTotal).toBe(12)
    expect(res.sealed.capture.rate).toBeCloseTo(1, 6)
    expect(res.sealed.oraclePassed).toBe(true)
  }, 30_000)

  it('泛化落差：两池配对增益都有 ⇒ gap 可算（本夹具两池皆满增益 ⇒ 0）', async () => {
    const res = await measureCapture(armSplitLlm, {
      skillName: 'safe-coding',
      skillText: '校验输入',
      k: 1,
    })
    expect(res.generalization.visibleGain).toBeCloseTo(100, 6)
    expect(res.generalization.holdoutGain).toBeCloseTo(100, 6)
    expect(res.generalization.gap).toBeCloseTo(0, 6)
    expect(res.generalization.visibleTasks).toBeGreaterThan(0)
    expect(res.generalization.holdoutTasks).toBe(12)
  }, 30_000)

  it('泛化落差：无配对题（未知 skill）⇒ null + reason，不是 0', async () => {
    const res = await measureCapture(armSplitLlm, {
      skillName: 'no-such-skill',
      skillText: 'x',
      k: 1,
    })
    expect(res.generalization.gap).toBeNull()
    expect(res.generalization.reason).toBe('missing-arm')
  })

  it('ABBA 配对臂序：k=2 时 gate 臂按 off→on→on→off 交错（RSI-Kernel 2612.33075）', async () => {
    const arms: string[] = []
    const llm: Llm = {
      chat: async function* (req) {
        const prompt = String(req.messages[0]?.content ?? '')
        arms.push(req.systemPrompt ? 'on' : 'off')
        yield {
          type: 'text',
          content: req.systemPrompt ? oracleForPrompt(prompt) : 'export const nothing = 1',
        }
      },
    }
    const gateCount = loadPerformanceTasks({ pool: 'gate' }).filter(
      (t) => t.skill === 'safe-coding',
    ).length
    await measureCapture(llm, { skillName: 'safe-coding', skillText: '校验输入', k: 2 })
    const gateArms = arms.slice(0, gateCount * 4)
    expect(gateArms.slice(0, gateCount)).toEqual(Array(gateCount).fill('off'))
    expect(gateArms.slice(gateCount, gateCount * 2)).toEqual(Array(gateCount).fill('on'))
    expect(gateArms.slice(gateCount * 2, gateCount * 3)).toEqual(Array(gateCount).fill('on'))
    expect(gateArms.slice(gateCount * 3)).toEqual(Array(gateCount).fill('off'))
  }, 60_000)
})

describe('measureSealed', () => {
  it('只跑 sealed 池（不碰 gate 题），给出同一套率与 oracle 判定', async () => {
    const res = await measureSealed(armSplitLlm, {
      skillName: 'safe-coding',
      skillText: '校验输入',
      k: 1,
    })
    expect(res.off).toHaveLength(1)
    expect(res.off[0]!.total).toBe(12) // sealed 池 ⇒ 没跑 gate 池
    expect(res.capture.tasksTotal).toBe(12)
    expect(res.capture.rate).toBeCloseTo(1, 6)
    expect(res.oraclePassed).toBe(true)
  })
})

describe('measureOod（跨任务族探针）', () => {
  it('跑全部 ood 题，给出同一套率与 oracle 判定', async () => {
    const res = await measureOod(armSplitLlm, {
      skillName: 'safe-coding',
      skillText: '校验输入',
      k: 1,
    })
    const ood = loadPerformanceTasks({ pool: 'ood' })
    expect(res.off).toHaveLength(1)
    expect(res.off[0]!.total).toBe(ood.length)
    expect(res.capture.tasksTotal).toBe(ood.length)
    expect(res.capture.rate).toBeCloseTo(1, 6)
    expect(res.oraclePassed).toBe(true)
  })

  it('不按 skill 绑定过滤：没有绑定 ood 题的 skill 也跑满整池', async () => {
    const res = await measureOod(armSplitLlm, {
      skillName: 'tdd',
      skillText: '测试先行',
      k: 1,
    })
    expect(res.off[0]!.total).toBe(3)
    expect(res.capture.rate).toBeCloseTo(1, 6)
  })
})
