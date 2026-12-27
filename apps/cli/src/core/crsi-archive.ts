/**
 * CRSI Archive — DGM / AIDE² 谱系台账的只读档案。
 *
 * 只读、只列、不路由、不删、不自动选父代：
 *   - 谱系（parentId / baseContentHash / candidateContentHash）由测量与决定路径落账；
 *   - 本模块从 improvements.jsonl + decisions.jsonl 派生可读档案：
 *     按 skill 的接受/拒绝、探索最多/最少目标、当前最佳分支、踏脚石提示、支系生产力、谱系权重建议。
 *   - 「缺席」不是「根」：旧记录没有 parentId 时不计入显式根，也不冒充已谱系化。
 */
import type { CrsiDecision, ImprovementRecord, ImprovementVerdict } from './improvement-track'

export interface ArchiveWeight {
  id: string
  skillName?: string
  filePath?: string
  /** post 臂平均分；无 postScores 的记录为 null（未测得 ≠ 0）。 */
  score: number | null
  /** 直接子代数（记录 parentId === id）。 */
  children: number
  /** 建议权重（只读）：max(1, score) / (1 + children)；无分数为 null。 */
  weight: number | null
}

export interface ArchiveSkillRow {
  skillName: string
  measured: number
  improved: number
  regressed: number
  inconclusive: number
  approved: number
  merged: number
  rejected: number
  gateRejected: number
}

export interface ArchiveTargetRow {
  filePath: string
  skillName?: string
  attempts: number
  decisions: number
}

export interface ArchiveBranchNode {
  id: string
  kind: 'record' | 'decision' | 'unknown'
  score: number | null
  skillName?: string
  verdict?: ImprovementVerdict
}

export interface ArchiveBestBranch {
  id: string
  skillName?: string
  score: number
  timestamp: string
  chain: ArchiveBranchNode[]
}

export interface ArchiveSteppingStone {
  recordId: string
  skillName?: string
  filePath?: string
  verdict?: ImprovementVerdict
  reason: 'lineage' | 'problemKey'
  laterImprovedIds: string[]
}

export interface ArchiveCladeRow {
  id: string
  kind: 'record' | 'decision' | 'both'
  skillName?: string
  filePath?: string
  ownVerdict?: ImprovementVerdict
  /** 自身记录的 deltaMean；决定节点或无测量时为 null（未测得 ≠ 0）。 */
  ownDeltaMean: number | null
  /** 支系节点数（自身 + 全部后代，按 parentId 合并记录与决定节点）。 */
  cladeSize: number
  /** 支系内已测记录数（自身 + 后代记录）。 */
  measured: number
  improved: number
  regressed: number
  inconclusive: number
  descendantMeasured: number
  descendantImproved: number
  /** 支系内已测记录 deltaMean 均值；无已测记录为 null（未测得 ≠ 0）。 */
  meanDeltaMean: number | null
}

function filePathOf(r: ImprovementRecord): string | undefined {
  return Array.isArray(r.changeSet) && r.changeSet.length > 0 ? r.changeSet[0] : undefined
}

function postScore(r: ImprovementRecord): number | null {
  const p = r.postScores
  if (!Array.isArray(p) || p.length === 0) return null
  const nums = p.filter((n) => typeof n === 'number' && Number.isFinite(n))
  if (nums.length === 0) return null
  return nums.reduce((a, b) => a + b, 0) / nums.length
}

/**
 * DGM 式父代权重（只读建议，不改路由）：
 * 性能项 = post 均分（最低 1，避免零分节点永远无机会）；新颖项 = 1/(1+直接子代数)。
 * 无 postScores 的节点 weight 为 null（未测得 ≠ 0）。
 */
export function computeArchiveWeights(records: ImprovementRecord[]): ArchiveWeight[] {
  const children = new Map<string, number>()
  for (const r of records) {
    if (typeof r.parentId === 'string') {
      children.set(r.parentId, (children.get(r.parentId) ?? 0) + 1)
    }
  }
  const weights: ArchiveWeight[] = records.map((r) => {
    const score = postScore(r)
    const childCount = children.get(r.id) ?? 0
    const filePath = filePathOf(r)
    return {
      id: r.id,
      ...(r.skillName ? { skillName: r.skillName } : {}),
      ...(filePath ? { filePath } : {}),
      score,
      children: childCount,
      weight: score === null ? null : Math.max(1, score) / (1 + childCount),
    }
  })
  return weights.sort((a, b) => {
    if (a.weight === null && b.weight === null) return a.id.localeCompare(b.id)
    if (a.weight === null) return 1
    if (b.weight === null) return -1
    return b.weight - a.weight || a.id.localeCompare(b.id)
  })
}

/** GEA 新颖度默认近邻数（论文 M=4）。 */
export const ARCHIVE_NOVELTY_NEIGHBORS = 4

export interface ArchiveNoveltyRow {
  id: string
  skillName?: string
  score: number | null
  /** k 近邻平均余弦距离（同 skill、共享题 id）；无可比邻居 ⇒ null（未测得 ≠ 0）。 */
  novelty: number | null
  compared: number
  nearestId?: string
  nearestDistance?: number
  /** 性能 × √新颖度；任一缺席 ⇒ null。 */
  weight: number | null
}

/** 逐题 post 通过率向量；无 taskEvidence 或全题 postSeen=0 ⇒ null（不补 0）。 */
function taskPassVector(r: ImprovementRecord): Map<string, number> | null {
  const ev = r.taskEvidence
  if (!Array.isArray(ev) || ev.length === 0) return null
  const vec = new Map<string, number>()
  for (const e of ev) {
    if (!e || typeof e.id !== 'string' || !(e.postSeen > 0)) continue
    const rate = e.postPass / e.postSeen
    if (!Number.isFinite(rate)) continue
    vec.set(e.id, Math.min(1, Math.max(0, rate)))
  }
  return vec.size > 0 ? vec : null
}

function cosineDistance(
  a: Map<string, number>,
  b: Map<string, number>,
  shared: string[],
): number | null {
  if (shared.length === 0) return null
  let dot = 0
  let na = 0
  let nb = 0
  for (const id of shared) {
    const x = a.get(id)!
    const y = b.get(id)!
    dot += x * y
    na += x * x
    nb += y * y
  }
  // 零向量没有方向 ⇒ 不可比（不冒充距离 1）。
  if (na === 0 || nb === 0) return null
  const d = 1 - dot / Math.sqrt(na * nb)
  return Math.min(1, Math.max(0, d))
}

/**
 * GEA（arXiv 2602.04837，只读）性能 × 新颖度：同 skill 记录按逐题 post 通过率向量
 * 的余弦距离取 k 近邻平均距离；仅比较共享题 id。缺席一律 null，不补 0。
 */
export function computeArchiveNovelty(
  records: ImprovementRecord[],
  k: number = ARCHIVE_NOVELTY_NEIGHBORS,
): ArchiveNoveltyRow[] {
  const eligible = records
    .map((r) => ({ r, vec: taskPassVector(r) }))
    .filter(
      (x): x is { r: ImprovementRecord; vec: Map<string, number> } =>
        x.vec !== null && typeof x.r.skillName === 'string' && x.r.skillName.length > 0,
    )

  const rows: ArchiveNoveltyRow[] = eligible.map(({ r, vec }) => {
    const distances: Array<{ id: string; distance: number }> = []
    for (const other of eligible) {
      if (other.r.id === r.id || other.r.skillName !== r.skillName) continue
      const shared = [...vec.keys()].filter((id) => other.vec.has(id))
      const distance = cosineDistance(vec, other.vec, shared)
      if (distance === null) continue
      distances.push({ id: other.r.id, distance })
    }
    distances.sort((a, b) => a.distance - b.distance || a.id.localeCompare(b.id))
    const nearest = distances[0]
    const near = distances.slice(0, Math.max(1, k))
    const novelty = near.length > 0 ? near.reduce((a, x) => a + x.distance, 0) / near.length : null
    const score = postScore(r)
    const weight = score !== null && novelty !== null ? score * Math.sqrt(novelty) : null
    return {
      id: r.id,
      ...(r.skillName ? { skillName: r.skillName } : {}),
      score,
      novelty,
      compared: distances.length,
      ...(nearest ? { nearestId: nearest.id, nearestDistance: nearest.distance } : {}),
      weight,
    }
  })
  return rows.sort((a, b) => {
    if (a.weight === null && b.weight === null) return a.id.localeCompare(b.id)
    if (a.weight === null) return 1
    if (b.weight === null) return -1
    return b.weight - a.weight || a.id.localeCompare(b.id)
  })
}

/**
 * 踏脚石候选：某条**无收益**（verdict !== 'improved'）的测量记录，
 * 要么在谱系上是后续 improved 记录的祖先（parentId 链），
 * 要么与后续 improved 记录共享 problemKey（无谱系时的回退）。
 * 只提示，不删不改。
 */
export function findSteppingStones(records: ImprovementRecord[]): ArchiveSteppingStone[] {
  const children = new Map<string, ImprovementRecord[]>()
  for (const r of records) {
    if (typeof r.parentId === 'string') {
      const list = children.get(r.parentId) ?? []
      list.push(r)
      children.set(r.parentId, list)
    }
  }
  const descendants = (id: string): ImprovementRecord[] => {
    const out: ImprovementRecord[] = []
    const queue = [...(children.get(id) ?? [])]
    const seen = new Set<string>()
    while (queue.length > 0) {
      const cur = queue.shift()!
      if (seen.has(cur.id)) continue
      seen.add(cur.id)
      out.push(cur)
      queue.push(...(children.get(cur.id) ?? []))
    }
    return out
  }
  const stones: ArchiveSteppingStone[] = []
  for (const r of records) {
    if (r.verdict === 'improved') continue
    const later = (x: ImprovementRecord) => (x.timestamp ?? '') > (r.timestamp ?? '')
    const lineageIds = descendants(r.id)
      .filter((d) => d.verdict === 'improved' && later(d))
      .map((d) => d.id)
    if (lineageIds.length > 0) {
      stones.push({
        recordId: r.id,
        ...(r.skillName ? { skillName: r.skillName } : {}),
        ...(filePathOf(r) ? { filePath: filePathOf(r)! } : {}),
        ...(r.verdict ? { verdict: r.verdict } : {}),
        reason: 'lineage',
        laterImprovedIds: [...new Set(lineageIds)].sort(),
      })
      continue
    }
    if (!r.problemKey) continue
    const problemIds = records
      .filter(
        (x) =>
          x.id !== r.id && x.verdict === 'improved' && x.problemKey === r.problemKey && later(x),
      )
      .map((x) => x.id)
    if (problemIds.length > 0) {
      stones.push({
        recordId: r.id,
        ...(r.skillName ? { skillName: r.skillName } : {}),
        ...(filePathOf(r) ? { filePath: filePathOf(r)! } : {}),
        ...(r.verdict ? { verdict: r.verdict } : {}),
        reason: 'problemKey',
        laterImprovedIds: [...new Set(problemIds)].sort(),
      })
    }
  }
  return stones.sort(
    (a, b) =>
      b.laterImprovedIds.length - a.laterImprovedIds.length || a.recordId.localeCompare(b.recordId),
  )
}

/**
 * ClinEvolve–Lineage（arXiv 2612.41292）支系生产力（只读诊断）：
 * 按 parentId 把 measurements + decisions 合并为版本树；一个节点的支系 = 自身 + 全部后代，
 * 以支系内已测记录的平均 Δ 作为「支系均值增益」，而不是只看节点自身分数。
 * 决定节点可以没有自身测量（ownDeltaMean = null，未测得 ≠ 0）。
 * 仅供 /crsi stats 的 Archive 段阅读；不改路由、不自动选父代、不进任何闸门。
 */
export function computeCladeProductivity(
  records: ImprovementRecord[],
  decisions: CrsiDecision[] = [],
): ArchiveCladeRow[] {
  interface Node {
    id: string
    parentId?: string | null
    record?: ImprovementRecord
    decision?: CrsiDecision
  }
  const nodes = new Map<string, Node>()
  const ensure = (id: string): Node => {
    let n = nodes.get(id)
    if (!n) {
      n = { id }
      nodes.set(id, n)
    }
    return n
  }
  for (const r of records) {
    const n = ensure(r.id)
    n.record = r
    if (r.parentId !== undefined) n.parentId = r.parentId
  }
  for (const d of decisions) {
    const n = ensure(d.id)
    n.decision = d
    if (n.parentId === undefined && d.parentId !== undefined) n.parentId = d.parentId
  }
  const children = new Map<string, string[]>()
  for (const n of nodes.values()) {
    if (typeof n.parentId === 'string') {
      const list = children.get(n.parentId) ?? []
      list.push(n.id)
      children.set(n.parentId, list)
    }
  }
  const collectDescendants = (id: string): string[] => {
    const out: string[] = []
    const seen = new Set<string>()
    const queue = [...(children.get(id) ?? [])]
    while (queue.length > 0) {
      const cur = queue.shift()!
      if (seen.has(cur) || cur === id) continue
      seen.add(cur)
      out.push(cur)
      queue.push(...(children.get(cur) ?? []))
    }
    return out
  }
  const rows: ArchiveCladeRow[] = []
  for (const n of nodes.values()) {
    const descendants = collectDescendants(n.id)
    const cladeIds = [n.id, ...descendants]
    const measuredRecords = cladeIds
      .map((id) => nodes.get(id)?.record)
      .filter((r): r is ImprovementRecord => r !== undefined)
    if (measuredRecords.length === 0) continue
    const deltas = measuredRecords
      .map((r) => r.deltaMean)
      .filter((x) => typeof x === 'number' && Number.isFinite(x))
    const own = n.record
    const ownDelta = own && Number.isFinite(own.deltaMean) ? own.deltaMean : null
    const filePath = own ? filePathOf(own) : n.decision?.filePath
    const kind: ArchiveCladeRow['kind'] = own && n.decision ? 'both' : own ? 'record' : 'decision'
    const descendantRecords = descendants
      .map((id) => nodes.get(id)?.record)
      .filter((r): r is ImprovementRecord => r !== undefined)
    rows.push({
      id: n.id,
      kind,
      ...(own?.skillName ? { skillName: own.skillName } : {}),
      ...(filePath ? { filePath } : {}),
      ...(own?.verdict ? { ownVerdict: own.verdict } : {}),
      ownDeltaMean: ownDelta,
      cladeSize: cladeIds.length,
      measured: measuredRecords.length,
      improved: measuredRecords.filter((r) => r.verdict === 'improved').length,
      regressed: measuredRecords.filter((r) => r.verdict === 'regressed').length,
      inconclusive: measuredRecords.filter((r) => r.verdict === 'inconclusive').length,
      descendantMeasured: descendantRecords.length,
      descendantImproved: descendantRecords.filter((r) => r.verdict === 'improved').length,
      meanDeltaMean: deltas.length > 0 ? deltas.reduce((a, b) => a + b, 0) / deltas.length : null,
    })
  }
  return rows.sort((a, b) => {
    if (a.meanDeltaMean === null && b.meanDeltaMean === null) return a.id.localeCompare(b.id)
    if (a.meanDeltaMean === null) return 1
    if (b.meanDeltaMean === null) return -1
    return (
      b.meanDeltaMean - a.meanDeltaMean ||
      b.improved - a.improved ||
      b.measured - a.measured ||
      a.id.localeCompare(b.id)
    )
  })
}

function buildSkillRows(
  records: ImprovementRecord[],
  decisions: CrsiDecision[],
): ArchiveSkillRow[] {
  const rows = new Map<string, ArchiveSkillRow>()
  const getRow = (skillName: string): ArchiveSkillRow => {
    let r = rows.get(skillName)
    if (!r) {
      r = {
        skillName,
        measured: 0,
        improved: 0,
        regressed: 0,
        inconclusive: 0,
        approved: 0,
        merged: 0,
        rejected: 0,
        gateRejected: 0,
      }
      rows.set(skillName, r)
    }
    return r
  }
  const byId = new Map<string, ImprovementRecord>()
  const fileSkill = new Map<string, string>()
  for (const rec of records) {
    byId.set(rec.id, rec)
    const key = rec.skillName ?? '（未标 skill）'
    const sr = getRow(key)
    sr.measured += 1
    if (rec.verdict === 'improved') sr.improved += 1
    else if (rec.verdict === 'regressed') sr.regressed += 1
    else if (rec.verdict === 'inconclusive') sr.inconclusive += 1
    for (const fp of Array.isArray(rec.changeSet) ? rec.changeSet : []) {
      fileSkill.set(fp, key)
    }
  }
  for (const d of decisions) {
    const byIdSkill = byId.get(d.id)?.skillName
    const fileKey = d.filePath ? fileSkill.get(d.filePath) : undefined
    const skillName = byIdSkill ?? fileKey ?? '（未标 skill）'
    const sr = getRow(skillName)
    if (d.source === 'gate') {
      if (d.decision === 'rejected') sr.gateRejected += 1
      continue
    }
    if (d.decision === 'approved') {
      sr.approved += 1
      if (d.outcome === 'merged') sr.merged += 1
    } else {
      sr.rejected += 1
    }
  }
  return [...rows.values()].sort((a, b) => a.skillName.localeCompare(b.skillName))
}

function buildTargets(records: ImprovementRecord[], decisions: CrsiDecision[]): ArchiveTargetRow[] {
  const byPath = new Map<string, ArchiveTargetRow>()
  const row = (filePath: string): ArchiveTargetRow => {
    let r = byPath.get(filePath)
    if (!r) {
      r = { filePath, attempts: 0, decisions: 0 }
      byPath.set(filePath, r)
    }
    return r
  }
  for (const rec of records) {
    for (const fp of Array.isArray(rec.changeSet) ? rec.changeSet : []) {
      const r = row(fp)
      r.attempts += 1
      if (rec.skillName && !r.skillName) r.skillName = rec.skillName
    }
  }
  for (const d of decisions) {
    if (!d.filePath) continue
    row(d.filePath).decisions += 1
  }
  return [...byPath.values()].sort(
    (a, b) =>
      b.attempts + b.decisions - (a.attempts + a.decisions) || a.filePath.localeCompare(b.filePath),
  )
}

export function findBestBranch(
  records: ImprovementRecord[],
  decisions: CrsiDecision[],
): ArchiveBestBranch | null {
  const scored = records
    .map((r) => ({ r, score: postScore(r) }))
    .filter((x): x is { r: ImprovementRecord; score: number } => x.score !== null)
  if (scored.length === 0) return null
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (b.r.timestamp ?? '').localeCompare(a.r.timestamp ?? '') ||
      a.r.id.localeCompare(b.r.id),
  )
  const best = scored[0]!
  const recById = new Map(records.map((r) => [r.id, r]))
  const decById = new Map(decisions.map((d) => [d.id, d]))
  const chain: ArchiveBranchNode[] = [
    {
      id: best.r.id,
      kind: 'record',
      score: best.score,
      ...(best.r.skillName ? { skillName: best.r.skillName } : {}),
      ...(best.r.verdict ? { verdict: best.r.verdict } : {}),
    },
  ]
  const visited = new Set<string>([best.r.id])
  let parentId: string | null | undefined = best.r.parentId
  while (typeof parentId === 'string' && !visited.has(parentId) && chain.length < 50) {
    visited.add(parentId)
    const parentRec = recById.get(parentId)
    if (parentRec) {
      const score = postScore(parentRec)
      chain.push({
        id: parentRec.id,
        kind: 'record',
        score,
        ...(parentRec.skillName ? { skillName: parentRec.skillName } : {}),
        ...(parentRec.verdict ? { verdict: parentRec.verdict } : {}),
      })
      parentId = parentRec.parentId
      continue
    }
    const parentDec = decById.get(parentId)
    if (parentDec) {
      chain.push({
        id: parentDec.id,
        kind: 'decision',
        score: null,
      })
      parentId = parentDec.parentId
      continue
    }
    chain.push({ id: parentId, kind: 'unknown', score: null })
    break
  }
  return {
    id: best.r.id,
    ...(best.r.skillName ? { skillName: best.r.skillName } : {}),
    score: best.score,
    timestamp: best.r.timestamp ?? '',
    chain,
  }
}

export function renderArchiveReport(
  records: ImprovementRecord[],
  decisions: CrsiDecision[],
): string {
  const lines: string[] = ['', '### Archive（只读 · DGM/AIDE² 谱系）']
  if (records.length === 0 && decisions.length === 0) {
    lines.push('暂无改进或决定台账记录。')
    return lines.join('\n')
  }
  const lineageMarked = records.filter((r) => r.parentId !== undefined).length
  const roots = records.filter((r) => r.parentId === null).length
  const unmarked = records.length - lineageMarked
  const decisionsMarked = decisions.filter((d) => d.parentId !== undefined).length
  lines.push(
    `测量节点 ${records.length} · 决定 ${decisions.length} · 记录谱系已标 ${lineageMarked}（显式根 ${roots}）· 未标 ${unmarked}（旧记录/未标，不等于根）· 决定带谱系 ${decisionsMarked}`,
  )

  lines.push('', '**按 skill 的接受/拒绝（只读）**')
  const skills = buildSkillRows(records, decisions)
  if (skills.length === 0) {
    lines.push('- 暂无。')
  } else {
    for (const s of skills) {
      lines.push(
        `- ${s.skillName}: 测量 ${s.measured}（improved ${s.improved} / regressed ${s.regressed} / inconclusive ${s.inconclusive}）· 批准 ${s.approved}（merged ${s.merged}）· 拒绝 ${s.rejected} · 闸拒 ${s.gateRejected}`,
      )
    }
  }

  const targets = buildTargets(records, decisions)
  lines.push('', '**探索目标（读数，不改变路由）**')
  if (targets.length === 0) {
    lines.push('- 暂无目标记录。')
  } else {
    const most = [...targets]
      .sort(
        (a, b) =>
          b.attempts + b.decisions - (a.attempts + a.decisions) ||
          a.filePath.localeCompare(b.filePath),
      )
      .slice(0, 3)
    const least = [...targets]
      .sort(
        (a, b) =>
          a.attempts + a.decisions - (b.attempts + b.decisions) ||
          a.filePath.localeCompare(b.filePath),
      )
      .slice(0, 3)
    const fmt = (t: ArchiveTargetRow) =>
      `${t.filePath}${t.skillName ? `（${t.skillName}）` : ''}：${t.attempts} 次测量 / ${t.decisions} 次决定`
    lines.push(`- 探索最多: ${most.map(fmt).join('；')}`)
    lines.push(`- 探索最少: ${least.map(fmt).join('；')}`)
  }

  const best = findBestBranch(records, decisions)
  lines.push('', '**当前最佳分支（只读，不自动改选父代）**')
  if (!best) {
    lines.push('- 暂无可评分分支（没有带 postScores 的测量记录）。')
  } else {
    const chain = best.chain
      .map((n) =>
        n.kind === 'record' && n.score !== null
          ? `${n.id}（post ${n.score.toFixed(1)}）`
          : `${n.id}（${n.kind}）`,
      )
      .join(' ← ')
    lines.push(
      `- ${best.id}${best.skillName ? `（${best.skillName}）` : ''} post 均分 ${best.score.toFixed(1)} · ${best.timestamp || '时间未标'}`,
    )
    lines.push(`- 谱系: ${chain}`)
  }

  const stones = findSteppingStones(records)
  lines.push('', '**踏脚石候选（无收益但有后续改进；只提示，不删不批）**')
  if (stones.length === 0) {
    lines.push('- 未发现（按 parentId 谱系 / problemKey 回退）。')
  } else {
    for (const s of stones.slice(0, 10)) {
      lines.push(
        `- ${s.recordId}${s.verdict ? ` [${s.verdict}]` : ''}${s.skillName ? ` · ${s.skillName}` : ''} → 后续 improved: ${s.laterImprovedIds.join(', ')}（${s.reason === 'lineage' ? '谱系' : 'problemKey 回退'}）`,
      )
    }
  }

  const weights = computeArchiveWeights(records)
  const clades = computeCladeProductivity(records, decisions)
  lines.push('', '**支系生产力（ClinEvolve–Lineage，只读；按支系均值 Δ，不改路由/选父代）**')
  if (clades.length === 0) {
    lines.push('- 暂无带测量记录的支系节点。')
  } else if (!clades.some((c) => c.cladeSize > 1)) {
    lines.push('- 暂无带 parentId 的谱系链接（未标谱系的旧记录不冒充根/支系）。')
  } else {
    for (const c of clades.slice(0, 5)) {
      const own =
        c.ownVerdict !== undefined
          ? `${c.ownVerdict}（Δ ${c.ownDeltaMean === null ? '未测得' : c.ownDeltaMean.toFixed(1)}）`
          : `未测（Δ ${c.ownDeltaMean === null ? '未测得' : c.ownDeltaMean.toFixed(1)}）`
      const stone =
        c.ownVerdict !== undefined && c.ownVerdict !== 'improved' && c.improved > 0
          ? ' · 自身非 improved 但支系有 improved'
          : ''
      lines.push(
        `- ${c.id}${c.kind === 'record' ? '' : `（${c.kind === 'decision' ? '决定节点' : '记录+决定'}）`}${c.skillName ? ` · ${c.skillName}` : ''} · 自身 ${own} · 支系 ${c.measured} 条测量（improved ${c.improved} / regressed ${c.regressed} / inconclusive ${c.inconclusive}；后代 improved ${c.descendantImproved}）· 支系均值 Δ ${c.meanDeltaMean === null ? '未测得' : c.meanDeltaMean.toFixed(1)}${stone}`,
      )
    }
    if (clades.length > 5) lines.push(`… 另有 ${clades.length - 5} 个支系节点未列出`)
    const observed = clades.filter((c) => c.kind !== 'decision' && c.ownDeltaMean !== null)
    const greedyTop = [...observed].sort(
      (a, b) => b.ownDeltaMean! - a.ownDeltaMean! || a.id.localeCompare(b.id),
    )[0]
    const cladeTop = observed[0]
    if (greedyTop && cladeTop) {
      lines.push(
        `- 选择对比: 贪心最高自身 Δ = ${greedyTop.id}（${greedyTop.ownDeltaMean!.toFixed(1)}）· 支系最高均值 Δ = ${cladeTop.id}（${cladeTop.meanDeltaMean === null ? '未测得' : cladeTop.meanDeltaMean.toFixed(1)}）${greedyTop.id === cladeTop.id ? '（一致）' : '（不同；只读，不自动改选父代）'}`,
      )
    }
  }

  const scoredWeights = weights.filter((w) => w.weight !== null)
  lines.push('', '**谱系权重建议（只读；DGM 性能 × 1/(1+直接子代数)，不改路由）**')
  if (scoredWeights.length === 0) {
    lines.push('- 暂无可计算权重的节点（缺 postScores；未测得 ≠ 0）。')
  } else {
    for (const w of scoredWeights.slice(0, 5)) {
      lines.push(
        `- ${w.id}${w.skillName ? ` · ${w.skillName}` : ''} · post 均分 ${w.score === null ? '未测得' : w.score.toFixed(1)} · 子代 ${w.children} · 权重 ${w.weight === null ? '未测得' : w.weight.toFixed(2)}`,
      )
    }
  }

  const noveltyRows = computeArchiveNovelty(records).filter((n) => n.novelty !== null)
  lines.push('', '**性能 × 新颖度（GEA，只读；同 skill 逐题通过向量的 k 近邻平均距离）**')
  if (noveltyRows.length === 0) {
    lines.push('- 暂无（需同 skill ≥2 条带 taskEvidence 的记录；缺席 = 未测得，不补 0）')
  } else {
    for (const n of noveltyRows.slice(0, 5)) {
      lines.push(
        `- ${n.id}${n.skillName ? ` · ${n.skillName}` : ''} · post 均分 ${n.score === null ? '未测得' : n.score.toFixed(1)} · 新颖度 ${n.novelty!.toFixed(3)}（比较 ${n.compared}${n.nearestId ? `，最近 ${n.nearestId} ${n.nearestDistance!.toFixed(2)}` : ''}）· 性能×√新颖度 ${n.weight === null ? '未测得' : n.weight.toFixed(2)}`,
      )
    }
    if (noveltyRows.length > 5) lines.push(`… 另有 ${noveltyRows.length - 5} 条未列出`)
  }
  return lines.join('\n')
}
