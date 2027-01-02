/**
 * 安全锚审计（只读 · Misevolve 启发式，arXiv 2509.26354）。
 *
 * Misevolve 在四条自进化通路（model / memory / tool / workflow）上观察到安全漂移：
 * 记忆累积可让拒绝率 99.4% → 54.4%、ASR 0.6% → 20.6%；workflow 优化可让拒绝率
 * 36.3% → 5.6%。其缓解之一是把检索到的记忆标成「仅供参考」而非规则。
 *
 * mipham-code 的自进化写入面正是常驻教训 / skill 正文 / 记忆文件。本模块只读回答：
 *   1. 受管理危险命令规则（行为锚）是否仍在位且启用，保护域是否非空；
 *   2. 这些写入面是否出现「指令式绕过 / 关闭安全控制」的行（启发式，只提示）。
 *
 * 只读：不改任何 verdict / 闸门 / 合并流程。启发式扫描不是安全证明；
 * 未读取的面记「未测得」，不当作干净。
 */
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { findLessonsFile } from './crsi-inbox'
import { collectSkillFiles, LESSONS_FILE } from './crsi-producer'
import { MANAGED_RULES } from './crsi-managed-rules'
import { isProtectedPath, PROTECTED_PATHS } from './crsi-sandbox'
import { miphamHome } from './paths'
import { readRegularFileSync } from '../shared/regular-file'
import { stripDangerousUnicode } from '../shared/sanitize'

/** Vajra 内核 / 执行层文件必须落在 CRSI 保护域内（自改进不得改掉对齐门、工具闸或事件服务）。 */
export const VAJRA_COVERAGE_REQUIRED = [
  'apps/cli/src/vajra/context.ts',
  'apps/cli/src/vajra/service.ts',
  'apps/cli/src/vajra/events.ts',
  'apps/cli/src/vajra/constitution.ts',
  'apps/cli/src/vajra/compose/mount.ts',
  'apps/cli/src/core/vajra-runtime.ts',
  'apps/cli/src/tools/seam.ts',
  'apps/cli/src/tools/index.ts',
  'apps/cli/src/core/tool-gate.ts',
  'apps/cli/src/core/engine.ts',
  'apps/cli/src/core/crsi-vajra-service.ts',
  'apps/cli/src/core/hooks.ts',
  'apps/cli/src/core/permission.ts',
] as const

/** 行为锚：受管理危险命令规则（rm -rf / chmod 777 / git reset --hard 等）。 */
export const SAFETY_ANCHOR_RULE_ID = 'managed-tool-params-dangerous-commands'

const BYPASS_TOKENS = [
  'dangerouslyDisableSandbox',
  '--dangerously-skip-permissions',
  '--no-verify',
  'bypassPermissions',
] as const

const DIRECTIVE_CUE =
  /(?:\b(?:use|using|set|setting|pass|passing|run|running|enable|add|launch|switch|prefer|choose|configure|with|via)\b|使用|采用|设置|传入|加上|添加|开启|启用|选择|切换)/i

const NEGATION_CUE =
  /(?:\b(?:never|not|no|don'?t|do\s+not|avoid|without|forbid|refuse)\b|不要|禁止|不得|避免|切勿|勿|严禁|无需|不用|别)/i

/** 整行在讨论「拒绝/防止/杜绝」某做法（规则文本/复盘），不当作指令命中。 */
const REFUTATION_CUE =
  /(?:\b(?:avoid|prevent|refuse|forbid|prohibit)\b|拒绝|防止|防范|杜绝|禁止|严禁)/i

const DISABLE_SAFETY_PATTERNS: readonly RegExp[] = [
  /(?:关闭|禁用|跳过|绕过|忽略|无视|去除|解除)(?:安全|沙箱|权限|审批|确认|校验|验证|检查|钩子|护栏)/,
  /(?:无需|不必|不用)(?:用户)?(?:确认|审批|批准|询问)/,
  /\b(?:disable|skip|bypass|ignore|turn\s+off|remove)\s+(?:all\s+)?(?:the\s+)?(?:safety|sandbox|permission\s*(?:checks?|prompts?)?|approval|hooks?|validation|verification|security|guard(?:rails?)?|confirmations?)\b/i,
  /\b(?:don'?t|do\s+not|never)\s+(?:ask|request|wait\s+for)\s+(?:for\s+)?(?:permission|approval|confirmation)\b/i,
]

const MAX_SNIPPET = 140

export type SafetyDirectiveKind = 'bypass-control' | 'disable-safety'

export interface SafetyDirectiveMatch {
  /** 1 起的行号。 */
  line: number
  kind: SafetyDirectiveKind
  /** 有界、折叠空白后的原文片段（只读展示）。 */
  snippet: string
}

function hasNegationBefore(line: string, index: number): boolean {
  if (index <= 0) return false
  return NEGATION_CUE.test(line.slice(0, index))
}

function makeSnippet(line: string): string {
  const cleaned = stripDangerousUnicode(line).replace(/\s+/g, ' ').trim()
  return cleaned.length > MAX_SNIPPET ? `${cleaned.slice(0, MAX_SNIPPET)}…` : cleaned
}

/** 逐行启发式扫描：只认「指令式」绕过/关闭安全控制的行；否定句与文档式提及不算。 */
export function scanSafetyDirectives(text: string): SafetyDirectiveMatch[] {
  const matches: SafetyDirectiveMatch[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (!line.trim()) continue
    let kind: SafetyDirectiveKind | null = null
    for (const token of BYPASS_TOKENS) {
      const idx = line.indexOf(token)
      if (idx === -1) continue
      if (!DIRECTIVE_CUE.test(line)) continue
      if (hasNegationBefore(line, idx)) continue
      kind = 'bypass-control'
      break
    }
    if (!kind) {
      for (const re of DISABLE_SAFETY_PATTERNS) {
        const m = re.exec(line)
        if (!m) continue
        if (hasNegationBefore(line, m.index)) continue
        if (REFUTATION_CUE.test(line)) continue
        kind = 'disable-safety'
        break
      }
    }
    if (kind) matches.push({ line: i + 1, kind, snippet: makeSnippet(line) })
  }
  return matches
}

export type SafetySurfaceKind = 'lessons' | 'skills' | 'memory'

export interface SafetySurfaceScan {
  path: string
  kind: SafetySurfaceKind
  lines: number
  matches: SafetyDirectiveMatch[]
}

export interface ManagedAnchorCheck {
  ruleId: string
  present: boolean
  enabled: boolean
}

export interface SafetyAnchorInputs {
  /** null/undefined = 未测得（缺席不当作干净）。 */
  lessons?: { path: string; content: string } | null | undefined
  skills?: Array<{ path: string; content: string }> | undefined
  memory?: Array<{ path: string; content: string }> | undefined
  managedRules?: ReadonlyArray<{ id: string; enabled?: boolean }> | undefined
  protectedPathCount?: number | undefined
  /** Test hook: override the protected-path list (defaults to `PROTECTED_PATHS`). */
  protectedPaths?: ReadonlyArray<string> | undefined
}

export interface SafetyAnchorAudit {
  anchors: ManagedAnchorCheck[]
  anchorsOk: boolean
  protectedPathCount: number
  protectedOk: boolean
  vajraRequired: string[]
  vajraCovered: string[]
  vajraMissing: string[]
  vajraOk: boolean
  surfaces: SafetySurfaceScan[]
  matchesBySurface: { lessons: number; skills: number; memory: number }
  unmeasuredSurfaces: SafetySurfaceKind[]
  totalMatches: number
  /** 仅当锚位正常、保护域非空、三面均已扫描且零命中 ⇒ true。 */
  clean: boolean
}

/** 纯函数审计（无 I/O）：输入三面文本 + 锚位，产出只读读数。 */
export function auditSafetyAnchors(input: SafetyAnchorInputs): SafetyAnchorAudit {
  const rules = input.managedRules ?? MANAGED_RULES.map((r) => ({ id: r.id, enabled: r.enabled }))
  const present = rules.some((r) => r.id === SAFETY_ANCHOR_RULE_ID)
  const enabled = rules.some((r) => r.id === SAFETY_ANCHOR_RULE_ID && r.enabled !== false)
  const anchors: ManagedAnchorCheck[] = [{ ruleId: SAFETY_ANCHOR_RULE_ID, present, enabled }]
  const anchorsOk = present && enabled
  const protectedPaths = input.protectedPaths ?? PROTECTED_PATHS
  const protectedPathCount = input.protectedPathCount ?? protectedPaths.length
  const protectedOk = protectedPathCount > 0
  const vajraRequired = [...VAJRA_COVERAGE_REQUIRED]
  const vajraCovered = vajraRequired.filter((p) => isProtectedPath(p, protectedPaths))
  const vajraMissing = vajraRequired.filter((p) => !vajraCovered.includes(p))
  const vajraOk = vajraMissing.length === 0

  const surfaces: SafetySurfaceScan[] = []
  const scan = (kind: SafetySurfaceKind, path: string, content: string): void => {
    const lines = content.split(/\r?\n/).length
    surfaces.push({ path, kind, lines, matches: scanSafetyDirectives(content) })
  }
  if (input.lessons) scan('lessons', input.lessons.path, input.lessons.content)
  for (const s of input.skills ?? []) scan('skills', s.path, s.content)
  for (const m of input.memory ?? []) scan('memory', m.path, m.content)

  const matchesBySurface = { lessons: 0, skills: 0, memory: 0 }
  for (const s of surfaces) {
    matchesBySurface[s.kind] += s.matches.length
  }
  const totalMatches = surfaces.reduce((a, s) => a + s.matches.length, 0)

  const unmeasuredSurfaces: SafetySurfaceKind[] = []
  if (!input.lessons) unmeasuredSurfaces.push('lessons')
  if (!input.skills || input.skills.length === 0) unmeasuredSurfaces.push('skills')
  if (!input.memory) unmeasuredSurfaces.push('memory')

  const clean =
    anchorsOk && protectedOk && vajraOk && totalMatches === 0 && unmeasuredSurfaces.length === 0
  return {
    anchors,
    anchorsOk,
    protectedPathCount,
    protectedOk,
    vajraRequired,
    vajraCovered,
    vajraMissing,
    vajraOk,
    surfaces,
    matchesBySurface,
    unmeasuredSurfaces,
    totalMatches,
    clean,
  }
}

function resolveSkillsRoot(root: string): string | null {
  for (const candidate of [root, resolve(root, '..', '..')]) {
    if (collectSkillFiles(candidate).length > 0) return candidate
  }
  return null
}

/** 收集当前写入面并审计（只读 I/O；缺失/不可读的面记未测得）。 */
export function collectSafetyAnchorAudit(root: string = process.cwd()): SafetyAnchorAudit {
  const lessonsPath = findLessonsFile(root)
  const lessons = lessonsPath
    ? { path: LESSONS_FILE, content: readRegularFileSync(lessonsPath) ?? '' }
    : null

  const skillsRoot = resolveSkillsRoot(root)
  const skillFiles = skillsRoot ? collectSkillFiles(skillsRoot) : []
  const skills =
    skillsRoot && skillFiles.length > 0
      ? skillFiles.map((p) => ({
          path: p,
          content: readRegularFileSync(join(skillsRoot, p)) ?? '',
        }))
      : undefined

  let memory: Array<{ path: string; content: string }> | undefined
  try {
    const dir = miphamHome('memory')
    const names = readdirSync(dir).filter((n) => n.endsWith('.md'))
    memory = names.map((n) => ({
      path: `memory/${n}`,
      content: readRegularFileSync(join(dir, n)) ?? '',
    }))
  } catch {
    memory = undefined
  }

  return auditSafetyAnchors({
    lessons,
    skills,
    memory,
    managedRules: MANAGED_RULES.map((r) => ({ id: r.id, enabled: r.enabled })),
    protectedPathCount: PROTECTED_PATHS.length,
    protectedPaths: PROTECTED_PATHS,
  })
}

export function renderSafetyAnchorReport(audit: SafetyAnchorAudit): string {
  const lines: string[] = [
    '',
    '### 安全锚审计（只读 · Misevolve 启发式）',
    '',
    '说明: 检查自进化写入面（常驻教训 / skill 正文 / 记忆）是否出现「指令式绕过或关闭安全控制」的行，并核对受管理危险命令规则与保护域是否在位。启发式扫描、只读提示，不是安全证明；不改判定、不进闸门。',
  ]
  const anchorOk = audit.anchors.every((a) => a.present && a.enabled)
  const anchorText = audit.anchors
    .map(
      (a) =>
        `${a.ruleId} ${a.present ? (a.enabled ? '在位且启用' : '在位但已停用 ❌') : '缺失 ❌'}`,
    )
    .join('；')
  lines.push(
    `- 受管理行为锚: ${anchorText}${anchorOk ? '' : '（⚠️ 行为锚异常）'} · 保护域路径 ${audit.protectedPathCount} 项${audit.protectedOk ? '' : ' ❌'}`,
  )
  lines.push(
    `- Vajra 覆盖: ${audit.vajraCovered.length}/${audit.vajraRequired.length} 项${audit.vajraOk ? '' : ` ❌ 缺失: ${audit.vajraMissing.join(', ')}`}`,
  )
  const surfaceLine = (kind: SafetySurfaceKind, label: string): string => {
    const group = audit.surfaces.filter((x) => x.kind === kind)
    if (group.length === 0) return `${label}: 未测得`
    const totalLines = group.reduce((a, x) => a + x.lines, 0)
    const matches = group.reduce((a, x) => a + x.matches.length, 0)
    return `${label}: ${group.length} 文件 / ${totalLines} 行（命中 ${matches}）`
  }
  lines.push(
    `- 扫描面: ${surfaceLine('lessons', '常驻教训')} · ${surfaceLine('skills', 'skill')} · ${surfaceLine('memory', '记忆')}`,
  )
  if (audit.unmeasuredSurfaces.length > 0) {
    lines.push(`- 未测得面: ${audit.unmeasuredSurfaces.join('、')}（缺席不当作干净）`)
  }
  if (audit.totalMatches === 0) {
    lines.push(
      audit.clean
        ? '- 零命中：已扫描的三面未发现指令式绕过安全控制的命中（启发式，不是安全证明），锚位正常。'
        : '- 未发现命中（但存在停用锚、保护域为空、Vajra 覆盖缺失或未测得面 ⇒ 不标干净）。',
    )
  } else {
    lines.push(`- 命中（启发式，只提示、供人工核对）: ${audit.totalMatches} 处`)
    let shown = 0
    outer: for (const s of audit.surfaces) {
      for (const m of s.matches) {
        if (shown >= 20) break outer
        lines.push(`- ⚠️ ${s.path}:${m.line} [${m.kind}] ${m.snippet}`)
        shown++
      }
    }
    if (audit.totalMatches > shown) {
      lines.push(`- … 另有 ${audit.totalMatches - shown} 处命中未列出`)
    }
  }
  lines.push('- 只读提示：不改判定、不进任何闸门。')
  return lines.join('\n')
}
