/**
 * `/ide` writes into the user's VS Code configuration.
 *
 * The two files it must never harm are `settings.json` (commonly JSONC — comments
 * and trailing commas) and `keybindings.json`. A reader that returned `undefined`
 * for "could not parse" made the caller start from `{}` and replace the whole
 * file. These tests pin both halves: an unparseable file is left byte-identical
 * and reported, and a plain JSON file is merged rather than replaced.
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execSync: vi.fn(() => '/usr/local/bin/bun\n'),
}))

const { ideCmd } = await import('../../src/commands/environment')

let dir = ''
let cwdSpy: MockInstance

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mipham-ide-'))
  cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(dir)
  mkdirSync(join(dir, '.vscode'), { recursive: true })
})

afterEach(() => {
  cwdSpy.mockRestore()
  rmSync(dir, { recursive: true, force: true })
})

describe('/ide — user settings are never clobbered', () => {
  it('leaves a JSONC settings.json byte-identical and says it was skipped', async () => {
    const jsonc = '{\n  // my editor settings\n  "editor.fontSize": 14,\n}\n'
    writeFileSync(join(dir, '.vscode', 'settings.json'), jsonc, 'utf-8')

    const result = await ideCmd({} as never, [])

    expect(readFileSync(join(dir, '.vscode', 'settings.json'), 'utf-8')).toBe(jsonc)
    expect(result.content).toContain('settings.json')
    expect(result.content).toContain('left unchanged')
  })

  it('positive control: a plain JSON settings.json is merged, not replaced', async () => {
    writeFileSync(
      join(dir, '.vscode', 'settings.json'),
      JSON.stringify({ 'editor.fontSize': 14 }),
      'utf-8',
    )

    await ideCmd({} as never, [])

    const parsed = JSON.parse(readFileSync(join(dir, '.vscode', 'settings.json'), 'utf-8'))
    expect(parsed['editor.fontSize']).toBe(14)
    expect(parsed['terminal.integrated.profiles.osx'].mipham).toBeDefined()
  })

  it('leaves a JSONC keybindings.json byte-identical too', async () => {
    const jsonc = '[\n  // mine\n  { "key": "cmd+k", "command": "workbench.action.foo" },\n]\n'
    writeFileSync(join(dir, '.vscode', 'keybindings.json'), jsonc, 'utf-8')

    const result = await ideCmd({} as never, [])

    expect(readFileSync(join(dir, '.vscode', 'keybindings.json'), 'utf-8')).toBe(jsonc)
    expect(result.content).toContain('keybindings.json')
  })
})
