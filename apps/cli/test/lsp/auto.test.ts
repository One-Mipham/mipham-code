import { describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectAutoDiagnostics, renderAutoDiagnostics } from '../../src/lsp/auto'
import type { LspConfig } from '../../src/lsp/config'
import type { FileDiagnostics } from '../../src/lsp/manager'
import type { LspDiagnostic } from '../../src/lsp/protocol'

const FAKE_SERVER = join(import.meta.dirname, '..', 'lsp', 'fake-lsp-server.mjs')

function diag(overrides: Partial<LspDiagnostic> = {}): LspDiagnostic {
  return {
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
    severity: 1,
    message: 'boom',
    ...overrides,
  }
}

function file(path: string, diagnostics: LspDiagnostic[], error?: string): FileDiagnostics {
  return { path, diagnostics, ...(error === undefined ? {} : { error }) }
}

describe('renderAutoDiagnostics', () => {
  it('只列 error 和 warning，info/hint 不进自动注入', () => {
    const cwd = '/proj'
    const out = renderAutoDiagnostics(
      [
        file('/proj/a.ts', [
          diag({ severity: 1, message: 'bad' }),
          diag({ severity: 2, message: 'meh' }),
          diag({ severity: 3, message: 'fyi' }),
          diag({ severity: 4, message: 'hm' }),
        ]),
      ],
      cwd,
    )

    expect(out).toContain('a.ts:')
    expect(out).toContain('1:1 error bad')
    expect(out).toContain('1:1 warning meh')
    expect(out).not.toContain('fyi')
    expect(out).not.toContain('hm')
  })

  it('没有 error/warning 时返回 null（不注入空消息）', () => {
    const out = renderAutoDiagnostics(
      [file('/proj/a.ts', [diag({ severity: 3, message: 'fyi' })])],
      '/proj',
    )

    expect(out).toBeNull()
  })

  it('server 不可用与无诊断的文件一样安静（自动路径只报诊断）', () => {
    const out = renderAutoDiagnostics(
      [file('/proj/a.ts', [], 'server did not start'), file('/proj/b.ts', [])],
      '/proj',
    )

    expect(out).toBeNull()
  })

  it('每个文件最多 5 条，并说明还有更多', () => {
    const many = Array.from({ length: 7 }, (_, i) => diag({ message: `e${i}` }))
    const out = renderAutoDiagnostics([file('/proj/a.ts', many)], '/proj')!

    expect(out).toContain('e4')
    expect(out).not.toContain('e5')
    expect(out).toContain('more diagnostics omitted')
  })
})

describe('collectAutoDiagnostics', () => {
  function workspace(): string {
    return realpathSync(mkdtempSync(join(tmpdir(), 'mipham-lsp-auto-')))
  }

  const fakeConfig: LspConfig = {
    autoDiagnostics: true,
    servers: [
      {
        id: 'fake',
        command: process.execPath,
        args: [FAKE_SERVER],
        extensions: ['.ts'],
      },
    ],
  }

  it('未开启自动诊断时直接返回 null', async () => {
    const cwd = workspace()
    const out = await collectAutoDiagnostics(cwd, [join(cwd, 'a.ts')], {
      config: { ...fakeConfig, autoDiagnostics: false },
    })

    expect(out).toBeNull()
  })

  it('没有可服务的文件时不启动 server', async () => {
    const cwd = workspace()
    const out = await collectAutoDiagnostics(cwd, [join(cwd, 'a.zz')], { config: fakeConfig })

    expect(out).toBeNull()
  })

  it('有诊断时返回带文件与位置的块', async () => {
    const cwd = workspace()
    mkdirSync(join(cwd, '.mipham'), { recursive: true })
    const target = join(cwd, 'a.ts')
    writeFileSync(target, 'const a = 1\n')

    const out = await collectAutoDiagnostics(cwd, [target], { config: fakeConfig })

    expect(out).toContain('a.ts:')
    expect(out).toContain('1:1 error fake error:')
  })
})
