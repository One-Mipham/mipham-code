/**
 * CRSI signal inbox —— 让人不在场时失败信号也不蒸发。
 *
 * 缺口：`AutoMemoryEngine` 的 insight 只活在**当前进程**里（`sessionReflections`），
 * `/crsi propose` 读的是 `accumulatedInsights`。于是「学习」有一个隐含前提 ——
 * 失败发生后、进程退出前，得有人想起来敲 `/crsi propose`。人不在，信号就没了。
 *
 * 本模块把这条链拆成两段：
 *   1. **采集**（`appendSignals`）：每轮 `persist()` 把 autoApplicable 信号同步落盘
 *      到 `~/.mipham/crsi/signal-inbox.jsonl`（0600，按 category|title 幂等去重，
 *      并累计 `occurrences`）。
 *   2. **产出**（`refreshPendingLessons`）：CLI 启动时把收件箱里**尚未并入且达到
 *      入库门槛**的信号渲染成 `~/.mipham/crsi/pending-lessons.md`。单次观测只留在
 *      收件箱等下一次复现 —— 不是永久丢弃，也不是静默跳过（`belowThreshold` 会报数）。
 *      这是一份**派生视图** —— 每次从「收件箱 − 已并入」重算，所以合并后会自动收缩。
 *
 * 边界：本模块**只产出候选**，不碰 `crsi-lessons.md` 本体。并入仍走
 * `/crsi propose --pending` → 沙箱 gate → 人类批准/拒绝。自动化的只是「产出」，
 * 不是「合并」—— 后者是 CRSI 的受约束自改进边界，不在这里让渡。
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, parse as parsePath } from 'node:path'
import {
  LESSONS_FILE,
  buildLessonContent,
  normalizeLessonSeverity,
  type CrsiSignal,
} from './crsi-producer'
import { userLessonsPath } from './crsi-files'
import type { CrsiInsight } from './auto-memory'
import { miphamHome } from './paths'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { readRegularFileSync } from '../shared/regular-file'
import { revocationKeyForSignal } from './crsi-lesson-key'
import { loadRevoked, syncRevocations } from './crsi-revocation'
import { normalizeProblemKey } from './improvement-track'

/** 单次最多渲染多少条 —— 一次启动塞几十条教训等于把教训淹掉。 */
export { USER_LESSONS_HEADER, userLessonsPath } from './crsi-files'

export const MAX_PENDING_LESSONS = 10

/**
 * 入库门槛：同一 `category|title` 至少被观察到多少次，才允许自动渲染成 pending 教训。
 * 与规则路径的 `CRSI_RULE_THRESHOLD = 2` 同口径 —— 一次失败可能是噪声（工具抽风、
 * 评测抖动），两次才值得改动常驻上下文。只影响**自动产出**；单次观测仍留在收件箱，
 * 下次复现即达门槛（不是永久退休）。
 *
 * 例外：**逐字声明** `severity: 'critical'` 的信号不等复现（见 {@link isDeclaredCritical}）。
 */
export const MIN_SIGNAL_OCCURRENCES = 2

/** `occurrences` 缺席 = 旧记录，按 1 次计（不是 0，也不是「无限次」）。 */
export function signalOccurrences(signal: CrsiSignal): number {
  return signal.occurrences ?? 1
}

/**
 * 是否**逐字声明**为 critical。
 *
 * 刻意不用 `normalizeLessonSeverity`：它把「没写档位」fail-open 落 `critical`
 * （那是常驻档的安全默认），于是「有人判过它紧急」与「压根没人写过」在归一化读数上
 * 同形。拿它做豁免 = 豁免绝大多数信号，门槛等于不存在。豁免只认逐字声明。
 */
export function isDeclaredCritical(signal: CrsiSignal): boolean {
  return signal.severity === 'critical'
}

/** 入库门判断：复现达到门槛，或严重度被逐字声明为 critical。 */
export function meetsSignalThreshold(
  signal: CrsiSignal,
  minOccurrences = MIN_SIGNAL_OCCURRENCES,
): boolean {
  return signalOccurrences(signal) >= minOccurrences || isDeclaredCritical(signal)
}

/** 达到入库门槛的信号。 */
export function readySignals(
  signals: CrsiSignal[],
  minOccurrences = MIN_SIGNAL_OCCURRENCES,
): CrsiSignal[] {
  return signals.filter((s) => meetsSignalThreshold(s, minOccurrences))
}

/**
 * 未达门槛、且尚未并入 lessons 的信号。`mergedLessons` 里的标题已被合并过，
 * 不再算「待复现」—— 否则旧信号会把 belowThreshold 永久撑大。
 */
export function belowThresholdSignals(
  signals: CrsiSignal[],
  mergedLessons: string,
  minOccurrences = MIN_SIGNAL_OCCURRENCES,
  revoked?: ReadonlySet<string>,
  ignored?: ReadonlySet<string>,
): CrsiSignal[] {
  return signals.filter(
    (s) =>
      !meetsSignalThreshold(s, minOccurrences) &&
      !mergedLessons.includes(lessonHeading(s)) &&
      // 撤回过的信号不会再「等复现」—— 它已经被人的决定排除了。
      !revoked?.has(revocationKeyForSignal(s)) &&
      // 显式忽略的信号不再提示；收件箱原行保留用于审计，过滤在读取视图上完成。
      !ignored?.has(signalKey(s)),
  )
}

export function signalInboxPath(): string {
  return join(miphamHome(), 'crsi', 'signal-inbox.jsonl')
}

export function pendingLessonsPath(): string {
  return join(miphamHome(), 'crsi', 'pending-lessons.md')
}

/** 显式忽略的信号键台账（0600 append-only JSONL）；键 = category::title。 */
export function ignoredSignalsPath(): string {
  return join(miphamHome(), 'crsi', 'ignored-signals.jsonl')
}

export function signalKey(signal: Pick<CrsiSignal, 'category' | 'title'>): string {
  return `${signal.category}::${signal.title}`
}

/** 已忽略信号键集合；坏行跳过（一行损坏不应让整份台账失效）。 */
export function loadIgnoredSignalKeys(path = ignoredSignalsPath()): ReadonlySet<string> {
  const raw = readRegularFileSync(path) ?? ''
  const out = new Set<string>()
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line) as { key?: unknown }
      if (typeof entry.key === 'string' && entry.key) out.add(entry.key)
    } catch {
      // 坏行：跳过
    }
  }
  return out
}

/** 记录显式忽略的信号；按 category::title 幂等。返回本次新增条数。 */
export function recordIgnoredSignals(
  signals: readonly CrsiSignal[],
  opts: { at?: string; path?: string } = {},
): number {
  if (signals.length === 0) return 0
  const path = opts.path ?? ignoredSignalsPath()
  const existing = loadIgnoredSignalKeys(path)
  const seen = new Set<string>()
  const fresh: CrsiSignal[] = []
  for (const s of signals) {
    const key = signalKey(s)
    if (existing.has(key) || seen.has(key)) continue
    seen.add(key)
    fresh.push(s)
  }
  if (fresh.length === 0) return 0
  const at = opts.at ?? new Date().toISOString()
  const previous = readRegularFileSync(path) ?? ''
  const prefix = previous && !previous.endsWith('\n') ? `${previous}\n` : previous
  const lines = fresh
    .map((s) => JSON.stringify({ at, key: signalKey(s), category: s.category, title: s.title }))
    .join('\n')
  mkdirSync(dirname(path), { recursive: true })
  atomicWriteFileSync(path, `${prefix}${lines}\n`, { mode: 0o600 })
  return fresh.length
}

/** 从收件箱物理删除匹配键的信号（显式清理）；返回删除条数。 */
export function clearSignals(keys: ReadonlySet<string>, path = signalInboxPath()): number {
  if (keys.size === 0) return 0
  const signals = readSignals(path)
  if (signals.length === 0) return 0
  const kept = signals.filter((s) => !keys.has(signalKey(s)))
  const removed = signals.length - kept.length
  if (removed === 0) return 0
  const payload = kept.length > 0 ? kept.map((s) => JSON.stringify(s)).join('\n') + '\n' : ''
  atomicWriteFileSync(path, payload, { mode: 0o600 })
  return removed
}

/**
 * 启动时「未达入库门槛」提示的默认静音开关：只在 MIPHAM_DEBUG_CRSI=1 时返回一行，
 * 其余情况返回 null（`/crsi inbox` 仍可列出单次信号）。
 */
export function belowThresholdStartupNotice(
  count: number,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (count <= 0 || env.MIPHAM_DEBUG_CRSI !== '1') return null
  return `📚 CRSI: ${count} 条失败信号未达入库门槛（需 ${MIN_SIGNAL_OCCURRENCES} 次；再次出现后自动提议）\n`
}

/** 过滤显式忽略的信号（默认读 ignored-signals.jsonl）。 */
export function filterIgnoredSignals(
  signals: readonly CrsiSignal[],
  ignored: ReadonlySet<string> = loadIgnoredSignalKeys(),
): CrsiSignal[] {
  return signals.filter((s) => !ignored.has(signalKey(s)))
}

function lessonHeading(signal: CrsiSignal): string {
  return `## ${signal.category}: ${signal.title}`
}

function dedupeStrings(values: string[]): string[] {
  const out: string[] = []
  for (const v of values) if (!out.includes(v)) out.push(v)
  return out
}

/**
 * 一次信号出现所贡献的独立事故键（S1-8）：优先用 `taskIds`（每个题 id 是一个独立
 * 事故键）；没有 taskIds 时用 `problemKey`；都没有时退回 `category: title` 的
 * 规范化问题键（同一信号的不同出现若都没有更细的键，distinct 数留在 1 ——
 * 如实说明「多次出现并不等于多个独立事故」）。
 */
export function signalIncidentKeys(signal: CrsiSignal): string[] {
  const tasks = dedupeStrings((signal.taskIds ?? []).map((t) => t.trim()).filter(Boolean))
  if (tasks.length > 0) return tasks
  const pk = signal.problemKey?.trim()
  if (pk) return [pk]
  const fallback = normalizeProblemKey(`${signal.category}: ${signal.title}`)
  return fallback ? [fallback] : []
}

/** 读收件箱；坏行跳过（一行损坏不应拖垮整个收件箱）。 */
export function readSignals(path = signalInboxPath()): CrsiSignal[] {
  const raw = readRegularFileSync(path)
  if (!raw) return []
  const out: CrsiSignal[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as Partial<CrsiSignal>
      if (typeof parsed.category !== 'string' || typeof parsed.title !== 'string') continue
      // 计数只认正整数；坏值按缺席处理（读侧 fail-open 到 1 次，不会把记录读成 2 次）。
      const occurrences =
        typeof parsed.occurrences === 'number' &&
        Number.isFinite(parsed.occurrences) &&
        parsed.occurrences > 0
          ? Math.floor(parsed.occurrences)
          : undefined
      const readStringList = (v: unknown): string[] | undefined =>
        Array.isArray(v)
          ? v
              .filter((x): x is string => typeof x === 'string')
              .map((x) => x.trim())
              .filter((x) => x.length > 0)
          : undefined
      const taskIds = readStringList(parsed.taskIds)
      const distinctTasks = readStringList(parsed.distinctTasks)
      out.push({
        category: parsed.category,
        title: parsed.title,
        severity: typeof parsed.severity === 'string' ? parsed.severity : undefined,
        suggestion: typeof parsed.suggestion === 'string' ? parsed.suggestion : '',
        evidence: Array.isArray(parsed.evidence)
          ? parsed.evidence.filter((e): e is string => typeof e === 'string')
          : [],
        component: parsed.component,
        ...(typeof parsed.problemKey === 'string' && parsed.problemKey.trim()
          ? { problemKey: parsed.problemKey.trim() }
          : {}),
        ...(taskIds !== undefined ? { taskIds } : {}),
        ...(distinctTasks !== undefined ? { distinctTasks: dedupeStrings(distinctTasks) } : {}),
        ...(occurrences !== undefined ? { occurrences } : {}),
      })
    } catch {
      // 坏行：跳过
    }
  }
  return out
}

/**
 * 追加信号：按 category|title 去重，重复出现时**原地递增 occurrences**；
 * 返回本次新增的**键**数（重复信号不算新增）。
 *
 * 计数是**跨调用**累计的（与文件里已有的比），所以同一失败反复发生不会把收件箱撑爆；
 * 去重后的键才是「值得升成教训」的单位。
 *
 * 并发边界：写侧是读-改-原子写，两个进程同时命中同一 key 时可能丢一次递增
 * （计数偏低 ⇒ 只会推迟达标，不会把单次观测提前变成教训）。不追求精确审计计数。
 */
export function appendSignals(signals: CrsiSignal[], path = signalInboxPath()): number {
  if (signals.length === 0) return 0

  const existing = readSignals(path)
  const indexByKey = new Map(existing.map((signal, index) => [signalKey(signal), index]))
  let added = 0

  for (const signal of signals) {
    const key = signalKey(signal)
    const index = indexByKey.get(key)
    const occurrenceKeys = [...signalIncidentKeys(signal), ...(signal.distinctTasks ?? [])]
    if (index !== undefined) {
      const prev = existing[index]!
      const mergedKeys = dedupeStrings([...(prev.distinctTasks ?? []), ...occurrenceKeys])
      existing[index] = {
        ...prev,
        occurrences: signalOccurrences(prev) + 1,
        ...(mergedKeys.length > 0 ? { distinctTasks: mergedKeys } : {}),
      }
      continue
    }
    indexByKey.set(key, existing.length)
    // 每次调用 = 观察到一次；传入的 occurrences 不叠加（避免把旧计数再加一遍）。
    const mergedKeys = dedupeStrings(occurrenceKeys)
    existing.push({
      ...signal,
      occurrences: 1,
      ...(mergedKeys.length > 0 ? { distinctTasks: mergedKeys } : {}),
    })
    added++
  }

  mkdirSync(dirname(path), { recursive: true })
  const payload = existing.map((s) => JSON.stringify(s)).join('\n') + '\n'
  try {
    atomicWriteFileSync(path, payload, { mode: 0o600 })
    return added
  } catch {
    // 与旧的 appendRegularFileSync 失败语义一致：返回 0，不把异常抛给一轮对话。
    return 0
  }
}

/**
 * 按「累计观测次数」upsert 信号（幂等，不随调用次数虚增）。
 *
 * 用于来自外部聚合源的信号（例如真实会话日志的 `sessionCount`）：同一份日志
 * 被重复读取时，`occurrences` 取 `max(旧值, 新观测值)`，而不是每次调用 +1。
 * 与 `appendSignals`（每次调用 = 一次新观察）分开：两把尺子，不混用。
 */
export function upsertObservedSignals(signals: CrsiSignal[], path = signalInboxPath()): number {
  if (signals.length === 0) return 0

  const existing = readSignals(path)
  const indexByKey = new Map(existing.map((signal, index) => [signalKey(signal), index]))
  let added = 0

  for (const signal of signals) {
    const key = signalKey(signal)
    const index = indexByKey.get(key)
    const observed = Math.max(1, Math.floor(signal.occurrences ?? 1))
    const occurrenceKeys = [...signalIncidentKeys(signal), ...(signal.distinctTasks ?? [])]
    if (index !== undefined) {
      const prev = existing[index]!
      const mergedKeys = dedupeStrings([...(prev.distinctTasks ?? []), ...occurrenceKeys])
      const severity =
        prev.severity === 'critical' || signal.severity === 'critical' ? 'critical' : prev.severity
      existing[index] = {
        ...prev,
        ...(severity ? { severity } : {}),
        occurrences: Math.max(signalOccurrences(prev), observed),
        ...(mergedKeys.length > 0 ? { distinctTasks: mergedKeys } : {}),
      }
      continue
    }
    indexByKey.set(key, existing.length)
    existing.push({
      ...signal,
      occurrences: observed,
      ...(occurrenceKeys.length > 0 ? { distinctTasks: dedupeStrings(occurrenceKeys) } : {}),
    })
    added++
  }

  mkdirSync(dirname(path), { recursive: true })
  const payload = existing.map((s) => JSON.stringify(s)).join('\n') + '\n'
  try {
    atomicWriteFileSync(path, payload, { mode: 0o600 })
    return added
  } catch {
    return 0
  }
}

/**
 * E7 分歧/熵感知的信号优先级 + 20% 哈希随机锚（只读排序，不改门槛）。
 *
 * 排序是确定性启发式（不是统计结论）：
 *   - 严重度（逐字 critical > warning > 其余）；
 *   - 复现次数（log2(1+occurrences)）；
 *   - 独立事故熵 `log2(distinctTasks)`（缺席 = 未测得，不贡献熵分，不补成高熵）；
 *   - 证据分歧度（去重证据行数，最多 +2）。
 * 20% 选择槽位留给「哈希锚」：`sha256(category::title)` 前 8 hex mod 5 === 0，
 * 按哈希序确定性挑选 —— 低优先级信号也有机会被排进来，且同一批输入每次结果相同。
 */
export const HASH_ANCHOR_DENOMINATOR = 5

export function signalPriorityHash(signal: CrsiSignal): string {
  return createHash('sha256').update(signalKey(signal)).digest('hex')
}

export function isHashAnchor(signal: CrsiSignal): boolean {
  return parseInt(signalPriorityHash(signal).slice(0, 8), 16) % HASH_ANCHOR_DENOMINATOR === 0
}

/** 独立事故熵（bits）：distinctTasks 缺席 ⇒ null（未测得，不是 0）。 */
export function signalSpreadEntropy(signal: CrsiSignal): number | null {
  if (signal.distinctTasks === undefined) return null
  const n = new Set(signal.distinctTasks.map((t) => t.trim()).filter(Boolean)).size
  return n > 0 ? Math.log2(n) : 0
}

export function signalPriorityScore(signal: CrsiSignal): number {
  const severityWeight = isDeclaredCritical(signal) ? 3 : signal.severity === 'warning' ? 2 : 1
  const occurrenceWeight = Math.log2(1 + signalOccurrences(signal))
  const entropy = signalSpreadEntropy(signal) ?? 0
  const evidenceLines = dedupeStrings(signal.evidence.map((e) => e.trim()).filter(Boolean)).length
  const evidenceWeight = Math.min(2, evidenceLines * 0.5)
  return severityWeight * 3 + occurrenceWeight + entropy + evidenceWeight
}

export interface RankedSignal {
  signal: CrsiSignal
  score: number
  anchor: boolean
  entropyBits: number | null
}

/**
 * 取前 `max` 条并按优先级排序：先按分数取 `max − floor(selected×20%)` 条，
 * 再按哈希序补入最多 `floor(selected×20%)` 条哈希锚（未被选过的），最后不足则按分数补满。
 */
export function rankPendingSignals(
  signals: CrsiSignal[],
  max: number = MAX_PENDING_LESSONS,
): RankedSignal[] {
  const candidates = signals.map((signal) => ({
    signal,
    score: signalPriorityScore(signal),
    anchor: isHashAnchor(signal),
    entropyBits: signalSpreadEntropy(signal),
    hash: signalPriorityHash(signal),
  }))
  const compare = (a: (typeof candidates)[number], b: (typeof candidates)[number]): number =>
    b.score - a.score ||
    a.signal.category.localeCompare(b.signal.category) ||
    a.signal.title.localeCompare(b.signal.title)

  candidates.sort(compare)
  const selectedCount = Math.min(Math.max(0, max), candidates.length)
  if (selectedCount === 0) return []
  const anchorSlots = Math.floor(selectedCount * 0.2)
  const baseSlots = selectedCount - anchorSlots
  const picked: typeof candidates = []
  const pickedKeys = new Set<string>()
  for (const c of candidates) {
    if (picked.length >= baseSlots) break
    picked.push(c)
    pickedKeys.add(signalKey(c.signal))
  }
  if (anchorSlots > 0) {
    const anchorPool = candidates
      .filter((c) => c.anchor && !pickedKeys.has(signalKey(c.signal)))
      .sort((a, b) => a.hash.localeCompare(b.hash))
    for (const c of anchorPool) {
      if (picked.length >= selectedCount) break
      picked.push(c)
      pickedKeys.add(signalKey(c.signal))
    }
  }
  for (const c of candidates) {
    if (picked.length >= selectedCount) break
    const key = signalKey(c.signal)
    if (pickedKeys.has(key)) continue
    picked.push(c)
    pickedKeys.add(key)
  }
  picked.sort(compare)
  return picked.map(({ signal, score, anchor, entropyBits }) => ({
    signal,
    score,
    anchor,
    entropyBits,
  }))
}

/**
 * 把收件箱渲染成教训 markdown（派生视图）。
 *
 * `mergedLessons` 是 `crsi-lessons.md` 的现状：标题已在里面的信号不再出现。
 * 只有达到 `minOccurrences`（默认 2）的信号才渲染 —— 单次观测留在收件箱等复现。
 * 达到门槛的信号按 E7 分歧/熵感知优先级排序（含 20% 哈希锚，只读排序，不改门槛）。
 * 返回空串表示「没有该产出的东西」—— 不是一段空壳。
 */
export function pendingLessonsMarkdown(
  signals: CrsiSignal[],
  mergedLessons: string,
  timestamp: string,
  opts: {
    minOccurrences?: number
    revoked?: ReadonlySet<string>
    ignored?: ReadonlySet<string>
  } = {},
): string {
  const minOccurrences = opts.minOccurrences ?? MIN_SIGNAL_OCCURRENCES
  const seen = new Set<string>()
  const eligible: CrsiSignal[] = []
  for (const signal of signals) {
    if (!meetsSignalThreshold(signal, minOccurrences)) continue
    // 证据门槛：没有一条可引用的证据，就不是「学到的教训」。待并入路径与
    // `/crsi propose` 的 producer 路径读的是同一道门槛。
    if (signal.evidence.every((e) => !e.trim())) continue
    // 用户撤回过的内容不再自动回来（同内容改标题也不行）。
    if (opts.revoked?.has(revocationKeyForSignal(signal))) continue
    // 显式忽略的信号不进入 pending（后续复现也不再冒出来）。
    if (opts.ignored?.has(signalKey(signal))) continue
    const heading = lessonHeading(signal)
    if (mergedLessons.includes(heading) || seen.has(heading)) continue
    seen.add(heading)
    eligible.push(signal)
  }
  const blocks = rankPendingSignals(eligible, MAX_PENDING_LESSONS).map(({ signal }) =>
    buildLessonContent(
      signal,
      timestamp,
      normalizeLessonSeverity(signal.severity),
      'CRSI inbox (auto-collected)',
    ),
  )
  return blocks.join('\n')
}

export function readPendingLessons(path = pendingLessonsPath()): string {
  return readRegularFileSync(path) ?? ''
}

function writePendingLessons(content: string, path = pendingLessonsPath()): void {
  mkdirSync(dirname(path), { recursive: true })
  // 派生视图也走原子写：读侧把「读不动」当空，半截文件会把整份 pending 读没。
  atomicWriteFileSync(path, content, { mode: 0o600 })
}

/** 从 `startDir` 向上找 `apps/cli/crsi-lessons.md`（producer 的仓库内路径）。 */
export function findRepoLessonsFile(startDir: string): string | null {
  let dir = startDir
  for (;;) {
    const candidate = join(dir, LESSONS_FILE)
    if (existsSync(candidate)) return candidate
    const parent = parsePath(dir).dir
    if (parent === dir) return null
    dir = parent
  }
}

/**
 * 教训文件解析：仓库内文件优先（mipham-code 开发/自改进路径），否则回退到
 * 用户级 `~/.mipham/crsi/lessons.md`（安装版用户的在线自学习路径）。
 * 用户级文件不存在时返回 null（读侧不凭空造文件）。
 */
export function findLessonsFile(startDir: string, opts: { userPath?: string } = {}): string | null {
  const repo = findRepoLessonsFile(startDir)
  if (repo) return repo
  const user = opts.userPath ?? userLessonsPath()
  return existsSync(user) ? user : null
}

export interface LessonsLocation {
  path: string
  scope: 'repo' | 'user'
  exists: boolean
}

/**
 * 解析教训目标（含尚不存在的用户级目标）：仓库内存在教训文件时用仓库文件，
 * 否则把用户级路径当作目标（即使文件还没创建 —— 首次在线学习的写入点）。
 */
export function resolveLessonsLocation(
  startDir: string,
  opts: { userPath?: string } = {},
): LessonsLocation {
  const repo = findRepoLessonsFile(startDir)
  if (repo) return { path: repo, scope: 'repo', exists: true }
  const user = opts.userPath ?? userLessonsPath()
  return { path: user, scope: 'user', exists: existsSync(user) }
}

function pendingLessonHeadings(markdown: string): string[] {
  return markdown.match(/^## .*$/gm) ?? []
}

export interface RefreshResult {
  /** 当前 pending 文件里的教训条数。 */
  total: number
  /**
   * 相对上一次 pending 文件新增的候选条数（首次出现为 total；内容未变化为 0）。
   * 启动提示只据此播报新增项，避免每次启动重复刷同一批待并入候选。
   */
  newLessons: number
  /** 未达门槛且尚未并入的收件箱信号数（单次观测，等下次复现）。 */
  belowThreshold: number
  /** 这次派生的教训目标作用域：仓库内或用户级。 */
  scope: 'repo' | 'user'
  /** 目标教训文件路径（可能是尚不存在的用户级文件）。 */
  lessonsPath: string
}

/**
 * 启动时调用：从收件箱重新派生 pending 教训。
 *
 * 优先用仓库内 `apps/cli/crsi-lessons.md`；安装版用户没有该文件时回退到
 * `~/.mipham/crsi/lessons.md` —— 用户级路径由此同样能产出 pending，并由
 * `/crsi propose --pending` → 人类批准写入（在线自学习不再要求用户在源码仓库里）。
 * 没有任何可渲染内容时不凭空创建空 pending 文件。
 */
export function refreshPendingLessons(
  startDir: string,
  opts: {
    inboxPath?: string
    pendingPath?: string
    timestamp?: string
    revokedPath?: string
    snapshotPath?: string
    userLessonsPath?: string
    ignoredPath?: string
  } = {},
): RefreshResult {
  const location = resolveLessonsLocation(startDir, { userPath: opts.userLessonsPath })
  const lessonsPath = location.path

  const merged = readRegularFileSync(lessonsPath) ?? ''
  const ignored = loadIgnoredSignalKeys(opts.ignoredPath)

  // 顺序不能反：先同步「人删掉了什么」，再派生 pending。反过来的话，被删的那条
  // 会在同一轮里先被渲染出来，下一轮才被过滤 —— 中间那一轮就是「人的决定被覆盖」。
  let revoked = new Set<string>()
  try {
    syncRevocations(merged, {
      at: opts.timestamp,
      ledgerPath: opts.revokedPath,
      snapshotPath: opts.snapshotPath,
    })
    revoked = loadRevoked(opts.revokedPath)
  } catch {
    // 台账读写失败不阻断启动：本次仍能产出 pending，只是撤回过滤不可用。
    // 下一次成功的同步会把台账补上，不会丢「删除」这个事实（快照还没被覆盖）。
  }

  const signals = readSignals(opts.inboxPath)
  const content = pendingLessonsMarkdown(
    signals,
    merged,
    opts.timestamp ?? new Date().toISOString(),
    { revoked, ignored },
  )
  const pendingPath = opts.pendingPath ?? pendingLessonsPath()
  const previousHeadings = new Set(pendingLessonHeadings(readRegularFileSync(pendingPath) ?? ''))
  const headings = pendingLessonHeadings(content)
  if (content || existsSync(pendingPath)) writePendingLessons(content, pendingPath)
  return {
    total: headings.length,
    newLessons: headings.filter((h) => !previousHeadings.has(h)).length,
    belowThreshold: belowThresholdSignals(signals, merged, MIN_SIGNAL_OCCURRENCES, revoked, ignored)
      .length,
    scope: location.scope,
    lessonsPath,
  }
}

/**
 * 收件箱信号 → `/crsi propose` 能吃的 insight 形状。
 *
 * 这是「重启后仍能学习」那一步：`produceCrsiProposal` 只认 `CrsiInsight[]`，
 * 而进程内的 `accumulatedInsights` 重启即空。
 */
export function insightsToSignals(insights: CrsiInsight[]): CrsiSignal[] {
  return insights.map((insight) => ({
    category: insight.category,
    title: insight.description,
    severity: insight.severity,
    suggestion: insight.suggestion,
    evidence: insight.evidence,
    ...(insight.problemKey ? { problemKey: insight.problemKey } : {}),
    ...(insight.taskIds !== undefined ? { taskIds: insight.taskIds } : {}),
  }))
}

/**
 * 按顶层 `## ` 把教训 markdown 切成块（前言/说明不混进任何一块）。
 *
 * pending 文件是独立写的，并入前要逐块与 `crsi-lessons.md` 比对 —— 按块比对，
 * 不按整份文本比对，才能做到「只并入新的那几条」。
 */
export function splitLessonBlocks(markdown: string): string[] {
  const blocks: string[] = []
  let current: string[] | null = null
  for (const line of markdown.split('\n')) {
    if (line.startsWith('## ')) {
      if (current) blocks.push(current.join('\n'))
      current = [line]
      continue
    }
    if (current) current.push(line)
  }
  if (current) blocks.push(current.join('\n'))
  return blocks
}

export function pendingToInsights(signals: CrsiSignal[]): CrsiInsight[] {
  return signals.map((signal) => ({
    category: signal.category,
    description: signal.title,
    severity:
      signal.severity === 'critical' || signal.severity === 'warning' ? signal.severity : 'info',
    suggestion: signal.suggestion,
    evidence: signal.evidence,
    autoApplicable: true,
    ...(signal.problemKey ? { problemKey: signal.problemKey } : {}),
    ...(signal.taskIds !== undefined ? { taskIds: signal.taskIds } : {}),
  }))
}

export const MAX_INBOX_STATS_ROWS = 10

/** `/crsi stats` 的信号收件箱只读段：重复数与独立事故证据（S1-8）。 */
export function renderInboxReport(signals: CrsiSignal[], ignored?: ReadonlySet<string>): string {
  const lines: string[] = ['### 信号收件箱（只读 · 独立事故证据）']
  const ignoredCount = ignored ? signals.filter((s) => ignored.has(signalKey(s))).length : 0
  const active = ignored ? signals.filter((s) => !ignored.has(signalKey(s))) : signals
  if (active.length === 0) {
    lines.push(
      ignoredCount > 0
        ? `暂无未忽略的收件箱信号（已忽略 ${ignoredCount} 条；/crsi inbox 查看）。`
        : '暂无收件箱信号（信号收件箱为空）。',
    )
    lines.push(
      '只读：入库门槛（≥2 次复现）与逐字 critical 豁免不变；distinctTasks 只记录观察到的去重事故键，不改门槛、不进闸门。',
    )
    lines.push(
      '排序（只读）：--pending 按分歧/熵感知优先级排序，并保留 20% 哈希随机锚（门槛不变）。',
    )
    return lines.join('\n')
  }
  const ready = readySignals(active).length
  const withDistinct = active.filter((s) => s.distinctTasks !== undefined).length
  const withoutDistinct = active.length - withDistinct
  lines.push(
    `信号 ${active.length} 条：ready ${ready} · belowThreshold ${active.length - ready} · ` +
      `带 distinctTasks ${withDistinct} · 缺 distinctTasks ${withoutDistinct}（未测得，不当作 0）` +
      (ignoredCount > 0 ? ` · 已忽略 ${ignoredCount}` : ''),
  )
  for (const s of active.slice(0, MAX_INBOX_STATS_ROWS)) {
    const d = s.distinctTasks
    const distinctText =
      d === undefined
        ? '未测得'
        : `${d.length}${d.length > 0 ? `（${d.slice(0, 3).join(', ')}${d.length > 3 ? ' …' : ''}）` : ''}`
    lines.push(
      `- [${s.category}] ${s.title}: occurrences ${signalOccurrences(s)} · distinctTasks ${distinctText} · ${meetsSignalThreshold(s) ? 'ready' : 'belowThreshold'}`,
    )
  }
  if (active.length > MAX_INBOX_STATS_ROWS) {
    lines.push(`… 另有 ${active.length - MAX_INBOX_STATS_ROWS} 条信号未列出`)
  }
  lines.push(
    '只读：入库门槛（≥2 次复现）与逐字 critical 豁免不变；distinctTasks 只记录观察到的去重事故键，不改门槛、不进闸门。',
  )
  lines.push('排序（只读）：--pending 按分歧/熵感知优先级排序，并保留 20% 哈希随机锚（门槛不变）。')
  return lines.join('\n')
}
