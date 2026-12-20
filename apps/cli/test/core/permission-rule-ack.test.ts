/**
 * 「这条权限规则写坏了」只报一次 —— 直到那条规则本身变了。
 *
 * 判据分两半：第二次启动不再报（记的是**这一条**的文本），以及文本一变就重报
 * （不是「报过任何一条就永久闭嘴」）。少了后一半，一个把告警全局关掉的实现也能
 * 让前一半全绿 —— 而那正是真正的失效形态：坏规则从此刻起没人知道。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { unacknowledgedRuleWarnings } from '../../src/core/permission-rule-ack'

// 记账会真的落盘 —— 压在 tmpdir 里，别碰用户的 ~/.mipham。
// 全局 setup 已经把 homedir 指向每个 vitest worker 自己的 `mipham-test-home-<pid>`；
// 仍换成自己的目录，免得同一文件内其它用例写下的认同让这里的「第一次」读到空结果。
const HOME = `${(await import('node:os')).tmpdir()}/mipham-test-rule-ack`
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-rule-ack` }
})

const WARN_A = 'Permission rule "Bash(ls) x" is malformed and will never match.'
const WARN_B = 'Permission rule "Bahs(ls)" names an unknown tool.'

describe('permission-rule-ack', () => {
  beforeEach(() => {
    rmSync(HOME, { recursive: true, force: true })
  })

  it('第一次全都报，第二次一条都不报', () => {
    expect(unacknowledgedRuleWarnings([WARN_A, WARN_B])).toEqual([WARN_A, WARN_B])
    expect(unacknowledgedRuleWarnings([WARN_A, WARN_B])).toEqual([])
  })

  it('规则改了（文本变了）就重新报 —— 记账的是文本，不是「报过就算」', () => {
    unacknowledgedRuleWarnings([WARN_A])
    const changed = 'Permission rule "Bash(ls) x y" is malformed and will never match.'
    expect(unacknowledgedRuleWarnings([changed])).toEqual([changed])
  })

  it('只有新出现的那条报，旧的不重复', () => {
    unacknowledgedRuleWarnings([WARN_A])
    expect(unacknowledgedRuleWarnings([WARN_A, WARN_B])).toEqual([WARN_B])
  })

  it('没有坏规则 ⇒ 不写记账文件', () => {
    expect(unacknowledgedRuleWarnings([])).toEqual([])
    expect(existsSync(join(HOME, '.mipham', 'permission-rule-acks.json'))).toBe(false)
  })

  it('记账文件坏了 ⇒ 当作没记过（重报，而不是静默）', () => {
    const path = join(HOME, '.mipham', 'permission-rule-acks.json')
    mkdirSync(join(HOME, '.mipham'), { recursive: true })
    writeFileSync(path, '{ not json', 'utf-8')
    expect(unacknowledgedRuleWarnings([WARN_A])).toEqual([WARN_A])
    // 并且把文件修好了：下一次就安静了
    expect(JSON.parse(readFileSync(path, 'utf-8')).acknowledged).toEqual([WARN_A])
    expect(unacknowledgedRuleWarnings([WARN_A])).toEqual([])
  })

  it('写盘失败 ⇒ 这一次照报（多报优于静默）', () => {
    // 把 ~/.mipham 占成一个文件：mkdirSync 会失败
    mkdirSync(HOME, { recursive: true })
    writeFileSync(join(HOME, '.mipham'), '')
    expect(unacknowledgedRuleWarnings([WARN_A])).toEqual([WARN_A])
  })
})

describe('permission-rule-ack —— 边界与文件格式', () => {
  beforeEach(() => {
    rmSync(HOME, { recursive: true, force: true })
  })

  it('记账文件路径是 ~/.mipham/permission-rule-acks.json，形状是 { acknowledged: string[] }，权限 0644', async () => {
    unacknowledgedRuleWarnings([WARN_A])
    const path = join(HOME, '.mipham', 'permission-rule-acks.json')
    expect(JSON.parse(readFileSync(path, 'utf-8'))).toEqual({ acknowledged: [WARN_A] })
    expect(readFileSync(path, 'utf-8').endsWith('\n')).toBe(true)
    const mode = (await import('node:fs')).statSync(path).mode & 0o777
    expect(mode).toBe(0o644)
  })

  it('acknowledged 不是数组 ⇒ 当作没记过', () => {
    const path = join(HOME, '.mipham', 'permission-rule-acks.json')
    mkdirSync(join(HOME, '.mipham'), { recursive: true })
    writeFileSync(path, JSON.stringify({ acknowledged: 'not-an-array' }), 'utf-8')
    expect(unacknowledgedRuleWarnings([WARN_A])).toEqual([WARN_A])
    expect(JSON.parse(readFileSync(path, 'utf-8')).acknowledged).toEqual([WARN_A])
  })

  it('acknowledged 里的非字符串条目被过滤掉', () => {
    const path = join(HOME, '.mipham', 'permission-rule-acks.json')
    mkdirSync(join(HOME, '.mipham'), { recursive: true })
    writeFileSync(path, JSON.stringify({ acknowledged: [123, WARN_A, null] }), 'utf-8')
    expect(unacknowledgedRuleWarnings([WARN_A, WARN_B])).toEqual([WARN_B])
    const stored = JSON.parse(readFileSync(path, 'utf-8')).acknowledged
    expect(stored.every((v: unknown) => typeof v === 'string')).toBe(true)
    expect(stored).toContain(WARN_A)
    expect(stored).toContain(WARN_B)
  })

  it('超过 200 条时只保留最近 200 条', () => {
    const messages = Array.from({ length: 205 }, (_, i) => `warn-${i}`)
    expect(unacknowledgedRuleWarnings(messages)).toEqual(messages)
    const path = join(HOME, '.mipham', 'permission-rule-acks.json')
    const stored = JSON.parse(readFileSync(path, 'utf-8')).acknowledged as string[]
    expect(stored).toHaveLength(200)
    expect(stored[0]).toBe('warn-5')
    expect(stored[199]).toBe('warn-204')
    expect(unacknowledgedRuleWarnings(['warn-0'])).toEqual(['warn-0'])
  })

  it('全部都是新消息但写盘失败 ⇒ 仍然返回全部新消息', () => {
    mkdirSync(HOME, { recursive: true })
    writeFileSync(join(HOME, '.mipham'), '')
    expect(unacknowledgedRuleWarnings([WARN_A, WARN_B])).toEqual([WARN_A, WARN_B])
  })

  it('空消息列表即使已有记账也不改动文件', () => {
    unacknowledgedRuleWarnings([WARN_A])
    const path = join(HOME, '.mipham', 'permission-rule-acks.json')
    const before = readFileSync(path, 'utf-8')
    expect(unacknowledgedRuleWarnings([])).toEqual([])
    expect(readFileSync(path, 'utf-8')).toBe(before)
  })
})
