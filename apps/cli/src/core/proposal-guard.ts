// apps/cli/src/core/proposal-guard.ts
// CRSI 提案预筛器（块 2 最小版）：结构确定性预筛，零 LLM。
//
// 这是 CRSI 自改进「producer 改散文」闭环的第一道闸（三层验证的第①层）：
//   ① 结构确定性（本文件）：受保护路径 + 自引用封闭 + 目标范围 + 结构不变量
//   ② 行为效果（M3/A：LLM 生成行为 → 测试判定）—— 留作 seam，未实现
//   ③ 人类审批 —— CrsiSandbox 之后
//
// 诚实边界：本预筛只能证「结构合法」，不能证「散文更好」——
// 后者是第②层（行为效果）的职责，需要 LLM 生成行为，属另一 A1 边界决策。

import { posix } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { isProtectedPath } from './crsi-sandbox'
import { MANAGED_RULES_FILE, MANAGED_RULE_MARKER } from './crsi-producer'
import { validateEffectiveChange } from './crsi-scaffold'
import { isStructuralScopePath } from './crsi-files'

/** producer 产出的一条「改散文」提议（最小字段集，guard 阶段只消费这些）。 */
export interface ProducerProposal {
  id: string
  /** 仓库根相对路径 */
  filePath: string
  /** 放行 skill / managed-rule / 非保护域结构层（workflow/tool）三类目标。 */
  kind: 'skill' | 'managed-rule' | 'structural'
  /** 改后的完整文件内容 */
  newContent: string
  /** 改前内容（可选；给了才能识别「原样返回」的纯 no-op）。 */
  originalContent?: string
  /** E3：结构调整声明（改/增/删标题或 frontmatter 键时必填；否则 fail-closed 拒绝）。 */
  scaffoldDeclaration?: string
}

export interface PrefilterVerdict {
  pass: boolean
  /** 拒绝理由；pass=true 时为空 */
  reasons: string[]
}

const SKILL_DIR = 'apps/cli/skills/'

function isSkillPath(filePath: string): boolean {
  return (
    filePath.startsWith(SKILL_DIR) &&
    (filePath.endsWith('.SKILL.md') || filePath.endsWith('.mipham-skill.md'))
  )
}

/**
 * 更严、独立于 skills loader 的最小 frontmatter 解析。
 *
 * 与 loader 的宽松回退不同：frontmatter 缺失 / YAML 非法 / name 或 description
 * 为空，都判失败（返回 null）——proposal 必须显式携带合法头部，不得依赖
 * loader 的「文件名兜底 name」「空 description」等宽进逻辑。
 */
function parseStrictSkillFrontmatter(raw: string): { name: string; description: string } | null {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)
  if (!match) return null

  let data: unknown
  try {
    data = parseYaml(match[1] || '')
  } catch {
    return null
  }

  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null
  const obj = data as Record<string, unknown>

  const name = typeof obj.name === 'string' ? obj.name.trim() : ''
  const description = typeof obj.description === 'string' ? obj.description.trim() : ''
  if (!name || !description) return null
  return { name, description }
}

function normalizeForNoop(text: string): string {
  return text.replace(/\r\n/g, '\n').trim()
}

export function prefilterProposal(p: ProducerProposal): PrefilterVerdict {
  const reasons: string[] = []

  // ⓪ 有效改动（AIDE² 的近空 / no-op 护栏）：空内容或与原文逐字相同（忽略换行/首尾空白）
  // 不可能带来行为变化。提前拒掉，避免白跑一次 k 轮测量。
  let rawNoop = false
  if (p.newContent.trim().length === 0) {
    reasons.push('empty proposal: newContent is empty')
  } else if (
    p.originalContent !== undefined &&
    normalizeForNoop(p.newContent) === normalizeForNoop(p.originalContent)
  ) {
    reasons.push('no-op: newContent is identical to originalContent')
    rawNoop = true
  }
  // E3：按**渲染注入内容**判有效变更，并要求结构调整显式声明（scaffoldChange）。
  // 原文缺失时内部返回 null（缺席 ≠ 相同）；raw no-op 已报，不重复打第二条。
  if (!rawNoop && p.newContent.trim().length > 0) {
    const effectiveError = validateEffectiveChange({
      filePath: p.filePath,
      ...(p.originalContent !== undefined ? { originalContent: p.originalContent } : {}),
      newContent: p.newContent,
      ...(p.scaffoldDeclaration ? { scaffoldDeclaration: p.scaffoldDeclaration } : {}),
    })
    if (effectiveError) reasons.push(effectiveError)
  }

  // ① 受保护路径 + 自引用封闭（isProtectedPath 已含评估机制自身的 5 个补洞）
  // 与 CrsiSandbox.applyModification 同口径：先规范化路径再判，闭掉 `sub/../` 绕过。
  const normalizedPath = posix.normalize(p.filePath).replace(/^\.\//, '')
  if (isProtectedPath(normalizedPath)) {
    reasons.push(`protected path: ${p.filePath} is read-only to the self-improvement loop`)
  }

  // ② 目标范围白名单
  const inScope =
    (p.kind === 'skill' && isSkillPath(p.filePath)) ||
    (p.kind === 'managed-rule' && p.filePath === MANAGED_RULES_FILE) ||
    (p.kind === 'structural' &&
      isStructuralScopePath(p.filePath) &&
      !isProtectedPath(normalizedPath))
  if (!inScope) {
    reasons.push(`out of scope: ${p.filePath} is not an allowed ${p.kind} target`)
  }

  // ③ 结构不变量
  if (p.kind === 'skill') {
    if (!parseStrictSkillFrontmatter(p.newContent)) {
      reasons.push(
        'skill frontmatter invalid: missing/illegal frontmatter or empty name/description',
      )
    }
  } else if (p.kind === 'managed-rule' && !p.newContent.includes(MANAGED_RULE_MARKER)) {
    reasons.push('managed rule missing the producer append marker')
  }

  // ②（行为效果 seam）：此处接入 M3/A 任务表现度量——用 LLM 生成行为 + 确定性
  // 测试判定，过滤「行为效果退化」的提议。未实现，属 producer LLM 生成能力（块 1）。

  return { pass: reasons.length === 0, reasons }
}
