import type { ExperienceRule } from '../agent/experience-rules.js'
import { mkdirSync, readFileSync, existsSync } from 'node:fs'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { join, dirname } from 'node:path'
import { MANAGED_RULES } from './crsi-managed-rules'
import { miphamHome } from './paths.ts'

/**
 * Serializable description for analyzer-generated rules (functions cannot cross JSON).
 * Loading materializes `match`/`fix` from the spec so persisted rules are actually live.
 */
export interface CategoryRuleSpec {
  kind: 'category-rule'
  category: string
  warning: string
}

export interface ToolRule {
  id: string
  toolName: string
  category: string
  match: (params: Record<string, unknown>) => boolean
  fix: (params: Record<string, unknown>) => {
    modified: Record<string, unknown>
    warning: string
  }
  source: 'builtin' | 'pattern-analyzer' | 'manual' | 'managed'
  enabled: boolean
  spec?: CategoryRuleSpec
}

type RuleFunctions = Pick<ToolRule, 'match' | 'fix'>

export function categoryRuleFunctions(category: string, warning: string): RuleFunctions {
  return {
    match: (p: Record<string, unknown>): boolean => {
      if (category === 'timeout') {
        const cmd = String(p.command ?? '')
        const heavy = /npm|docker|pnpm|cargo|brew|install|build/.test(cmd)
        if (!heavy) return false
        const timeout = (p as Record<string, unknown>).timeout as number | undefined
        return !timeout || timeout < 300_000
      }
      return true
    },
    fix: (p: Record<string, unknown>) => ({
      modified: category === 'timeout' ? { ...p, timeout: 300_000 } : p,
      warning,
    }),
  }
}

function isCategoryRuleSpec(candidate: unknown): candidate is CategoryRuleSpec {
  const s = candidate as Partial<CategoryRuleSpec> | null
  return (
    !!s &&
    typeof s === 'object' &&
    s.kind === 'category-rule' &&
    typeof s.category === 'string' &&
    s.category.length > 0 &&
    typeof s.warning === 'string'
  )
}

/**
 * 一条**能真正生效**的规则必须自带 `match`/`fix` —— 而这两个是函数，落不了盘。
 * 判据放在这里而不是内联，是为了让「载回来的规则必须是能用的规则」只有一处定义。
 */
function isUsableRule(candidate: unknown): candidate is ToolRule {
  const r = candidate as Partial<ToolRule> | null
  return (
    !!r &&
    typeof r === 'object' &&
    typeof r.id === 'string' &&
    r.id.length > 0 &&
    typeof r.toolName === 'string' &&
    typeof r.category === 'string' &&
    typeof r.match === 'function' &&
    typeof r.fix === 'function' &&
    (r.source === 'builtin' ||
      r.source === 'pattern-analyzer' ||
      r.source === 'manual' ||
      r.source === 'managed') &&
    typeof r.enabled === 'boolean'
  )
}

interface PersistedRule {
  id: string
  toolName: string
  category: string
  source: 'pattern-analyzer' | 'manual'
  enabled: boolean
  spec: CategoryRuleSpec
}

function hydratePersistedRule(candidate: unknown): ToolRule | null {
  const r = candidate as Partial<PersistedRule> | null
  if (!r || typeof r !== 'object') return null
  if (typeof r.id !== 'string' || r.id.length === 0) return null
  if (typeof r.toolName !== 'string' || r.toolName.length === 0) return null
  if (typeof r.category !== 'string' || r.category.length === 0) return null
  if (r.source !== 'pattern-analyzer' && r.source !== 'manual') return null
  if (typeof r.enabled !== 'boolean') return null
  if (!isCategoryRuleSpec(r.spec)) return null
  const functions = categoryRuleFunctions(r.spec.category, r.spec.warning)
  return {
    id: r.id,
    toolName: r.toolName,
    category: r.category,
    match: functions.match,
    fix: functions.fix,
    source: r.source,
    enabled: r.enabled,
    spec: r.spec,
  }
}

const BUILTIN_RULES: ToolRule[] = [
  {
    id: 'rule-timeout-bash-heavy',
    toolName: 'Bash',
    category: 'timeout',
    match: (p: Record<string, unknown>) => {
      const cmd = String(p.command ?? '')
      const heavy = /npm (install|ci|test)|docker build|pnpm install|cargo build|brew install/.test(
        cmd,
      )
      if (!heavy) return false
      const timeout = (p as Record<string, unknown>).timeout as number | undefined
      return !timeout || timeout < 300_000
    },
    fix: (p: Record<string, unknown>) => {
      const prevTimeout = (p as Record<string, unknown>).timeout as number | undefined
      return {
        modified: { ...p, timeout: 300_000 },
        warning: `⏱️ timeout 已从 ${prevTimeout || 'default'}ms 自动提升至 300000ms（该命令类型历史超时率 > 50%）`,
      }
    },
    source: 'builtin',
    enabled: true,
  },
  {
    id: 'rule-git-force-protection',
    toolName: 'Bash',
    category: 'tool-params',
    match: (p: Record<string, unknown>) => {
      const cmd = String(p.command ?? '')
      return /git (push|reset) .*--force/.test(cmd) && !p.dangerouslyDisableSandbox
    },
    fix: (p: Record<string, unknown>) => ({
      modified: p,
      warning: '⚠️ 检测到 git --force 操作。如需执行请设置 dangerouslyDisableSandbox: true',
    }),
    source: 'builtin',
    enabled: true,
  },
]

export class ExperienceRuleEngine {
  private rules: ToolRule[]
  private storePath: string

  constructor(storeDir: string = miphamHome('rule-engine')) {
    this.rules = [...BUILTIN_RULES, ...MANAGED_RULES].map((r) => ({ ...r }))
    this.storePath = join(storeDir, 'rules.json')
    this.load()
  }

  register(rule: ToolRule): void {
    // Replace if same ID exists, otherwise append
    const idx = this.rules.findIndex((r) => r.id === rule.id)
    if (idx !== -1) {
      this.rules[idx] = rule
    } else {
      this.rules.push(rule)
    }
    this.persist()
  }

  intercept(
    toolName: string,
    params: Record<string, unknown>,
  ): { modified: Record<string, unknown>; warnings: string[] } {
    let modified = params
    const warnings: string[] = []

    for (const rule of this.rules) {
      if (!rule.enabled) continue
      if (rule.toolName !== toolName) continue

      try {
        if (rule.match(modified)) {
          const result = rule.fix(modified)
          modified = result.modified
          if (result.warning) {
            warnings.push(`[rule:${rule.id}] ${result.warning}`)
          }
        }
      } catch {
        // Rule match/fix failures never block execution
      }
    }

    return { modified, warnings }
  }

  convertFromExperienceRules(experienceRules: ExperienceRule[]): ToolRule[] {
    return experienceRules.map((er): ToolRule => {
      // Map experience rule category to tool name
      const toolNameMap: Record<string, string> = {
        timeout: 'Bash',
        'tool-params': 'Bash',
        import: 'Write',
        search: 'Grep',
        semantic: 'Bash',
      }
      const toolName = toolNameMap[er.category] || 'Bash'

      const warning = `⏱️ [auto-rule] ${er.action} (${er.evidence.failureCount} 次历史失败)`
      const functions = categoryRuleFunctions(er.category, warning)
      return {
        id: er.id,
        toolName,
        category: er.category,
        match: functions.match,
        fix: functions.fix,
        source: 'pattern-analyzer',
        enabled: true,
        spec: { kind: 'category-rule', category: er.category, warning },
      }
    })
  }

  getActiveRules(): ToolRule[] {
    return this.rules.filter((r) => r.enabled)
  }

  /** Returns false when no rule has that id — callers must not report success. */
  setRuleEnabled(id: string, enabled: boolean): boolean {
    const rule = this.rules.find((r) => r.id === id)
    if (!rule) return false
    rule.enabled = enabled
    this.persist()
    return true
  }

  /** Find a rule by id (used to tell the user whether a toggle will persist). */
  getRule(id: string): ToolRule | undefined {
    return this.rules.find((r) => r.id === id)
  }

  /** Persist runtime rules to disk. Builtin 与 managed 规则永不落盘（源码即真相）。 */
  persist(): void {
    const persisted: PersistedRule[] = []
    for (const r of this.rules) {
      if (r.source === 'builtin' || r.source === 'managed') continue
      // Only spec-backed rules can round-trip; function-only custom rules are session-only.
      if (!r.spec || !isCategoryRuleSpec(r.spec)) continue
      persisted.push({
        id: r.id,
        toolName: r.toolName,
        category: r.category,
        source: r.source,
        enabled: r.enabled,
        spec: r.spec,
      })
    }
    const dir = dirname(this.storePath)
    mkdirSync(dir, { recursive: true })
    atomicWriteFileSync(this.storePath, JSON.stringify(persisted, null, 2), { mode: 0o644 })
  }

  /** Load persisted runtime rules from disk. Rejects rules whose IDs conflict with builtin/managed. */
  load(): void {
    if (!existsSync(this.storePath)) return
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.storePath, 'utf-8'))
      if (!Array.isArray(parsed)) return
      const reservedIds = new Set([...BUILTIN_RULES, ...MANAGED_RULES].map((r) => r.id))
      for (const rule of parsed) {
        // Accept the serialized shape (spec) and materialize match/fix; also accept a
        // direct function-bearing shape (legacy tests/tools). Reject anything unusable.
        const usable = isUsableRule(rule) ? rule : hydratePersistedRule(rule)
        if (!usable) continue
        // Reject if a builtin/managed rule with the same ID exists (source rules always win)
        if (reservedIds.has(usable.id)) continue
        this.rules.push(usable)
      }
    } catch {
      // Corrupt file — start fresh with only builtins
    }
  }
}
