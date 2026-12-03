/**
 * 从工具调用里提取「实际执行的 shell 命令」。只认 Bash 的 `command` 参数；
 * 其余工具一律返回 undefined —— 验证基线只观察能对得上检查清单的命令。
 */
export function commandFor(toolName: string, params: Record<string, unknown>): string | undefined {
  if (toolName !== 'Bash') return undefined
  const command = params.command
  if (typeof command !== 'string' || command.trim() === '') return undefined
  return command
}
