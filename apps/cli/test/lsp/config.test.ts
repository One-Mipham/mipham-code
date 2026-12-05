import { describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_LSP_SERVERS,
  languageIdFor,
  loadLspConfig,
  serverForFile,
} from '../../src/lsp/config'

function workspace(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), 'mipham-lsp-config-')))
}

function writeConfig(cwd: string, value: unknown): void {
  mkdirSync(join(cwd, '.mipham'), { recursive: true })
  writeFileSync(join(cwd, '.mipham', 'lsp.json'), JSON.stringify(value))
}

describe('LSP 配置', () => {
  it('没有配置文件时给内置默认值，自动诊断默认关闭', () => {
    const config = loadLspConfig(workspace())
    expect(config.servers.map((s) => s.id)).toEqual(DEFAULT_LSP_SERVERS.map((s) => s.id))
    expect(config.autoDiagnostics).toBe(false)
  })

  it('项目配置按 id 覆盖内置项，并追加新 server', () => {
    const cwd = workspace()
    writeConfig(cwd, {
      autoDiagnostics: true,
      servers: [
        { id: 'typescript', command: 'my-tsserver', extensions: ['.ts'] },
        { id: 'custom', command: 'custom-ls', extensions: ['.foo'] },
      ],
    })

    const config = loadLspConfig(cwd)

    expect(config.autoDiagnostics).toBe(true)
    expect(config.servers.find((s) => s.id === 'typescript')!.command).toBe('my-tsserver')
    expect(config.servers.find((s) => s.id === 'custom')!.command).toBe('custom-ls')
  })

  it('按扩展名路由；没有匹配返回 undefined', () => {
    const cwd = workspace()
    writeConfig(cwd, {
      servers: [{ id: 'x', command: 'x-ls', extensions: ['.x'] }],
    })
    const config = loadLspConfig(cwd)

    expect(serverForFile(config, join(cwd, 'a.x'))!.id).toBe('x')
    expect(serverForFile(config, join(cwd, 'a.unknown'))).toBeUndefined()
  })

  it('非法 JSON 抛出且错误里带文件路径', () => {
    const cwd = workspace()
    mkdirSync(join(cwd, '.mipham'), { recursive: true })
    writeFileSync(join(cwd, '.mipham', 'lsp.json'), '{ nope')

    expect(() => loadLspConfig(cwd)).toThrow(/lsp\.json/)
  })

  it('语言 id 按扩展名给出常见映射', () => {
    expect(languageIdFor('.ts')).toBe('typescript')
    expect(languageIdFor('.tsx')).toBe('typescriptreact')
    expect(languageIdFor('.py')).toBe('python')
    expect(languageIdFor('.rs')).toBe('rust')
    expect(languageIdFor('.zz')).toBe('zz')
  })
})
