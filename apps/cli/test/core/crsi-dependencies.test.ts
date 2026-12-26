/**
 * 依赖图上的协同更新提醒（arXiv 2611 §9.2 Table 6）核心测试：
 * skill 指纹、依赖边解析（rubric→skill / rule→skill）、基线台账、陈旧检测、
 * sync / rebaseline 写侧与渲染。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BehavioralRubric } from '../../src/core/crsi-rubrics'
import {
  appendDependencySnapshots,
  buildDependencyReport,
  collectDependencySkillFiles,
  dependencySnapshotsPath,
  findDependencyRepoRoot,
  fingerprintSkill,
  readDependencySnapshots,
  rebaselineDependency,
  renderDependencyReport,
  renderDependencyStats,
  resolveDependencySelector,
  syncDependencySnapshots,
  type DependencySnapshot,
  type DependencySources,
} from '../../src/core/crsi-dependencies'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempDir(prefix = 'crsi-deps-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function skillContent(version: string | undefined, body: string): string {
  return `---\nname: demo-skill\ndescription: demo\n${version ? `version: ${version}\n` : ''}---\n${body}`
}

const BASE_BODY = '# Demo\n\nDo the first thing.\nDo the second thing.\n\n```\ncode sample\n```\n'
const RULE_BODY = `${BASE_BODY}\nReference managed-rule-a here.\n`

function rubric(overrides: Partial<BehavioralRubric> = {}): BehavioralRubric {
  return {
    id: 'rubric-aaaa1111bbbb',
    skillName: 'demo-skill',
    desiredBehavior: 'do demo things',
    applicableContext: 'demo context',
    boundaryConstraints: [],
    evidenceRefs: [],
    realizations: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

function baseSources(overrides: Partial<DependencySources> = {}): DependencySources {
  return {
    skillFiles: [
      {
        filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md',
        content: skillContent('1.0.0', RULE_BODY),
      },
    ],
    rubrics: [rubric()],
    rules: [
      { id: 'managed-rule-a', title: 'Bash/exec' },
      { id: 'managed-rule-unused', title: 'Unused' },
    ],
    snapshots: [],
    ...overrides,
  }
}

/** 去掉显式 snapshots 字段，让 sync/rebaseline 从路径读台账。 */
function pathSources(overrides: Partial<DependencySources> = {}): DependencySources {
  const { snapshots: _omit, ...rest } = baseSources(overrides)
  return rest
}

describe('skill fingerprint', () => {
  it('记录 frontmatter version、条款数与确定性摘要，忽略标题与围栏代码', () => {
    const fp = fingerprintSkill(
      'apps/cli/skills/standard/demo-skill.SKILL.md',
      skillContent('1.2.3', BASE_BODY),
    )
    expect(fp.skillName).toBe('demo-skill')
    expect(fp.version).toBe('1.2.3')
    expect(fp.clauseCount).toBe(2)
    expect(fp.clauseDigest).toMatch(/^[0-9a-f]{16}$/)
    expect(fp.contentHash).toMatch(/^[0-9a-f]{16}$/)

    // 围栏代码块内容变化不影响条款摘要，但影响整体内容哈希
    const codeChanged = fingerprintSkill(
      'apps/cli/skills/standard/demo-skill.SKILL.md',
      skillContent('1.2.3', BASE_BODY.replace('code sample', 'other code')),
    )
    expect(codeChanged.clauseDigest).toBe(fp.clauseDigest)
    expect(codeChanged.contentHash).not.toBe(fp.contentHash)

    // 标题变化不影响条款摘要
    const headingChanged = fingerprintSkill(
      'apps/cli/skills/standard/demo-skill.SKILL.md',
      skillContent('1.2.3', BASE_BODY.replace('# Demo', '# Renamed')),
    )
    expect(headingChanged.clauseDigest).toBe(fp.clauseDigest)
  })

  it('无 version 字段时不写 version', () => {
    const fp = fingerprintSkill(
      'apps/cli/skills/standard/demo-skill.SKILL.md',
      skillContent(undefined, BASE_BODY),
    )
    expect('version' in fp).toBe(false)
  })
})

describe('仓库根与内置 skill 收集', () => {
  it('collectDependencySkillFiles 只收 standard/*.SKILL.md 与 mipham/*.mipham-skill.md', () => {
    const root = tempDir()
    mkdirSync(join(root, 'apps/cli/skills/standard'), { recursive: true })
    mkdirSync(join(root, 'apps/cli/skills/mipham'), { recursive: true })
    writeFileSync(join(root, 'apps/cli/skills/standard/b.SKILL.md'), 'B')
    writeFileSync(join(root, 'apps/cli/skills/standard/a.SKILL.md'), 'A')
    writeFileSync(join(root, 'apps/cli/skills/standard/ignore.md'), 'X')
    writeFileSync(join(root, 'apps/cli/skills/mipham/m.mipham-skill.md'), 'M')

    const files = collectDependencySkillFiles(root)
    expect(files.map((f) => f.filePath)).toEqual([
      'apps/cli/skills/standard/a.SKILL.md',
      'apps/cli/skills/standard/b.SKILL.md',
      'apps/cli/skills/mipham/m.mipham-skill.md',
    ])
    expect(files.map((f) => f.content)).toEqual(['A', 'B', 'M'])
  })

  it('findDependencyRepoRoot 从子目录向上找到含 apps/cli/skills 的根；找不到返回 null', () => {
    const root = tempDir()
    mkdirSync(join(root, 'apps/cli/skills/standard'), { recursive: true })
    const nested = join(root, 'apps/cli/src/core')
    mkdirSync(nested, { recursive: true })
    expect(findDependencyRepoRoot(nested)).toBe(root)
    const empty = tempDir('crsi-deps-empty-')
    expect(findDependencyRepoRoot(empty)).toBeNull()
  })
})

describe('依赖图解析与状态', () => {
  it('rubric 经 skillName 建边；rule 只在 skill 正文显式提到 rule id 时建边', () => {
    const sources = baseSources({
      skillFiles: [
        {
          filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md',
          content: skillContent('1.0.0', `${BASE_BODY}\n见 managed-rule-a 的说明。\n`),
        },
      ],
    })
    const report = buildDependencyReport(sources)
    const byId = new Map(report.rows.map((r) => [r.entityId, r]))
    expect(byId.get('rubric-aaaa1111bbbb')!.status).toBe('unbaselined')
    expect(byId.get('rubric-aaaa1111bbbb')!.skillNames).toEqual(['demo-skill'])
    expect(byId.get('managed-rule-a')!.status).toBe('unbaselined')
    expect(byId.get('managed-rule-a')!.skillNames).toEqual(['demo-skill'])
    expect(byId.get('managed-rule-unused')!.status).toBe('no-dependency')
    expect(report.summary).toMatchObject({ unbaselined: 2, noDependency: 1, total: 3 })
  })

  it('rubric 的 applicableContext 里写 skill 路径也能建边；缺失 skill 记 missing-skill', () => {
    const report = buildDependencyReport(
      baseSources({
        rubrics: [
          rubric({
            id: 'rubric-path',
            skillName: '',
            applicableContext: '先读 apps/cli/skills/standard/demo-skill.SKILL.md 再动手。',
          }),
          rubric({ id: 'rubric-missing', skillName: 'not-there' }),
          rubric({
            id: 'rubric-both',
            skillName: 'not-there',
            applicableContext: 'apps/cli/skills/standard/demo-skill.SKILL.md',
          }),
        ],
      }),
    )
    const byId = new Map(report.rows.map((r) => [r.entityId, r]))
    expect(byId.get('rubric-path')!.status).toBe('unbaselined')
    expect(byId.get('rubric-path')!.skillNames).toEqual(['demo-skill'])
    expect(byId.get('rubric-missing')!.status).toBe('missing-skill')
    expect(byId.get('rubric-both')!.status).toBe('missing-skill')
    expect(byId.get('rubric-both')!.skillNames).toContain('demo-skill')
    expect(byId.get('rubric-both')!.skillNames).toContain('not-there')
  })

  it('基线一致 ⇒ current；version / 条款 / 内容任一变化 ⇒ dependency-changed（依赖已变待复验）', () => {
    const initial = baseSources()
    const sync = syncDependencySnapshots(initial, {
      now: '2026-12-26T00:00:00.000Z',
      path: join(tempDir(), 'snap.jsonl'),
    })
    expect(sync.observed).toBe(2) // rubric + managed-rule-a
    expect(sync.untracked).toBe(1) // managed-rule-unused
    expect(sync.written).toBe(true)

    const baseline = fingerprintSkill(
      'apps/cli/skills/standard/demo-skill.SKILL.md',
      skillContent('1.0.0', RULE_BODY),
    )
    const snapshots: DependencySnapshot[] = [
      {
        at: '2026-12-26T00:00:00.000Z',
        entityKind: 'rubric',
        entityId: 'rubric-aaaa1111bbbb',
        title: 'do demo things',
        deps: [baseline],
      },
      {
        at: '2026-12-26T00:00:00.000Z',
        entityKind: 'rule',
        entityId: 'managed-rule-a',
        title: 'Bash/exec',
        deps: [baseline],
      },
    ]
    const current = buildDependencyReport({
      ...baseSources(),
      snapshots,
    })
    expect(current.summary.current).toBe(2)
    expect(current.summary.dependencyChanged).toBe(0)

    const changed = buildDependencyReport({
      ...baseSources({
        skillFiles: [
          {
            filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md',
            content: skillContent('1.1.0', `${BASE_BODY}\nDo a third thing.\nmanaged-rule-a\n`),
          },
        ],
      }),
      snapshots,
    })
    const row = changed.rows.find((r) => r.entityId === 'rubric-aaaa1111bbbb')!
    expect(row.status).toBe('dependency-changed')
    expect(row.changes[0]).toMatchObject({
      skillName: 'demo-skill',
      versionBefore: '1.0.0',
      versionAfter: '1.1.0',
      versionChanged: true,
      clausesBefore: 3,
      clausesAfter: 4,
      clauseDigestChanged: true,
      contentHashChanged: true,
    })
    expect(changed.summary.dependencyChanged).toBeGreaterThanOrEqual(1)
  })

  it('依赖新增 / 依赖消失都算 dependency-changed', () => {
    const baseline: DependencySnapshot = {
      at: '2026-12-26T00:00:00.000Z',
      entityKind: 'rule',
      entityId: 'managed-rule-a',
      title: 'Bash/exec',
      deps: [fingerprintSkill('apps/cli/skills/standard/demo-skill.SKILL.md', '无引用')],
    }
    // 规则 id 从 skill 正文消失 ⇒ 依赖消失
    const removed = buildDependencyReport({
      ...baseSources({
        skillFiles: [
          { filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md', content: '没有引用' },
          { filePath: 'apps/cli/skills/standard/other.SKILL.md', content: 'managed-rule-a' },
        ],
      }),
      snapshots: [baseline],
    })
    const removedRow = removed.rows.find((r) => r.entityId === 'managed-rule-a')!
    expect(removedRow.status).toBe('dependency-changed')
    expect(removedRow.changes.some((c) => c.dependencyMissingAfter)).toBe(true)
    expect(removedRow.changes.some((c) => c.dependencyAdded)).toBe(true)
  })

  it('skill 依赖重名多文件时创建多条依赖边（任一变化即陈旧）', () => {
    const report = buildDependencyReport(
      baseSources({
        skillFiles: [
          {
            filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md',
            content: skillContent('1.0.0', BASE_BODY),
          },
          {
            filePath: 'apps/cli/skills/mipham/demo-skill.mipham-skill.md',
            content: skillContent('2.0.0', BASE_BODY),
          },
        ],
      }),
    )
    const row = report.rows.find((r) => r.entityId === 'rubric-aaaa1111bbbb')!
    expect(row.skillNames).toEqual(['demo-skill', 'demo-skill'])
  })

  it('条款行提取处理 CRLF 与 BOM', () => {
    const content = '\uFEFF---\nname: x\n---\r\n# H\r\nLine one\r\nLine two\r\n'
    const fp = fingerprintSkill('apps/cli/skills/standard/x.SKILL.md', content)
    expect(fp.clauseCount).toBe(2)
  })
})

describe('基线台账读/写与 sync', () => {
  it('appendDependencySnapshots 写 0600 台账；readDependencySnapshots 跳过坏行并容忍空文件', () => {
    const dir = tempDir()
    const path = join(dir, 'dependency-snapshots.jsonl')
    expect(readDependencySnapshots(path)).toEqual([])
    expect(appendDependencySnapshots([], path)).toBe(true)
    expect(readDependencySnapshots(path)).toEqual([])

    const fp = fingerprintSkill(
      'apps/cli/skills/standard/demo-skill.SKILL.md',
      skillContent('1.0.0', RULE_BODY),
    )
    const snap: DependencySnapshot = {
      at: '2026-12-26T00:00:00.000Z',
      entityKind: 'rubric',
      entityId: 'rubric-1',
      title: 't',
      deps: [fp],
      reason: 'manual check',
    }
    expect(appendDependencySnapshots([snap], path)).toBe(true)
    // 追加一条坏行与一条合法行
    writeFileSync(
      path,
      readFileSync(path, 'utf-8') +
        '{broken json\n' +
        JSON.stringify({ ...snap, at: '2026-12-27T00:00:00.000Z' }) +
        '\n',
    )
    expect(readDependencySnapshots(path)).toHaveLength(2)
    expect(readDependencySnapshots(path)[1]!.at).toBe('2026-12-27T00:00:00.000Z')
  })

  it('sync 只为无基线实体建基线；skill 变化后不覆盖已变实体；再次 sync 幂等', () => {
    const dir = tempDir()
    const path = join(dir, 'dependency-snapshots.jsonl')
    const first = syncDependencySnapshots(pathSources(), { now: '2026-12-26T00:00:00.000Z', path })
    expect(first).toMatchObject({
      observed: 2,
      unchanged: 0,
      changed: 0,
      untracked: 1,
      missingSkill: 0,
      written: true,
    })
    expect(readDependencySnapshots(path)).toHaveLength(2)

    const second = syncDependencySnapshots(pathSources(), { now: '2026-12-26T01:00:00.000Z', path })
    expect(second).toMatchObject({ observed: 0, unchanged: 2, changed: 0, written: true })
    expect(readDependencySnapshots(path)).toHaveLength(2)

    const changedSources = pathSources({
      skillFiles: [
        {
          filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md',
          content: skillContent('2.0.0', RULE_BODY),
        },
      ],
    })
    const third = syncDependencySnapshots(changedSources, { now: '2026-12-26T02:00:00.000Z', path })
    expect(third).toMatchObject({ observed: 0, unchanged: 0, changed: 2, written: true })
    expect(readDependencySnapshots(path)).toHaveLength(2) // 不覆盖已变实体

    // 新出现的未基线实体才写
    const extended = changedSources
    extended.rules = [...(changedSources.rules ?? []), { id: 'managed-rule-b', title: 'B' }]
    extended.skillFiles = [
      {
        filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md',
        content: skillContent('2.0.0', `${BASE_BODY}\nmanaged-rule-b\n`),
      },
    ]
    const fourth = syncDependencySnapshots(extended, { now: '2026-12-26T03:00:00.000Z', path })
    expect(fourth.observed).toBe(1)
    expect(fourth.changed).toBe(2)
    expect(readDependencySnapshots(path)).toHaveLength(3)
  })

  it('sync 跳过 missing-skill 与无依赖实体，不写基线', () => {
    const dir = tempDir()
    const path = join(dir, 'snap.jsonl')
    const result = syncDependencySnapshots(
      {
        skillFiles: [],
        rubrics: [rubric({ id: 'r-missing', skillName: 'gone' })],
        rules: [{ id: 'rule-x' }],
      },
      { path },
    )
    expect(result).toMatchObject({
      observed: 0,
      unchanged: 0,
      changed: 0,
      untracked: 1,
      missingSkill: 1,
    })
    expect(readDependencySnapshots(path)).toEqual([])
  })

  it('多基线取最新一条（不依赖台账顺序时按 at 比较）', () => {
    const fp = fingerprintSkill(
      'apps/cli/skills/standard/demo-skill.SKILL.md',
      skillContent('1.0.0', RULE_BODY),
    )
    const snapshots: DependencySnapshot[] = [
      {
        at: '2026-12-26T00:00:00.000Z',
        entityKind: 'rubric',
        entityId: 'rubric-aaaa1111bbbb',
        title: 't',
        deps: [fp],
      },
      {
        at: '2026-12-25T00:00:00.000Z',
        entityKind: 'rubric',
        entityId: 'rubric-aaaa1111bbbb',
        title: 't',
        deps: [],
      },
    ]
    const report = buildDependencyReport({ ...baseSources(), snapshots })
    expect(report.rows.find((r) => r.entityId === 'rubric-aaaa1111bbbb')!.status).toBe('current')
  })
})

describe('selectors 与 rebaseline', () => {
  it('支持 kind:id、完整 id、唯一前缀 ≥4；短前缀/歧义/未知报错', () => {
    const rows = buildDependencyReport(baseSources()).rows
    expect(resolveDependencySelector(rows, 'rubric:rubric-aaaa1111bbbb')).toMatchObject({
      ok: true,
    })
    expect(resolveDependencySelector(rows, 'rubric-aaaa1111bbbb')).toMatchObject({ ok: true })
    expect(resolveDependencySelector(rows, 'rubric-aaaa')).toMatchObject({ ok: true })
    expect(resolveDependencySelector(rows, 'rubric:aaaa')).toMatchObject({ ok: false })
    expect(resolveDependencySelector(rows, 'abcd')).toMatchObject({ ok: false })
    expect(resolveDependencySelector(rows, '')).toMatchObject({ ok: false })
    expect(resolveDependencySelector(rows, 'nope')).toMatchObject({ ok: false })
  })

  it('前缀匹配多个实体报歧义', () => {
    const rows = buildDependencyReport({
      ...baseSources({
        rubrics: [
          rubric({ id: 'rubric-aaaa1111bbbb', skillName: 'demo-skill' }),
          rubric({ id: 'rubric-aaaa2222cccc', skillName: 'demo-skill', desiredBehavior: 'second' }),
        ],
      }),
    }).rows
    const res = resolveDependencySelector(rows, 'rubric-aaaa')
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('匹配多个实体')
  })

  it('rebaseline 追加新基线后恢复 current，并保留 reason；无依赖/缺失 skill 拒绝', () => {
    const dir = tempDir()
    const path = join(dir, 'snap.jsonl')
    const changed = baseSources({
      skillFiles: [
        {
          filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md',
          content: skillContent('2.0.0', RULE_BODY),
        },
      ],
    })
    syncDependencySnapshots(
      pathSources({
        skillFiles: [
          {
            filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md',
            content: skillContent('2.0.0', RULE_BODY),
          },
        ],
      }),
      { now: '2026-12-25T00:00:00.000Z', path },
    )
    // 首次 sync 已用当前内容建基线，为制造陈旧，先改写基线版本
    const snapped = readDependencySnapshots(path).map((s) => ({
      ...s,
      deps: s.deps.map((d) => ({
        ...d,
        version: '1.0.0',
        clauseDigest: 'olddigest0000000',
        contentHash: 'oldhash000000000',
      })),
    }))
    writeFileSync(path, snapped.map((s) => JSON.stringify(s)).join('\n') + '\n')

    const stale = buildDependencyReport({ ...changed, snapshots: readDependencySnapshots(path) })
    expect(stale.rows.find((r) => r.entityId === 'rubric-aaaa1111bbbb')!.status).toBe(
      'dependency-changed',
    )

    const done = rebaselineDependency(
      'rubric-aaaa1111',
      { ...changed, snapshots: readDependencySnapshots(path) },
      {
        now: '2026-12-27T00:00:00.000Z',
        path,
        reason: '人工复验条款仍适用',
      },
    )
    expect(done.ok).toBe(true)
    const latest = readDependencySnapshots(path)
    const after = buildDependencyReport({ ...changed, snapshots: latest })
    const row = after.rows.find((r) => r.entityId === 'rubric-aaaa1111bbbb')!
    expect(row.status).toBe('current')
    expect(row.baselineAt).toBe('2026-12-27T00:00:00.000Z')
    const lastSnap = latest[latest.length - 1]!
    expect(lastSnap.reason).toBe('人工复验条款仍适用')

    // 不存在的实体
    expect(rebaselineDependency('nope', { ...changed, snapshots: latest }, { path }).ok).toBe(false)
    // missing-skill 实体
    const missingSources = baseSources({
      rubrics: [rubric({ id: 'r-miss', skillName: 'gone' })],
      rules: [],
    })
    const miss = rebaselineDependency('r-miss', { ...missingSources, snapshots: [] }, { path })
    expect(miss).toMatchObject({ ok: false })
    // 无依赖实体
    const noDepSources = baseSources({ rubrics: [], rules: [{ id: 'unused' }] })
    expect(
      rebaselineDependency('unused', { ...noDepSources, snapshots: [] }, { path }),
    ).toMatchObject({ ok: false })
  })

  it('rebaseline 写台账失败（路径是目录）返回错误', () => {
    const dir = tempDir()
    const path = join(dir, 'as-dir')
    mkdirSync(path)
    const res = rebaselineDependency('rubric-aaaa1111bbbb', baseSources(), { path })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('未写入')
  })
})

describe('渲染', () => {
  it('报告与 stats 用「依赖已变待复验」措辞，并标明未测得', () => {
    const changed = baseSources({
      skillFiles: [
        {
          filePath: 'apps/cli/skills/standard/demo-skill.SKILL.md',
          content: skillContent('2.0.0', `${BASE_BODY}\n新条款\n`),
        },
      ],
      snapshots: [
        {
          at: '2026-12-26T00:00:00.000Z',
          entityKind: 'rubric',
          entityId: 'rubric-aaaa1111bbbb',
          title: 'do demo things',
          deps: [
            fingerprintSkill(
              'apps/cli/skills/standard/demo-skill.SKILL.md',
              skillContent('1.0.0', BASE_BODY),
            ),
          ],
        },
      ],
    })
    const report = buildDependencyReport(changed)
    const reportText = renderDependencyReport(report)
    expect(reportText).toContain('依赖新鲜度 / 协同更新提醒')
    expect(reportText).toContain('依赖已变待复验')
    expect(reportText).toContain('version 1.0.0 → 2.0.0')
    expect(reportText).toContain('无 skill 依赖（未测得）')

    const statsText = renderDependencyStats(report)
    expect(statsText).toContain('### 依赖新鲜度 / 协同更新提醒（只读 · 未判定）')
    expect(statsText).toContain('依赖已变待复验')
    expect(statsText).toContain('未建基线')
  })

  it('无陈旧条目时 stats 报未测得计数并提示 --sync', () => {
    const report = buildDependencyReport(baseSources())
    const statsText = renderDependencyStats(report)
    expect(statsText).toContain('当前无「依赖已变待复验」条目')
    expect(statsText).toContain('未建基线 2 条 = 未测得')
    expect(statsText).toContain('/crsi dependencies --sync')
  })

  it('超过 limit 时显式给出省略条数', () => {
    const report = buildDependencyReport(baseSources())
    const text = renderDependencyReport(report, 1)
    expect(text).toContain('另有 2 条未列出')
  })

  it('dependencySnapshotsPath 指向 ~/.mipham/crsi/dependency-snapshots.jsonl', () => {
    expect(dependencySnapshotsPath()).toMatch(/\/\.mipham\/crsi\/dependency-snapshots\.jsonl$/)
  })
})
