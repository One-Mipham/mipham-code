import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  blobShaOf,
  forgetProvenance,
  loadProvenance,
  recordProvenance,
  verifyInstalled,
} from '../../src/skills/provenance'

/**
 * 技能安装溯源。
 *
 * 市场安装此前只按分支 `HEAD` 取内容，既不落「装的是哪一版」，也无法在之后
 * 回答「本地这份还是当初那份吗」。这里记录**内容摘要**（git blob sha1，与
 * GitHub tree API 的条目 sha 同一算法），并让 `/skill-doctor` 能复核。
 * 判据是「写入前验证 + 之后可复核」，不是「信任上游」。
 */

let root: string
let provenanceFile: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mipham-provenance-'))
  mkdirSync(join(root, 'skills'), { recursive: true })
  provenanceFile = join(root, 'skills', '.provenance.json')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const skillsRoot = () => join(root, 'skills')

describe('blobShaOf', () => {
  it('与 git hash-object 的算法一致（已知向量）', () => {
    // `printf 'hello\n' | git hash-object --stdin`
    expect(blobShaOf('hello\n')).toBe('ce013625030ba8dba906f756967f9e9ca394464a')
  })

  it('按 UTF-8 字节长度算头，不是字符数', () => {
    // "é" 是 2 字节；头必须是 blob 3\0（含换行）而不是 blob 2\0。
    expect(blobShaOf('é\n')).not.toBe(blobShaOf('e\n'))
  })
})

describe('recordProvenance / loadProvenance', () => {
  it('记录后读回同一条目', () => {
    recordProvenance(
      'demo',
      {
        source: 'owner/repo',
        path: 'skills/demo/SKILL.md',
        blobSha: 'a'.repeat(40),
        installedAt: '2026-12-05T00:00:00.000Z',
      },
      provenanceFile,
    )
    const loaded = loadProvenance(provenanceFile)
    expect(loaded.error).toBeUndefined()
    expect(loaded.file.skills.demo).toEqual({
      source: 'owner/repo',
      path: 'skills/demo/SKILL.md',
      blobSha: 'a'.repeat(40),
      installedAt: '2026-12-05T00:00:00.000Z',
    })
  })

  it('同名重复记录覆盖而不是重复', () => {
    const entry = (sha: string) => ({ source: 'o/r', blobSha: sha, installedAt: 't' })
    recordProvenance('demo', entry('a'.repeat(40)), provenanceFile)
    recordProvenance('demo', entry('b'.repeat(40)), provenanceFile)
    expect(loadProvenance(provenanceFile).file.skills.demo!.blobSha).toBe('b'.repeat(40))
  })

  it('forget 只删指定名字', () => {
    recordProvenance(
      'one',
      { source: 'o/r', blobSha: 'a'.repeat(40), installedAt: 't' },
      provenanceFile,
    )
    recordProvenance(
      'two',
      { source: 'o/r', blobSha: 'b'.repeat(40), installedAt: 't' },
      provenanceFile,
    )
    forgetProvenance('one', provenanceFile)
    expect(Object.keys(loadProvenance(provenanceFile).file.skills)).toEqual(['two'])
  })

  it('文件不存在是正常状态（还没装过市场技能），不是错误', () => {
    expect(loadProvenance(provenanceFile)).toEqual({ file: { version: 1, skills: {} } })
  })

  it('文件损坏 → 报错且返回空表，不伪装成「没装过」', () => {
    writeFileSync(provenanceFile, '{not json')
    const loaded = loadProvenance(provenanceFile)
    expect(loaded.error).toContain('.provenance.json')
    expect(loaded.file.skills).toEqual({})
  })

  it('畸形条目被丢弃并说明，不拖垮其余条目', () => {
    writeFileSync(
      provenanceFile,
      JSON.stringify({
        version: 1,
        skills: {
          good: { source: 'o/r', blobSha: 'a'.repeat(40), installedAt: 't' },
          bad: { source: 42 },
        },
      }),
    )
    const loaded = loadProvenance(provenanceFile)
    expect(Object.keys(loaded.file.skills)).toEqual(['good'])
    expect(loaded.error).toBeDefined()
  })
})

describe('verifyInstalled', () => {
  it('内容一致 → ok；被改过 → modified；文件没了 → missing', () => {
    const content = '---\nname: demo\ndescription: x\n---\nbody\n'
    const file = join(skillsRoot(), 'demo.SKILL.md')
    writeFileSync(file, content)
    recordProvenance(
      'demo',
      { source: 'o/r', blobSha: blobShaOf(content), installedAt: 't' },
      provenanceFile,
    )
    expect(verifyInstalled(skillsRoot(), provenanceFile).checks).toEqual([
      expect.objectContaining({ name: 'demo', status: 'ok' }),
    ])

    writeFileSync(file, content + 'tampered\n')
    expect(verifyInstalled(skillsRoot(), provenanceFile).checks[0]!.status).toBe('modified')
    expect(verifyInstalled(skillsRoot(), provenanceFile).checks[0]!.actual).toBe(
      blobShaOf(content + 'tampered\n'),
    )

    rmSync(file)
    expect(verifyInstalled(skillsRoot(), provenanceFile).checks[0]!.status).toBe('missing')
  })

  it('也认 .mipham-skill.md 文件名', () => {
    const content = '---\nname: demo\n---\n'
    writeFileSync(join(skillsRoot(), 'demo.mipham-skill.md'), content)
    recordProvenance(
      'demo',
      { source: 'o/r', blobSha: blobShaOf(content), installedAt: 't' },
      provenanceFile,
    )
    expect(verifyInstalled(skillsRoot(), provenanceFile).checks[0]!.status).toBe('ok')
  })

  it('没有记录时返回空清单，同时带回文件错误（如果有）', () => {
    expect(verifyInstalled(skillsRoot(), provenanceFile)).toEqual({ checks: [] })
    writeFileSync(provenanceFile, 'nope')
    expect(verifyInstalled(skillsRoot(), provenanceFile).error).toBeDefined()
  })

  it('把 provenance 里每条记录的来源带出来（报告要能说清是哪来的）', () => {
    const content = 'x'
    writeFileSync(join(skillsRoot(), 'demo.SKILL.md'), content)
    recordProvenance(
      'demo',
      {
        source: 'owner/repo',
        path: 'skills/demo/SKILL.md',
        blobSha: blobShaOf(content),
        installedAt: 't',
      },
      provenanceFile,
    )
    const check = verifyInstalled(skillsRoot(), provenanceFile).checks[0]!
    expect(check.source).toBe('owner/repo')
    expect(check.path).toBe('skills/demo/SKILL.md')
  })
})
