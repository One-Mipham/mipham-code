/**
 * `/crsi report --repro [path]` 的 CLI 接线：参数预检、输入收集、0600 写入与摘要输出。
 * 核心逻辑在 test/core/crsi-repro-report.test.ts；这里只钉命令面。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const buildReport = vi.fn()
const collectInput = vi.fn()
const defaultPath = vi.fn()
const formatSummary = vi.fn()

vi.mock('../../src/core/crsi-repro-report', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/crsi-repro-report')>()
  return {
    ...actual,
    buildReproReport: (...a: unknown[]) => buildReport(...a),
    collectReproReportInput: (...a: unknown[]) => collectInput(...a),
    defaultReproReportPath: (...a: unknown[]) => defaultPath(...a),
    formatReproSummary: (...a: unknown[]) => formatSummary(...a),
  }
})

const { getCommand } = (await import('../../src/ui/commands')) as unknown as {
  getCommand: (
    name: string,
  ) => ((ctx: unknown, args: string[]) => Promise<{ content: string }>) | undefined
}

const mkCtx = (version?: string) => ({ version: version ?? '1.2.3' }) as unknown
const report = () => getCommand('/crsi report')!

const REPORT = { format: 'mipham-crsi-repro/v1', marker: true }
const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'crsi-report-ui-'))
  dirs.push(dir)
  return dir
}

beforeEach(() => {
  buildReport.mockReset().mockReturnValue(REPORT)
  collectInput.mockReset().mockReturnValue({ root: '/repo' })
  defaultPath.mockReset().mockReturnValue('/tmp/default-repro.json')
  formatSummary.mockReset().mockReturnValue('REPRO_SUMMARY')
})

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('/crsi report', () => {
  it('缺 --repro ⇒ 用法，不收集/不写文件', async () => {
    const { content } = await report()(mkCtx(), [])
    expect(content).toBe('用法：/crsi report --repro [path]')
    expect(collectInput).not.toHaveBeenCalled()
    expect(buildReport).not.toHaveBeenCalled()
    expect(defaultPath).not.toHaveBeenCalled()
  })

  it('--repro 无路径 ⇒ 用默认路径写入 0600 JSON 并输出摘要', async () => {
    const dir = tempDir()
    const file = join(dir, 'default.json')
    defaultPath.mockReturnValue(file)
    const { content } = await report()(mkCtx('9.9.9'), ['--repro'])
    expect(content).toBe('REPRO_SUMMARY')
    expect(collectInput).toHaveBeenCalledWith(
      expect.objectContaining({
        root: expect.any(String),
        now: expect.any(String),
        packageVersion: '9.9.9',
      }),
    )
    expect(defaultPath).toHaveBeenCalledWith(expect.any(String))
    expect(formatSummary).toHaveBeenCalledWith(REPORT, file)
    expect(existsSync(file)).toBe(true)
    expect(JSON.parse(readFileSync(file, 'utf-8'))).toEqual(REPORT)
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('--repro <path> ⇒ 写到指定路径；--repro 后接 flag 视为未给路径', async () => {
    const dir = tempDir()
    const explicit = join(dir, 'explicit.json')
    await report()(mkCtx(), ['--repro', explicit])
    expect(defaultPath).not.toHaveBeenCalled()
    expect(JSON.parse(readFileSync(explicit, 'utf-8'))).toEqual(REPORT)

    const fallback = join(dir, 'fallback.json')
    defaultPath.mockReturnValue(fallback)
    await report()(mkCtx(), ['--repro', '--verbose'])
    expect(defaultPath).toHaveBeenCalled()
    expect(existsSync(fallback)).toBe(true)
  })

  it('ctx 无 version ⇒ packageVersion null', async () => {
    const dir = tempDir()
    await report()(mkCtx(undefined), ['--repro', join(dir, 'x.json')])
    expect(collectInput).toHaveBeenCalledWith(expect.objectContaining({ packageVersion: '1.2.3' }))
    const { version: _drop, ...ctxWithoutVersion } = { version: undefined }
    await report()(ctxWithoutVersion, ['--repro', join(dir, 'y.json')])
    expect(collectInput).toHaveBeenLastCalledWith(expect.objectContaining({ packageVersion: null }))
  })

  it('写入失败（路径是目录）⇒ 报错，不返回摘要', async () => {
    const dir = tempDir()
    const asDir = join(dir, 'as-dir')
    mkdirSync(asDir)
    const { content } = await report()(mkCtx(), ['--repro', asDir])
    expect(content).toContain('❌ 报告未写入')
    expect(formatSummary).not.toHaveBeenCalled()
  })
})
