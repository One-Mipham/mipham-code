/**
 * P0-3：演化空间 structural 层的候选臂 —— 非保护域的 workflow（`apps/cli/skills/workflows/*.js`）
 * 与 tool 源码（`apps/cli/src/tools/**\/*.ts`，排除保护域）候选。
 *
 * 与 prose 臂同一纪律：LLM 只生成候选（选目标 + 生成完整新文件），判定走确定性
 * guard 预筛、内容闸、CrsiSandbox 全量测试 + reward 闸与人类批准；不自动合并。
 * 写入仍然只能经由 `runCrsiModification`，本模块不直接写仓库文件。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, posix } from 'node:path'
import type { Llm } from '../providers/llm'
import type { CrsiSignal } from './crsi-producer'
import { collectLlmResult } from './crsi-producer'
import { screenProposalContent } from './crsi-screener'
import { isProtectedPath } from './crsi-sandbox'
import { miphamHome } from './paths'
import { STRUCTURAL_TOOLS_DIR, STRUCTURAL_WORKFLOW_DIR, isStructuralScopePath } from './crsi-files'
import { appendRegularFileSync } from '../shared/regular-file'

export const STRUCTURAL_SELECT_PROMPT_VERSION = '1.0.0'
export const STRUCTURAL_GENERATE_PROMPT_VERSION = '1.0.0'

const WORKFLOW_DIR = STRUCTURAL_WORKFLOW_DIR.slice(0, -1)
const TOOLS_DIR = STRUCTURAL_TOOLS_DIR.slice(0, -1)
const MAX_TARGET_BYTES = 64 * 1024

/** 允许的结构层目标：工作流脚本 + 非保护域 tool 源码。路径规范化后再判。 */
export function isStructuralTargetPath(filePath: string): boolean {
  if (!isStructuralScopePath(filePath)) return false
  const p = posix.normalize(filePath).replace(/^\.\//, '')
  return !isProtectedPath(p)
}

export function structuralTargetLevel(filePath: string): 'workflow' | 'tool' {
  const p = posix.normalize(filePath).replace(/^\.\//, '')
  return p.startsWith(`${WORKFLOW_DIR}/`) ? 'workflow' : 'tool'
}

function walk(dir: string, rel: string, out: string[]): void {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (const entry of entries) {
    const full = join(dir, entry)
    const relPath = rel ? `${rel}/${entry}` : entry
    let stat
    try {
      stat = statSync(full)
    } catch {
      continue
    }
    if (stat.isDirectory()) {
      walk(full, relPath, out)
    } else if (stat.isFile() && stat.size <= MAX_TARGET_BYTES) {
      if (isStructuralTargetPath(relPath)) out.push(relPath)
    }
  }
}

/** 收集仓库内可改的结构层目标（仓库根相对路径，稳定排序）。 */
export function collectStructuralTargets(root: string): string[] {
  const out: string[] = []
  const workflowsRoot = join(root, ...WORKFLOW_DIR.split('/'))
  let entries: string[] = []
  try {
    entries = readdirSync(workflowsRoot)
  } catch {
    entries = []
  }
  for (const entry of entries) {
    const rel = `${WORKFLOW_DIR}/${entry}`
    if (!entry.endsWith('.js') || !isStructuralTargetPath(rel)) continue
    try {
      if (statSync(join(workflowsRoot, entry)).size <= MAX_TARGET_BYTES) out.push(rel)
    } catch {
      // ignore unreadable entry
    }
  }
  walk(join(root, ...TOOLS_DIR.split('/')), TOOLS_DIR, out)
  return [...new Set(out)].sort()
}

export interface StructuralProposalResult {
  filePath: string
  originalContent: string
  newContent: string
  description: string
  blastRadius: string[]
  proposalTokens?: number
}

function buildStructuralSelectPrompt(signal: CrsiSignal, targets: string[]): string {
  return [
    `你是 CRSI producer（producer-structural-select v${STRUCTURAL_SELECT_PROMPT_VERSION}）。给定失败信号，从候选结构层文件里选出最相关的一个（只返回文件路径，一行，不要其他文字）。`,
    '',
    '失败信号：',
    `- category: ${signal.category}`,
    `- title: ${signal.title}`,
    ...(signal.severity ? [`- severity: ${signal.severity}`] : []),
    `- suggestion: ${signal.suggestion}`,
    `- evidence: ${signal.evidence.join(' | ')}`,
    '',
    '候选结构层文件：',
    ...targets.map((f) => `- ${f}`),
  ].join('\n')
}

function buildStructuralGeneratePrompt(input: {
  signal: CrsiSignal
  filePath: string
  originalContent: string
  lessonsBlock: string
}): string {
  const { signal, filePath, originalContent, lessonsBlock } = input
  return [
    `你是 CRSI producer（producer-structural v${STRUCTURAL_GENERATE_PROMPT_VERSION}）。给定失败信号与一个结构层文件（workflow 脚本或 tool 源码），生成一份**最小、聚焦**的结构修订：只改与该失败信号直接相关的逻辑，不要重写无关部分，不要引入新依赖或凭据。`,
    '',
    '失败信号：',
    `- category: ${signal.category}`,
    `- title: ${signal.title}`,
    ...(signal.severity ? [`- severity: ${signal.severity}`] : []),
    `- suggestion: ${signal.suggestion}`,
    `- evidence: ${signal.evidence.join(' | ')}`,
    '',
    ...(lessonsBlock.trim() ? ['常驻教训（只作参考）：', lessonsBlock, ''] : []),
    `目标文件：${filePath}`,
    '当前内容：',
    originalContent,
    '',
    '要求：',
    '1. 只返回修改后的**完整文件内容**，不要 markdown 围栏、不要解释文字。',
    '2. 保持原有导出 / API 与文件结构；不修改测试、配置、保护域文件，不写入任何凭据。',
    '3. 若无明确且安全的改法，原样返回当前内容（将被判为 no-op 并拒绝）。',
  ].join('\n')
}

function stripCodeFence(text: string): string {
  const m = text.match(/^```[A-Za-z0-9_-]*\s*\n([\s\S]*?)\n```\s*$/)
  return m ? m[1]! : text
}

function extractFilePath(response: string, files: string[]): string | null {
  for (const f of files) {
    if (response.includes(f)) return f
  }
  return null
}

/**
 * 生成一条结构层候选。目标选择 / 生成各一次 LLM 调用；选不中、生成失败、无变化或
 * 未过内容闸均返回 null（不制造候选）。
 */
export async function produceStructuralProposal(input: {
  signal: CrsiSignal
  llm: Llm
  targets: string[]
  readFile: (filePath: string) => string
  lessonsBlock: string
}): Promise<StructuralProposalResult | null> {
  const { signal, llm, targets, readFile, lessonsBlock } = input
  if (targets.length === 0) return null
  const selected = await collectLlmResult(llm, buildStructuralSelectPrompt(signal, targets))
  if (!selected.text) return null
  const filePath = extractFilePath(selected.text, targets)
  if (!filePath || !isStructuralTargetPath(filePath)) return null

  let originalContent: string
  try {
    originalContent = readFile(filePath)
  } catch {
    return null
  }
  if (!originalContent.trim()) return null

  const generated = await collectLlmResult(
    llm,
    buildStructuralGeneratePrompt({ signal, filePath, originalContent, lessonsBlock }),
  )
  if (!generated.text) return null
  let newContent = stripCodeFence(generated.text)
  if (originalContent.endsWith('\n') && !newContent.endsWith('\n')) newContent += '\n'
  if (newContent.trim() === originalContent.trim()) return null
  if (!newContent.trim()) return null

  const screen = screenProposalContent(newContent, originalContent, filePath)
  if (!screen.ok) return null

  const proposalTokens =
    selected.tokens !== undefined && generated.tokens !== undefined
      ? selected.tokens + generated.tokens
      : undefined
  return {
    filePath,
    originalContent,
    newContent,
    description: `结构层修订（${structuralTargetLevel(filePath)}）: ${signal.category} — ${signal.title}`,
    blastRadius: [filePath],
    ...(proposalTokens !== undefined ? { proposalTokens } : {}),
  }
}

// ── 结构层提议幂等 ledger（与 prose ledger 同形；append-only） ──

export interface StructuralProposalRecord {
  id: string
  filePath: string
  timestamp: string
}

export function structuralProposalId(signal: CrsiSignal): string {
  const h = createHash('sha256')
    .update(`${signal.category}\0${signal.title}`)
    .digest('hex')
    .slice(0, 12)
  return `structural-${signal.category}-${h}`
}

function structuralLedgerFile(): string {
  return miphamHome('crsi', 'structural-proposals.jsonl')
}

export function hasProposedStructural(id: string): boolean {
  try {
    if (!existsSync(structuralLedgerFile())) return false
    const lines = readFileSync(structuralLedgerFile(), 'utf-8').trim().split('\n').filter(Boolean)
    return lines.some((line) => {
      try {
        return (JSON.parse(line) as { id?: string }).id === id
      } catch {
        return false
      }
    })
  } catch {
    return false
  }
}

export function appendStructuralProposal(record: StructuralProposalRecord): void {
  try {
    mkdirSync(miphamHome('crsi'), { recursive: true })
    appendRegularFileSync(structuralLedgerFile(), JSON.stringify(record) + '\n')
  } catch {
    // ledger 非关键，失败不影响提议本身
  }
}
