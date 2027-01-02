#!/usr/bin/env bun
/**
 * Mipham Code — 智能体系统验收审计（Agent System Acceptance Audit）
 *
 * 回答一个问题：Mipham Code 是否是一个**完整、统一**的智能体系统，而不是
 * 一堆各自能跑、彼此没有接线的子系统。
 *
 * 这份审计是确定性的、只读的：
 * - 运行时实检：统一装配根能挂齐工具/宪法/凭据；动态工具作为 Vajra Service 挂载、
 *   过对齐门、可释放；CRSI Service 订阅 turn/tool/session 事件且可卸载。
 * - 接线实检：CLI 与 daemon 两个入口都把引擎接到同一 Vajra 事件上下文/MCP/插件。
 * - 对齐与安全实检：全部已注册工具都声明宪法对齐；安全底座模块在位。
 * - 门禁实检：完整性守卫测试套件在位。
 *
 * 它**不**替代完整测试套件：用法是先跑本审计做系统级 smoke，再跑
 * `pnpm typecheck && pnpm lint && pnpm test` 与 `test/integrity/` 验收。
 *
 * Usage:
 *   cd apps/cli
 *   bun run scripts/agent-system-audit.ts
 *   bun run scripts/agent-system-audit.ts --json
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, CONSTITUTION_KEY } from '../src/vajra'
import { createVajraRuntime } from '../src/core/vajra-runtime'
import { createToolRegistry } from '../src/tools/index'
import { alignmentForTool, collectTools } from '../src/tools/seam'
import { DEFAULT_CREDENTIAL_MASKING_CONFIG } from '../src/config/defaults'
import { TOOL_COUNT } from '../src/shared/package-info'
import type { ToolDefinition } from '../src/shared'
import type { ConstitutionLoader } from '../src/core/constitution-loader'
import {
  createCrsiService,
  CRSI_SERVICE_KEY,
  emitCrsiToolAfter,
  emitCrsiTurnComplete,
} from '../src/core/crsi-vajra-service'

const CLI_DIR = fileURLToPath(new URL('..', import.meta.url))
// 沙箱（Stryker、副本）里 CLI_DIR 会更深一层；逐级上找 pnpm-workspace.yaml 才是仓库根。
function findRepoRoot(from: string): string {
  let dir = from
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir
    const parent = dirname(dir)
    if (parent === dir) return join(from, '..', '..')
    dir = parent
  }
}
const REPO_ROOT = findRepoRoot(CLI_DIR)
const ALLOW_CONSTITUTION = { check: () => ({ violations: [] }) }

export interface AuditCheck {
  id: string
  layer: string
  ok: boolean
  detail: string
  error?: string
}

export interface AuditReport {
  ok: boolean
  checks: AuditCheck[]
  passed: number
  failed: number
}

function read(path: string): string {
  return readFileSync(path, 'utf8')
}

function source(rel: string): string {
  return read(join(CLI_DIR, rel))
}

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(full))
    else if (entry.isFile()) out.push(full)
  }
  return out
}

async function runCheck(
  id: string,
  layer: string,
  fn: () => string | Promise<string>,
): Promise<AuditCheck> {
  try {
    const detail = await fn()
    return { id, layer, ok: true, detail }
  } catch (err) {
    return {
      id,
      layer,
      ok: false,
      detail: 'check failed',
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

const auditTool = (name: string): ToolDefinition => ({
  name,
  description: 'acceptance audit probe',
  category: 'system',
  permission: 'ask',
  parameters: {},
  execute: async () => ({ success: true, content: 'ok' }),
})

export async function runAgentSystemAudit(): Promise<AuditReport> {
  const checks: AuditCheck[] = []

  // ── 1. Vajra 统一装配根 ──
  checks.push(
    await runCheck('vajra.composition-root', 'assembly', () => {
      const loader = {
        load: () => ({
          version: 'audit',
          last_modified: '2027-01-02',
          principles: [],
        }),
      } as unknown as ConstitutionLoader
      const runtime = createVajraRuntime({
        credentials: DEFAULT_CREDENTIAL_MASKING_CONFIG,
        constitutionLoader: loader,
      })
      try {
        expect(
          runtime.tools.size === TOOL_COUNT,
          `tool count ${runtime.tools.size} != ${TOOL_COUNT}`,
        )
        expect(runtime.context.has('credentials'), 'credentials seam missing')
        expect(runtime.context.has(CONSTITUTION_KEY), 'constitution seam missing')
        for (const name of ['Read', 'Bash', 'Write', 'Edit', 'Grep', 'Glob']) {
          expect(runtime.tools.has(name), `built-in tool missing: ${name}`)
        }
        return `${runtime.tools.size} tools + credentials + constitution mounted on one Context`
      } finally {
        runtime.dispose()
      }
    }),
  )

  // ── 2. 动态工具（MCP / plugin）= 对齐的 Vajra Service ──
  checks.push(
    await runCheck('vajra.dynamic-tool-services', 'assembly', () => {
      const runtime = createVajraRuntime({
        credentials: DEFAULT_CREDENTIAL_MASKING_CONFIG,
        constitutionLoader: {
          load: () => ({ version: 'audit', last_modified: '', principles: [] }),
        } as unknown as ConstitutionLoader,
      })
      try {
        runtime.tools.set('mcp__audit__echo', auditTool('mcp__audit__echo'))
        expect(
          runtime.context.get('tool:mcp__audit__echo') !== undefined,
          'dynamic tool not mounted as a Vajra service',
        )
        expect(
          collectTools(runtime.context).has('mcp__audit__echo'),
          'dynamic tool not collected from Context',
        )
        runtime.tools.delete('mcp__audit__echo')
        expect(
          runtime.context.get('tool:mcp__audit__echo') === undefined,
          'dynamic tool service not disposed on delete',
        )
      } finally {
        runtime.dispose()
      }

      const rejecting = new Context()
      rejecting.provide('credentials', DEFAULT_CREDENTIAL_MASKING_CONFIG)
      rejecting.provide(CONSTITUTION_KEY, {
        check: () => ({ violations: ['audit-rejection'] }),
      })
      let rejected = false
      try {
        createToolRegistry(rejecting)
      } catch (err) {
        rejected = String(err).includes('Vajra alignment failed')
      }
      expect(rejected, 'tool registry did not fail closed on a rejecting constitution')
      return 'set/delete mount + dispose; rejecting align gate fails closed'
    }),
  )

  // ── 3. CRSI Service：订阅事件、可释放 ──
  checks.push(
    await runCheck('crsi.vajra-event-service', 'learning', async () => {
      let analyzed = 0
      let persisted = 0
      let finalized = 0
      let recordedErrors = 0
      let ruleApplications = 0
      const deps = {
        autoMemory: () => ({
          analyzeTurn: () => {
            analyzed++
            return { id: 'reflection-audit' }
          },
          persist: () => {
            persisted++
          },
          finalizeSession: () => {
            finalized++
          },
        }),
        effectivenessTracker: () => ({
          recordApplication: () => {
            ruleApplications++
          },
          persist: () => {},
        }),
        gate: () => ({
          constitution: () =>
            ({
              getPrinciplesForHook: () => [
                { id: 'persist-crsi-learning', text: '', enforce: 'auto' as const },
              ],
            }) as never,
          recordErrorSignature: () => {
            recordedErrors++
          },
        }),
      }
      const ctx = new Context()
      ctx.provide(CONSTITUTION_KEY, ALLOW_CONSTITUTION)
      const mounted = ctx.mount(createCrsiService(deps))
      expect(mounted.status() === 'active', 'CRSI service failed to mount')
      await emitCrsiTurnComplete(ctx, {
        sessionId: 'audit',
        userMessage: 'u',
        assistantContent: 'a',
        toolCalls: [{ name: 'Read', input: {}, success: true }],
        modelProvider: 'audit',
        modelId: 'audit-model',
        turnDurationMs: 1,
      })
      await emitCrsiToolAfter(ctx, {
        sessionId: 'audit',
        toolName: 'Bash',
        params: {},
        success: false,
        error: 'boom',
        ruleIds: ['rule-audit'],
        source: 'engine',
      })
      await ctx.serial('session/end', { sessionId: 'audit' })
      expect(analyzed === 1 && persisted === 1, 'turn/complete not handled by CRSI service')
      expect(recordedErrors === 1, 'tool/after failure not recorded')
      expect(ruleApplications === 1, 'tool/after rule effectiveness not tracked')
      expect(finalized === 1, 'session/end did not finalize CRSI session')
      expect(ctx.get(CRSI_SERVICE_KEY) !== undefined, 'CRSI service key missing')
      mounted.dispose()
      await emitCrsiTurnComplete(ctx, {
        sessionId: 'audit',
        userMessage: 'u2',
        assistantContent: 'a2',
        toolCalls: [],
        modelProvider: 'audit',
        modelId: 'audit-model',
        turnDurationMs: 1,
      })
      expect(analyzed === 1, 'CRSI service still handled events after dispose')
      return 'turn/complete + tool/after + session/end handled; dispose unsubscribes'
    }),
  )

  // ── 4. 引擎/子代理只派发事件，不再直接回调 CRSI ──
  checks.push(
    await runCheck('crsi.engine-event-dispatch', 'learning', () => {
      const engine = source('src/core/engine.ts')
      for (const forbidden of [
        'runPostToolUseGate(',
        'autoMemory.analyzeTurn(',
        '.recordApplication(',
      ]) {
        expect(!engine.includes(forbidden), `engine still contains direct callback: ${forbidden}`)
      }
      expect(engine.includes('emitCrsiTurnComplete('), 'engine does not emit turn/complete')
      expect(engine.includes('emitCrsiToolAfter('), 'engine does not emit tool/after')
      expect(engine.includes('setVajraContext('), 'engine has no Vajra context binding')
      const sub = source('src/agent/sub-agent.ts')
      expect(!sub.includes('runPostToolUseGate('), 'sub-agent still contains direct callback')
      expect(sub.includes('emitCrsiToolAfter('), 'sub-agent does not emit tool/after')
      return 'engine + sub-agent emit turn/tool events; no direct CRSI callbacks'
    }),
  )

  // ── 5. CLI 与 daemon 入口装配对等 ──
  checks.push(
    await runCheck('entry.cli-daemon-parity', 'entrypoints', () => {
      const cli = source('src/index.tsx')
      const daemon = source('src/daemon/server.ts')
      const caps = source('src/daemon/engine-capabilities.ts')
      for (const marker of [
        'createVajraRuntime(',
        'connectMcpServers(',
        'loadPlugins(',
        'setVajraContext(',
      ]) {
        expect(cli.includes(marker), `CLI entry missing ${marker}`)
      }
      expect(cli.includes('session/end'), 'CLI entry missing Vajra session/end dispatch')
      expect(daemon.includes('createVajraRuntime('), 'daemon missing createVajraRuntime')
      expect(daemon.includes('emitSessionEnd('), 'daemon missing emitSessionEnd')
      for (const marker of [
        'openSession(',
        'setVajraContext(',
        'connectMcpServers(',
        'loadPlugins(',
      ]) {
        expect(caps.includes(marker), `daemon capabilities missing ${marker}`)
      }
      return 'CLI + daemon share Vajra runtime, session scopes, MCP/plugin seams'
    }),
  )

  // ── 6. MCP/plugin 工具与共享动态注册表接线 ──
  checks.push(
    await runCheck('surface.mcp-plugin-tool-seam', 'subsystems', () => {
      const mcp = source('src/mcp/registry.ts')
      const connect = source('src/mcp/connect-servers.ts')
      const plugin = source('src/plugin/plugin-loader.ts')
      expect(mcp.includes('toolsMap.set('), 'MCP registry does not set tools into map')
      expect(mcp.includes('toolsMap.delete('), 'MCP registry does not delete tools')
      expect(connect.includes('syncMcpToolsOnChange('), 'MCP connect does not sync tool changes')
      expect(
        plugin.includes('registerMcpServerTools('),
        'plugin loader does not register MCP tools',
      )
      expect(
        plugin.includes('unregisterMcpServerTools('),
        'plugin loader does not clean up MCP tools',
      )
      return 'MCP + plugins register through the shared Map-compatible Vajra tool registry'
    }),
  )

  // ── 7. 工具对齐覆盖 ──
  checks.push(
    await runCheck('alignment.tool-coverage', 'security', () => {
      const runtime = createVajraRuntime({
        credentials: DEFAULT_CREDENTIAL_MASKING_CONFIG,
        constitutionLoader: {
          load: () => ({ version: 'audit', last_modified: '', principles: [] }),
        } as unknown as ConstitutionLoader,
      })
      try {
        for (const name of runtime.tools.keys()) {
          const align = alignmentForTool(name)
          expect(
            align.includes('never-fabricate') && align.includes('respect-permissions'),
            `tool ${name} missing baseline align`,
          )
        }
        return `${runtime.tools.size} tools declare baseline align (specialized tools add more)`
      } finally {
        runtime.dispose()
      }
    }),
  )

  // ── 8. Skills / agents / hooks / MCP / plugins 载体在位 ──
  checks.push(
    await runCheck('subsystems.surface', 'subsystems', () => {
      const skills = walkFiles(join(CLI_DIR, 'skills')).filter(
        (f) => f.endsWith('.SKILL.md') || f.endsWith('.mipham-skill.md'),
      )
      expect(skills.length > 0, 'no built-in skill files found')
      for (const path of [
        'src/agent/sub-agent.ts',
        'src/agent/agent-registry.ts',
        'src/core/hooks.ts',
        'src/mcp/client.ts',
        'src/plugin/plugin-loader.ts',
        'src/skills/loader.ts',
        'src/core/tool-gate.ts',
      ]) {
        expect(existsSync(join(CLI_DIR, path)), `missing subsystem module: ${path}`)
      }
      return `${skills.length} built-in skills; agents/hooks/MCP/plugins/tools modules present`
    }),
  )

  // ── 9. 宪法与安全底座 ──
  checks.push(
    await runCheck('security.constitution-and-gates', 'security', () => {
      const vocab = JSON.parse(read(join(CLI_DIR, 'src/core/alignment-vocabulary.json'))) as {
        principles?: Array<{ id?: string }>
      }
      const ids = new Set((vocab.principles ?? []).map((p) => p.id))
      for (const id of [
        'never-fabricate',
        'respect-permissions',
        'no-credential-leak',
        'persist-crsi-learning',
      ]) {
        expect(ids.has(id), `constitution principle missing: ${id}`)
      }
      const gate = source('src/core/tool-gate.ts')
      expect(
        gate.includes('runPreToolGate(') && gate.includes('runPostToolUseGate('),
        'tool gate chain incomplete',
      )
      for (const path of [
        'src/core/permission.ts',
        'src/security/sandbox.ts',
        'src/core/constitution-seam.ts',
      ]) {
        expect(existsSync(join(CLI_DIR, path)), `security module missing: ${path}`)
      }
      return 'constitution principles present; pre/post gates + permission + sandbox in place'
    }),
  )

  // ── 10. 完整性验收守卫 ──
  checks.push(
    await runCheck('gates.integrity-suite', 'acceptance', () => {
      const required = [
        'daemon-capability-parity.test.ts',
        'mutation-wiring.test.ts',
        'state-write-integrity.test.ts',
        'tool-reference-integrity.test.ts',
        'workflow-pinning.test.ts',
        'telemetry-contract.test.ts',
        'published-counts.test.ts',
        'read-side-shape.test.ts',
        'unwired-disposition.test.ts',
      ]
      const dir = join(CLI_DIR, 'test/integrity')
      expect(statSync(dir).isDirectory(), 'test/integrity missing')
      for (const file of required) {
        expect(existsSync(join(dir, file)), `integrity guard missing: ${file}`)
      }
      expect(
        existsSync(join(REPO_ROOT, '.github/workflows/ci.yml')) ||
          existsSync(join(REPO_ROOT, '.github/workflows')),
        'CI workflow missing',
      )
      return `${required.length} integrity guards + CI workflow present`
    }),
  )

  const passed = checks.filter((c) => c.ok).length
  const failed = checks.length - passed
  return { ok: failed === 0, checks, passed, failed }
}

export function formatAuditReport(report: AuditReport): string {
  const lines = ['Mipham Code — Agent System Acceptance Audit', '']
  for (const c of report.checks) {
    const mark = c.ok ? 'PASS' : 'FAIL'
    const tail = c.ok ? c.detail : (c.error ?? c.detail)
    lines.push(`${mark}  [${c.layer}] ${c.id} — ${tail}`)
  }
  lines.push('', `Result: ${report.passed}/${report.checks.length} passed, ${report.failed} failed`)
  return lines.join('\n')
}

function parseArgs(argv: string[]): { json: boolean; help: boolean } {
  let json = false
  let help = false
  for (const arg of argv) {
    if (arg === '--json') json = true
    else if (arg === '--help' || arg === '-h') help = true
    else throw new Error(`unknown option: ${arg}`)
  }
  return { json, help }
}

async function main(argv: string[]): Promise<number> {
  let args: { json: boolean; help: boolean }
  try {
    args = parseArgs(argv)
  } catch (err) {
    console.error(`agent-system-audit: ${(err as Error).message}`)
    return 2
  }
  if (args.help) {
    console.log(
      'Usage: bun run scripts/agent-system-audit.ts [--json]\n\n' +
        'Deterministic read-only acceptance audit of the Mipham Code agent system.\n' +
        'For full release acceptance also run: pnpm typecheck && pnpm lint && pnpm test',
    )
    return 0
  }
  const report = await runAgentSystemAudit()
  console.log(args.json ? JSON.stringify(report, null, 2) : formatAuditReport(report))
  return report.ok ? 0 : 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2))
}
