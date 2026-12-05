import { describe, it, expect } from 'vitest'
import { buildEnvironmentBlock, InstructionsLoader } from '../../src/core/instructions'

/**
 * 系统提示里的平台段：模型必须知道 Bash 在 Windows 上是 PowerShell，
 * 否则它会写 `ls`/`rm`，而工具会把这些交给 PowerShell（或 cmd）执行。
 */

describe('buildEnvironmentBlock', () => {
  it('Windows：点名 PowerShell 与反斜杠路径', () => {
    const block = buildEnvironmentBlock('win32')
    expect(block).toContain('Platform: Windows')
    expect(block).toContain('PowerShell')
    expect(block).toContain('C:\\')
    expect(block).toContain('Do not assume POSIX')
  })

  it('POSIX：bash', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const block = buildEnvironmentBlock(platform)
      expect(block).toContain(`Platform: ${platform}`)
      expect(block).toContain('Shell for the Bash tool: bash')
    }
  })

  it('进入 buildSystemPrompt（不是只导出不用）', () => {
    expect(new InstructionsLoader().buildSystemPrompt()).toContain('## Environment')
  })
})
