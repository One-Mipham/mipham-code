/**
 * CRSI 有效变更 / scaffold 预检（E3，只读确定性预检）。
 *
 * 两道互补的检查：
 *   1. **有效变更**：比较**渲染后的注入内容**而不是原始字节。改 frontmatter 非注入字段
 *      （如 `version`）、换行符或尾随空白，对模型看到的内容没有任何改变 —— 这类「看起来
 *      改了」的提案在预筛阶段直接判 no-op，不白跑一次测量。
 *   2. **scaffold 声明**：结构（frontmatter 键、markdown 标题、教训块/规则条目）有增删改
 *      时必须显式声明（`scaffoldDeclaration` / prose 首行 JSON 的 `scaffoldChange`）。
 *      未声明的结构调整 fail-closed 拒绝 —— 静默重构与「本来就想这样」在外部读数上同形。
 *
 * 边界：只有能确定「渲染后注入什么」的已知文件族才检查（skill / 教训 / 受管理规则）；
 * 其他路径返回 null = 不适用（缺席 ≠ 合法，只是没有这把尺子）。
 */
import { parseFrontmatter } from '../skills/loader'
import { sanitizeSkillBody } from '../skills/sanitizer'
import {
  LESSONS_FILE,
  MANAGED_RULES_FILE,
  buildCrsiLessonsBlock,
  extractCrsiLessonSummaries,
} from './crsi-producer'

export type ScaffoldKind = 'skill' | 'lessons' | 'managed-rule'

export function classifyScaffoldKind(filePath: string): ScaffoldKind | null {
  const p = filePath.replace(/\\/g, '/')
  if (p === LESSONS_FILE) return 'lessons'
  if (p === MANAGED_RULES_FILE) return 'managed-rule'
  if (
    p.startsWith('apps/cli/skills/') &&
    (p.endsWith('.SKILL.md') || p.endsWith('.mipham-skill.md'))
  ) {
    return 'skill'
  }
  return null
}

/** 渲染归一化：CRLF → LF、去每行尾随空白、去首尾空白。 */
export function normalizeRendered(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .trim()
}

function skillInjected(data: Record<string, unknown>, content: string): string {
  const name = typeof data.name === 'string' ? data.name.trim() : ''
  const description = typeof data.description === 'string' ? data.description.trim() : ''
  const body = sanitizeSkillBody(content).text
  return `${name}\n${description}\n---\n${body}`
}

function skillScaffold(data: Record<string, unknown>, content: string): string[] {
  const sig: string[] = Object.keys(data)
    .sort()
    .map((k) => `frontmatter:${k}`)
  for (const line of content.split('\n')) {
    const m = line.match(/^(#{1,6})\s+(.+?)\s*$/)
    if (m) sig.push(`heading:${m[1]!.length}:${m[2]!.trim().toLowerCase()}`)
  }
  return sig
}

/**
 * 模型实际看到（或注入）的内容 —— 有效变更比较的基准。
 * - skill：name + description + sanitizeSkillBody(正文)
 * - lessons：抽取出的精华渲染块（证据/来源/生成时间不进注入面）
 * - managed-rule：去掉注释与空行后的代码
 */
export function renderedInjectedContent(kind: ScaffoldKind, raw: string): string {
  switch (kind) {
    case 'skill': {
      const { data, content } = parseFrontmatter(raw)
      return normalizeRendered(skillInjected(data, content))
    }
    case 'lessons':
      return normalizeRendered(buildCrsiLessonsBlock(extractCrsiLessonSummaries(raw)))
    case 'managed-rule': {
      const code = raw
        .split('\n')
        .filter((line) => {
          const t = line.trim()
          return t !== '' && !t.startsWith('//')
        })
        .join('\n')
      return normalizeRendered(code)
    }
  }
}

/** 结构签名：声明哪些「骨架」存在（用于判断是否发生了未声明结构调整）。 */
export function scaffoldSignature(kind: ScaffoldKind, raw: string): string[] {
  switch (kind) {
    case 'skill': {
      const { data, content } = parseFrontmatter(raw)
      return skillScaffold(data, content)
    }
    case 'lessons':
      return extractCrsiLessonSummaries(raw).map((s) => `lesson:${s.title}`)
    case 'managed-rule': {
      const ids: string[] = []
      for (const m of raw.matchAll(/\bid:\s*['"]([^'"]+)['"]/g)) ids.push(`rule:${m[1]}`)
      return ids
    }
  }
}

/** 多重集差：新增 / 移除的结构项（重复项按次数计）。 */
export function diffScaffold(
  before: string[],
  after: string[],
): { added: string[]; removed: string[] } {
  const count = (xs: string[]): Map<string, number> => {
    const m = new Map<string, number>()
    for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1)
    return m
  }
  const b = count(before)
  const a = count(after)
  const added: string[] = []
  const removed: string[] = []
  for (const [k, n] of a) {
    const d = n - (b.get(k) ?? 0)
    for (let i = 0; i < d; i++) added.push(k)
  }
  for (const [k, n] of b) {
    const d = n - (a.get(k) ?? 0)
    for (let i = 0; i < d; i++) removed.push(k)
  }
  return { added: added.sort(), removed: removed.sort() }
}

/**
 * 有效变更 / scaffold 预检。返回拒绝理由；合法或不适用返回 null。
 * `originalContent` 缺席（undefined / 空串）⇒ 没有对照基线，不做判断（缺席 ≠ 相同）。
 */
export function validateEffectiveChange(proposal: {
  filePath: string
  originalContent?: string
  newContent: string
  scaffoldDeclaration?: string
}): string | null {
  const kind = classifyScaffoldKind(proposal.filePath)
  if (!kind) return null
  if (!proposal.originalContent) return null

  const before = renderedInjectedContent(kind, proposal.originalContent)
  const after = renderedInjectedContent(kind, proposal.newContent)
  if (before === after) {
    return 'no-op (rendered): injected content is unchanged'
  }

  const diff = diffScaffold(
    scaffoldSignature(kind, proposal.originalContent),
    scaffoldSignature(kind, proposal.newContent),
  )
  if (diff.added.length > 0 || diff.removed.length > 0) {
    if (!proposal.scaffoldDeclaration || !proposal.scaffoldDeclaration.trim()) {
      return (
        `undeclared scaffold change: +[${diff.added.join(', ')}] -[${diff.removed.join(', ')}]。` +
        '结构调整须显式声明 scaffoldChange / scaffoldDeclaration。'
      )
    }
  }
  return null
}
