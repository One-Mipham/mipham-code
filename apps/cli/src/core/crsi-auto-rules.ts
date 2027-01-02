/**
 * 自动规则的**候选台账**。
 *
 * 旧路径（auto-memory / sub-agent / `/crsi analyze`）直接 `ruleEngine.register()`
 * 把自动生成的规则变成活跃规则 —— 绕过了内容闸与批准闸。这里把它们降级为候选：
 * 先过 `screenProposalContent` 内容闸，再落进 `~/.mipham/crsi/rule-candidates.jsonl`
 * 供人工审阅/后续提升；**不再**直接注册为活跃规则。
 */

import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { readRegularFileSync } from '../shared/regular-file'
import { miphamHome } from './paths'
import { LESSONS_FILE } from './crsi-files'
import { screenProposalContent } from './crsi-screener'
import type { ToolRule } from './rule-engine'

export type AutoRuleSource = 'auto-memory' | 'sub-agent' | 'analyze'

export interface AutoRuleCandidate {
  at: string
  source: AutoRuleSource
  id: string
  toolName: string
  category: string
  warning: string
  status: 'candidate' | 'rejected'
  reason?: string
  evidence?: string[]
}

export interface AutoRuleOutcome {
  accepted: boolean
  status: 'candidate' | 'rejected'
  id: string
  reason?: string
  /** 台账里已有同 id 条目：本次没有新增。 */
  duplicate?: boolean
}

export function autoRuleCandidatesPath(): string {
  return join(miphamHome(), 'crsi', 'rule-candidates.jsonl')
}

export function loadAutoRuleCandidates(path = autoRuleCandidatesPath()): AutoRuleCandidate[] {
  const raw = readRegularFileSync(path) ?? ''
  const out: AutoRuleCandidate[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line) as Partial<AutoRuleCandidate>
      if (
        typeof entry.id === 'string' &&
        entry.id &&
        (entry.status === 'candidate' || entry.status === 'rejected') &&
        typeof entry.source === 'string'
      ) {
        out.push(entry as AutoRuleCandidate)
      }
    } catch {
      // 坏行：跳过
    }
  }
  return out
}

export function submitAutoRuleCandidate(
  rule: Pick<ToolRule, 'id' | 'toolName' | 'category'> & { spec?: ToolRule['spec'] },
  source: AutoRuleSource,
  opts: { evidence?: string[]; path?: string; at?: string } = {},
): AutoRuleOutcome {
  const path = opts.path ?? autoRuleCandidatesPath()
  const existing = loadAutoRuleCandidates(path).find((c) => c.id === rule.id)
  if (existing) {
    return {
      accepted: existing.status === 'candidate',
      status: existing.status,
      id: existing.id,
      reason: existing.reason,
      duplicate: true,
    }
  }

  const warning = rule.spec?.warning ?? ''
  const evidence = opts.evidence ?? []
  const text = [rule.id, rule.toolName, rule.category, warning, ...evidence].join('\n')
  const screen = screenProposalContent(text, '', LESSONS_FILE)
  const reason = screen.ok
    ? undefined
    : screen.issues.map((i) => `${i.kind}(${i.count})`).join(', ')
  const status: AutoRuleCandidate['status'] = screen.ok ? 'candidate' : 'rejected'

  const entry: AutoRuleCandidate = {
    at: opts.at ?? new Date().toISOString(),
    source,
    id: rule.id,
    toolName: rule.toolName,
    category: rule.category,
    warning,
    status,
    ...(reason ? { reason } : {}),
    ...(evidence.length > 0 ? { evidence: evidence.slice(0, 5) } : {}),
  }

  const previous = readRegularFileSync(path) ?? ''
  const prefix = previous && !previous.endsWith('\n') ? `${previous}\n` : previous
  mkdirSync(dirname(path), { recursive: true })
  atomicWriteFileSync(path, `${prefix}${JSON.stringify(entry)}\n`, { mode: 0o600 })

  return { accepted: screen.ok, status, id: rule.id, ...(reason ? { reason } : {}) }
}
