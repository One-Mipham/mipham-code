import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// Isolate from the real ~/.mipham — the registry computes SKILLS_DIR at import.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-skill-install` }
})

// Discovery is covered in marketplace.test.ts; this suite pins what happens
// between "GitHub told us a digest" and "bytes land on disk".
vi.mock('../../src/skills/marketplace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/skills/marketplace')>()
  return {
    ...actual,
    findSkillInMarketplaces: vi.fn(),
    downloadFile: vi.fn(),
  }
})

import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import * as marketplace from '../../src/skills/marketplace'
import { installSkill, removeSkill } from '../../src/skills/registry'
import { blobShaOf, loadProvenance } from '../../src/skills/provenance'

/**
 * 市场安装的完整性闸：
 *  - 下载内容必须与 GitHub tree API 列出的 blob sha 一致，否则**一个字节都不写**；
 *  - 拿不到摘要就不装（不猜、不盲写）；
 *  - 装成功要把来源、路径、摘要记进 `.provenance.json`；
 *  - 卸载要同时清掉溯源记录。
 */

const SKILLS = join(homedir(), '.mipham', 'skills')
const PROVENANCE = join(SKILLS, '.provenance.json')
const CONTENT = '---\nname: prov-demo\ndescription: demo\n---\nbody\n'

function foundWith(blobSha: string | undefined) {
  return {
    name: 'prov-demo',
    description: 'demo',
    source: { owner: 'owner', repo: 'repo' },
    path: 'skills/prov-demo/SKILL.md',
    rawUrl: 'https://raw.githubusercontent.com/owner/repo/HEAD/skills/prov-demo/SKILL.md',
    ...(blobSha !== undefined ? { blobSha } : {}),
  }
}

beforeEach(() => {
  rmSync(homedir(), { recursive: true, force: true })
  vi.mocked(marketplace.findSkillInMarketplaces).mockReset()
  vi.mocked(marketplace.downloadFile).mockReset()
})

afterEach(() => {
  rmSync(homedir(), { recursive: true, force: true })
})

describe('installSkill（市场路径）—— 下载后校验', () => {
  it('内容与 GitHub 列出的 blob sha 一致 ⇒ 写入并记录溯源', async () => {
    const sha = blobShaOf(CONTENT)
    vi.mocked(marketplace.findSkillInMarketplaces).mockResolvedValue(foundWith(sha))
    vi.mocked(marketplace.downloadFile).mockResolvedValue(CONTENT)

    const result = await installSkill('prov-demo')

    expect(result.success).toBe(true)
    expect(readFileSync(join(SKILLS, 'prov-demo.SKILL.md'), 'utf-8')).toBe(CONTENT)
    const prov = loadProvenance(PROVENANCE)
    expect(prov.file.skills['prov-demo']).toMatchObject({
      source: 'owner/repo',
      path: 'skills/prov-demo/SKILL.md',
      blobSha: sha,
    })
    expect(prov.file.skills['prov-demo']!.installedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('内容对不上 ⇒ 拒绝安装，一个字节都不写', async () => {
    vi.mocked(marketplace.findSkillInMarketplaces).mockResolvedValue(foundWith('a'.repeat(40)))
    vi.mocked(marketplace.downloadFile).mockResolvedValue(CONTENT)

    const result = await installSkill('prov-demo')

    expect(result.success).toBe(false)
    expect(result.message).toContain('digest')
    expect(existsSync(join(SKILLS, 'prov-demo.SKILL.md'))).toBe(false)
    expect(loadProvenance(PROVENANCE).file.skills).toEqual({})
  })

  it('GitHub 没给摘要 ⇒ 拒绝（不盲写）', async () => {
    vi.mocked(marketplace.findSkillInMarketplaces).mockResolvedValue(foundWith(undefined))
    vi.mocked(marketplace.downloadFile).mockResolvedValue(CONTENT)

    const result = await installSkill('prov-demo')

    expect(result.success).toBe(false)
    expect(result.message).toContain('digest')
    expect(existsSync(join(SKILLS, 'prov-demo.SKILL.md'))).toBe(false)
  })

  it('卸载同时清掉溯源记录', async () => {
    const sha = blobShaOf(CONTENT)
    vi.mocked(marketplace.findSkillInMarketplaces).mockResolvedValue(foundWith(sha))
    vi.mocked(marketplace.downloadFile).mockResolvedValue(CONTENT)
    expect((await installSkill('prov-demo')).success).toBe(true)

    expect(removeSkill('prov-demo').success).toBe(true)
    expect(loadProvenance(PROVENANCE).file.skills).toEqual({})
  })
})
