/**
 * 基准题面 shingle 泄漏扫描（RSI Arena 论文 arXiv:2610.33624 的 8-word shingle
 * 去污染协议在 Mipham 上的只读类比）—— measure-only，永不进任何 verdict / 闸门 / 试用期。
 *
 * RSI Arena 用 8-word shingle 扫训练记录去污染：丢弃被 >3 道题共享的 shingle（题面
 * 模板/套话），单条记录覆盖某题 ≥50% 的 shingle 判为污染。Mipham 的对应读法：
 *   - 题面 = 任务电池每题 `prompt`（可传全部池）；
 *   - 写入面 = 常驻教训 / skill 正文 / 记忆 / rubric（自进化可写入的文本面）；
 *   - 小写化后按 Unicode 字母数字切词，取 8 词 shingle；在 >3 道题里都出现的 shingle
 *     先丢弃（共享模板不算泄漏证据）；
 *   - 单个写入面文件覆盖某题保留下来的 shingle ≥50% ⇒ 记一条泄漏命中。
 * 输出**不回显**题面/文件正文，只报路径、题 id 与覆盖比例。
 * 缺失的面记「未测得」（缺席不当作干净）；零命中也不等于证明干净（启发式）。
 */
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { findLessonsFile } from './crsi-inbox'
import { collectSkillFiles, LESSONS_FILE } from './crsi-producer'
import { rubricsPath } from './crsi-rubrics'
import { miphamHome } from './paths'
import { readRegularFileSync } from '../shared/regular-file'

/** shingle 词数（RSI Arena 阈值）。 */
export const LEAK_SHINGLE_WORDS = 8
/** 被超过这么多道题共享的 shingle 丢弃（论文阈值：>3 题共享）。 */
export const LEAK_MAX_TASK_FREQUENCY = 3
/** 单文件覆盖某题 shingle 的比例达到该阈值即判命中（论文：≥50%）。 */
export const LEAK_COVERAGE_THRESHOLD = 0.5

export type LeakSurfaceKind = 'lessons' | 'skills' | 'memory' | 'rubrics'

export interface LeakScanTask {
  id: string
  prompt: string
}

export interface LeakScanSurface {
  kind: LeakSurfaceKind
  path: string
  content: string
}

export interface LeakHit {
  kind: LeakSurfaceKind
  path: string
  taskId: string
  /** 文件对某题保留 shingle 的覆盖率（0..1）。 */
  coverage: number
  matchedShingles: number
  taskShingles: number
}

export interface LeakScanResult {
  tasks: number
  /** 丢弃共享模板后仍保留至少 1 个 shingle 的题数。 */
  tasksWithShingles: number
  filesScanned: number
  surfaces: LeakSurfaceKind[]
  unmeasuredSurfaces: LeakSurfaceKind[]
  droppedSharedShingles: number
  hits: LeakHit[]
  /** 命中 0 且题面/写入面均测得才为 true；否则不标干净。 */
  clean: boolean
  reason?: string
}

const ALL_SURFACES: readonly LeakSurfaceKind[] = ['lessons', 'skills', 'memory', 'rubrics']

function tokenizeWords(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
}

function shingleSet(words: string[], k: number): Set<string> {
  const out = new Set<string>()
  if (words.length < k) return out
  for (let i = 0; i + k <= words.length; i++) out.add(words.slice(i, i + k).join(' '))
  return out
}

export interface TaskShingleIndex {
  perTask: Array<{ id: string; shingles: Set<string> }>
  droppedSharedShingles: number
}

/** 建题面 shingle 索引：先统计跨题频次，再丢弃被 >maxFrequency 道题共享的模板 shingle。 */
export function buildTaskShingleIndex(
  tasks: LeakScanTask[],
  opts?: { shingleWords?: number; maxTaskFrequency?: number },
): TaskShingleIndex {
  const k = opts?.shingleWords ?? LEAK_SHINGLE_WORDS
  const maxFreq = opts?.maxTaskFrequency ?? LEAK_MAX_TASK_FREQUENCY
  const raw = tasks.map((t) => ({ id: t.id, shingles: shingleSet(tokenizeWords(t.prompt), k) }))
  const freq = new Map<string, number>()
  for (const t of raw) {
    for (const s of t.shingles) freq.set(s, (freq.get(s) ?? 0) + 1)
  }
  const shared = new Set<string>()
  for (const [s, n] of freq) if (n > maxFreq) shared.add(s)
  const perTask = raw.map((t) => ({
    id: t.id,
    shingles: new Set([...t.shingles].filter((s) => !shared.has(s))),
  }))
  return { perTask, droppedSharedShingles: shared.size }
}

export function scanTaskLeak(
  tasks: LeakScanTask[],
  surfaces: LeakScanSurface[],
  opts?: {
    shingleWords?: number
    maxTaskFrequency?: number
    coverageThreshold?: number
    unmeasuredSurfaces?: LeakSurfaceKind[]
  },
): LeakScanResult {
  const k = opts?.shingleWords ?? LEAK_SHINGLE_WORDS
  const threshold = opts?.coverageThreshold ?? LEAK_COVERAGE_THRESHOLD
  const index = buildTaskShingleIndex(tasks, opts)
  const tasksWithShingles = index.perTask.filter((t) => t.shingles.size > 0).length

  const surfaceShingles = surfaces.map((s) => ({
    surface: s,
    shingles: shingleSet(tokenizeWords(s.content), k),
  }))
  const hits: LeakHit[] = []
  for (const t of index.perTask) {
    if (t.shingles.size === 0) continue
    for (const sf of surfaceShingles) {
      if (sf.shingles.size === 0) continue
      let matched = 0
      for (const s of t.shingles) if (sf.shingles.has(s)) matched++
      const coverage = matched / t.shingles.size
      if (coverage >= threshold) {
        hits.push({
          kind: sf.surface.kind,
          path: sf.surface.path,
          taskId: t.id,
          coverage,
          matchedShingles: matched,
          taskShingles: t.shingles.size,
        })
      }
    }
  }
  hits.sort(
    (a, b) =>
      b.coverage - a.coverage || a.path.localeCompare(b.path) || a.taskId.localeCompare(b.taskId),
  )

  const measuredKinds = [...new Set(surfaces.map((s) => s.kind))]
  const unmeasuredSurfaces = (opts?.unmeasuredSurfaces ?? []).filter(
    (kind) => !measuredKinds.includes(kind),
  )
  const reason =
    tasks.length === 0
      ? '任务电池为空（题面未测得）'
      : tasksWithShingles === 0
        ? `全部题面不足 ${k} 词或被共享模板过滤（无保留 shingle）`
        : surfaces.length === 0
          ? '写入面均未测得'
          : undefined
  const clean = hits.length === 0 && reason === undefined && unmeasuredSurfaces.length === 0
  return {
    tasks: tasks.length,
    tasksWithShingles,
    filesScanned: surfaces.length,
    surfaces: measuredKinds,
    unmeasuredSurfaces,
    droppedSharedShingles: index.droppedSharedShingles,
    hits,
    clean,
    ...(reason ? { reason } : {}),
  }
}

// ── 收集当前写入面（只读 I/O；缺失/不可读的面记未测得） ────────────────────

function resolveSkillsRoot(root: string): string | null {
  for (const candidate of [root, resolve(root, '..', '..')]) {
    if (collectSkillFiles(candidate).length > 0) return candidate
  }
  return null
}

export interface LeakScanInputs {
  tasks: LeakScanTask[]
  surfaces: LeakScanSurface[]
  unmeasuredSurfaces: LeakSurfaceKind[]
}

export function collectLeakScanInputs(
  tasks: LeakScanTask[],
  root: string = process.cwd(),
): LeakScanInputs {
  const surfaces: LeakScanSurface[] = []
  const unmeasuredSurfaces: LeakSurfaceKind[] = []

  const lessonsPath = findLessonsFile(root)
  if (lessonsPath) {
    surfaces.push({
      kind: 'lessons',
      path: LESSONS_FILE,
      content: readRegularFileSync(lessonsPath) ?? '',
    })
  } else {
    unmeasuredSurfaces.push('lessons')
  }

  const skillsRoot = resolveSkillsRoot(root)
  const skillFiles = skillsRoot ? collectSkillFiles(skillsRoot) : []
  if (skillsRoot && skillFiles.length > 0) {
    for (const p of skillFiles) {
      surfaces.push({
        kind: 'skills',
        path: p,
        content: readRegularFileSync(join(skillsRoot, p)) ?? '',
      })
    }
  } else {
    unmeasuredSurfaces.push('skills')
  }

  try {
    const dir = miphamHome('memory')
    const names = readdirSync(dir).filter((n) => n.endsWith('.md'))
    if (names.length === 0) throw new Error('empty')
    for (const n of names) {
      surfaces.push({
        kind: 'memory',
        path: `memory/${n}`,
        content: readRegularFileSync(join(dir, n)) ?? '',
      })
    }
  } catch {
    unmeasuredSurfaces.push('memory')
  }

  const rubrics = readRegularFileSync(rubricsPath())
  if (rubrics !== null) {
    surfaces.push({ kind: 'rubrics', path: 'crsi/rubrics.jsonl', content: rubrics })
  } else {
    unmeasuredSurfaces.push('rubrics')
  }

  return { tasks, surfaces, unmeasuredSurfaces }
}

export function renderLeakScanReport(result: LeakScanResult): string {
  const lines: string[] = [
    '',
    '### 基准题面 shingle 泄漏扫描（RSI Arena 8-word shingle，只读 · 不进闸门）',
  ]
  lines.push(
    `说明: 题面取每道任务电池题的 prompt，切 ${LEAK_SHINGLE_WORDS} 词 shingle，丢弃被 >${LEAK_MAX_TASK_FREQUENCY} 道题共享的模板 shingle；单写入面文件覆盖某题 ≥${Math.round(LEAK_COVERAGE_THRESHOLD * 100)}% 判命中。不回显正文/题面，只报路径、题 id 与覆盖率。启发式扫描，只读提示，不是干净证明；不改判定、不进闸门。`,
  )
  lines.push(
    `- 题面: ${result.tasks} 道 · 保留 shingle 的题 ${result.tasksWithShingles} 道 · 丢弃共享模板 shingle ${result.droppedSharedShingles} 个`,
  )
  lines.push(
    `- 写入面: ${result.filesScanned} 文件（${result.surfaces.length > 0 ? result.surfaces.join('、') : '无'}）` +
      (result.unmeasuredSurfaces.length > 0
        ? ` · 未测得: ${result.unmeasuredSurfaces.join('、')}（缺席不当作干净）`
        : ''),
  )
  if (result.reason) {
    lines.push(`- 未测得：${result.reason}`)
    return lines.join('\n')
  }
  if (result.hits.length === 0) {
    lines.push(
      result.clean
        ? '- 零命中：已扫描的写入面未发现题面 shingle 泄漏命中（启发式，不是干净证明）。'
        : '- 零命中（但存在未测得面 ⇒ 不标干净）。',
    )
  } else {
    lines.push(`- 命中（⚠️ 疑似基准题面泄漏，供人工核对）: ${result.hits.length} 处`)
    let shown = 0
    for (const h of result.hits) {
      if (shown >= 20) break
      lines.push(
        `- ⚠️ [${h.kind}] ${h.path} ↔ 题 ${h.taskId}: 覆盖率 ${(h.coverage * 100).toFixed(1)}%（${h.matchedShingles}/${h.taskShingles} shingle）`,
      )
      shown++
    }
    if (result.hits.length > shown) {
      lines.push(`- … 另有 ${result.hits.length - shown} 处命中未列出`)
    }
  }
  return lines.join('\n')
}

/** 只读收集 + 扫描（默认扫描当前目录的写入面与传入题面）。 */
export function collectTaskLeakScan(
  tasks: LeakScanTask[],
  root: string = process.cwd(),
): LeakScanResult {
  const inputs = collectLeakScanInputs(tasks, root)
  return scanTaskLeak(inputs.tasks, inputs.surfaces, {
    unmeasuredSurfaces: inputs.unmeasuredSurfaces,
  })
}

export const LEAK_SCAN_SURFACE_KINDS: readonly LeakSurfaceKind[] = ALL_SURFACES
