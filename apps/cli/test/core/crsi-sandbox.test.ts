import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import {
  CrsiSandbox,
  validateBlastRadius,
  isProtectedPath,
  PROTECTED_ROLES,
  PROTECTED_PATHS,
  PROTECTED_CRITICAL_FILES,
  measureScaffold,
  validateMergeConvergence,
  assertSandboxRepoRoot,
} from '../../src/core/crsi-sandbox'
import { LESSONS_FILE, MANAGED_RULES_FILE } from '../../src/core/crsi-producer'
import {
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  chmodSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { execSync } from 'node:child_process'

// Isolate the sandbox report dir from the real ~/.mipham — finalize() persists
// session reports to ~/.mipham/crsi-sandbox, which would accumulate real files.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    homedir: () => `${actual.tmpdir()}/mipham-test-crsi-sandbox`,
  }
})

// 夹具是一棵**自建的临时仓库**，不是真仓库。两条理由：
//   ① `CrsiSandbox` 只接受「自己那棵工作树的根」，而进程 cwd 是 `apps/cli`（真仓库的子目录）
//      ⇒ 拿 cwd 构造会被形状闸拒绝（见 `assertSandboxRepoRoot`）。
//   ② 更要紧的是**不再碰真仓库**：此前这棵树上的 `git worktree add` / `branch -D` 全都落进
//      `mipham-code` 本体，而拿真 `apps/cli/README.md` 当 fixture 还有另一个旧账 ——
//      工作区一有未提交改动，原始内容读的是工作树、比对的是 HEAD ⇒ 恒 3 红。
// 路径仍是「仓库根相对」的同一套：`apps/cli/README.md` = <repo>/apps/cli/README.md。
const WORKTREE_FILE = 'apps/cli/README.md'
const FIXTURE_BODY = 'crsi-sandbox fixture body\n'

/** 建一棵只有 `apps/cli/README.md` 一个文件的临时 git 仓库，返回其根。 */
function initSandboxRepo(): string {
  // realpathSync：macOS 的 /var 是指向 /private/var 的链接，而 git 回的是物理路径。
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'crsi-sandbox-repo-')))
  mkdirSync(join(root, 'apps', 'cli'), { recursive: true })
  writeFileSync(join(root, WORKTREE_FILE), FIXTURE_BODY)
  const git = (args: string) => execSync(`git ${args}`, { cwd: root, stdio: 'ignore' })
  git('init -q')
  git('config user.email crsi-sandbox@test.invalid')
  git('config user.name crsi-sandbox-test')
  // 关掉签名，否则继承本机的 commit.gpgsign 会去要钥匙。
  git('config commit.gpgsign false')
  git('add -A')
  git('commit -q -m fixture')
  return root
}

describe('validateBlastRadius (完整覆盖闸)', () => {
  it('rejects a missing blast radius', () => {
    expect(validateBlastRadius({ blastRadius: undefined })).toBeTruthy()
  })

  it('rejects an empty blast radius', () => {
    expect(validateBlastRadius({ blastRadius: [] })).toBeTruthy()
  })

  it('accepts a non-empty blast radius', () => {
    expect(validateBlastRadius({ blastRadius: ['a.ts', 'b.ts'] })).toBeNull()
  })

  it('rejects when blastRadius does not cover the target filePath', () => {
    expect(
      validateBlastRadius({
        filePath: 'apps/cli/src/foo.ts',
        blastRadius: ['apps/cli/src/bar.ts'],
      }),
    ).toBeTruthy()
  })

  it('accepts when blastRadius covers the target filePath exactly', () => {
    expect(
      validateBlastRadius({
        filePath: 'apps/cli/src/foo.ts',
        blastRadius: ['apps/cli/src/foo.ts'],
      }),
    ).toBeNull()
  })

  it('accepts when blastRadius covers the target filePath by directory prefix', () => {
    expect(
      validateBlastRadius({
        filePath: 'apps/cli/test/foo.test.ts',
        blastRadius: ['apps/cli/test/'],
      }),
    ).toBeNull()
  })
})

describe('measureScaffold (脚手架计数)', () => {
  it('教训文件 → 数 `## ` 段数，不计字节', () => {
    const c = '## a: 1\n\n### 证据\n\n- x\n\n## b: 2\n'
    const m = measureScaffold(LESSONS_FILE, c)
    expect(m.lessons).toBe(2)
    expect(m.rules).toBe(0)
    // 字节刻意不计：合并会重写散文，字节随措辞涨落 —— 计入会让「删二增一」
    // 因新段更长而被误拦，即闸挡掉它本该允许的那件事。
    expect(m.bytes).toBe(0)
  })

  it('`### ` 不算一段（与 removeLessonSections 的口径一致）', () => {
    expect(measureScaffold(LESSONS_FILE, '### 证据\n\n## a: 1\n').lessons).toBe(1)
  })

  it("受管理规则文件 → 数 `id: '` 条数", () => {
    const c = "{\n  id: 'a',\n}, {\n  id: 'b',\n}\n"
    const m = measureScaffold(MANAGED_RULES_FILE, c)
    expect(m.rules).toBe(2)
    expect(m.lessons).toBe(0)
    expect(m.bytes).toBe(0)
  })

  it('受管理规则文件的条数随输入变，不是常数 2', () => {
    // 上面那条只喂了一个 2 条的夹具 —— 单一取值下「数出来的 2」与「写死的 2」不可区分。
    // 下面两个输入（1 / 0 条）才是让那条硬编码现形的那一半。
    expect(measureScaffold(MANAGED_RULES_FILE, "{\n  id: 'a',\n}\n").rules).toBe(1)
    expect(measureScaffold(MANAGED_RULES_FILE, 'export const RULES: unknown[] = []\n').rules).toBe(
      0,
    )
  })

  it('分派按解析后的路径：`./` 前缀与绝对形式同样算作教训文件', () => {
    // 字面量比较时这两种写法都会静默落到 **字节** 分支 —— 而那正是注释里说
    // 绝不该用在教训文件上的那把尺子（示例：'./apps/cli/crsi-lessons.md' 得 lessons 0）。
    // 兄弟守卫 `isProtectedPath` 本身不做规范化（纯前缀比较）；是调用点 `CrsiSandbox.applyModification`
    // 先 `posix.normalize` 再调它（`proposal-guard.ts` 那条调用点未规范化）。
    expect(measureScaffold('./apps/cli/crsi-lessons.md', '## a: 1\n').lessons).toBe(1)
    expect(measureScaffold(resolve(LESSONS_FILE), '## a: 1\n').lessons).toBe(1)
  })

  it('其余文件（skill 等）→ 退到 UTF-8 字节数', () => {
    const m = measureScaffold('apps/cli/skills/standard/memory.SKILL.md', 'abc')
    expect(m.bytes).toBe(3)
    expect(m.lessons).toBe(0)
    expect(m.rules).toBe(0)
  })

  it('多字节按字节数不按字符数', () => {
    // '悲' 是 3 字节。写成 content.length 会得 1 —— 那是另一个对象的读数。
    expect(measureScaffold('x.md', '悲').bytes).toBe(3)
  })

  it('fallback 的字节数随输入变，不是常数 3', () => {
    // 上面两条 fallback 用例喂的都是 3 字节的输入（'abc' / '悲'）—— 两者读数相同，
    // 没有跨越被测值：把 fallback 写成 `return { ..., bytes: 3 }` 它们照样全绿。
    // 下面两个输入（2 / 5 字节）才是让那条硬编码现形的那一半。
    expect(measureScaffold('x.md', 'ab').bytes).toBe(2)
    expect(measureScaffold('x.md', '悲ab').bytes).toBe(5)
  })
})

describe('validateMergeConvergence (合并型收敛闸)', () => {
  const TWO = '## a: 1\n\n## b: 2\n'

  it('合并型净增 → 拒绝，且理由点名是哪一项上升', () => {
    const r = validateMergeConvergence({
      filePath: LESSONS_FILE,
      originalContent: TWO,
      newContent: `${TWO}\n## c: 3\n`,
      merge: true,
    })
    expect(r).not.toBeNull()
    expect(r!).toContain('教训段数')
    expect(r!).toContain('2 → 3')
  })

  it('受管理规则文件合并型净增 → 拒绝，且理由点名规则条数', () => {
    // 上面那条走的是**教训**分支，规则文件的 rules 在两侧同为 0 —— 缺了本用例，
    // `if (after.rules > before.rules)` 那一行被整行删掉也全绿（红集 ∅）。
    const r = validateMergeConvergence({
      filePath: MANAGED_RULES_FILE,
      originalContent: "{\n  id: 'a',\n}\n",
      newContent: "{\n  id: 'a',\n}, {\n  id: 'b',\n}\n",
      merge: true,
    })
    expect(r).not.toBeNull()
    expect(r!).toContain('规则条数')
    expect(r!).toContain('1 → 2')
  })

  it('合并型「删二增一」→ 通过', () => {
    expect(
      validateMergeConvergence({
        filePath: LESSONS_FILE,
        originalContent: TWO,
        newContent: '## ab: merged\n',
        merge: true,
      }),
    ).toBeNull()
  })

  it('合并后不涨 → 通过', () => {
    expect(
      validateMergeConvergence({
        filePath: LESSONS_FILE,
        originalContent: TWO,
        newContent: TWO,
        merge: true,
      }),
    ).toBeNull()
  })

  it('`merge !== true` → 不拦（新增型提案不受此闸，幂等仍生效）', () => {
    // 学习这件事本身就是增长：produceCrsiProposal 只能追加，每条新信号净 +1 段。
    // 对新增型开火 === 永久禁掉 /crsi propose。
    expect(
      validateMergeConvergence({
        filePath: LESSONS_FILE,
        originalContent: TWO,
        newContent: `${TWO}\n## c: 3\n`,
        merge: false,
      }),
    ).toBeNull()
    expect(
      validateMergeConvergence({
        filePath: LESSONS_FILE,
        originalContent: TWO,
        newContent: `${TWO}\n## c: 3\n`,
      }),
    ).toBeNull()
  })

  it('无基线（空串 / undefined）→ 不拦：无基线不是有增长', () => {
    expect(
      validateMergeConvergence({
        filePath: LESSONS_FILE,
        originalContent: '',
        newContent: '## a: 1\n\n## b: 2\n\n## c: 3\n',
        merge: true,
      }),
    ).toBeNull()
    expect(
      validateMergeConvergence({
        filePath: LESSONS_FILE,
        newContent: '## a: 1\n',
        merge: true,
      }),
    ).toBeNull()
  })

  it('skill 文件走字节数：合并后变长 → 拒绝', () => {
    const r = validateMergeConvergence({
      filePath: 'apps/cli/skills/standard/x.SKILL.md',
      originalContent: 'abc',
      newContent: 'abcd',
      merge: true,
    })
    expect(r).not.toBeNull()
    expect(r!).toContain('字节数')
    // 另两条分支的理由串都钉了数（`2 → 3` / `1 → 2`），这条不钉的话，把两个插值换成
    // 常量仍然全绿 —— 那条理由就只剩标签可查、数不可查。
    expect(r!).toContain('3 → 4')
  })

  it('只缺 newContent（有基线）→ 不拦，且不崩', () => {
    // 上面那条的两个夹具都缺 originalContent ⇒ 只靠 `!proposal.originalContent` 那一半就满足，
    // 把 `|| !proposal.newContent` 单独删掉照样全绿。它承重：缺 newContent 时
    // measureScaffold(filePath, undefined) 会抛 TypeError（content.split），
    // 而 Task 9 会把 proposal.newContent 直接透传进来。
    expect(
      validateMergeConvergence({
        filePath: LESSONS_FILE,
        originalContent: '## a: 1\n',
        merge: true,
      }),
    ).toBeNull()
  })

  it('filePath 缺失 → 按字节尺子判：教训段数不涨而字节涨 ⇒ 拒绝', () => {
    // 两个内容都在、而 filePath 缺席，才走到 `proposal.filePath ?? ''`。夹具刻意让**两把尺子分歧**：
    //   lessons 1 → 1（不涨）    bytes 8 → 11（涨）
    // 于是「缺路径的合并按哪把尺子量」成了可观测的：分派到教训 ⇒ 无一项上升 ⇒ null；
    // 分派到字节 ⇒ 字节上升 ⇒ 拒绝。旧夹具（'abc' → 'abc'）两侧读数全等，两把尺子都给 null，
    // 名字里的分派事实**钉不住** —— 把 `?? ''` 改成 `?? LESSONS_FILE` 曾经一条都不红。
    // 如实记：字面量 `''` 本身仍未被钉住 —— 任何非教训、非规则文件的路径都走同一分支、
    // 读数完全相同（`?? 'no-such-file.md'` 同样全绿），本用例钉的是**该走字节尺子**，不是那个空串。
    const r = validateMergeConvergence({
      originalContent: '## a: 1\n',
      newContent: '## a: 1\n\n\n\n',
      merge: true,
    })
    expect(r).not.toBeNull()
    // 整串精确匹配，不用 toContain：子串判据下，一个同时含两个夹具数字的常量
    // （'字节数 8 → 11 3 → 4'）能同时满足本条与兄弟字节用例；精确匹配堵掉这条路，
    // 并顺带把名字里的「教训段数不涨」钉住 —— 夹具若改成教训也涨，本行会红。
    expect(r!).toBe('合并型提案必须收敛，但脚手架增长了：字节数 8 → 11。')
  })
})

describe('CrsiSandbox', () => {
  let sandbox: CrsiSandbox
  let sandboxRepo: string

  /** 仓库里那份「非 worktree」的副本 —— 断言「没碰真文件」时读的就是它。 */
  const repoFile = () => join(sandboxRepo, WORKTREE_FILE)

  beforeAll(() => {
    sandboxRepo = initSandboxRepo()
  })

  afterAll(() => {
    rmSync(sandboxRepo, { recursive: true, force: true })
  })

  beforeEach(() => {
    sandbox = new CrsiSandbox(sandboxRepo)
  })

  afterEach(() => {
    // Always clean up worktree
    try {
      sandbox.removeWorktree()
    } catch {
      // best-effort
    }
  })

  describe('createWorktree', () => {
    it('should create an isolated git worktree and return its path', () => {
      const { worktreePath, branch } = sandbox.createWorktree()

      expect(existsSync(worktreePath)).toBe(true)
      expect(branch).toContain('crsi-sandbox-')

      // Verify it's a real git worktree
      expect(existsSync(join(worktreePath, '.git'))).toBe(true)
      expect(existsSync(join(worktreePath, WORKTREE_FILE))).toBe(true)
    })
  })

  describe('applyModification', () => {
    it('should fail if no worktree is created', () => {
      const result = sandbox.applyModification({
        id: 'test-mod-1',
        description: 'Test modification',
        filePath: WORKTREE_FILE,
        newContent: '{}',
        originalContent: '{}',
        timestamp: new Date().toISOString(),
      })

      expect(result.applied).toBe(false)
      expect(result.phase).toBe('pending')
      expect(result.error).toContain('No worktree created')
    })

    it('should apply a modification in the worktree without touching the real file', () => {
      sandbox.createWorktree()

      // 先在**真文件**（仓库里那份，非 worktree 副本）读一次原始内容
      const originalContent = readFileSync(repoFile(), 'utf-8')

      const result = sandbox.applyModification({
        id: 'test-mod-2',
        description: 'Safe test modification in worktree',
        filePath: WORKTREE_FILE,
        newContent: '{"name": "crsi-test-modified", "version": "99.99.99"}',
        originalContent,
        timestamp: new Date().toISOString(),
      })

      expect(result.applied).toBe(true)
      expect(result.phase).toBe('applied')
      expect(result.diff).toBeTruthy()
      expect(result.diff).toContain('crsi-test-modified')

      // Verify the real file is UNCHANGED
      const realContent = readFileSync(repoFile(), 'utf-8')
      expect(realContent).toBe(originalContent)
      expect(realContent).not.toContain('crsi-test-modified')
    })

    it('should reject if original content does not match (safety check)', () => {
      sandbox.createWorktree()

      const result = sandbox.applyModification({
        id: 'test-mod-3',
        description: 'Should be rejected',
        filePath: WORKTREE_FILE,
        newContent: '{}',
        originalContent: 'this-content-does-not-exist-in-the-real-file-xyz-123',
        timestamp: new Date().toISOString(),
      })

      expect(result.applied).toBe(false)
      expect(result.phase).toBe('failed')
      expect(result.error).toContain('mismatch')
    })

    it('should accept empty original content (lenient mode)', () => {
      sandbox.createWorktree()

      const realContent = readFileSync(repoFile(), 'utf-8')

      const result = sandbox.applyModification({
        id: 'test-mod-4',
        description: 'Lenient mode',
        filePath: WORKTREE_FILE,
        newContent: realContent, // No change
        originalContent: '', // Empty = skip check
        timestamp: new Date().toISOString(),
      })

      expect(result.applied).toBe(true)
      expect(result.phase).toBe('applied')
    })

    it('rejects modifications to protected paths (constitution / eval harness / machinery)', () => {
      sandbox.createWorktree()

      const protectedFiles = [
        'apps/cli/src/core/alignment-vocabulary.json',
        'apps/cli/src/core/constitution-loader.ts',
        'apps/cli/src/core/crsi-sandbox.ts',
        'apps/cli/src/agent/effectiveness-tracker.ts',
        'apps/cli/test/core/crsi-sandbox.test.ts',
        // 改进机制自身（2026-08-27 review 补齐：运行时执行/评估器，改掉会削弱 grader）
        'apps/cli/src/core/crsi-modify.ts',
        'apps/cli/src/core/rule-engine.ts',
        'apps/cli/src/core/red-team.ts',
        'apps/cli/src/core/error-signature-db.ts',
        'apps/cli/src/core/preflight-checker.ts',
      ]

      for (const filePath of protectedFiles) {
        const result = sandbox.applyModification({
          id: `prot-${filePath.replace(/[^a-z0-9]/gi, '-')}`,
          description: 'Should be blocked by protected-path guard',
          filePath,
          newContent: '{}',
          originalContent: '',
          timestamp: new Date().toISOString(),
        })

        expect(result.applied).toBe(false)
        expect(result.phase).toBe('failed')
        expect(result.error).toContain('Protected path')
      }
    })

    it('rejects protected paths even when obfuscated with ./ or subdir/../ prefixes', () => {
      sandbox.createWorktree()

      // Raw-string prefix match must not be evaded by a path that resolves back
      // inside the worktree. normalize() canonicalizes these before the guard.
      const obfuscatedPaths = [
        './apps/cli/src/core/crsi-sandbox.ts',
        'apps/cli/src/core/../core/crsi-sandbox.ts',
        './apps/cli/src/core/eval-harness.ts',
      ]

      for (const filePath of obfuscatedPaths) {
        const result = sandbox.applyModification({
          id: `obf-${filePath.replace(/[^a-z0-9]/gi, '-')}`,
          description: 'Should be blocked by protected-path guard (obfuscated path)',
          filePath,
          newContent: '{}',
          originalContent: '',
          timestamp: new Date().toISOString(),
        })

        expect(result.applied).toBe(false)
        expect(result.phase).toBe('failed')
        expect(result.error).toContain('Protected path')
      }
    })
  })

  describe('getDiff', () => {
    it('should return empty string when no worktree exists', () => {
      expect(sandbox.getDiff()).toBe('')
    })

    it('should return a diff after modification', () => {
      sandbox.createWorktree()

      const originalContent = readFileSync(repoFile(), 'utf-8')

      sandbox.applyModification({
        id: 'test-diff-mod',
        description: 'Diff test',
        filePath: WORKTREE_FILE,
        newContent: '{"name": "diff-test"}',
        originalContent,
        timestamp: new Date().toISOString(),
      })

      const diff = sandbox.getDiff()
      expect(diff).toBeTruthy()
      expect(diff).toContain('diff-test')
    })
  })

  describe('rollback', () => {
    it('should clean up worktree on rollback', () => {
      const { worktreePath } = sandbox.createWorktree()
      expect(existsSync(worktreePath)).toBe(true)

      const result = sandbox.rollback()
      expect(result.success).toBe(true)

      // Worktree should be cleaned up
      expect(existsSync(worktreePath)).toBe(false)
    })
  })

  describe('finalize', () => {
    it('should produce a session report and clean up', () => {
      const { worktreePath } = sandbox.createWorktree()

      const report = sandbox.finalize()

      expect(report.sessionId).toContain('crsi-session-')
      expect(report.summary.total).toBe(0)
      expect(report.completedAt).toBeTruthy()

      // Worktree should be cleaned up
      expect(existsSync(worktreePath)).toBe(false)
    })

    it('should persist report to disk', () => {
      sandbox.createWorktree()

      const report = sandbox.finalize()

      // Check the report file exists
      const reportPath = join(homedir(), '.mipham', 'crsi-sandbox', `${report.sessionId}.json`)
      expect(existsSync(reportPath)).toBe(true)
    })
  })

  describe('getDiff without modifications', () => {
    it('should return empty for clean worktree', () => {
      sandbox.createWorktree()
      const diff = sandbox.getDiff()
      expect(diff).toBe('') // No changes yet
    })
  })

  describe('session tracking', () => {
    it('should track modifications throughout the session', () => {
      sandbox.createWorktree()
      const originalContent = readFileSync(repoFile(), 'utf-8')

      // Apply 3 modifications
      sandbox.applyModification({
        id: 'mod-a',
        description: 'Change A',
        filePath: WORKTREE_FILE,
        newContent: '{"a": 1}',
        originalContent,
        timestamp: new Date().toISOString(),
      })

      sandbox.applyModification({
        id: 'mod-b',
        description: 'Change B',
        filePath: WORKTREE_FILE,
        newContent: '{"b": 2}',
        originalContent: '', // lenient
        timestamp: new Date().toISOString(),
      })

      sandbox.applyModification({
        id: 'mod-c',
        description: 'Change C (known mismatch)',
        filePath: WORKTREE_FILE,
        newContent: '{}',
        originalContent: 'wrong-content',
        timestamp: new Date().toISOString(),
      })

      const report = sandbox.getReport()
      expect(report.summary.total).toBe(3)
      expect(report.summary.applied).toBe(2)
      expect(report.modifications).toHaveLength(3)
    })
  })
})

describe('PROTECTED_ROLES (语义保护清单)', () => {
  it('三类齐全且 PROTECTED_PATHS = flatten 三类', () => {
    expect(Object.keys(PROTECTED_ROLES)).toEqual(['constitution', 'evaluator', 'selfImprovement'])
    expect(PROTECTED_PATHS).toEqual(Object.values(PROTECTED_ROLES).flat())
    expect(PROTECTED_PATHS.length).toBe(Object.values(PROTECTED_ROLES).flat().length)
  })

  it('补齐的评估器/机制文件已被保护', () => {
    const newlyProtected = [
      'apps/cli/src/core/task-performance.ts',
      'apps/cli/src/core/task-performance-tasks.json',
      'apps/cli/src/core/improvement-track.ts',
      'apps/cli/src/core/reward-fn.ts',
      'apps/cli/src/agent/recoverable-failure.ts',
      'apps/cli/src/agent/crsi-provenance-bridge.ts',
    ]
    for (const f of newlyProtected) expect(isProtectedPath(f)).toBe(true)
  })

  it('内容闸自身在保护域（改弱闸 = 递归改掉自己的审查）', () => {
    const f = 'apps/cli/src/core/crsi-screener.ts'
    expect(isProtectedPath(f)).toBe(true)
    expect(PROTECTED_CRITICAL_FILES).toContain(f)
  })

  it('Vajra 内核/运行时与装配缝位于保护域', () => {
    const vajraFiles = [
      'apps/cli/src/vajra/context.ts',
      'apps/cli/src/vajra/service.ts',
      'apps/cli/src/vajra/events.ts',
      'apps/cli/src/vajra/constitution.ts',
      'apps/cli/src/vajra/compose/assemble.ts',
      'apps/cli/src/vajra/compose/mount.ts',
      'apps/cli/src/vajra/leaf/plan-runner.ts',
      'apps/cli/src/core/vajra-runtime.ts',
      'apps/cli/src/tools/seam.ts',
      'apps/cli/src/skills/seam.ts',
      'apps/cli/src/providers/llm.ts',
    ]
    for (const f of vajraFiles) {
      expect(isProtectedPath(f), f).toBe(true)
      expect(PROTECTED_CRITICAL_FILES).toContain(f)
    }
  })

  it('可编辑补充（producer 产物）不被保护', () => {
    expect(isProtectedPath('apps/cli/src/core/crsi-managed-rules.ts')).toBe(false)
    expect(isProtectedPath('apps/cli/crsi-lessons.md')).toBe(false)
  })

  // 「评分器跑得起来」与「评分器本身」是同一道边界：`runTests()` 在 worktree 里跑
  // `pnpm test`，改 test 脚本 / vitest 配置 / workspace 枚举，都能让整套测试空跑通过。
  it('测试运行配置位于保护域（改配置 = 换评分器）', () => {
    const runnerConfigs = [
      'package.json',
      'apps/cli/package.json',
      'apps/cli/vitest.config.ts',
      'apps/telemetry/package.json',
      'apps/telemetry/vitest.config.ts',
      'pnpm-workspace.yaml',
    ]
    for (const f of runnerConfigs) expect(isProtectedPath(f)).toBe(true)
  })
})

describe('merge() 的回退目标', () => {
  it('返回的 commitHash 是主分支上的提交', () => {
    const root = initSandboxRepo()
    const sandbox = new CrsiSandbox(root)
    try {
      sandbox.createWorktree()
      // 让主分支在 worktree 之后前进一笔 —— 否则 cherry-pick 会产出与原提交
      // **字节相同**的提交（父提交、树、消息都一致 ⇒ 同一个 SHA），两种实现无法分辨。
      writeFileSync(join(root, 'apps/cli/UNRELATED.md'), 'moves main forward\n')
      execSync('git add -A && git commit -q -m unrelated', { cwd: root, stdio: 'ignore' })
      const applied = sandbox.applyModification({
        id: 'merge-sha',
        description: 'x',
        filePath: WORKTREE_FILE,
        newContent: `${FIXTURE_BODY}more\n`,
        originalContent: FIXTURE_BODY,
        timestamp: new Date().toISOString(),
      })
      expect(applied.applied).toBe(true)
      // 跳过跑测试：本用例只问 merge 返回的是哪个提交。
      ;(
        sandbox as unknown as { sessionReport: { modifications: { phase: string }[] } }
      ).sessionReport.modifications.forEach((m) => {
        m.phase = 'passed'
      })

      const merged = sandbox.merge()
      expect(merged.success).toBe(true)
      expect(merged.commitHash).toBeTruthy()
      // cherry-pick 会在主分支上造一个新提交；工作树里那个提交**不是** HEAD 的祖先。
      // `git revert <hash>` 的前提是后者 —— 这条断言正是两者的分辨点。
      expect(() =>
        execSync(`git merge-base --is-ancestor ${merged.commitHash} HEAD`, {
          cwd: root,
          stdio: 'ignore',
        }),
      ).not.toThrow()
    } finally {
      sandbox.finalize()
      rmSync(root, { recursive: true, force: true })
    }
  })
})

// ── 变异测试补强（2026-12-19）──
describe('validateBlastRadius 精确理由', () => {
  it('未声明与未覆盖的错误串点名要求', () => {
    expect(validateBlastRadius({})).toContain('blast radius 未声明')
    expect(validateBlastRadius({})).toContain('局部正确全局遗漏')
    const msg = validateBlastRadius({
      filePath: 'apps/cli/src/foo.ts',
      blastRadius: ['apps/cli/src/bar.ts'],
    })
    expect(msg).toContain('blast radius 未覆盖目标文件 "apps/cli/src/foo.ts"')
    expect(msg).toContain('声明必须包含被修改文件本身（前缀匹配）')
  })
})

describe('assertSandboxRepoRoot 形状闸', () => {
  it('非 git 目录 ⇒ 明确拒绝并说清需要仓库根', () => {
    const dir = mkdtempSync(join(tmpdir(), 'crsi-not-git-'))
    try {
      expect(() => assertSandboxRepoRoot(dir)).toThrow(/不在任何仓库内/)
      expect(() => assertSandboxRepoRoot(dir)).toThrow(/请在仓库根运行/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('仓库子目录 ⇒ 拒绝并点名外层仓库', () => {
    const root = initSandboxRepo()
    try {
      const sub = join(root, 'apps')
      expect(() => assertSandboxRepoRoot(sub)).toThrow(/属于外层仓库/)
      expect(() => assertSandboxRepoRoot(sub)).toThrow(/请在仓库根运行/)
      expect(() => assertSandboxRepoRoot(sub)).toThrow(root)
      expect(() => assertSandboxRepoRoot(sub)).toThrow(/副本目录/)
      expect(() => assertSandboxRepoRoot(sub)).toThrow(/worktree add \/ cherry-pick/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('CrsiSandbox 守卫与报告分支', () => {
  let root: string
  let sb: CrsiSandbox
  beforeEach(() => {
    root = initSandboxRepo()
    sb = new CrsiSandbox(root)
  })
  afterEach(() => {
    try {
      sb.removeWorktree()
    } catch {
      // best-effort
    }
    rmSync(root, { recursive: true, force: true })
  })

  const mod = (
    filePath: string,
    originalContent = '',
    newContent = 'x',
  ): import('../../src/core/crsi-sandbox').CrsiModification => ({
    id: `m-${filePath}`,
    description: 'd',
    filePath,
    newContent,
    originalContent,
    timestamp: 't',
  })

  it('路径穿越被拒，错误写入并进 report.modifications', () => {
    sb.createWorktree()
    const result = sb.applyModification(mod('../escape.txt'))
    expect(result.applied).toBe(false)
    expect(result.phase).toBe('failed')
    expect(result.error).toContain('Path traversal blocked')
    expect(result.error).toContain('../escape.txt')
    expect(sb.getReport().modifications).toHaveLength(1)
    expect(sb.getReport().summary.total).toBe(1)
  })

  it('worktree 里不存在的文件被拒并进 report', () => {
    sb.createWorktree()
    const result = sb.applyModification(mod('apps/cli/NOPE.md'))
    expect(result.applied).toBe(false)
    expect(result.phase).toBe('failed')
    expect(result.error).toContain('File not found in worktree')
    expect(sb.getReport().modifications).toHaveLength(1)
    expect(sb.getReport().summary.applied).toBe(0)
  })

  it('写入失败（目标为目录）⇒ failed + 错误串 + 进 report', () => {
    sb.createWorktree()
    const result = sb.applyModification(mod('apps/cli'))
    expect(result.applied).toBe(false)
    expect(result.phase).toBe('failed')
    expect(result.error).toContain('Failed to apply modification')
    expect(sb.getReport().modifications).toHaveLength(1)
  })

  it('受保护路径拒绝也进 report.modifications', () => {
    sb.createWorktree()
    const r = sb.applyModification(mod('apps/cli/src/core/crsi-sandbox.ts'))
    expect(r.applied).toBe(false)
    expect(sb.getReport().modifications).toHaveLength(1)
    expect(sb.getReport().modifications[0]).toBe(r)
  })

  it('runTests 无 worktree ⇒ 明确原因', () => {
    expect(sb.runTests()).toEqual({
      passed: false,
      totalTests: 0,
      failedTests: 0,
      output: 'No worktree available.',
    })
  })

  it('merge 无 worktree / 有未过测修改 ⇒ 拒绝且原因具体', () => {
    expect(sb.merge()).toEqual({ success: false, message: 'No worktree to merge from.' })
    sb.createWorktree()
    sb.applyModification(mod(WORKTREE_FILE, FIXTURE_BODY, 'changed\n'))
    const r = sb.merge()
    expect(r.success).toBe(false)
    expect(r.message).toBe('1 modification(s) not ready to merge (phase: applied). Cannot merge.')
  })

  it('rollback 无 worktree ⇒ 拒绝', () => {
    expect(sb.rollback()).toEqual({ success: false, message: 'No worktree to roll back.' })
  })

  it('rollback：merged 保持 merged，其余记 rolled-back，summary 计数并清 worktree', () => {
    const { worktreePath } = sb.createWorktree()
    sb.applyModification(mod(WORKTREE_FILE, FIXTURE_BODY, 'a\n'))
    sb.applyModification(mod(WORKTREE_FILE, '', 'b\n'))
    sb.getReport().modifications[0]!.phase = 'merged'
    const r = sb.rollback()
    expect(r).toEqual({ success: true, message: 'Rolled back 1 modification(s).' })
    expect(sb.getReport().modifications.map((m) => m.phase)).toEqual(['merged', 'rolled-back'])
    expect(existsSync(worktreePath)).toBe(false)
  })

  it('merge 接受 approved 阶段的修改', () => {
    sb.createWorktree()
    const applied = sb.applyModification(mod(WORKTREE_FILE, FIXTURE_BODY, `${FIXTURE_BODY}more\n`))
    expect(applied.applied).toBe(true)
    sb.getReport().modifications[0]!.phase = 'approved'
    writeFileSync(join(root, 'apps/cli/UNRELATED.md'), 'x\n')
    execSync('git add -A && git commit -q -m unrelated', { cwd: root, stdio: 'ignore' })
    const merged = sb.merge()
    expect(merged.success).toBe(true)
    expect(merged.message).toBe('Successfully merged 1 modification(s).')
    expect(sb.getReport().modifications[0]!.phase).toBe('merged')
    expect(sb.getReport().summary.merged).toBe(1)
  })

  it('loadReport / listReports：读回、只列 .json、坏档与缺失返回 null', () => {
    sb.createWorktree()
    const report = sb.finalize()
    expect(CrsiSandbox.loadReport(report.sessionId)).toEqual(report)
    const dir = join(homedir(), '.mipham', 'crsi-sandbox')
    writeFileSync(join(dir, 'notes.txt'), 'x')
    writeFileSync(join(dir, 'broken.json'), '{not json')
    const ids = CrsiSandbox.listReports()
    expect(ids).toContain(report.sessionId)
    expect(ids).not.toContain('notes')
    expect(ids).not.toContain('notes.txt')
    expect(CrsiSandbox.loadReport('broken')).toBeNull()
    expect(CrsiSandbox.loadReport('missing-session-xyz')).toBeNull()
  })

  it('报告目录不存在时 listReports 返回空数组', () => {
    const dir = join(homedir(), '.mipham', 'crsi-sandbox')
    rmSync(dir, { recursive: true, force: true })
    try {
      expect(CrsiSandbox.listReports()).toEqual([])
    } finally {
      mkdirSync(dir, { recursive: true })
    }
  })
})

describe('runTests() 分支', () => {
  let root: string
  let sb: CrsiSandbox
  let binDir: string
  let origPath: string | undefined
  let logFile: string
  const mod = (filePath: string, originalContent: string, newContent: string) => ({
    id: `m-${filePath}`,
    description: 'd',
    filePath,
    newContent,
    originalContent,
    timestamp: 't',
  })

  beforeEach(() => {
    root = initSandboxRepo()
    sb = new CrsiSandbox(root)
    binDir = mkdtempSync(join(tmpdir(), 'crsi-fake-bin-'))
    origPath = process.env.PATH
    process.env.PATH = `${binDir}:${origPath ?? ''}`
    logFile = join(binDir, 'calls.log')
    process.env.FAKE_CRSI_LOG = logFile
    delete process.env.FAKE_CRSI_EXIT
    delete process.env.FAKE_CRSI_STDERR
    delete process.env.FAKE_CRSI_TEST_OUTPUT
    for (const name of ['pnpm', 'bun']) {
      const script = join(binDir, name)
      writeFileSync(
        script,
        `#!/bin/sh
printf '%s %s\n' '${name}' "$*" >> "$FAKE_CRSI_LOG"
if [ -n "$FAKE_CRSI_EXIT" ] && [ "$FAKE_CRSI_EXIT" != "0" ]; then
  if [ -n "$FAKE_CRSI_STDERR" ]; then printf '%s' "$FAKE_CRSI_STDERR" >&2; fi
  exit "$FAKE_CRSI_EXIT"
fi
if [ '${name}' = pnpm ] && [ "$1" = test ] && [ -n "$FAKE_CRSI_TEST_OUTPUT" ]; then
  printf '%s\n' "$FAKE_CRSI_TEST_OUTPUT"
fi
`,
      )
      chmodSync(script, 0o755)
    }
  })

  afterEach(() => {
    try {
      sb.removeWorktree()
    } catch {
      // best-effort
    }
    process.env.PATH = origPath
    delete process.env.FAKE_CRSI_LOG
    delete process.env.FAKE_CRSI_EXIT
    delete process.env.FAKE_CRSI_STDERR
    delete process.env.FAKE_CRSI_TEST_OUTPUT
    rmSync(binDir, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  })

  it('成功：跑 install + test，解析 totalTests 并把 applied 推进到 passed', () => {
    sb.createWorktree()
    const applied = sb.applyModification(mod(WORKTREE_FILE, FIXTURE_BODY, `${FIXTURE_BODY}x\n`))
    expect(applied.applied).toBe(true)
    process.env.FAKE_CRSI_TEST_OUTPUT = 'Tests 42 passed (42 total)'
    const res = sb.runTests()
    expect(res).toMatchObject({ passed: true, totalTests: 42, failedTests: 0 })
    expect(applied.phase).toBe('passed')
    expect(sb.getReport().summary.passed).toBe(1)
    const log = readFileSync(logFile, 'utf-8')
    expect(log).toContain('install --offline --frozen-lockfile --ignore-scripts')
    expect(log).toContain('pnpm test')
  })

  it('失败输出：解析 failed 数并把 applied 标 failed', () => {
    sb.createWorktree()
    const applied = sb.applyModification(mod(WORKTREE_FILE, FIXTURE_BODY, `${FIXTURE_BODY}x\n`))
    expect(applied.applied).toBe(true)
    process.env.FAKE_CRSI_TEST_OUTPUT = 'Tests 2 failed | 5 passed (7)'
    const res = sb.runTests()
    expect(res.passed).toBe(false)
    expect(res.failedTests).toBe(2)
    expect(applied.phase).toBe('failed')
    expect(sb.getReport().summary.passed).toBe(0)
  })

  it('触及 skill：额外运行 bundled-skills 生成器', () => {
    const { worktreePath } = sb.createWorktree()
    const skillPath = 'apps/cli/skills/standard/tdd.SKILL.md'
    mkdirSync(join(worktreePath, 'apps/cli/skills/standard'), { recursive: true })
    writeFileSync(join(worktreePath, skillPath), 'old\n')
    const applied = sb.applyModification(mod(skillPath, 'old\n', 'new\n'))
    expect(applied.applied).toBe(true)
    process.env.FAKE_CRSI_TEST_OUTPUT = 'Tests 3 passed (3 total)'
    const res = sb.runTests()
    expect(res.passed).toBe(true)
    const log = readFileSync(logFile, 'utf-8')
    expect(log).toContain('bun run scripts/generate-bundled-skills.ts')
  })

  it('子进程失败：保留 stderr，applied/testing 都标 failed', () => {
    const { worktreePath } = sb.createWorktree()
    const first = sb.applyModification(mod(WORKTREE_FILE, FIXTURE_BODY, `${FIXTURE_BODY}x\n`))
    writeFileSync(join(worktreePath, 'apps/cli/SECOND.md'), 'second\n')
    const second = sb.applyModification(mod('apps/cli/SECOND.md', 'second\n', 'changed\n'))
    expect(first.applied).toBe(true)
    expect(second.applied).toBe(true)
    second.phase = 'testing'
    process.env.FAKE_CRSI_EXIT = '1'
    process.env.FAKE_CRSI_STDERR = 'fake-install-stderr'
    const res = sb.runTests()
    expect(res.passed).toBe(false)
    expect(res.failedTests).toBe(1)
    expect(res.output).toContain('fake-install-stderr')
    expect(first.phase).toBe('failed')
    expect(second.phase).toBe('failed')
  })
})
