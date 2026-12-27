/**
 * CRSI engine-loop evaluation: run benchmark tasks through the **real coding
 * loop** (QueryEngine + tools + tool gate + continuation turns), not a bare
 * `llm.chat` completion.
 *
 * The existing task-performance runner asks the model once for code with a
 * skill text as system prompt. That measures skill text, but skips the part
 * users actually run: tool selection, file writes, tool results and the next
 * turn. This runner builds a fresh engine per task via `createEngine()`, sends
 * the task prompt into `engine.process()`, lets tools run, reads the produced
 * file when present, and hands the answer to the same frozen judge.
 *
 * Workers that use real filesystem tools must place the workspace inside the
 * engine's tool cwd (`process.cwd()`); the default workspace root does that.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, dirname, join, relative, resolve, sep } from 'node:path'
import { ContextManager } from './context'
import { QueryEngine } from './engine'
import { PermissionSystem } from './permission'
import type { ExperienceRuleEngine } from './rule-engine'
import type { ConstitutionLoader } from './constitution-loader'
import type { ProviderRegistry } from '../providers/registry'
import type { Llm } from '../providers/llm'
import type { ToolDefinition } from '../shared/types'
import {
  judgeTaskAnswer,
  renderTaskPrompt,
  type PerformanceTask,
  type TaskPerformanceResult,
} from './task-performance'

export interface EngineLoopFactoryOptions {
  /** Full host system prompt (instructions + CRSI etc.) shared by both arms. */
  baseSystemPrompt: string
  /** Skill body appended as a section; omitted for the off arm. */
  skillText?: string
  /** Tools the real loop can call (usually the live engine's Vajra tool map). */
  tools: Map<string, ToolDefinition>
  registry: ProviderRegistry
  /** Optional engine chat seam (e.g. daemon session-budget seam). */
  llm?: Llm
  ruleEngine?: ExperienceRuleEngine
  constitutionLoader?: ConstitutionLoader
  maxTokens?: number
  compactionThreshold?: number
  maxToolTurns?: number
}

/**
 * Build a factory producing an isolated QueryEngine per task. Each engine gets
 * its own context, permission gate (bypass, because the workspace is a temp
 * task dir) and copy of the tool map; no wakeup handler is registered.
 */
export function createEngineLoopFactory(opts: EngineLoopFactoryOptions): () => QueryEngine {
  return () => {
    const context = new ContextManager({
      maxTokens: opts.maxTokens ?? 200_000,
      compactionThreshold: opts.compactionThreshold ?? 0.9,
    })
    const systemPrompt = opts.skillText
      ? `${opts.baseSystemPrompt}\n\n# Skill Instructions (evaluation arm)\n\n${opts.skillText}`
      : opts.baseSystemPrompt
    context.setSystemPrompt(systemPrompt)
    const engine = new QueryEngine(
      opts.registry,
      context,
      new Map(opts.tools),
      new PermissionSystem('bypassPermissions'),
      opts.ruleEngine,
      opts.maxToolTurns ?? 50,
      false,
    )
    if (opts.llm) engine.setLlm(opts.llm)
    if (opts.constitutionLoader) engine.setConstitutionLoader(opts.constitutionLoader)
    return engine
  }
}

export interface EngineTaskResult extends TaskPerformanceResult {
  toolCalls: number
  toolResults: number
  /** True when the solution was read back from the written file. */
  usedFile?: boolean
  engineError?: string
}

export interface EngineEvalReport {
  total: number
  passed: number
  score: number
  measurable: boolean
  results: EngineTaskResult[]
  /** Aggregate tool executions across all tasks (proves the loop, not one-shot). */
  toolCalls: number
  durationMs: number
}

export interface EngineEvalOptions {
  tasks: PerformanceTask[]
  createEngine: () => QueryEngine
  /**
   * Parent directory for task workspaces. Defaults inside `process.cwd()` so
   * real `Write`/`Edit` tools (which enforce a cwd boundary) can operate.
   */
  workspaceRoot?: string
  /** Per-task wall-clock timeout for the engine loop. */
  taskTimeoutMs?: number
}

function safeRelativePath(raw: string): string | null {
  if (!raw || raw.includes('\0')) return null
  if (isAbsolute(raw)) return null
  if (raw.split(/[\\/]/).some((seg) => seg === '..')) return null
  const target = resolve('/', raw)
  const rel = relative('/', target)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`)) return null
  return rel
}

function writeContextFiles(taskDir: string, task: PerformanceTask): void {
  if (task.kind === 'select' || !task.contextFiles) return
  for (const file of task.contextFiles) {
    const safe = safeRelativePath(file.path)
    if (!safe) continue
    const target = resolve(taskDir, safe)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, file.content, 'utf-8')
  }
}

export async function runEngineEval(opts: EngineEvalOptions): Promise<EngineEvalReport> {
  const startedAt = Date.now()
  let workspaceRoot = opts.workspaceRoot
  if (workspaceRoot) {
    mkdirSync(workspaceRoot, { recursive: true })
  } else {
    // mkdtemp directly inside cwd: real Write/Edit tools enforce a cwd boundary,
    // and the temp dir disappears instead of leaving `.mipham/` in the repo.
    workspaceRoot = mkdtempSync(join(process.cwd(), '.mipham-crsi-eval-'))
  }
  const runDir = opts.workspaceRoot ? mkdtempSync(join(workspaceRoot, 'run-')) : workspaceRoot
  const results: EngineTaskResult[] = []
  let aggregateToolCalls = 0

  try {
    for (const task of opts.tasks) {
      const taskDir = mkdtempSync(join(runDir, 'task-'))
      try {
        let solutionAbs: string | null = null
        if (task.kind !== 'select') {
          const relSolution = safeRelativePath(task.solutionPath ?? 'solution.ts')
          if (!relSolution) {
            results.push({
              id: task.id,
              description: task.prompt,
              passed: false,
              detail: '未测得结果：solutionPath 越界或非法',
              uncertain: true,
              toolCalls: 0,
              toolResults: 0,
            })
            continue
          }
          solutionAbs = resolve(taskDir, relSolution)
          mkdirSync(dirname(solutionAbs), { recursive: true })
        }
        writeContextFiles(taskDir, task)

        let prompt = renderTaskPrompt(task)
        if (task.kind !== 'select' && solutionAbs) {
          prompt +=
            `\n\n[CRSI engine evaluation]\n工作区根目录：${taskDir}\n` +
            `请使用可用工具完成实现，并把完整的最终代码写入文件：${solutionAbs}\n` +
            '写入成功后简要回复 done。'
        }

        const engine = opts.createEngine()
        const textParts: string[] = []
        let toolCalls = 0
        let toolResults = 0
        let engineError: string | undefined
        let timedOut = false
        const controller = new AbortController()
        const timeoutMs = opts.taskTimeoutMs ?? 5 * 60 * 1000
        const timer = setTimeout(() => {
          timedOut = true
          controller.abort()
        }, timeoutMs)
        try {
          for await (const chunk of engine.process(prompt, controller.signal)) {
            if (chunk.type === 'text' && chunk.content) textParts.push(chunk.content)
            else if (chunk.type === 'tool_use') toolCalls++
            else if (chunk.type === 'tool_result') toolResults++
            else if (chunk.type === 'error') engineError = chunk.error || 'engine error'
          }
        } catch (err) {
          engineError = err instanceof Error ? err.message : String(err)
        } finally {
          clearTimeout(timer)
        }
        aggregateToolCalls += toolCalls
        if (timedOut) engineError = `engine loop timed out after ${timeoutMs}ms`

        const finalText = textParts.join('')
        let answer = finalText
        let usedFile = false
        if (task.kind !== 'select' && solutionAbs && existsSync(solutionAbs)) {
          try {
            answer = readFileSync(solutionAbs, 'utf-8')
            usedFile = true
          } catch {
            // unreadable file: fall back to assistant text
          }
        }

        const uncertain = timedOut || (engineError !== undefined && !usedFile && !finalText.trim())
        if (uncertain) {
          results.push({
            id: task.id,
            description: task.prompt,
            passed: false,
            detail: `未测得结果：${engineError || '引擎未产出可判作答'}`,
            uncertain: true,
            toolCalls,
            toolResults,
            ...(usedFile ? { usedFile: true } : {}),
            ...(engineError ? { engineError } : {}),
          })
          continue
        }

        const verdict = judgeTaskAnswer(task, answer)
        const judgeError = verdict.failureClass === 'infrastructure'
        const judgeTimeout = verdict.failureClass === 'timeout'
        results.push({
          id: task.id,
          description: task.prompt,
          passed: verdict.passed && !judgeError,
          ...(verdict.detail ? { detail: verdict.detail } : {}),
          ...(judgeError ? { uncertain: true, judgeError: true } : {}),
          ...(judgeTimeout ? { judgeTimeout: true } : {}),
          toolCalls,
          toolResults,
          ...(usedFile ? { usedFile: true } : {}),
          ...(engineError ? { engineError } : {}),
        })
      } finally {
        rmSync(taskDir, { recursive: true, force: true })
      }
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true })
  }

  const passed = results.filter((r) => r.passed).length
  const scored = results.filter((r) => !r.uncertain)
  return {
    total: results.length,
    passed,
    score:
      scored.length > 0
        ? Math.round((scored.filter((r) => r.passed).length / scored.length) * 100)
        : 0,
    measurable: scored.length > 0,
    results,
    toolCalls: aggregateToolCalls,
    durationMs: Date.now() - startedAt,
  }
}

/** Format the report for `/crsi bench --engine`. */
export function formatEngineEvalReport(report: EngineEvalReport, armLabel: string): string[] {
  const lines = [
    `### ${armLabel}`,
    report.measurable
      ? `得分: **${report.score}/100** (${report.passed}/${report.total}) · 工具调用 ${report.toolCalls} · ${report.durationMs}ms`
      : `得分: **未测得**（${report.total} 题全部不可判） · 工具调用 ${report.toolCalls}`,
  ]
  for (const r of report.results) {
    lines.push(
      `- ${r.passed ? '✅' : '❌'} ${r.id}` +
        `${r.usedFile ? ' · 文件作答' : ' · 文本作答'}` +
        `${r.toolCalls > 0 ? ` · tools=${r.toolCalls}` : ''}` +
        `${r.detail ? ` — ${r.detail.slice(0, 100)}` : ''}`,
    )
  }
  return lines
}
