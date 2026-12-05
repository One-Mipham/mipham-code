import { describe, it, expect } from 'vitest'
import type { SkillProvenance } from '../../src/skills/provenance'
import type { FetchLike } from '../../src/skills/marketplace'
import { checkUpstream } from '../../src/skills/upstream'

/**
 * 上游漂移复核。
 *
 * provenance 回答「本地这份还是当初装的那份吗」——它拿记录里的摘要在本地重算，不需要
 * 网络。剩下的半个问题是「上游那头的文件变了吗」：不查，用户就永远不知道手里的技能
 * 是否落后于作者的最新版。这里查，并对每一种「查不成」如实分型：网络失败不能读成
 * 「上游没变」，没有可比较对象（URL 安装）也不能读成「已是最新」。
 */

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

const entry = (blobSha: string, path?: string, source = 'owner/repo'): SkillProvenance => ({
  source,
  ...(path !== undefined ? { path } : {}),
  blobSha,
  installedAt: 't',
})

function treeFetch(
  tree: Array<{ path: string; type?: string; sha?: string }>,
  calls?: string[],
): FetchLike {
  return async (url) => {
    calls?.push(url)
    return {
      ok: true,
      status: 200,
      json: async () => ({ tree }),
      text: async () => '',
    }
  }
}

describe('checkUpstream', () => {
  it('同摘要 → current；不同 → changed 并带出上游摘要；不在树里 → gone', async () => {
    const calls: string[] = []
    const checks = await checkUpstream(
      {
        same: entry(SHA_A, 'skills/same/SKILL.md'),
        moved: entry(SHA_A, 'skills/moved/SKILL.md'),
        removed: entry(SHA_A, 'skills/removed/SKILL.md'),
      },
      treeFetch(
        [
          { path: 'skills/same/SKILL.md', type: 'blob', sha: SHA_A },
          { path: 'skills/moved/SKILL.md', type: 'blob', sha: SHA_B },
        ],
        calls,
      ),
    )

    expect(checks).toEqual([
      {
        name: 'moved',
        status: 'changed',
        installedSha: SHA_A,
        upstreamSha: SHA_B,
        source: 'owner/repo',
      },
      { name: 'removed', status: 'gone', installedSha: SHA_A, source: 'owner/repo' },
      {
        name: 'same',
        status: 'current',
        installedSha: SHA_A,
        upstreamSha: SHA_A,
        source: 'owner/repo',
      },
    ])
    // One tree listing per repository, not one per skill.
    expect(calls).toHaveLength(1)
  })

  it('同一仓库列一次；另一个仓库取不到不影响这一个的结果', async () => {
    const good = treeFetch([{ path: 'a/SKILL.md', type: 'blob', sha: SHA_A }])
    const fetchFn: FetchLike = async (url) => {
      if (url.includes('owner/broken')) {
        return { ok: false, status: 403, json: async () => ({}), text: async () => '' }
      }
      return good(url)
    }

    const checks = await checkUpstream(
      {
        fine: entry(SHA_A, 'a/SKILL.md', 'owner/good'),
        broken: entry(SHA_A, 'b/SKILL.md', 'owner/broken'),
      },
      fetchFn,
    )

    expect(checks.find((c) => c.name === 'fine')).toMatchObject({ status: 'current' })
    const broken = checks.find((c) => c.name === 'broken')!
    expect(broken.status).toBe('unreachable')
    expect(broken.detail).toContain('403')
  })

  it('没有可比较对象时给 not-checkable，而不是「已是最新」', async () => {
    const checks = await checkUpstream(
      {
        urlInstall: entry(SHA_A, undefined, 'https://example.com/skill.md'),
        noPath: entry(SHA_A, undefined, 'owner/repo'),
      },
      async () => {
        throw new Error('must not be called')
      },
    )
    expect(checks.map((c) => [c.name, c.status])).toEqual([
      ['noPath', 'not-checkable'],
      ['urlInstall', 'not-checkable'],
    ])
    expect(checks[0]!.detail).toContain('path')
    expect(checks[1]!.detail).toContain('not a GitHub owner/repo')
  })

  it('listing 里某条没有摘要 → unreachable 并说清缺的是什么', async () => {
    const checks = await checkUpstream(
      { demo: entry(SHA_A, 'skills/demo/SKILL.md') },
      treeFetch([{ path: 'skills/demo/SKILL.md', type: 'blob' }]),
    )
    expect(checks[0]).toMatchObject({ name: 'demo', status: 'unreachable' })
    expect(checks[0]!.detail).toContain('digest')
  })
})
