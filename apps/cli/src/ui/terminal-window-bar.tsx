import React from 'react'
import { Box, Text } from 'ink'

/**
 * 终端窗口顶部横条（`/window` / 「终端窗口 +」会话显示）。
 *
 * 结构（对齐桌面端窗口长条，品牌为 Mipham）：
 *   - 第一行：会话标题 + `(Mipham)`，右侧 黄色圆点 `●` + `⌘ 1`
 *   - 第二行：当前工作目录
 *   - 第三行：`Mipham.exe working`（空闲时 `Mipham.exe idle`）
 *
 * 每个窗口最上端一条；原窗口执行 `/window` 成功后显示，新窗口由
 * `MIPHAM_TERMINAL_WINDOW=1` 从一开始就显示。纯展示组件，无副作用。
 */
export interface TerminalWindowBarProps {
  title: string
  cwd: string
  working: boolean
  windowIndex?: number
}

export function terminalWindowStatusLabel(working: boolean): string {
  return working ? 'Mipham.exe working' : 'Mipham.exe idle'
}

export function TerminalWindowBar({
  title,
  cwd,
  working,
  windowIndex = 1,
}: TerminalWindowBarProps) {
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="gray"
      paddingX={1}
      marginBottom={1}
      width="100%"
    >
      <Box justifyContent="space-between">
        <Text bold>{title} (Mipham)</Text>
        <Text>
          <Text color="yellow">●</Text>
          <Text dimColor> ⌘ {windowIndex}</Text>
        </Text>
      </Box>
      <Text dimColor>{cwd}</Text>
      <Text color={working ? 'cyan' : undefined} dimColor={!working}>
        {terminalWindowStatusLabel(working)}
      </Text>
    </Box>
  )
}
