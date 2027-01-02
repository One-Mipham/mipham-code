/**
 * `/crsi retire <lesson-key|rule-id>` 的确定性候选构造（P1-3）。
 *
 * 只构造「删除/降级候选」的文本，不自行写盘通过：调用方把它送进同一道
 * `runCrsiModification` 沙箱 + 人类批准闸；教育教训的撤回记录另由调用方写入
 * `revoked.jsonl`（recordRevocations）。找不到 / 歧义一律返回明确错误（fail-closed）。
 */
import { extractCrsiLessonSummaries, removeLessonSections } from './crsi-producer'
import { revocationKey } from './crsi-lesson-key'
import { MANAGED_RULES_FILE } from './crsi-files'

export interface LessonRetirementCandidate {
  key: string
  title: string
  suggestion: string
  newContent: string
}

export type RetireResult<T> = ({ ok: true } & T) | { ok: false; error: string }

export function buildLessonRetirement(
  content: string,
  keyOrPrefix: string,
): RetireResult<LessonRetirementCandidate> {
  const spec = keyOrPrefix.trim().toLowerCase()
  if (!spec) return { ok: false, error: '需要 lesson key（或其唯一前缀）。' }
  const matches = extractCrsiLessonSummaries(content)
    .map((summary) => ({
      summary,
      key: revocationKey(summary.title, summary.suggestion),
    }))
    .filter(({ key }) => key === spec || key.startsWith(spec))
  if (matches.length === 0) {
    return {
      ok: false,
      error: `找不到匹配「${keyOrPrefix}」的教训（可用 /crsi stats 或 crsi-lessons.md 查看）。`,
    }
  }
  if (matches.length > 1) {
    return {
      ok: false,
      error: `前缀「${keyOrPrefix}」命中 ${matches.length} 条教训，请给出更长前缀或完整 key。`,
    }
  }
  const match = matches[0]!
  const header = `## ${match.summary.title}`
  const newContent = removeLessonSections(content, [header])
  if (newContent === content) {
    return { ok: false, error: `教训块标题「${header}」未在文件中按行匹配，无法生成删除候选。` }
  }
  return {
    ok: true,
    key: match.key,
    title: match.summary.title,
    suggestion: match.summary.suggestion,
    newContent,
  }
}

export interface ManagedRuleRetirementCandidate {
  ruleId: string
  newContent: string
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function buildManagedRuleRetirement(
  content: string,
  ruleId: string,
): RetireResult<ManagedRuleRetirementCandidate> {
  const id = ruleId.trim()
  if (!id) return { ok: false, error: '需要 rule id。' }
  if (!content.includes(`id: '${id}'`)) {
    return { ok: false, error: `受管理规则文件里找不到 id「${id}」。` }
  }
  const block = new RegExp(
    `\\n?  \\{\\n    id: '${escapeRegExp(id)}',[\\s\\S]*?\\n  \\},?\\n?`,
    'm',
  )
  const match = block.exec(content)
  if (!match) {
    return {
      ok: false,
      error: `找到 id「${id}」但无法定位完整规则块（期望以 2 空格缩进的 { ... }, 块）。`,
    }
  }
  const newContent = content.replace(match[0], match[0].endsWith('\n') ? '\n' : '')
  return { ok: true, ruleId: id, newContent }
}

export const RETIRE_MANAGED_RULES_FILE = MANAGED_RULES_FILE
