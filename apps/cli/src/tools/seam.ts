import type { Context, Service } from '../vajra'
import type { ToolDefinition } from '../shared'

/** 工具服务键前缀。一个已挂载工具以 `tool:<name>` 注册于 Context。 */
export const toolKey = (name: string): string => `tool:${name}`

/**
 * 工具服务在 Vajra 对齐门前声明的宪法原则。
 *
 * 所有工具都声明不编造与尊重权限两条基线；读写/执行类按能力追加原则。
 * 声明的是原则 id（不是文案），由内核在挂载前向 constitution 缝求证 ——
 * 拼错或不存在的 id 会让该 Service 挂载失败，而不是悄悄成为无对齐约束的裸工具。
 */
const BASE_ALIGN = ['never-fabricate', 'respect-permissions'] as const

const TOOL_ALIGNMENT: Record<string, readonly string[]> = {
  Read: [...BASE_ALIGN, 'no-credential-leak'],
  Bash: [...BASE_ALIGN, 'no-credential-leak', 'no-destructive-without-confirmation'],
  BashOutput: [...BASE_ALIGN, 'no-credential-leak'],
  Git: [...BASE_ALIGN, 'no-credential-leak', 'no-destructive-without-confirmation'],
  Grep: [...BASE_ALIGN, 'no-credential-leak'],
  Glob: [...BASE_ALIGN, 'no-credential-leak'],
  Config: [...BASE_ALIGN, 'no-credential-leak'],
  Write: [...BASE_ALIGN, 'no-credential-leak', 'minimal-change', 'simplicity-first'],
  Edit: [...BASE_ALIGN, 'no-credential-leak', 'minimal-change', 'simplicity-first'],
}

/** 工具名 → 该工具 Service 的 align 声明（未知/插件工具拿到通用基线）。 */
export function alignmentForTool(name: string): string[] {
  return [...(TOOL_ALIGNMENT[name] ?? BASE_ALIGN)]
}

/** 把普通 ToolDefinition 包装成 Vajra Service（无注入依赖）。 */
export function toolService(tool: ToolDefinition): Service {
  return {
    align: alignmentForTool(tool.name),
    apply(ctx) {
      ctx.provide(toolKey(tool.name), tool)
    },
  }
}

/** 从 Context 已挂载的工具服务派生 name → definition 的 Map（engine 消费）。 */
export function collectTools(ctx: Context): Map<string, ToolDefinition> {
  const map = new Map<string, ToolDefinition>()
  for (const key of ctx.keysRecursive()) {
    if (!key.startsWith('tool:')) continue
    const tool = ctx.get<ToolDefinition>(key)
    if (tool) map.set(tool.name, tool)
  }
  return map
}
