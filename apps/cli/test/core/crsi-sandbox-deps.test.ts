/**
 * `runTests()` 的依赖供应（2026-11-25 实测缺口）。
 *
 * 沙箱的 worktree 是 `git worktree add … HEAD` 的**干净检出** —— 没有 `node_modules`。
 * 此前 `runTests()` 直接跑 `pnpm test`，在真仓库上实测 **1 秒**即以
 * `sh: vitest: command not found` 失败（`ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL`），
 * 于是 `/crsi modify` 的每一次真实修改都停在 phase failed。
 *
 * 这里只钉**形状**（先装依赖、再跑套件、装不上就不跑套件），不真跑 pnpm：
 * 真跑一次全量套件是 49s，而且与这条形状无关。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

// hoisted：vi.mock 的工厂会在模块初始化前运行，普通 const 此时还没赋值。
const { mockExecSync } = vi.hoisted(() => ({ mockExecSync: vi.fn() }))

// 只替换 execSync；其余导出保留真身（同 commands.test.ts 的理由）。
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execSync: mockExecSync,
}))

// 报告目录与真 ~/.mipham 隔离。
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    homedir: () => `${actual.tmpdir()}/mipham-test-crsi-sandbox-deps`,
  }
})

const { CrsiSandbox } = await import('../../src/core/crsi-sandbox')

let root: string

beforeEach(() => {
  // realpathSync：macOS 的 /var → /private/var，而 git 回的是物理路径。
  root = realpathSync(mkdtempSync(join(tmpdir(), 'crsi-sandbox-deps-')))
  mkdirSync(join(root, 'apps', 'cli'), { recursive: true })
  mockExecSync.mockReset()
  mockExecSync.mockReturnValue(`${root}\n`)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function commands(): string[] {
  return mockExecSync.mock.calls.map((c) => String(c[0]))
}

describe('CrsiSandbox.runTests 依赖供应', () => {
  it('在跑套件之前先在 worktree 里离线安装依赖', () => {
    const sandbox = new CrsiSandbox(root)
    const { worktreePath } = sandbox.createWorktree()

    mockExecSync.mockReturnValue('Tests 1 passed (1)\n')
    const result = sandbox.runTests()

    const cmds = commands()
    const installAt = cmds.findIndex((c) => c.includes('pnpm install'))
    const testAt = cmds.findIndex((c) => c.includes('pnpm test'))

    expect(installAt).toBeGreaterThan(-1)
    expect(testAt).toBeGreaterThan(installAt)
    // 两条命令都必须落在 worktree 里（不是 repoRoot）。
    expect(cmds[installAt]).toContain(worktreePath)
    expect(cmds[testAt]).toContain(worktreePath)
    // 离线 + 锁文件冻结 + 不跑 postinstall：闸里不联网、不改锁文件。
    expect(cmds[installAt]).toContain('--offline')
    expect(cmds[installAt]).toContain('--frozen-lockfile')
    expect(cmds[installAt]).toContain('--ignore-scripts')
    expect(result.passed).toBe(true)
  })

  it('装依赖失败 ⇒ 不跑套件，并把原因写进 output', () => {
    const sandbox = new CrsiSandbox(root)
    sandbox.createWorktree()

    mockExecSync.mockImplementation((cmd: string) => {
      if (String(cmd).includes('pnpm install')) {
        throw Object.assign(new Error('Command failed'), {
          stderr: Buffer.from('ERR_PNPM_NO_OFFLINE_TARBALL  No tarball for vitest@5.0.5'),
        })
      }
      return 'Tests 999 passed (999)\n'
    })
    const result = sandbox.runTests()

    expect(result.passed).toBe(false)
    expect(result.failedTests).toBeGreaterThan(0)
    expect(result.output).toContain('ERR_PNPM_NO_OFFLINE_TARBALL')
    // 关键：依赖没装上时**不能**假装跑过套件（否则一条「全绿」输出会把
    // 「仪器没启动」读成「改动没问题」）。
    expect(commands().some((c) => c.includes('pnpm test'))).toBe(false)
  })
})

const SKILL_FILE = 'apps/cli/skills/standard/safe-coding.SKILL.md'

/**
 * 派生状态：`bundled-skills.ts` 是 skill 文件在磁盘上的**快照**，freshness 测试
 * （`test/tools/skills.test.ts`）逐字比对。于是任何只改 skill 正文的 proposal 都会被
 * 沙箱闸整批打回 —— 2026-11-25 实测：`1 failed | 5305 passed`，唯一失败就是
 * 「snapshot freshness」。而**只有 skill 改动能量化任务表现** ⇒ 测量路径在结构上
 * 死在闸前。闸里要像构建步骤一样先把派生状态对齐（`merge()` 是 `git add -A`，
 * 重生成结果会一起进 diff）。
 */
describe('CrsiSandbox.runTests 派生状态', () => {
  /** 把沙箱 worktree 里的一格文件改成 `content`（先落一份可读的旧内容）。 */
  function applyEdit(
    sandbox: InstanceType<typeof CrsiSandbox>,
    worktreePath: string,
    filePath: string,
    content: string,
  ): void {
    const target = join(worktreePath, filePath)
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, 'old body\n')
    sandbox.applyModification({
      id: 'mod-1',
      description: 'edit',
      filePath,
      newContent: content,
      originalContent: 'old body\n',
      timestamp: new Date().toISOString(),
    })
  }

  it('改动触及 skill 文件 ⇒ 先重生成 bundled 快照，再跑套件', () => {
    const sandbox = new CrsiSandbox(root)
    const { worktreePath } = sandbox.createWorktree()
    applyEdit(sandbox, worktreePath, SKILL_FILE, 'new body\n')

    mockExecSync.mockReturnValue('Tests 1 passed (1)\n')
    const result = sandbox.runTests()

    const cmds = commands()
    const deriveAt = cmds.findIndex((c) => c.includes('generate-bundled-skills.ts'))
    const testAt = cmds.findIndex((c) => c.includes('pnpm test'))
    expect(deriveAt).toBeGreaterThan(-1)
    expect(testAt).toBeGreaterThan(deriveAt)
    expect(result.passed).toBe(true)
  })

  it('非 skill 改动 ⇒ 不重生成（负控：这条命令不该无条件出现）', () => {
    const sandbox = new CrsiSandbox(root)
    const { worktreePath } = sandbox.createWorktree()
    applyEdit(sandbox, worktreePath, 'apps/cli/README.md', 'new readme\n')

    mockExecSync.mockReturnValue('Tests 1 passed (1)\n')
    sandbox.runTests()

    expect(commands().some((c) => c.includes('generate-bundled-skills.ts'))).toBe(false)
  })
})

// ── 变异测试补强（2026-12-19）：runTests 解析/异常、合并、回滚、worktree 清理 ──
const MOD = (filePath: string, originalContent = '', newContent = 'x') => ({
  id: `mod-${filePath}`,
  description: 'd',
  filePath,
  newContent,
  originalContent,
  timestamp: 't',
})

function plantAndApply(
  sandbox: InstanceType<typeof CrsiSandbox>,
  worktreePath: string,
  rel: string,
  content = 'old body\n',
  nextContent = 'new body\n',
): void {
  const target = join(worktreePath, rel)
  mkdirSync(join(target, '..'), { recursive: true })
  writeFileSync(target, content)
  sandbox.applyModification(MOD(rel, content, nextContent))
}

describe('CrsiSandbox.runTests 输出解析与阶段迁移', () => {
  it('Tests N passed ... total ⇒ passed=true、totalTests 与 applied→passed 计数', () => {
    const sandbox = new CrsiSandbox(root)
    const { worktreePath } = sandbox.createWorktree()
    plantAndApply(sandbox, worktreePath, 'apps/cli/README.md')
    mockExecSync.mockImplementation((cmd: string) =>
      String(cmd).includes('pnpm test') ? 'Tests 12 passed 12 total\n' : '',
    )
    const result = sandbox.runTests()
    expect(result).toEqual({
      passed: true,
      totalTests: 12,
      failedTests: 0,
      output: 'Tests 12 passed 12 total\n',
    })
    expect(sandbox.getReport().modifications[0]!.phase).toBe('passed')
    expect(sandbox.getReport().summary.passed).toBe(1)
  })

  it('有 failed 行 ⇒ passed=false 并记录 failedTests 与 totalTests', () => {
    const sandbox = new CrsiSandbox(root)
    const { worktreePath } = sandbox.createWorktree()
    plantAndApply(sandbox, worktreePath, 'apps/cli/README.md')
    mockExecSync.mockImplementation((cmd: string) =>
      String(cmd).includes('pnpm test') ? 'Tests 10 passed 12 total\n2 failed\n' : '',
    )
    const result = sandbox.runTests()
    expect(result.passed).toBe(false)
    expect(result.totalTests).toBe(12)
    expect(result.failedTests).toBe(2)
    expect(sandbox.getReport().modifications[0]!.phase).toBe('failed')
    expect(sandbox.getReport().summary.passed).toBe(0)
  })

  it('只有 failed 行（无 Tests passed）⇒ failedTests 被解析，passed=false', () => {
    const sandbox = new CrsiSandbox(root)
    sandbox.createWorktree()
    mockExecSync.mockImplementation((cmd: string) =>
      String(cmd).includes('pnpm test') ? '3 failed\n' : '',
    )
    const result = sandbox.runTests()
    expect(result).toEqual({ passed: false, totalTests: 0, failedTests: 3, output: '3 failed\n' })
  })

  it('无法解析的输出 ⇒ 不假装通过', () => {
    const sandbox = new CrsiSandbox(root)
    sandbox.createWorktree()
    mockExecSync.mockImplementation((cmd: string) =>
      String(cmd).includes('pnpm test') ? 'garbage output\n' : '',
    )
    const result = sandbox.runTests()
    expect(result).toEqual({
      passed: false,
      totalTests: 0,
      failedTests: 0,
      output: 'garbage output\n',
    })
  })

  it('output 只保留最后 5000 字符', () => {
    const sandbox = new CrsiSandbox(root)
    sandbox.createWorktree()
    const huge = 'A'.repeat(6000) + 'Tests 1 passed (1)'
    mockExecSync.mockImplementation((cmd: string) =>
      String(cmd).includes('pnpm test') ? huge : '',
    )
    const result = sandbox.runTests()
    expect(result.output).toHaveLength(5000)
    expect(result.output.endsWith('Tests 1 passed (1)')).toBe(true)
    expect(result.passed).toBe(true)
  })

  it('异常带 stderr+stdout ⇒ 两者按换行拼接写进 output，applied 修改标 failed', () => {
    const sandbox = new CrsiSandbox(root)
    const { worktreePath } = sandbox.createWorktree()
    plantAndApply(sandbox, worktreePath, 'apps/cli/README.md')
    mockExecSync.mockImplementation((cmd: string) => {
      if (String(cmd).includes('pnpm install')) {
        throw Object.assign(new Error('Command failed'), {
          stderr: Buffer.from('ERR-LINE'),
          stdout: Buffer.from('OUT-LINE'),
        })
      }
      return ''
    })
    const result = sandbox.runTests()
    expect(result.output).toBe('ERR-LINE\nOUT-LINE')
    expect(result.failedTests).toBe(1)
    expect(result.passed).toBe(false)
    const m = sandbox.getReport().modifications[0]!
    expect(m.phase).toBe('failed')
    expect(m.testResult).toEqual(result)
  })

  it('异常无 stderr/stdout ⇒ 回落到 String(err)', () => {
    const sandbox = new CrsiSandbox(root)
    sandbox.createWorktree()
    mockExecSync.mockImplementation((cmd: string) => {
      if (String(cmd).includes('pnpm install')) throw new Error('plain-failure-text')
      return ''
    })
    const result = sandbox.runTests()
    expect(result.output).toContain('plain-failure-text')
    expect(result.failedTests).toBe(1)
  })

  it('异常时 testing 阶段的修改也标 failed（不是只标 applied）', () => {
    const sandbox = new CrsiSandbox(root)
    const { worktreePath } = sandbox.createWorktree()
    plantAndApply(sandbox, worktreePath, 'apps/cli/README.md')
    sandbox.getReport().modifications[0]!.phase = 'testing'
    mockExecSync.mockImplementation((cmd: string) => {
      if (String(cmd).includes('pnpm install')) throw new Error('boom')
      return ''
    })
    sandbox.runTests()
    expect(sandbox.getReport().modifications[0]!.phase).toBe('failed')
  })

  it('skill 判断用 some 且路径先 normalize：第一笔非 skill、第二笔 ./skills 也重生成', () => {
    const sandbox = new CrsiSandbox(root)
    const { worktreePath } = sandbox.createWorktree()
    plantAndApply(sandbox, worktreePath, 'apps/cli/README.md')
    plantAndApply(sandbox, worktreePath, './apps/cli/skills/standard/x.SKILL.md')
    mockExecSync.mockImplementation((cmd: string) =>
      String(cmd).includes('pnpm test') ? 'Tests 1 passed (1)\n' : '',
    )
    sandbox.runTests()
    const cmds = commands()
    const deriveAt = cmds.findIndex((c) => c.includes('generate-bundled-skills.ts'))
    const installAt = cmds.findIndex((c) => c.includes('pnpm install'))
    const testAt = cmds.findIndex((c) => c.includes('pnpm test'))
    expect(deriveAt).toBeGreaterThan(installAt)
    expect(testAt).toBeGreaterThan(deriveAt)
  })
})

describe('CrsiSandbox 其它分支（mock execSync）', () => {
  it('getDiff 的 git 失败 ⇒ (diff unavailable)', () => {
    const sandbox = new CrsiSandbox(root)
    sandbox.createWorktree()
    mockExecSync.mockImplementation((cmd: string) => {
      if (/\sdiff(\s|$)/.test(String(cmd))) throw new Error('diff failed')
      return ''
    })
    expect(sandbox.getDiff()).toBe('(diff unavailable)')
  })

  it('applyModification 的 diff 失败是 best-effort：applied 仍为 true、diff 缺席', () => {
    const sandbox = new CrsiSandbox(root)
    const { worktreePath } = sandbox.createWorktree()
    const target = join(worktreePath, 'apps/cli/README.md')
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, 'old\n')
    mockExecSync.mockImplementation((cmd: string) => {
      if (/\sdiff(\s|$)/.test(String(cmd))) throw new Error('diff failed')
      return ''
    })
    const result = sandbox.applyModification(MOD('apps/cli/README.md', 'old\n', 'new\n'))
    expect(result.applied).toBe(true)
    expect(result.phase).toBe('applied')
    expect(result.diff).toBeUndefined()
  })

  it('merge 无 worktree ⇒ 拒绝', () => {
    const sandbox = new CrsiSandbox(root)
    expect(sandbox.merge()).toEqual({ success: false, message: 'No worktree to merge from.' })
    expect(sandbox.rollback()).toEqual({ success: false, message: 'No worktree to roll back.' })
  })

  it('merge 成功路径的 git 命令与 commitHash/merged 计数', () => {
    const sandbox = new CrsiSandbox(root)
    const { worktreePath } = sandbox.createWorktree()
    plantAndApply(sandbox, worktreePath, 'apps/cli/README.md')
    sandbox.getReport().modifications[0]!.phase = 'passed'
    mockExecSync.mockImplementation((cmd: string) =>
      String(cmd).includes('rev-parse HEAD') ? 'abc123\n' : '',
    )
    const merged = sandbox.merge()
    expect(merged).toEqual({
      success: true,
      message: 'Successfully merged 1 modification(s).',
      commitHash: 'abc123',
    })
    const cmds = commands()
    expect(cmds.some((c) => c.includes('add -A'))).toBe(true)
    expect(cmds.some((c) => c.includes('commit -m "CRSI auto-modification:'))).toBe(true)
    expect(cmds.some((c) => c.includes('--allow-empty'))).toBe(true)
    expect(cmds.some((c) => c.includes('cherry-pick "abc123"'))).toBe(true)
    expect(sandbox.getReport().modifications[0]!.phase).toBe('merged')
    expect(sandbox.getReport().summary.merged).toBe(1)
  })

  it('cherry-pick 失败 ⇒ Merge failed 带原因', () => {
    const sandbox = new CrsiSandbox(root)
    const { worktreePath } = sandbox.createWorktree()
    plantAndApply(sandbox, worktreePath, 'apps/cli/README.md')
    sandbox.getReport().modifications[0]!.phase = 'passed'
    mockExecSync.mockImplementation((cmd: string) => {
      if (String(cmd).includes('cherry-pick')) throw new Error('pick-failed')
      if (String(cmd).includes('rev-parse HEAD')) return 'abc123\n'
      return ''
    })
    const merged = sandbox.merge()
    expect(merged.success).toBe(false)
    expect(merged.message).toContain('Merge failed')
    expect(merged.message).toContain('pick-failed')
  })

  it('创建 worktree 失败 ⇒ 包装错误并保留原因', () => {
    const sandbox = new CrsiSandbox(root)
    mockExecSync.mockImplementation((cmd: string) => {
      if (String(cmd).includes('worktree add')) throw new Error('add-exploded')
      return ''
    })
    expect(() => sandbox.createWorktree()).toThrow(/Failed to create CRSI worktree/)
    expect(() => sandbox.createWorktree()).toThrow(/add-exploded/)
  })

  it('cleanupStaleWorktrees：只清理缺失路径的 crsi-sandbox 分支，已存在/非前缀分支不动', () => {
    const liveDir = mkdtempSync(join(tmpdir(), 'crsi-live-'))
    const missing = join(tmpdir(), `crsi-missing-${process.pid}-${Date.now()}`)
    const sandbox = new CrsiSandbox(root)
    const porcelain = [
      `worktree ${missing}`,
      'branch refs/heads/crsi-sandbox-stale',
      `worktree ${liveDir}`,
      'branch refs/heads/crsi-sandbox-live',
      `worktree ${root}`,
      'branch refs/heads/main',
    ].join('\n')
    mockExecSync.mockImplementation((cmd: string) => {
      if (String(cmd).includes('worktree list --porcelain')) return porcelain
      return ''
    })
    try {
      sandbox.createWorktree()
      const cmds = commands()
      expect(cmds.some((c) => c.includes('worktree prune'))).toBe(true)
      expect(cmds.some((c) => c.includes('branch -D "crsi-sandbox-stale"'))).toBe(true)
      expect(cmds.some((c) => c.includes('branch -D "crsi-sandbox-live"'))).toBe(false)
      expect(cmds.some((c) => c.includes('branch -D "main"'))).toBe(false)
    } finally {
      rmSync(liveDir, { recursive: true, force: true })
    }
  })

  it('cleanupStaleWorktrees 的 git 失败被吞掉，createWorktree 继续', () => {
    const sandbox = new CrsiSandbox(root)
    mockExecSync.mockImplementation((cmd: string) => {
      if (String(cmd).includes('worktree list')) throw new Error('list failed')
      return ''
    })
    expect(sandbox.createWorktree().branch).toContain('crsi-sandbox-')
  })

  it('removeWorktree 的 worktree remove 失败 ⇒ 手工删目录 + prune + 删分支', () => {
    const sandbox = new CrsiSandbox(root)
    const { worktreePath } = sandbox.createWorktree()
    mkdirSync(join(worktreePath, 'nested'), { recursive: true })
    mockExecSync.mockImplementation((cmd: string) => {
      if (String(cmd).includes('worktree remove')) throw new Error('remove failed')
      if (String(cmd).includes('branch -D')) throw new Error('branch gone')
      return ''
    })
    sandbox.removeWorktree()
    expect(existsSync(worktreePath)).toBe(false)
    const cmds = commands()
    expect(cmds.some((c) => c.includes('worktree prune'))).toBe(true)
    expect(cmds.some((c) => c.includes('branch -D "crsi-sandbox-'))).toBe(true)
    // 再次调用为 no-op（worktreePath 已清空）
    const before = commands().length
    sandbox.removeWorktree()
    expect(commands().length).toBe(before)
  })
})

// ── 变异测试补强 第二轮 ──
describe('CrsiSandbox 第二轮补强', () => {
  it('多种空白与多位数解析：Tests  12 passed (12)  12 total / 12 failed', () => {
    const sandbox = new CrsiSandbox(root)
    sandbox.createWorktree()
    mockExecSync.mockImplementation((cmd: string) =>
      String(cmd).includes('pnpm test') ? 'Tests  12 passed (12)  12 total\n12 failed\n' : '',
    )
    const result = sandbox.runTests()
    expect(result.totalTests).toBe(12)
    expect(result.failedTests).toBe(12)
    expect(result.passed).toBe(false)
  })

  it('getCurrentModification：初始 undefined，apply 后返回该修改', () => {
    const sandbox = new CrsiSandbox(root)
    expect(sandbox.getCurrentModification()).toBeUndefined()
    const { worktreePath } = sandbox.createWorktree()
    const target = join(worktreePath, 'apps/cli/README.md')
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, 'old\n')
    const m = MOD('apps/cli/README.md', 'old\n', 'new\n')
    sandbox.applyModification(m)
    expect(sandbox.getCurrentModification()).toEqual(m)
  })

  it('merge 阻止时列出全部去重后的非就绪阶段', () => {
    const sandbox = new CrsiSandbox(root)
    const { worktreePath } = sandbox.createWorktree()
    plantAndApply(sandbox, worktreePath, 'apps/cli/README.md')
    plantAndApply(sandbox, worktreePath, 'apps/cli/README.md')
    sandbox.getReport().modifications[1]!.phase = 'pending'
    const r = sandbox.merge()
    expect(r.success).toBe(false)
    expect(r.message).toBe(
      '2 modification(s) not ready to merge (phase: applied, pending). Cannot merge.',
    )
  })

  it('removeWorktree 的 worktree remove 失败且目录已不存在 ⇒ 仍 prune、不崩', () => {
    const sandbox = new CrsiSandbox(root)
    sandbox.createWorktree()
    mockExecSync.mockImplementation((cmd: string) => {
      if (String(cmd).includes('worktree remove')) throw new Error('remove failed')
      return ''
    })
    sandbox.removeWorktree()
    const cmds = commands()
    expect(cmds.some((c) => c.includes('worktree prune'))).toBe(true)
  })
})

// ── 变异测试补强 第三轮 ──
describe('CrsiSandbox 第三轮补强', () => {
  it('双空格分隔的 Tests 行也能判定通过（正则要求多空白）', () => {
    const sandbox = new CrsiSandbox(root)
    sandbox.createWorktree()
    mockExecSync.mockImplementation((cmd: string) =>
      String(cmd).includes('pnpm test') ? 'Tests  12  passed (12)  12  total\n' : '',
    )
    const result = sandbox.runTests()
    expect(result.passed).toBe(true)
    expect(result.totalTests).toBe(12)
    expect(result.failedTests).toBe(0)
  })

  it('双空格分隔的 failed 行也能解析', () => {
    const sandbox = new CrsiSandbox(root)
    sandbox.createWorktree()
    mockExecSync.mockImplementation((cmd: string) =>
      String(cmd).includes('pnpm test') ? 'Tests  12  passed (12)  12  total\n12  failed\n' : '',
    )
    const result = sandbox.runTests()
    expect(result.passed).toBe(false)
    expect(result.failedTests).toBe(12)
  })

  it('runTests 成功时不动非 applied 的旧修改（failed 不被改成 passed）', () => {
    const sandbox = new CrsiSandbox(root)
    const { worktreePath } = sandbox.createWorktree()
    // 先造一笔失败的修改（原内容不匹配），再一笔成功的
    const target = join(worktreePath, 'apps/cli/README.md')
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, 'old\n')
    sandbox.applyModification(MOD('apps/cli/README.md', 'WRONG', 'new\n'))
    sandbox.applyModification(MOD('apps/cli/README.md', 'old\n', 'new\n'))
    expect(sandbox.getReport().modifications.map((m) => m.phase)).toEqual(['failed', 'applied'])
    mockExecSync.mockImplementation((cmd: string) =>
      String(cmd).includes('pnpm test') ? 'Tests 1 passed (1)\n' : '',
    )
    sandbox.runTests()
    expect(sandbox.getReport().modifications.map((m) => m.phase)).toEqual(['failed', 'passed'])
  })

  it('runTests 异常时不动 approved 的修改（只标 applied/testing）', () => {
    const sandbox = new CrsiSandbox(root)
    const { worktreePath } = sandbox.createWorktree()
    plantAndApply(sandbox, worktreePath, 'apps/cli/README.md')
    sandbox.getReport().modifications[0]!.phase = 'approved'
    mockExecSync.mockImplementation((cmd: string) => {
      if (String(cmd).includes('pnpm install')) throw new Error('boom')
      return ''
    })
    sandbox.runTests()
    expect(sandbox.getReport().modifications[0]!.phase).toBe('approved')
  })

  it('timeout 参数：install/generate/test 为 120000ms，stale prune/branch 为 5000ms', () => {
    const sandbox = new CrsiSandbox(root)
    mockExecSync.mockImplementation((cmd: string) => {
      if (String(cmd).includes('worktree list --porcelain')) {
        return `worktree ${join(tmpdir(), 'missing-crsi-' + Date.now())}\nbranch refs/heads/crsi-sandbox-x\n`
      }
      if (String(cmd).includes('pnpm test')) return 'Tests 1 passed (1)\n'
      return ''
    })
    const { worktreePath } = sandbox.createWorktree()
    plantAndApply(sandbox, worktreePath, 'apps/cli/skills/standard/x.SKILL.md')
    sandbox.runTests()
    const calls = mockExecSync.mock.calls as unknown as Array<[string, { timeout?: number }]>
    const find = (s: string) => calls.find(([c]) => String(c).includes(s))
    expect(find('pnpm install')?.[1]?.timeout).toBe(120_000)
    expect(find('generate-bundled-skills')?.[1]?.timeout).toBe(120_000)
    expect(find('pnpm test')?.[1]?.timeout).toBe(120_000)
    expect(find('worktree prune')?.[1]?.timeout).toBe(5_000)
    expect(find('branch -D "crsi-sandbox-x"')?.[1]?.timeout).toBe(5_000)
  })
})
