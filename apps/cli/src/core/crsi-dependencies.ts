/**
 * 依赖图上的协同更新提醒（论文 arXiv 2611 §9.2 / Table 6，只读报告 + 显式基线写侧）。
 *
 * §9.2：一个组件的变化会改变另一个组件的构造或用法；协同更新取决于**真实依赖**，
 * 不是「同处一个系统就必须一起改」。这里把保留经验库里的 rule / rubric 依赖的
 * skill 版本与条款做成一张显式依赖图：
 *   - **rubric → skill**：`rubric.skillName`（或 `applicableContext` 里出现的
 *     `apps/cli/skills/.../*.SKILL.md` 路径）指向的 skill；
 *   - **rule → skill**：skill 正文显式引用受管理规则 id（`rule.id`）时建立边；
 *     无引用 ⇒ 无已知 skill 依赖（未测得 ≠ 无依赖）。
 *
 * 基线快照 append-only 落 `~/.mipham/crsi/dependency-snapshots.jsonl`（0600）：
 * 每个实体记录依赖 skill 的 `version` / `contentHash` / `clauseDigest` / `clauseCount`。
 * 读取侧把当前 skill 文件与最新基线比较：
 *   - `current`：全部依赖一致；
 *   - `dependency-changed`：version / 条款 / 内容任一变化 ⇒ 标「依赖已变待复验」；
 *   - `unbaselined`：有依赖但还没基线（未测得，不当作一致）；
 *   - `missing-skill`：依赖的 skill 文件不在（未测得）；
 *   - `no-dependency`：没有已知 skill 依赖（未测得）。
 * `--sync` 只为无基线的实体建立基线，**不覆盖**已变实体（必须人复验后 `--rebaseline`）。
 * 只读诊断，不进任何 verdict / 闸门 / 试用期 / 合并；不改 rubric 或规则。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { miphamHome } from './paths'
import { appendRegularFileSync, readRegularFileSync } from '../shared/regular-file'
import { readRubrics, type BehavioralRubric } from './crsi-rubrics'
import { MANAGED_RULES } from './crsi-managed-rules'

export type DependencyEntityKind = 'rule' | 'rubric'

export interface DependencySkillFile {
  filePath: string
  content: string
}

export interface DependencyRuleInput {
  id: string
  title?: string
}

export interface DependencyFingerprint {
  skillName: string
  filePath: string
  version?: string
  contentHash: string
  clauseCount: number
  clauseDigest: string
}

export interface DependencySnapshot {
  at: string
  entityKind: DependencyEntityKind
  entityId: string
  title: string
  deps: DependencyFingerprint[]
  reason?: string
}

export type DependencyStatus =
  'current' | 'dependency-changed' | 'unbaselined' | 'missing-skill' | 'no-dependency'

export interface DependencyChange {
  skillName: string
  filePath?: string
  versionBefore?: string
  versionAfter?: string
  versionChanged: boolean
  clausesBefore?: number
  clausesAfter?: number
  clauseDigestChanged: boolean | null
  contentHashChanged: boolean | null
  dependencyAdded?: boolean
  dependencyMissingAfter?: boolean
}

export interface DependencyRow {
  entityKind: DependencyEntityKind
  entityId: string
  title: string
  status: DependencyStatus
  skillNames: string[]
  baselineAt?: string
  changes: DependencyChange[]
}

export interface DependencySummaryCounts {
  current: number
  dependencyChanged: number
  unbaselined: number
  missingSkill: number
  noDependency: number
  total: number
}

export interface DependencyReport {
  rows: DependencyRow[]
  summary: DependencySummaryCounts
}

export interface DependencySources {
  root?: string
  skillFiles?: DependencySkillFile[]
  rubrics?: BehavioralRubric[]
  rules?: DependencyRuleInput[]
  snapshots?: DependencySnapshot[]
}

function sha16(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)
}

function skillNameOfPath(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop() ?? filePath
  return base.replace(/\.(?:mipham-skill|SKILL)\.md$/i, '')
}

function stripFrontmatter(content: string): string {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const match = normalized.match(/^---\n[\s\S]*?\n---\n([\s\S]*)$/)
  return match ? match[1]! : normalized
}

function skillVersion(content: string): string | undefined {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const fm = normalized.match(/^---\n([\s\S]*?)\n---\n/)
  if (!fm) return undefined
  const vm = fm[1]!.match(/^version:\s*['"]?([^'"\n]+?)['"]?\s*$/m)
  return vm?.[1]?.trim() || undefined
}

/** 条款行：正文（去 frontmatter）里去掉围栏代码块与标题后的非空行（trim 后）。 */
function clauseLines(content: string): string[] {
  const lines: string[] = []
  let inFence = false
  for (const raw of stripFrontmatter(content).split('\n')) {
    const trimmed = raw.trim()
    if (/^```/.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    if (!trimmed || trimmed.startsWith('#')) continue
    lines.push(trimmed)
  }
  return lines
}

export function fingerprintSkill(
  filePath: string,
  content: string,
  skillName = skillNameOfPath(filePath),
): DependencyFingerprint {
  const version = skillVersion(content)
  const clauses = clauseLines(content)
  return {
    skillName,
    filePath,
    ...(version ? { version } : {}),
    contentHash: sha16(content),
    clauseCount: clauses.length,
    clauseDigest: sha16(clauses.join('\n')),
  }
}

/** 收集仓库内置 skill 文件内容（standard / mipham 两目录）。 */
export function collectDependencySkillFiles(root: string): DependencySkillFile[] {
  const files: DependencySkillFile[] = []
  for (const [dir, ext] of [
    ['standard', '.SKILL.md'],
    ['mipham', '.mipham-skill.md'],
  ] as const) {
    const fullDir = join(root, 'apps', 'cli', 'skills', dir)
    let entries: string[] = []
    try {
      entries = readdirSync(fullDir)
    } catch {
      continue
    }
    for (const entry of entries.sort()) {
      if (!entry.endsWith(ext)) continue
      const filePath = `apps/cli/skills/${dir}/${entry}`
      try {
        files.push({ filePath, content: readFileSync(join(fullDir, entry), 'utf-8') })
      } catch {
        // 读不了的 skill 不入图（未测得 ≠ 无依赖）
      }
    }
  }
  return files
}

/** 从 startDir 向上找含 `apps/cli/skills` 的仓库根；找不到返回 null。 */
export function findDependencyRepoRoot(startDir: string): string | null {
  let dir = startDir
  for (;;) {
    if (existsSync(join(dir, 'apps', 'cli', 'skills'))) return dir
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

// ── 基线台账 ──

export function dependencySnapshotsPath(): string {
  return miphamHome('crsi', 'dependency-snapshots.jsonl')
}

function parseDep(raw: unknown): DependencyFingerprint | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (typeof o.skillName !== 'string' || !o.skillName) return null
  if (typeof o.filePath !== 'string' || !o.filePath) return null
  if (typeof o.contentHash !== 'string' || !o.contentHash) return null
  if (typeof o.clauseDigest !== 'string' || !o.clauseDigest) return null
  if (typeof o.clauseCount !== 'number' || !Number.isFinite(o.clauseCount)) return null
  return {
    skillName: o.skillName,
    filePath: o.filePath,
    ...(typeof o.version === 'string' && o.version ? { version: o.version } : {}),
    contentHash: o.contentHash,
    clauseCount: o.clauseCount,
    clauseDigest: o.clauseDigest,
  }
}

function parseSnapshot(raw: unknown): DependencySnapshot | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (typeof o.at !== 'string' || !o.at) return null
  if (o.entityKind !== 'rule' && o.entityKind !== 'rubric') return null
  if (typeof o.entityId !== 'string' || !o.entityId) return null
  if (typeof o.title !== 'string' || !o.title) return null
  if (!Array.isArray(o.deps)) return null
  const deps = o.deps.map(parseDep).filter((d): d is DependencyFingerprint => d !== null)
  if (deps.length !== o.deps.length) return null
  return {
    at: o.at,
    entityKind: o.entityKind,
    entityId: o.entityId,
    title: o.title,
    deps,
    ...(typeof o.reason === 'string' && o.reason ? { reason: o.reason } : {}),
  }
}

/** 读基线台账；坏行跳过（与其它台账同一容错口径）。 */
export function readDependencySnapshots(path = dependencySnapshotsPath()): DependencySnapshot[] {
  const raw = readRegularFileSync(path)
  if (!raw) return []
  const out: DependencySnapshot[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = parseSnapshot(JSON.parse(trimmed))
      if (parsed) out.push(parsed)
    } catch {
      // 坏行跳过
    }
  }
  return out
}

/** 追加快照（0600）。空列表视为成功；路径不是普通文件时返回 false。 */
export function appendDependencySnapshots(
  snapshots: readonly DependencySnapshot[],
  path = dependencySnapshotsPath(),
): boolean {
  if (snapshots.length === 0) return true
  return appendRegularFileSync(path, snapshots.map((s) => JSON.stringify(s)).join('\n') + '\n', {
    mode: 0o600,
  })
}

function latestSnapshots(
  snapshots: readonly DependencySnapshot[],
): Map<string, DependencySnapshot> {
  const out = new Map<string, DependencySnapshot>()
  for (const s of snapshots) {
    const key = `${s.entityKind}:${s.entityId}`
    const prev = out.get(key)
    if (!prev || s.at >= prev.at) out.set(key, s)
  }
  return out
}

// ── 依赖图解析 ──

interface EntityDependencyState {
  entityKind: DependencyEntityKind
  entityId: string
  title: string
  current: DependencyFingerprint[]
  missingSkillNames: string[]
}

const SKILL_PATH_RE = /apps\/cli\/skills\/[^\s`'"，。；;（）()]+?\.(?:SKILL|mipham-skill)\.md/g

function skillRefsFromContext(context: string): string[] {
  const names = new Set<string>()
  for (const match of context.matchAll(SKILL_PATH_RE)) {
    names.add(skillNameOfPath(match[0]))
  }
  return [...names]
}

function resolveEntityDependencies(sources: DependencySources): EntityDependencyState[] {
  const skillFiles =
    sources.skillFiles ?? collectDependencySkillFiles(sources.root ?? process.cwd())
  const rubrics = sources.rubrics ?? readRubrics()
  const rules =
    sources.rules ?? MANAGED_RULES.map((r) => ({ id: r.id, title: `${r.toolName}/${r.category}` }))

  const byPath = new Map<string, DependencySkillFile>()
  const byName = new Map<string, DependencySkillFile[]>()
  for (const file of skillFiles) {
    byPath.set(file.filePath, file)
    const name = skillNameOfPath(file.filePath)
    const list = byName.get(name) ?? []
    list.push(file)
    byName.set(name, list)
  }

  const out: EntityDependencyState[] = []

  for (const rubric of rubrics) {
    const names = new Set<string>()
    if (rubric.skillName?.trim()) names.add(rubric.skillName.trim())
    for (const ref of skillRefsFromContext(rubric.applicableContext ?? '')) names.add(ref)
    const current: DependencyFingerprint[] = []
    const missing: string[] = []
    const seenPaths = new Set<string>()
    for (const name of [...names].sort()) {
      const files = byName.get(name) ?? []
      if (files.length === 0) {
        missing.push(name)
        continue
      }
      for (const file of files) {
        if (seenPaths.has(file.filePath)) continue
        seenPaths.add(file.filePath)
        current.push(fingerprintSkill(file.filePath, file.content, name))
      }
    }
    out.push({
      entityKind: 'rubric',
      entityId: rubric.id,
      title: rubric.desiredBehavior,
      current,
      missingSkillNames: missing,
    })
  }

  for (const rule of rules) {
    const current: DependencyFingerprint[] = []
    for (const file of skillFiles) {
      if (!file.content.includes(rule.id)) continue
      current.push(fingerprintSkill(file.filePath, file.content))
    }
    out.push({
      entityKind: 'rule',
      entityId: rule.id,
      title: rule.title ?? rule.id,
      current,
      missingSkillNames: [],
    })
  }

  return out
}

function depKey(d: Pick<DependencyFingerprint, 'skillName' | 'filePath'>): string {
  return `${d.skillName}\0${d.filePath}`
}

function compareDependencies(
  current: readonly DependencyFingerprint[],
  baseline: readonly DependencyFingerprint[],
): DependencyChange[] {
  const changes: DependencyChange[] = []
  const currentByKey = new Map(current.map((d) => [depKey(d), d] as const))

  for (const before of baseline) {
    const key = depKey(before)
    const after = currentByKey.get(key)
    if (!after) {
      // 同 skillName 但路径变了？按名字再找一次。
      const byName = current.find((d) => d.skillName === before.skillName)
      if (byName) {
        changes.push({
          skillName: byName.skillName,
          filePath: byName.filePath,
          ...(before.version ? { versionBefore: before.version } : {}),
          ...(byName.version ? { versionAfter: byName.version } : {}),
          versionChanged: (before.version ?? '') !== (byName.version ?? ''),
          clausesBefore: before.clauseCount,
          clausesAfter: byName.clauseCount,
          clauseDigestChanged: before.clauseDigest !== byName.clauseDigest,
          contentHashChanged: before.contentHash !== byName.contentHash,
        })
        currentByKey.delete(depKey(byName))
        continue
      }
      changes.push({
        skillName: before.skillName,
        filePath: before.filePath,
        ...(before.version ? { versionBefore: before.version } : {}),
        versionChanged: false,
        clausesBefore: before.clauseCount,
        clauseDigestChanged: null,
        contentHashChanged: null,
        dependencyMissingAfter: true,
      })
      continue
    }
    currentByKey.delete(key)
    changes.push({
      skillName: after.skillName,
      filePath: after.filePath,
      ...(before.version ? { versionBefore: before.version } : {}),
      ...(after.version ? { versionAfter: after.version } : {}),
      versionChanged: (before.version ?? '') !== (after.version ?? ''),
      clausesBefore: before.clauseCount,
      clausesAfter: after.clauseCount,
      clauseDigestChanged: before.clauseDigest !== after.clauseDigest,
      contentHashChanged: before.contentHash !== after.contentHash,
    })
  }

  for (const after of currentByKey.values()) {
    changes.push({
      skillName: after.skillName,
      filePath: after.filePath,
      ...(after.version ? { versionAfter: after.version } : {}),
      versionChanged: false,
      clausesAfter: after.clauseCount,
      clauseDigestChanged: null,
      contentHashChanged: null,
      dependencyAdded: true,
    })
  }
  return changes
}

function changeIsDrift(change: DependencyChange): boolean {
  return Boolean(
    change.versionChanged ||
    change.clauseDigestChanged ||
    change.contentHashChanged ||
    change.dependencyAdded ||
    change.dependencyMissingAfter,
  )
}

/** 构建依赖新鲜度报告（纯函数；所有来源可注入，未注入的才读盘）。 */
export function buildDependencyReport(sources: DependencySources = {}): DependencyReport {
  const snapshots = sources.snapshots ?? readDependencySnapshots()
  const baselines = latestSnapshots(snapshots)
  const states = resolveEntityDependencies(sources)

  const rows: DependencyRow[] = states.map((state) => {
    const baseline = baselines.get(`${state.entityKind}:${state.entityId}`)
    const skillNames = state.current.map((d) => d.skillName)
    if (state.missingSkillNames.length > 0) {
      return {
        entityKind: state.entityKind,
        entityId: state.entityId,
        title: state.title,
        status: 'missing-skill',
        skillNames: [...new Set([...skillNames, ...state.missingSkillNames])],
        ...(baseline ? { baselineAt: baseline.at } : {}),
        changes: [],
      }
    }
    if (state.current.length === 0) {
      if (baseline && baseline.deps.length > 0) {
        return {
          entityKind: state.entityKind,
          entityId: state.entityId,
          title: state.title,
          status: 'dependency-changed',
          skillNames: [],
          baselineAt: baseline.at,
          changes: compareDependencies([], baseline.deps),
        }
      }
      return {
        entityKind: state.entityKind,
        entityId: state.entityId,
        title: state.title,
        status: 'no-dependency',
        skillNames: [],
        changes: [],
      }
    }
    if (!baseline) {
      return {
        entityKind: state.entityKind,
        entityId: state.entityId,
        title: state.title,
        status: 'unbaselined',
        skillNames,
        changes: [],
      }
    }
    const changes = compareDependencies(state.current, baseline.deps)
    const drifted = changes.some(changeIsDrift)
    return {
      entityKind: state.entityKind,
      entityId: state.entityId,
      title: state.title,
      status: drifted ? 'dependency-changed' : 'current',
      skillNames,
      baselineAt: baseline.at,
      changes,
    }
  })

  const statusOrder: Record<DependencyStatus, number> = {
    'dependency-changed': 0,
    'missing-skill': 1,
    unbaselined: 2,
    'no-dependency': 3,
    current: 4,
  }
  rows.sort(
    (a, b) =>
      statusOrder[a.status] - statusOrder[b.status] ||
      a.title.localeCompare(b.title) ||
      a.entityId.localeCompare(b.entityId),
  )

  const summary: DependencySummaryCounts = {
    current: 0,
    dependencyChanged: 0,
    unbaselined: 0,
    missingSkill: 0,
    noDependency: 0,
    total: rows.length,
  }
  for (const row of rows) {
    switch (row.status) {
      case 'current':
        summary.current += 1
        break
      case 'dependency-changed':
        summary.dependencyChanged += 1
        break
      case 'unbaselined':
        summary.unbaselined += 1
        break
      case 'missing-skill':
        summary.missingSkill += 1
        break
      case 'no-dependency':
        summary.noDependency += 1
        break
    }
  }
  return { rows, summary }
}

// ── 写侧：基线同步 / 重新基线 ──

export interface DependencySyncResult {
  observed: number
  unchanged: number
  changed: number
  untracked: number
  missingSkill: number
  written: boolean
}

export function syncDependencySnapshots(
  sources: DependencySources,
  opts: { now?: string; path?: string } = {},
): DependencySyncResult {
  const path = opts.path ?? dependencySnapshotsPath()
  const snapshots = sources.snapshots ?? readDependencySnapshots(path)
  const report = buildDependencyReport({ ...sources, snapshots })
  const states = resolveEntityDependencies(sources)
  const stateByKey = new Map(states.map((s) => [`${s.entityKind}:${s.entityId}`, s] as const))
  const at = opts.now ?? new Date().toISOString()
  const toAppend: DependencySnapshot[] = []
  let observed = 0
  let unchanged = 0
  let changed = 0
  let untracked = 0
  let missingSkill = 0

  for (const row of report.rows) {
    if (row.status === 'no-dependency') {
      untracked += 1
      continue
    }
    if (row.status === 'missing-skill') {
      missingSkill += 1
      continue
    }
    if (row.status === 'unbaselined') {
      const state = stateByKey.get(`${row.entityKind}:${row.entityId}`)
      if (!state) continue
      toAppend.push({
        at,
        entityKind: row.entityKind,
        entityId: row.entityId,
        title: row.title,
        deps: state.current,
      })
      observed += 1
      continue
    }
    if (row.status === 'current') unchanged += 1
    else changed += 1
  }

  if (toAppend.length === 0)
    return { observed, unchanged, changed, untracked, missingSkill, written: true }
  let written = true
  try {
    written = appendDependencySnapshots(toAppend, path)
  } catch {
    written = false
  }
  return { observed, unchanged, changed, untracked, missingSkill, written }
}

export type ResolveDependencySelectorResult =
  { ok: true; row: DependencyRow } | { ok: false; error: string }

/** 解析实体选择器：`kind:id` / 完整 id / 唯一前缀（≥4 字符）。 */
export function resolveDependencySelector(
  rows: readonly DependencyRow[],
  selector: string,
): ResolveDependencySelectorResult {
  const input = selector.trim()
  if (!input) return { ok: false, error: '缺少实体 id' }
  const colon = input.indexOf(':')
  let pool = rows
  let needle = input
  if (colon > 0) {
    const kind = input.slice(0, colon)
    const rest = input.slice(colon + 1)
    if ((kind === 'rule' || kind === 'rubric') && rest) {
      pool = rows.filter((r) => r.entityKind === kind)
      needle = rest
    }
  }
  const exact = pool.filter((r) => r.entityId === needle)
  if (exact.length === 1) return { ok: true, row: exact[0]! }
  if (exact.length > 1) return { ok: false, error: `匹配多个实体：${needle}` }
  if (needle.length < 4) return { ok: false, error: 'id 前缀至少 4 个字符' }
  const prefix = pool.filter((r) => r.entityId.startsWith(needle))
  if (prefix.length === 1) return { ok: true, row: prefix[0]! }
  if (prefix.length > 1) {
    return {
      ok: false,
      error: `匹配多个实体：${prefix
        .slice(0, 3)
        .map((r) => `${r.entityKind}:${r.entityId}`)
        .join(', ')}`,
    }
  }
  return { ok: false, error: `未找到实体：${input}` }
}

export type RebaselineDependencyResult =
  { ok: true; snapshot: DependencySnapshot } | { ok: false; error: string }

/** 人工复验后重建基线：为选中实体追加一条当前指纹快照（历史保留）。 */
export function rebaselineDependency(
  selector: string,
  sources: DependencySources,
  opts: { now?: string; path?: string; reason?: string } = {},
): RebaselineDependencyResult {
  const path = opts.path ?? dependencySnapshotsPath()
  const snapshots = sources.snapshots ?? readDependencySnapshots(path)
  const report = buildDependencyReport({ ...sources, snapshots })
  const resolved = resolveDependencySelector(report.rows, selector)
  if (!resolved.ok) return resolved
  if (resolved.row.status === 'no-dependency') {
    return { ok: false, error: `实体没有已知 skill 依赖，无法建立基线：${selector}` }
  }
  if (resolved.row.status === 'missing-skill') {
    return { ok: false, error: `依赖的 skill 文件缺失，无法建立基线：${selector}` }
  }
  const states = resolveEntityDependencies(sources)
  const state = states.find(
    (s) => s.entityKind === resolved.row.entityKind && s.entityId === resolved.row.entityId,
  )
  if (!state || state.current.length === 0) {
    return { ok: false, error: `实体没有可用的依赖指纹：${selector}` }
  }
  const snapshot: DependencySnapshot = {
    at: opts.now ?? new Date().toISOString(),
    entityKind: resolved.row.entityKind,
    entityId: resolved.row.entityId,
    title: resolved.row.title,
    deps: state.current,
    ...(opts.reason?.trim() ? { reason: opts.reason.trim().slice(0, 300) } : {}),
  }
  try {
    if (!appendDependencySnapshots([snapshot], path)) {
      return { ok: false, error: `基线未写入：${path}` }
    }
  } catch {
    return { ok: false, error: `基线未写入：${path}` }
  }
  return { ok: true, snapshot }
}

// ── 渲染 ──

const STATUS_LABEL: Record<DependencyStatus, string> = {
  current: 'current',
  'dependency-changed': '依赖已变待复验',
  unbaselined: '未建基线（未测得）',
  'missing-skill': 'skill 文件缺失（未测得）',
  'no-dependency': '无 skill 依赖（未测得）',
}

function shortId(id: string): string {
  return id.length <= 16 ? id : id.slice(0, 12)
}

function formatChange(change: DependencyChange): string {
  const parts: string[] = [change.skillName]
  if (change.dependencyAdded) parts.push('新增依赖')
  if (change.dependencyMissingAfter) parts.push('依赖已不存在')
  if (change.versionChanged) {
    parts.push(`version ${change.versionBefore ?? '未测得'} → ${change.versionAfter ?? '未测得'}`)
  } else if (change.versionBefore || change.versionAfter) {
    parts.push(`version ${change.versionAfter ?? change.versionBefore}`)
  }
  if (change.clauseDigestChanged) {
    parts.push(
      `条款变化（${change.clausesBefore ?? '未测得'} → ${change.clausesAfter ?? '未测得'}）`,
    )
  } else if (change.clauseDigestChanged === false) {
    parts.push(`条款 ${change.clausesAfter ?? change.clausesBefore ?? '未测得'} 条`)
  }
  if (change.contentHashChanged && !change.clauseDigestChanged) parts.push('内容变化')
  return parts.join(' · ')
}

function formatDependencyRow(row: DependencyRow): string {
  const deps =
    row.changes.length > 0
      ? row.changes.map(formatChange).join('；')
      : row.skillNames.length > 0
        ? `依赖 ${row.skillNames.join(', ')}`
        : '无依赖边'
  return `- [${row.entityKind}] ${shortId(row.entityId)} ${row.title} · ${deps} · ${STATUS_LABEL[row.status]}`
}

function summaryLine(report: DependencyReport): string {
  const s = report.summary
  return (
    `当前一致 ${s.current} · 依赖已变待复验 ${s.dependencyChanged} · 未建基线 ${s.unbaselined} · ` +
    `skill 缺失 ${s.missingSkill} · 无 skill 依赖 ${s.noDependency} · 共 ${s.total}`
  )
}

const DEPENDENCY_REPORT_LIMIT = 40
const DEPENDENCY_STATS_LIMIT = 8

export function renderDependencyReport(
  report: DependencyReport,
  limit = DEPENDENCY_REPORT_LIMIT,
): string {
  const lines = [
    '## 🔗 依赖新鲜度 / 协同更新提醒（只读 · 未判定 · 不进任何闸门）',
    summaryLine(report),
  ]
  if (report.rows.length === 0) {
    lines.push('- （无 rule / rubric 实体）')
  } else {
    for (const row of report.rows.slice(0, limit)) lines.push(formatDependencyRow(row))
    if (report.rows.length > limit) lines.push(`… 另有 ${report.rows.length - limit} 条未列出`)
  }
  lines.push(
    '',
    '只读：基线由 `--sync` 建立（不覆盖已变实体）；「依赖已变待复验」需人工复验后用 `--rebaseline <id>` 重新基线。不改 rubric / 规则 / 闸门。',
  )
  return lines.join('\n')
}

export function renderDependencyStats(
  report: DependencyReport,
  limit = DEPENDENCY_STATS_LIMIT,
): string {
  const lines = ['### 依赖新鲜度 / 协同更新提醒（只读 · 未判定）', summaryLine(report)]
  const flagged = report.rows.filter(
    (r) => r.status === 'dependency-changed' || r.status === 'missing-skill',
  )
  if (flagged.length > 0) {
    for (const row of flagged.slice(0, limit)) lines.push(formatDependencyRow(row))
    if (flagged.length > limit) lines.push(`… 另有 ${flagged.length - limit} 条未列出`)
  } else {
    const unbaselined = report.summary.unbaselined
    lines.push(
      `当前无「依赖已变待复验」条目（未建基线 ${unbaselined} 条 = 未测得；运行 /crsi dependencies --sync 建立基线）`,
    )
  }
  return lines.join('\n')
}
