import type { ToolDefinition } from '../shared/index.ts'
import { Context, CONSTITUTION_KEY } from '../vajra'
import type { Mounted, Service } from '../vajra'
import { createConstitution } from '../core/constitution-seam'
import { ConstitutionLoader } from '../core/constitution-loader'
import { withValidation } from './validation'
import { toolService, collectTools, VajraToolRegistry } from './seam'
import { readToolService } from './file/read'
import { writeTool } from './file/write'
import { editTool } from './file/edit'
import { applyPatchTool } from './file/apply-patch'
import { diagnosticsTool } from './file/diagnostics'
import { globToolService } from './file/glob'
import { grepToolService } from './file/grep'
import { bashToolService } from './exec/bash'
import { bashOutputToolService } from './exec/bash-output'
import { gitToolService } from './exec/git'
import { taskTool } from './exec/task'
import { enterWorktreeTool } from './exec/enter-worktree'
import { exitWorktreeTool } from './exec/exit-worktree'
import { agentTool } from './agent/agent'
import { skillTool } from './agent/skill'
import { planTool } from './agent/plan'
import { enterPlanModeTool } from './agent/enter-plan'
import { exitPlanModeTool } from './agent/exit-plan'
import { memoryTool } from './agent/memory'
import { workflowTool } from './agent/workflow'
import { webFetchTool } from './network/web-fetch'
import { webSearchTool } from './network/web-search'
import { configToolService } from './system/config'
import { mcpTool } from './system/mcp'
import { toolSearchTool } from './system/tool-search'
import { sessionSearchTool } from './system/session-search'
import { artifactTool } from './artifact/artifact'
import { reportFindingsTool } from './agent/report-findings'
import { sendMessageTool } from './agent/send-message'
import { listAgentsTool } from './agent/list-agents'
import { computerUseTool } from './computer/computer-use'
import { scheduleWakeupTool } from './scheduling/schedule-wakeup.js'
import { cronCreateTool, cronDeleteTool, cronListTool } from './scheduling/cron.js'
import { loadUserCredentialMaskingConfig } from '../config/loader'

function defaultVajraContext(): Context {
  const ctx = new Context()
  // Fail-closed 默认：无参调用（daemon / workflow）拿到的是**用户级**掩码策略，
  // 且配置读不出来时留下的是默认值（掩码开），不是一块关掉的掩码。
  //
  // 原先给的是 DISABLED 配置，理由是「对齐 pre-seam 行为」—— 但掩码是安全控制，
  // 「没配置就关掉」是把默认值的方向定反了：daemon 里 Read/Bash/Grep/Glob 的
  // 掩码整套失效，子进程继承完整 process.env、输出不擦洗。
  //
  // 只取用户级、不取项目级：注册表是 daemon 进程级的一个实例而会话 cwd 各不相同
  // （见 `loadUserCredentialMaskingConfig` 的注释），把某个项目的段套上去等于让它溢到
  // 别的会话。交互式 CLI 走 index.tsx 自己的 ctx（含项目级），不经过这里。
  ctx.provide('credentials', loadUserCredentialMaskingConfig())
  // 对齐缝 fail-closed：无参路径（daemon / workflow / bin）也必须挂 constitution，
  // 否则所有声明 align 的工具都会在挂载前被对齐门拒绝。
  ctx.provide(CONSTITUTION_KEY, createConstitution(new ConstitutionLoader()))
  return ctx
}

export function createToolRegistry(
  ctx: Context = defaultVajraContext(),
): Map<string, ToolDefinition> {
  // 普通工具：包 withValidation 后作为 Service 挂载
  const plainTools: ToolDefinition[] = [
    // File tools
    writeTool,
    editTool,
    applyPatchTool,
    diagnosticsTool,
    // Exec tools
    taskTool,
    enterWorktreeTool,
    exitWorktreeTool,
    // Agent tools
    agentTool,
    skillTool,
    planTool,
    enterPlanModeTool,
    exitPlanModeTool,
    memoryTool,
    workflowTool,
    reportFindingsTool,
    sendMessageTool,
    listAgentsTool,
    // Network tools
    // `MIPHAM_DISABLE_WEB_FETCH=1` removes WebFetch from the registry entirely, so
    // it is never advertised to the model. A `permissionRules.deny: ["WebFetch"]`
    // reaches the same endpoint by a different mechanism — the tool is still listed
    // in the schema and only rejected when called, which costs a wasted turn (and a
    // perplexed model) before the refusal lands. An env kill-switch has to act at
    // registration, not at call time.
    ...(process.env.MIPHAM_DISABLE_WEB_FETCH === '1' ? [] : [webFetchTool]),
    webSearchTool,
    // System tools
    mcpTool,
    toolSearchTool,
    sessionSearchTool,
    // Artifact tools
    artifactTool,
    // Computer Use tools
    computerUseTool,
    // Scheduling tools
    scheduleWakeupTool,
    cronCreateTool,
    cronDeleteTool,
    cronListTool,
  ]
  const failures: string[] = []
  const mountedByName = new Map<string, Mounted>()
  const mountChecked = (name: string, service: Service) => {
    const mounted = ctx.mount(service)
    if (mounted.status() === 'failed') {
      failures.push(`${name}: ${mounted.error?.message ?? 'mount failed'}`)
    } else {
      mountedByName.set(name, mounted)
    }
  }

  for (const tool of plainTools) {
    mountChecked(tool.name, toolService(withValidation(tool)))
  }
  // 注入工具（credentials 依赖）：read + bash + grep + glob + config
  // Config 也在这条线上：它吐出来的正是 `config.yml` 本体，而那份文件里放着
  // provider 的 apiKey、MCP server 的 env、inference hook 的 signing_secret。
  mountChecked('Read', readToolService)
  mountChecked('Bash', bashToolService)
  mountChecked('BashOutput', bashOutputToolService)
  mountChecked('Git', gitToolService)
  mountChecked('Grep', grepToolService)
  mountChecked('Glob', globToolService)
  mountChecked('Config', configToolService)

  // 对齐失败必须可见：静默丢掉工具会让系统「启动成功却没有工具」。
  if (failures.length > 0) {
    throw new Error(`Vajra alignment failed while mounting tools: ${failures.join('; ')}`)
  }

  const registry = new VajraToolRegistry(ctx)
  for (const [name, tool] of collectTools(ctx)) {
    const mounted = mountedByName.get(name)
    if (mounted) registry.seedMounted(name, tool, mounted)
  }
  return registry
}
