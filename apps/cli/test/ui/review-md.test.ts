/**
 * 文件夹级 REVIEW.md（334-007）。
 *
 * 评审指令与代码分开维护：仓库根或某个目录放一份 `REVIEW.md`，`/code-review`
 * 在评审该目录下的改动时要照着它评。规则是「外层先读、内层后读」——与
 * `CLAUDE.md` 的加载链同构，冲突时更具体的那份说了算。
 *
 * 判据落在真正交给模型的那段提示词上（`forwardToAI`），不是落在「读了哪些文件」
 * 的计数上：多读一份无关的 REVIEW.md 只是噪音，少读一份才是缺陷。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const { mockExecSync } = vi.hoisted(() => ({ mockExecSync: vi.fn() }))
vi.mock('node:child_process', () => ({ execSync: mockExecSync }))

const { getCommand, collectReviewDocs } = (await import('../../src/ui/commands')) as unknown as {
  getCommand: (
    name: string,
  ) =>
    | ((
        ctx: unknown,
        args: string[],
      ) =>
        | Promise<{ content: string; forwardToAI?: string }>
        | { content: string; forwardToAI?: string })
    | undefined
  collectReviewDocs: (
    files: string[],
    readFile: (relativePath: string) => string | null,
  ) => Array<{ path: string; content: string }>
}

const mkCtx = () => ({ engine: { getTools: () => new Map() } }) as never

describe('collectReviewDocs', () => {
  it('外层先、内层后，且去重', () => {
    const reads: string[] = []
    const docs = collectReviewDocs(['src/deep/a.ts', 'src/b.ts'], (rel) => {
      reads.push(rel)
      return `rules for ${rel}`
    })
    expect(docs.map((d) => d.path)).toEqual(['REVIEW.md', 'src/REVIEW.md', 'src/deep/REVIEW.md'])
    // `src/REVIEW.md` 被两个改动文件共享，只读一次。
    expect(reads.filter((r) => r === 'src/REVIEW.md')).toHaveLength(1)
  })

  it('不存在或内容为空时不算一份文档', () => {
    const docs = collectReviewDocs(['a.ts'], (rel) => (rel === 'REVIEW.md' ? '   \n' : null))
    expect(docs).toEqual([])
  })

  it('单份超过上限时截断', () => {
    const docs = collectReviewDocs(['a.ts'], () => 'x'.repeat(20_000))
    expect(docs[0]!.content.length).toBeLessThanOrEqual(8_000)
  })
})

describe('/code-review 带上文件夹级 REVIEW.md', () => {
  let repo: string

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'mipham-review-md-'))
    mkdirSync(join(repo, 'src', 'deep'), { recursive: true })
    mkdirSync(join(repo, 'other'), { recursive: true })
    writeFileSync(join(repo, 'REVIEW.md'), 'ROOT RULES: check logging\n')
    writeFileSync(join(repo, 'src', 'REVIEW.md'), 'SRC RULES: check imports\n')
    writeFileSync(join(repo, 'src', 'deep', 'REVIEW.md'), 'DEEP RULES: check loops\n')
    writeFileSync(join(repo, 'other', 'REVIEW.md'), 'UNRELATED RULES\n')

    mockExecSync.mockReset()
    mockExecSync.mockImplementation((command: string) => {
      if (command === 'git diff --stat HEAD') return ' src/deep/a.ts | 2 ++\n'
      if (command === 'git diff --name-only HEAD') return 'src/deep/a.ts\n'
      if (command === 'git rev-parse --show-toplevel') return `${repo}\n`
      return ''
    })
  })

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true })
  })

  it('改动文件祖先目录的 REVIEW.md 按由外到内进入提示词', async () => {
    const result = await getCommand('/code-review')!(mkCtx(), [])

    const prompt = result.forwardToAI!
    expect(prompt).toContain('ROOT RULES: check logging')
    expect(prompt).toContain('SRC RULES: check imports')
    expect(prompt).toContain('DEEP RULES: check loops')
    expect(prompt.indexOf('ROOT RULES')).toBeLessThan(prompt.indexOf('SRC RULES'))
    expect(prompt.indexOf('SRC RULES')).toBeLessThan(prompt.indexOf('DEEP RULES'))
  })

  it('不在改动路径祖先链上的 REVIEW.md 不进入提示词', async () => {
    const result = await getCommand('/code-review')!(mkCtx(), [])
    expect(result.forwardToAI).not.toContain('UNRELATED RULES')
  })

  it('负对照：没有任何 REVIEW.md 时不出现该段落', async () => {
    rmSync(join(repo, 'REVIEW.md'))
    rmSync(join(repo, 'src', 'REVIEW.md'))
    rmSync(join(repo, 'src', 'deep', 'REVIEW.md'))

    const result = await getCommand('/code-review')!(mkCtx(), [])
    expect(result.forwardToAI).toBeDefined()
    expect(result.forwardToAI).not.toContain('Folder-level review instructions')
  })
})
