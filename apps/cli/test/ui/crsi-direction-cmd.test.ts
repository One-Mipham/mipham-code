import { describe, it, expect, beforeEach, vi } from 'vitest'
import { rmSync } from 'node:fs'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-crsi-direction-cmd` }
})

import {
  startDirection,
  readDirections,
  recordDirectionAttempt,
  directionsPath,
} from '../../src/core/crsi-direction'

const { getCommand } = (await import('../../src/ui/commands')) as unknown as {
  getCommand: (
    name: string,
  ) => ((ctx: unknown, args: string[]) => Promise<{ content: string }>) | undefined
}

const ctx = { engine: {} } as unknown

beforeEach(() => {
  rmSync(directionsPath(), { force: true })
})

describe('/crsi direction 台账命令', () => {
  it('空台账 ⇒ 明说没有记录', async () => {
    const r = await getCommand('/crsi direction')!(ctx, [])
    expect(r.content).toContain('没有方向台账记录')
  })

  it('list 展示方向状态、目标、修正与最近尝试诊断', async () => {
    const d = startDirection({
      target: 'safe-coding: 双重渲染漏路径',
      correction: '加结构探针',
      filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
      id: 'dir-a',
      now: '2026-12-17T00:00:00Z',
    })
    recordDirectionAttempt(d.id, {
      proposalId: 'p1',
      verdict: 'inconclusive',
      diagnosis: 'realized-unused',
    })
    const r = await getCommand('/crsi direction')!(ctx, ['list'])
    expect(r.content).toContain('dir-a')
    expect(r.content).toContain('safe-coding: 双重渲染漏路径')
    expect(r.content).toContain('加结构探针')
    expect(r.content).toContain('诊断=realized-unused')
  })

  it('--end 显式结束方向并记录理由；缺 id 给 usage', async () => {
    startDirection({ target: 't', correction: 'c', id: 'dir-b' })
    expect((await getCommand('/crsi direction')!(ctx, ['--end'])).content).toContain('Usage')
    const r = await getCommand('/crsi direction')!(ctx, ['--end', 'dir-b', '方向已被证伪'])
    expect(r.content).toContain('已结束方向 dir-b')
    const after = readDirections().find((d) => d.id === 'dir-b')!
    expect(after.status).toBe('ended')
    expect(after.endReason).toBe('explicit')
    expect(after.endNote).toBe('方向已被证伪')
  })

  it('找不到方向时 --end 报错而不是静默', async () => {
    const r = await getCommand('/crsi direction')!(ctx, ['--end', 'nope'])
    expect(r.content).toContain('找不到方向 nope')
  })
})
