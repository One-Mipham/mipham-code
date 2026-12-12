import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  mkdirSync,
  writeFileSync,
  rmSync,
  readdirSync,
  existsSync,
  statSync,
  readFileSync,
  symlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PluginManager } from '../../src/plugin/plugin-manager'

const childProcessMock = vi.hoisted(() => ({ spawnSync: vi.fn() }))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, spawnSync: childProcessMock.spawnSync }
})

const TEST_HOME = join(tmpdir(), 'mipham-plugin-test-' + Date.now())

function createTempPlugin(name: string, hooks?: Record<string, unknown>): string {
  const dir = join(TEST_HOME, 'source', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify({ name, version: '1.0.0', hooks }, null, 2),
    'utf-8',
  )
  return dir
}

describe('PluginManager', () => {
  let manager: PluginManager
  let testPluginDir: string

  beforeEach(() => {
    testPluginDir = join(
      TEST_HOME,
      'plugins-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
    )
    mkdirSync(testPluginDir, { recursive: true })
    manager = new PluginManager(testPluginDir)
  })

  afterEach(() => {
    rmSync(TEST_HOME, { recursive: true, force: true })
  })

  describe('list', () => {
    it('should return empty list when no plugins installed', () => {
      expect(manager.list()).toEqual([])
    })
  })

  describe('install', () => {
    it('should install a valid plugin', () => {
      const source = createTempPlugin('test-plugin')
      const result = manager.install(source)

      expect(result.success).toBe(true)
      expect(result.message).toContain('test-plugin')
      expect(result.message).toContain('1.0.0')

      const plugins = manager.list()
      expect(plugins).toHaveLength(1)
      const p = plugins[0]!
      expect(p.name).toBe('test-plugin')
      expect(p.version).toBe('1.0.0')
      expect(p.enabled).toBe(true)
      expect(p.installedAt).toBeTruthy()
      expect(p.path).toContain('plugins')
      expect(p.path).toContain('test-plugin')
    })

    it('回执说明插件可在本机跑代码（325-089）', () => {
      const source = createTempPlugin('runs-code')
      const result = manager.install(source)

      expect(result.success).toBe(true)
      expect(result.message).toMatch(/run code/i)
      expect(result.message).toMatch(/files|shell/i)
    })

    it('should reject installing a plugin that is already installed', () => {
      const source = createTempPlugin('test-plugin')
      manager.install(source)
      const result = manager.install(source)

      expect(result.success).toBe(false)
      expect(result.message).toContain('already installed')
    })

    it('a copy that dies halfway leaves nothing behind, so the retry works', () => {
      // A dangling symlink makes `copyDir` throw mid-copy. The partial directory
      // used to stay, and the "already installed" check then blocked every retry.
      const source = createTempPlugin('half-copied')
      symlinkSync(join(source, 'missing-target'), join(source, 'dangling'))

      const first = manager.install(source)
      expect(first.success).toBe(false)
      expect(first.message).toContain('Failed to copy plugin')
      expect(existsSync(join(testPluginDir, 'half-copied'))).toBe(false)

      rmSync(join(source, 'dangling'))
      const second = manager.install(source)
      expect(second.success).toBe(true)
    })

    it('should reject a plugin with invalid name', () => {
      const source = createTempPlugin('Invalid Name!')
      const result = manager.install(source)

      expect(result.success).toBe(false)
      expect(result.message).toContain('Invalid plugin name')
    })

    it('surfaces validation warnings in the install result', () => {
      // The install is where the operator is looking. A warning that stops here is
      // one they never read, and the plugin installs looking perfectly healthy.
      const source = createTempPlugin('warns-about-mcp')
      const mcpDir = join(source, 'mcp-servers')
      mkdirSync(mcpDir, { recursive: true })
      writeFileSync(join(mcpDir, 'broken.json'), JSON.stringify({ name: 'broken' }), 'utf-8')

      const result = manager.install(source)

      expect(result.success).toBe(true)
      expect(result.message).toContain('broken')
      expect(result.message).toContain('neither command nor url')
    })

    it('should reject a plugin without version', () => {
      const dir = join(TEST_HOME, 'source', 'no-version')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name: 'no-version' }), 'utf-8')
      const result = manager.install(dir)

      expect(result.success).toBe(false)
      expect(result.message).toContain('Missing required field: version')
    })

    it('should reject a plugin with suspicious hooks', () => {
      const source = createTempPlugin('suspicious-plugin', {
        onStart: 'rm -rf /',
      })
      const result = manager.install(source)

      expect(result.success).toBe(false)
      expect(result.message).toContain('Suspicious hook commands')
    })
  })

  describe('remove', () => {
    it('should remove an installed plugin', () => {
      const source = createTempPlugin('removable-plugin')
      manager.install(source)

      expect(manager.list()).toHaveLength(1)

      const result = manager.remove('removable-plugin')
      expect(result).toBe(true)
      expect(manager.list()).toHaveLength(0)
    })

    it('should return false when removing a non-existent plugin', () => {
      const result = manager.remove('nonexistent')
      expect(result).toBe(false)
    })
  })

  describe('enable/disable', () => {
    it('should disable an enabled plugin', () => {
      const source = createTempPlugin('toggle-plugin')
      manager.install(source)

      const result = manager.disable('toggle-plugin')
      expect(result).toBe(true)

      const plugins1 = manager.list()
      expect(plugins1[0]!.enabled).toBe(false)
    })

    it('should enable a disabled plugin', () => {
      const source = createTempPlugin('toggle-plugin')
      manager.install(source)
      manager.disable('toggle-plugin')

      const result = manager.enable('toggle-plugin')
      expect(result).toBe(true)

      const plugins2 = manager.list()
      expect(plugins2[0]!.enabled).toBe(true)
    })

    it('should return false when enabling non-existent plugin', () => {
      expect(manager.enable('ghost')).toBe(false)
    })

    it('should return false when disabling non-existent plugin', () => {
      expect(manager.disable('ghost')).toBe(false)
    })
  })

  describe('getEnabled', () => {
    it('should return only enabled plugins', () => {
      const source1 = createTempPlugin('alpha')
      const source2 = createTempPlugin('beta')
      manager.install(source1)
      manager.install(source2)
      manager.disable('beta')

      const enabled = manager.getEnabled()
      expect(enabled).toHaveLength(1)
      const ep = enabled[0]!
      expect(ep.name).toBe('alpha')
    })
  })

  describe('state persistence', () => {
    it('should persist state across PluginManager instances', () => {
      const source = createTempPlugin('persistent-plugin')
      manager.install(source)

      // Create a new manager instance with the same plugin dir — it should load from state.json
      const manager2 = new PluginManager(testPluginDir)
      const plugins3 = manager2.list()

      expect(plugins3).toHaveLength(1)
      expect(plugins3[0]!.name).toBe('persistent-plugin')
      expect(plugins3[0]!.enabled).toBe(true)
    })

    it('should persist disable state', () => {
      const source = createTempPlugin('persistent-plugin')
      manager.install(source)
      manager.disable('persistent-plugin')

      const manager2 = new PluginManager(testPluginDir)
      const plugins4 = manager2.list()

      expect(plugins4).toHaveLength(1)
      expect(plugins4[0]!.enabled).toBe(false)
    })
  })
})

// ============================================================
// installFromNpm — 从 npm 装插件时的脚本执行面
//
// 装一个包 = 让它的 postinstall/preinstall 以当前用户全权跑一遍。
// 对「装插件」这个动作来说那是我们不想要的副作用：插件本身只需
// 要是磁盘上的一份文件。本组把 argv 形状钉住，防它再被改回去。
// ============================================================

describe('PluginManager — state.json 的形状与原子写', () => {
  let dir: string

  beforeEach(() => {
    dir = join(TEST_HOME, 'state-' + Math.random().toString(36).slice(2, 8))
    mkdirSync(dir, { recursive: true })
  })

  it('state.json 是合法 JSON 但不是数组时启动为空列表，而不是抛', () => {
    // `{}` / `null` / `"x"` 都能被 JSON.parse 接受，`loadState` 原先直接把它当
    // `InstalledPlugin[]` 收下 ⇒ 之后任何 `.find`/`.filter` 都抛，整条插件命令
    // 挂掉。判据取「构造 + 读取不抛且为空」，不是「文件被删掉」。
    for (const bad of ['{}', 'null', '"x"', '123']) {
      writeFileSync(join(dir, 'state.json'), bad, 'utf-8')
      const m = new PluginManager(dir)
      expect(m.list()).toEqual([])
      expect(m.getEnabled()).toEqual([])
    }
  })

  it('合法数组仍然照常加载（正控：上面的判据不是恒真的）', () => {
    writeFileSync(
      join(dir, 'state.json'),
      JSON.stringify([
        {
          name: 'kept',
          version: '1.0.0',
          path: '/tmp/kept',
          enabled: true,
          installedAt: new Date().toISOString(),
        },
      ]),
      'utf-8',
    )

    expect(new PluginManager(dir).list().map((p) => p.name)).toEqual(['kept'])
  })

  it('写入是原子的（换 inode），且不留临时文件', () => {
    const m = new PluginManager(dir)
    m.install(createTempPlugin('first'))
    const statePath = join(dir, 'state.json')
    expect(existsSync(statePath)).toBe(true)

    // 裸 writeFileSync 是原地截断重写 ⇒ inode 不变；先写同目录临时文件再 rename
    // 才换 inode。权限与「无 .tmp 残骸」都证明不了这一点。
    const before = statSync(statePath).ino
    m.install(createTempPlugin('second'))
    expect(
      m
        .list()
        .map((p) => p.name)
        .sort(),
    ).toEqual(['first', 'second']) // 正控：内容真变了
    expect(statSync(statePath).ino).not.toBe(before)
    expect(readdirSync(dir).filter((f) => f.includes('.tmp'))).toEqual([])
  })

  // ── 295-004：文件「在但坏」必须报出来，不能默默换成空表 ──
  describe('加载失败的可见性', () => {
    it('文件在但解析不了 ⇒ getLoadWarning 非空（否则下一次 save 就把原记录抹了）', () => {
      writeFileSync(join(dir, 'state.json'), 'not json {', 'utf-8')
      expect(new PluginManager(dir).getLoadWarning()).not.toBeNull()
    })

    it('文件在但是合法 JSON、形状不对 ⇒ 也报（不只是 parse 失败那一种）', () => {
      writeFileSync(join(dir, 'state.json'), '{"oops": true}', 'utf-8')
      expect(new PluginManager(dir).getLoadWarning()).not.toBeNull()
    })

    it('（对照）文件根本不存在 ⇒ 不报 —— 首次运行是常态，不是故障', () => {
      expect(new PluginManager(dir).getLoadWarning()).toBeNull()
    })

    // 只报一句不够：下一次 saveState 会把 [] 写回同一个路径，原记录就真的没了。
    // 坏文件必须先被挪走（保留字节供手工恢复），警告里给出落点。
    it.each([
      ['解析不了', 'not json {'],
      ['形状不对', '{"oops": true}'],
    ])('%s ⇒ 坏文件被挪到 .corrupt-* 备份，且警告指名它', (_label, bad) => {
      const statePath = join(dir, 'state.json')
      writeFileSync(statePath, bad, 'utf-8')
      const manager = new PluginManager(dir)

      expect(existsSync(statePath)).toBe(false)
      const backups = readdirSync(dir).filter((f) => f.startsWith('state.json.corrupt-'))
      expect(backups).toHaveLength(1)
      expect(readFileSync(join(dir, backups[0]!), 'utf-8')).toBe(bad)
      expect(manager.getLoadWarning()).toContain(backups[0]!)
    })

    it('（对照）文件存在且是合法数组 ⇒ 不报', () => {
      writeFileSync(
        join(dir, 'state.json'),
        JSON.stringify([
          {
            name: 'ok',
            version: '1.0.0',
            path: '/tmp/ok',
            enabled: true,
            installedAt: new Date().toISOString(),
          },
        ]),
        'utf-8',
      )
      expect(new PluginManager(dir).getLoadWarning()).toBeNull()
    })
  })
})

describe('installFromNpm 的安装命令', () => {
  let npmPluginDir: string

  beforeEach(() => {
    npmPluginDir = join(
      TEST_HOME,
      'npm-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
    )
    mkdirSync(npmPluginDir, { recursive: true })
    childProcessMock.spawnSync.mockReset()
    // 让被装的包在 npm 装完之后真的「存在」：按 --prefix 造出
    // node_modules/<pkg>/plugin.json，装完的校验步骤才能走通。
    childProcessMock.spawnSync.mockImplementation((_cmd: string, args: string[]) => {
      const prefix = args[args.indexOf('--prefix') + 1]!
      const pkgDir = join(prefix, 'node_modules', args[1]!)
      mkdirSync(pkgDir, { recursive: true })
      writeFileSync(
        join(pkgDir, 'plugin.json'),
        JSON.stringify({ name: 'npm-plugin', version: '2.0.0' }),
        'utf-8',
      )
      return { status: 0, stdout: '', stderr: '', error: undefined }
    })
  })

  afterEach(() => {
    rmSync(TEST_HOME, { recursive: true, force: true })
  })

  it('不给被装包执行 postinstall 的机会（--ignore-scripts）', () => {
    new PluginManager(npmPluginDir).installFromNpm('npm-plugin')
    const args = childProcessMock.spawnSync.mock.calls[0]![1] as string[]
    expect(args).toContain('--ignore-scripts')
  })

  it('把安装钉在显式 registry 上（传递依赖不由环境决定）', () => {
    // 名字校验只管**顶层**包名；每个传递依赖都由 npm 从「用户的 config/env 指向
    // 哪个 registry」解析。被劫持的 npm_config_registry（或作用域内的 .npmrc）于是
    // 能送来会落到本机的代码。判据取 argv 里的那一对，而不是文案。
    new PluginManager(npmPluginDir).installFromNpm('npm-plugin')
    const args = childProcessMock.spawnSync.mock.calls[0]![1] as string[]
    const i = args.indexOf('--registry')
    expect(i).toBeGreaterThan(-1)
    expect(args[i + 1]).toBe('https://registry.npmjs.org')
    // 正控：加 registry 不许把既有那三面（不跑脚本 / 不写清单 / 装进 prefix）挤掉。
    expect(args).toContain('--ignore-scripts')
    expect(args).toContain('--no-save')
    expect(args).toContain('--prefix')
  })

  it('经 spawnSync 以 argv 数组调用，不经 shell 拼接', () => {
    new PluginManager(npmPluginDir).installFromNpm('npm-plugin')
    const [cmd, args] = childProcessMock.spawnSync.mock.calls[0]! as [string, string[]]
    expect(cmd).toBe('npm')
    expect(Array.isArray(args)).toBe(true)
    expect(args).toContain('--no-save')
    expect(args).toContain('--prefix')
  })

  it('成功时把 npm 写到 stderr 的说明并进结果，而不是丢掉', () => {
    // stderr 不是「失败」的同义词：成功安装时 npm 也会在 stderr 上写
    // deprecation / funding 一类说明。旧实现用 execFileSync 只取 stdout，
    // 这些字在成功路径上被静默丢弃。
    childProcessMock.spawnSync.mockImplementationOnce((_cmd: string, args: string[]) => {
      const prefix = args[args.indexOf('--prefix') + 1]!
      const pkgDir = join(prefix, 'node_modules', args[1]!)
      mkdirSync(pkgDir, { recursive: true })
      writeFileSync(
        join(pkgDir, 'plugin.json'),
        JSON.stringify({ name: 'npm-plugin', version: '2.0.0' }),
        'utf-8',
      )
      return {
        status: 0,
        stdout: '',
        stderr: 'npm notice: this plugin ships no skills yet',
        error: undefined,
      }
    })
    const result = new PluginManager(npmPluginDir).installFromNpm('npm-plugin')
    expect(result.success).toBe(true)
    expect(result.message).toContain('ships no skills yet')
  })

  it('仍然把包装进插件目录并登记（修复未破坏安装流程）', () => {
    const result = new PluginManager(npmPluginDir).installFromNpm('npm-plugin')
    expect(result.success).toBe(true)
    expect(result.message).toContain('npm-plugin')
  })

  it('拒绝非法包名时根本不调用 npm', () => {
    const result = new PluginManager(npmPluginDir).installFromNpm('evil; rm -rf /')
    expect(result.success).toBe(false)
    expect(childProcessMock.spawnSync).not.toHaveBeenCalled()
  })
})

// ============================================================
// 安装审阅卡 —— 摘要就是「你审的是这些字节」
// ============================================================

describe('PluginManager — 审阅与摘要闸', () => {
  let reviewDir: string

  beforeEach(() => {
    reviewDir = join(TEST_HOME, 'review-' + Math.random().toString(36).slice(2, 8))
    mkdirSync(reviewDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(TEST_HOME, { recursive: true, force: true })
  })

  it('review() 只读：不创建安装目录、不登记', () => {
    const source = createTempPlugin('review-only')
    const manager = new PluginManager(reviewDir)

    const review = manager.review(source)

    expect(review.name).toBe('review-only')
    expect(review.digest).toMatch(/^[0-9a-f]{64}$/)
    expect(manager.list()).toEqual([])
    expect(existsSync(join(reviewDir, 'review-only'))).toBe(false)
  })

  it('install 记录摘要、许可证与能力，新实例仍读得到', () => {
    const source = createTempPlugin('recorded')
    writeFileSync(
      join(source, 'plugin.json'),
      JSON.stringify({ name: 'recorded', version: '1.0.0', license: 'Apache-2.0' }),
      'utf-8',
    )
    const skills = join(source, 'skills')
    mkdirSync(skills, { recursive: true })
    writeFileSync(join(skills, 's.SKILL.md'), '# s\n', 'utf-8')

    const review = new PluginManager(reviewDir).review(source)
    const result = new PluginManager(reviewDir).install(source)
    expect(result.success).toBe(true)

    const record = new PluginManager(reviewDir).list()[0]!
    expect(record.digest).toBe(review.digest)
    expect(record.license).toBe('Apache-2.0')
    expect(record.capabilities?.skills).toBe(1)
  })

  it('摘要不符 ⇒ 拒绝安装且不留目录；用正确摘要重试成功', () => {
    const source = createTempPlugin('digest-gate')
    const manager = new PluginManager(reviewDir)
    const review = manager.review(source)

    const refused = manager.install(source, { expectedDigest: '0'.repeat(64) })
    expect(refused.success).toBe(false)
    expect(refused.message).toMatch(/changed since review/i)
    expect(existsSync(join(reviewDir, 'digest-gate'))).toBe(false)
    expect(manager.list()).toEqual([])

    const accepted = manager.install(source, { expectedDigest: review.digest })
    expect(accepted.success).toBe(true)
  })

  it('审阅之后源文件被改 ⇒ 旧摘要不再能装（闸不是恒真）', () => {
    const source = createTempPlugin('changed-after-review')
    const manager = new PluginManager(reviewDir)
    const review = manager.review(source)

    writeFileSync(
      join(source, 'plugin.json'),
      JSON.stringify({
        name: 'changed-after-review',
        version: '1.0.1',
      }),
      'utf-8',
    )

    const refused = manager.install(source, { expectedDigest: review.digest })
    expect(refused.success).toBe(false)
    expect(refused.message).toMatch(/changed since review/i)
  })

  it('copyleft 许可证 ⇒ 即便摘要正确也不安装', () => {
    const dir = join(TEST_HOME, 'source', 'gpl-plugin')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'plugin.json'),
      JSON.stringify({ name: 'gpl-plugin', version: '1.0.0', license: 'GPL-3.0' }),
      'utf-8',
    )
    const manager = new PluginManager(reviewDir)
    const review = manager.review(dir)

    expect(review.errors.join('\n')).toMatch(/copyleft/i)
    const result = manager.install(dir, { expectedDigest: review.digest })
    expect(result.success).toBe(false)
    expect(existsSync(join(reviewDir, 'gpl-plugin'))).toBe(false)
  })
})

describe('installFromNpm — 审阅与摘要闸', () => {
  let npmReviewDir: string

  beforeEach(() => {
    npmReviewDir = join(TEST_HOME, 'npm-review-' + Math.random().toString(36).slice(2, 8))
    mkdirSync(npmReviewDir, { recursive: true })
    childProcessMock.spawnSync.mockReset()
    childProcessMock.spawnSync.mockImplementation((_cmd: string, args: string[]) => {
      const prefix = args[args.indexOf('--prefix') + 1]!
      const pkgDir = join(prefix, 'node_modules', args[1]!)
      mkdirSync(pkgDir, { recursive: true })
      writeFileSync(
        join(pkgDir, 'plugin.json'),
        JSON.stringify({ name: 'npm-plugin', version: '2.0.0', license: 'MIT' }),
        'utf-8',
      )
      return { status: 0, stdout: '', stderr: '', error: undefined }
    })
  })

  afterEach(() => {
    rmSync(TEST_HOME, { recursive: true, force: true })
  })

  it('reviewFromNpm 下载后给出摘要，但不登记插件', () => {
    const manager = new PluginManager(npmReviewDir)
    const result = manager.reviewFromNpm('npm-plugin')

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.review.digest).toMatch(/^[0-9a-f]{64}$/)
    expect(result.review.license).toBe('MIT')
    expect(manager.list()).toEqual([])
    expect(readdirSync(npmReviewDir)).toEqual([])
  })

  it('摘要不符 ⇒ 失败并清理 staging，不留半个插件', () => {
    const manager = new PluginManager(npmReviewDir)
    const result = manager.installFromNpm('npm-plugin', { expectedDigest: '0'.repeat(64) })

    expect(result.success).toBe(false)
    expect(result.message).toMatch(/changed since review/i)
    expect(manager.list()).toEqual([])
    expect(readdirSync(npmReviewDir)).toEqual([])
  })

  it('审阅得到的摘要能装回同一份包（正控）', () => {
    const manager = new PluginManager(npmReviewDir)
    const reviewed = manager.reviewFromNpm('npm-plugin')
    expect(reviewed.success).toBe(true)
    if (!reviewed.success) return

    const installed = manager.installFromNpm('npm-plugin', {
      expectedDigest: reviewed.review.digest,
    })
    expect(installed.success).toBe(true)
    expect(manager.list()).toHaveLength(1)
    expect(manager.list()[0]!.digest).toBe(reviewed.review.digest)
  })
})
