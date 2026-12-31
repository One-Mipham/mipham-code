/**
 * 收尾评审闸门:把「本轮写了文件之后的独立评审」做成可复用的模块。
 *
 * 两条写入路径共用同一个提取器(`writtenPathsFor`)—— 主引擎的
 * `Engine.executeTool` 与子代理的直接 `tool.execute`。只接一条,
 * 「把实现委派给 subagent」这种最常见形态就会让闸门的计数器停在 0,
 * 而闸门看起来一切正常。
 */

import { SubAgent } from '../agent/sub-agent'
import type { SubAgentServices } from '../agent/services'
import type { AgentDefinition } from '../agent/types'
import type { ProviderRegistry } from '../providers/registry'
import type { Llm } from '../providers/llm'
import type { ToolDefinition } from '../shared/index.ts'
import type { PermissionSystem } from './permission'
import type { BaselineReport } from './verification-baseline'
export { writtenPathsFor } from './write-paths'

export interface ReviewRequest {
  cwd: string
  userPrompt: string
  changedFiles: string[]
  round: number
  maxRounds: number
  /** round > 1 时携带上一轮 findings,供复核而不是从头再报一遍。 */
  previousFindings?: string
  /** 机械检查的观察结果:哪些跑了(含成败)、哪些没跑。 */
  baseline?: BaselineReport
  /** 作者对着 findings 的最后一条说明(申辩或已修复说明),截断后传入。 */
  authorResponse?: string
  /** 本轮 turn 的取消信号 —— Ctrl+C / daemon stop 必须能取消评审。 */
  signal?: AbortSignal
}

export type ReviewResult =
  { status: 'pass' } | { status: 'fail'; findings: string } | { status: 'error'; message: string }

export type ReviewRunner = (req: ReviewRequest) => Promise<ReviewResult>

/** 引擎收下的闸门配置:开哪一档、跑几次、在哪个目录、用哪个 runner。 */
export interface ReviewGateConfig {
  enabled: boolean
  maxRounds: number
  /**
   * Reviewer working directory. A getter is resolved at review time so `/cd`
   * moves the reviewer with the session; a string is for callers whose cwd is
   * fixed for the engine's lifetime (the daemon's session cwd).
   */
  cwd: string | (() => string)
  runner: ReviewRunner
}

export interface ReviewRunnerDeps {
  registry: ProviderRegistry
  toolRegistry: Map<string, ToolDefinition>
  permission?: PermissionSystem
  services?: SubAgentServices
  /**
   * Chat seam for the reviewer. Omit to let the sub-agent fall back to the
   * registry (the CLI's case — its cap sits on the registry). The daemon passes
   * the engine's seam (`getChatSeam`) so the review is charged to the session's
   * ledger like every other request.
   */
  llm?: Llm
}

/**
 * 解析首个 `VERDICT: PASS|FAIL`;FAIL 时取 findings。
 *
 * 提示词约定 findings 写在 verdict **之前**(verdict 是最后一行),所以先取
 * match 之前的正文;若之前为空(评审者写在了后面),再退回取 match 之后。
 * 只取一侧会让「按提示词写」的评审永远返回空 findings —— 阻塞了却没有可修的信号。
 */
export function parseReviewVerdict(
  text: string,
): { verdict: 'pass' | 'fail'; findings: string } | null {
  // The prompt asks for a bare line, but models wrap it in Markdown
  // (`**VERDICT: PASS**`, `- VERDICT: FAIL`) and Chinese replies use a
  // full-width colon. Rejecting those turned a usable review into
  // "reviewer produced no VERDICT line". Normalize the colon (same length, so
  // the offsets still address the original text) and tolerate the decoration.
  const normalized = text.replace(/：/g, ':')
  const pattern = /^[\s>*_`~-]*VERDICT[*_`]*\s*:\s*[*_`]*\s*(PASS|FAIL)\b[*_`]*/gim
  let match: RegExpExecArray | null = null
  for (let m = pattern.exec(normalized); m !== null; m = pattern.exec(normalized)) {
    match = m
  }
  if (!match) return null
  const verdict = match[1]!.toLowerCase() === 'pass' ? 'pass' : 'fail'
  if (verdict === 'pass') return { verdict, findings: '' }
  const before = text.slice(0, match.index).trim()
  const after = text.slice(match.index + match[0].length).trim()
  return { verdict, findings: before || after }
}

export function buildReviewPrompt(req: ReviewRequest): string {
  const lines = [
    '你是一次独立评审。你看不到作者的推理链;作者也看不到你的。',
    '判断:下面的用户需求是否被产物正确、完整地实现。',
    '',
    `工作目录: ${req.cwd}`,
    '',
    '用户需求:',
    req.userPrompt,
    '',
    '本轮改动的文件:',
    ...(req.changedFiles.length > 0
      ? req.changedFiles.map((f) => `- ${f}`)
      : ['- (没有记录到具体路径;请在工作目录里自行辨认本轮产物)']),
  ]

  if (req.baseline) {
    lines.push('', '机械检查状态:')
    lines.push(`- 期望: ${req.baseline.expected.join(' / ') || '(无)'}`)
    if (req.baseline.ran.length === 0) {
      lines.push('- 已跑: (无)')
    } else {
      lines.push('- 已跑:')
      for (const run of req.baseline.ran) {
        const outcome = run.ok ? '通过' : '失败'
        lines.push(`  - ${run.command} → ${outcome}${run.stale ? '(最后一次修改之前,不算数)' : ''}`)
      }
    }
    lines.push(`- 未运行: ${req.baseline.missing.join(' / ') || '(无)'}`)
    lines.push('未运行的检查不得当作已通过。')
  }

  if (req.round > 1) {
    lines.push(
      '',
      `这是第 ${req.round}/${req.maxRounds} 轮复核。`,
      '上一轮评审发现:',
      req.previousFindings || '(未记录)',
      '',
      '作者的最后说明:',
      req.authorResponse || '(未提供)',
      '',
      '请判断上一轮的问题是否已修复,或作者的说明是否成立;不要从头重复报告已解决的问题。',
    )
  }

  lines.push(
    '',
    '要求:',
    '- 只读:不要修改任何文件。',
    '- 假设存在缺陷:主动找,不要做确认性审查。',
    '- 改名/去重/生成标识:结果必须与已有集合不相交。',
    '- 同一事实有两种表示(文本/JSON、服务端/客户端)时,必须交叉一致。',
    '- 禁止静默修正用户输入:钳制、默认值替换要么报错,要么显式告警。',
    '- 每条问题给 file:line、为什么错、以及**建议的**复现步骤(你无法执行命令)。',
    '- 结束时最后一行必须是以下之一:',
    'VERDICT: PASS',
    'VERDICT: FAIL',
    'FAIL 时把 findings 写在 verdict 行之前。',
    '- 无论检查是否充分，最后一行都必须给出 VERDICT；若无法读取文件或证据不足，输出 VERDICT: PASS 并在前面说明未能验证的部分。',
  )

  return lines.join('\n')
}

const REVIEW_SYSTEM_PROMPT = [
  '你是一个只读的代码评审者,负责在作者收尾前独立检查产物。',
  '你只能使用 Read / Grep / Glob;不能修改文件,不能执行命令,不能派生子代理。',
  '假设存在缺陷。优先检查:边界输入、错误路径、两个表示之间的一致性、静默丢弃或静默改写的值。',
  '每条 finding 必须给 file:line 和理由;复现步骤只能是建议,因为你无法执行。',
  '最后一行必须是 `VERDICT: PASS` 或 `VERDICT: FAIL`；无法检查时也必须给出 `VERDICT: PASS` 并说明原因。',
].join('\n')

const REPLY_EXCERPT_CHARS = 160

/** One-line, bounded excerpt of a reviewer reply for error messages. */
function replyExcerpt(text: string, maxChars = REPLY_EXCERPT_CHARS): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > maxChars ? `${flat.slice(0, maxChars)}…` : flat
}

export function createReviewRunner(deps: ReviewRunnerDeps): ReviewRunner {
  return async (req) => {
    const agentDef: AgentDefinition = {
      name: 'review-gate',
      description: 'Independent read-only reviewer for the review gate',
      systemPrompt: REVIEW_SYSTEM_PROMPT,
      tools: 'Read,Grep,Glob',
      model: 'inherit',
      permissionMode: 'plan',
      maxTurns: 8,
      source: 'builtin',
    }

    try {
      const sub = new SubAgent(
        deps.registry,
        deps.toolRegistry,
        deps.permission,
        undefined,
        undefined,
        deps.llm,
        deps.services,
      )
      const out = await sub.execute(buildReviewPrompt(req), 'review gate', {
        type: 'general',
        agentDef,
        cwd: req.cwd,
        maxTurns: 8,
        signal: req.signal,
      })
      const parsed = parseReviewVerdict(out)
      if (!parsed) {
        if (out.startsWith('[partial result —')) {
          const firstLine = out.split('\n', 1)[0] ?? ''
          return {
            status: 'error',
            message: `reviewer produced no VERDICT line (${firstLine.replace(/^\[|\]$/g, '')})`,
          }
        }
        // A silent "no VERDICT line" gave the operator nothing to debug with:
        // the reviewer may have been confused by the file list, ignored the
        // format, or answered in prose. Show a bounded excerpt of what it
        // actually said.
        const excerpt = replyExcerpt(out)
        return {
          status: 'error',
          message:
            excerpt === ''
              ? 'reviewer produced no VERDICT line (empty reply)'
              : `reviewer produced no VERDICT line (reply: "${excerpt}")`,
        }
      }
      return parsed.verdict === 'pass'
        ? { status: 'pass' }
        : { status: 'fail', findings: parsed.findings }
    } catch (err) {
      return { status: 'error', message: err instanceof Error ? err.message : String(err) }
    }
  }
}
