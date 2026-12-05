import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadSandboxMode } from '../../src/config/loader'

/**
 * 沙箱模式只从**用户级**配置读：一个克隆下来的仓库不能把沙箱关掉。
 * `loadSandboxMode(home)` 的 `home` 参数只用于测试。
 */

function homeWith(yaml: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'mipham-sbx-config-'))
  writeFileSync(join(dir, 'config.yml'), yaml)
  return dir
}

describe('loadSandboxMode', () => {
  it('没有配置文件 → off', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mipham-sbx-config-'))
    expect(loadSandboxMode(dir)).toBe('off')
  })

  it('读到合法值', () => {
    expect(loadSandboxMode(homeWith('sandbox: workspace\n'))).toBe('workspace')
    expect(loadSandboxMode(homeWith('sandbox: strict\n'))).toBe('strict')
  })

  it('非法值 → off，并且说出来（不静默）', () => {
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    expect(loadSandboxMode(homeWith('sandbox: strcit\n'))).toBe('off')
    expect(warn.mock.calls.some((c) => String(c[0]).includes('sandbox'))).toBe(true)
    warn.mockRestore()
  })
})
