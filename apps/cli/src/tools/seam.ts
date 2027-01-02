import { TOOL_SERVICE } from '../vajra'
import type { Context, Mounted, Service } from '../vajra'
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
export function toolService(tool: ToolDefinition, alignName: string = tool.name): Service {
  return {
    [TOOL_SERVICE]: true,
    align: alignmentForTool(alignName),
    apply(ctx) {
      const dispose = ctx.provide(toolKey(tool.name), tool)
      return () => dispose()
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

/**
 * 与 Vajra Context 绑定的动态工具注册表。
 *
 * 内置工具由 `createToolRegistry` 挂载；MCP / 插件在运行时通过 `.set()` 注入的工具
 * 也在这里作为 Vajra Service 挂载（声明 align 并过对齐门），`.delete()` / `.clear()`
 * 与替换会 dispose 对应服务。对齐失败时不落表、抛错（fail-closed），不会悄悄留下
 * 一个绕过对齐门的裸工具。
 *
 * 仍实现 `Map<string, ToolDefinition>`，因此 MCP 注册、插件清理、命令层与测试里的
 * 普通 Map 用法无需改写；只有拿到真正绑定上下文的那张表时才走服务化路径。
 */
export class VajraToolRegistry extends Map<string, ToolDefinition> {
  private readonly mounts = new Map<string, Mounted>()

  constructor(private readonly ctx: Context) {
    super()
  }

  /** 登记 createToolRegistry 已挂载的内置工具（以便 delete/clear 也能释放它们的服务）。 */
  seedMounted(name: string, tool: ToolDefinition, mounted: Mounted): void {
    if (name !== tool.name) {
      throw new Error(
        `Vajra tool name mismatch: registry key "${name}" != tool.name "${tool.name}"`,
      )
    }
    this.mounts.set(name, mounted)
    super.set(name, tool)
  }

  override set(name: string, tool: ToolDefinition): this {
    if (name !== tool.name) {
      throw new Error(
        `Vajra tool name mismatch: registry key "${name}" != tool.name "${tool.name}"`,
      )
    }
    const previous = this.mounts.get(name)
    if (previous) {
      previous.dispose()
      this.mounts.delete(name)
    }
    const mounted = this.ctx.mount(toolService(tool, name))
    if (mounted.status() === 'failed') {
      super.delete(name)
      throw new Error(
        `Vajra alignment failed while mounting tool ${name}: ${mounted.error?.message ?? 'mount failed'}`,
      )
    }
    this.mounts.set(name, mounted)
    super.set(name, tool)
    return this
  }

  override delete(name: string): boolean {
    const mounted = this.mounts.get(name)
    if (mounted) {
      mounted.dispose()
      this.mounts.delete(name)
    }
    return super.delete(name)
  }

  override clear(): void {
    for (const mounted of this.mounts.values()) mounted.dispose()
    this.mounts.clear()
    super.clear()
  }
}
