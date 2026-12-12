/**
 * `/install-plugin` 的两阶段：先审阅卡，`--approve <digest>` 才真的装。
 *
 * 判据落在 PluginManager 的真实状态上：第一段跑完 list() 必须还是空，
 * 第二段才出现记录。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { PluginManager as PluginManagerType } from '../../src/plugin/plugin-manager'

const HOME = mkdtempSync(join(tmpdir(), 'mipham-install-plugin-'))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => HOME }
})

// Value import after the fake home exists: `paths.ts` computes `miphamHome`
// at module load, so importing the manager earlier reads the real home.
const { PluginManager } = await import('../../src/plugin/plugin-manager')

const { getCommand } = (await import('../../src/ui/commands')) as unknown as {
  getCommand: (
    name: string,
  ) => ((ctx: unknown, args: string[]) => Promise<{ content: string }>) | undefined
}

const install = getCommand('/install-plugin')!

let root: string
let pluginDir: string
let manager: PluginManagerType

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'install-plugin-src-'))
  pluginDir = mkdtempSync(join(tmpdir(), 'install-plugin-dest-'))
  manager = new PluginManager(pluginDir)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(pluginDir, { recursive: true, force: true })
  rmSync(HOME, { recursive: true, force: true })
})

function makePlugin(name: string, license = 'MIT'): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify({ name, version: '1.0.0', license }),
    'utf-8',
  )
  return dir
}

const ctx = () => ({ pluginManager: manager }) as unknown

describe('/install-plugin 审阅卡', () => {
  it('第一段只出卡、不安装；带 --approve <digest> 才装', async () => {
    const source = makePlugin('reviewed')
    const first = await install(ctx(), [source])

    expect(first.content).toMatch(/nothing was installed/i)
    expect(first.content).toContain('sha256:')
    expect(manager.list()).toEqual([])

    const digest = first.content.match(/sha256:([0-9a-f]{64})/)![1]!
    const second = await install(ctx(), [source, '--approve', digest])

    expect(second.content).toContain('installed')
    expect(manager.list()).toHaveLength(1)
    expect(manager.list()[0]!.digest).toBe(digest)
  })

  it('两段之间源被改 ⇒ 旧摘要被拒，提示重新审阅', async () => {
    const source = makePlugin('drifted')
    const first = await install(ctx(), [source])
    const digest = first.content.match(/sha256:([0-9a-f]{64})/)![1]!

    writeFileSync(
      join(source, 'plugin.json'),
      JSON.stringify({ name: 'drifted', version: '1.0.1', license: 'MIT' }),
      'utf-8',
    )

    const second = await install(ctx(), [source, '--approve', digest])
    expect(second.content).toMatch(/changed since review/i)
    expect(manager.list()).toEqual([])
  })

  it('--approve 没带摘要 ⇒ 用法提示，不做任何事', async () => {
    const source = makePlugin('no-digest')
    const result = await install(ctx(), [source, '--approve'])

    expect(result.content).toContain('Usage')
    expect(manager.list()).toEqual([])
  })
})
