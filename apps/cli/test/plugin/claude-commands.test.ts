import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import {
  clearClaudeCommands,
  expandClaudeCommand,
  getClaudeCommand,
  listClaudeCommands,
  loadClaudeCommands,
  registerClaudeCommands,
  resolveClaudeCommandFiles,
  setReservedCommandNames,
  unregisterClaudeCommands,
} from '../../src/plugin/claude-commands'

const ROOT = join(tmpdir(), 'mipham-claude-commands-' + process.pid)

function writeFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content, 'utf-8')
}

afterEach(() => {
  clearClaudeCommands()
  setReservedCommandNames([])
  rmSync(ROOT, { recursive: true, force: true })
})

describe('loadClaudeCommands', () => {
  it('parses frontmatter description/argument-hint and keeps the markdown body', () => {
    const dir = join(ROOT, 'p1')
    writeFile(
      join(dir, 'commands', 'china-comps.md'),
      [
        '---',
        'description: 可比公司估值分析',
        'argument-hint: "[目标公司] [可比公司...]"',
        '---',
        '',
        '加载并遵循 skill `china-comps`。',
        '',
      ].join('\n'),
    )
    const commands = loadClaudeCommands(dir, 'china-finance')
    expect(commands).toHaveLength(1)
    const cmd = commands[0]!
    expect(cmd.name).toBe('china-comps')
    expect(cmd.plugin).toBe('china-finance')
    expect(cmd.description).toBe('可比公司估值分析')
    expect(cmd.argumentHint).toBe('[目标公司] [可比公司...]')
    expect(cmd.content).toBe('加载并遵循 skill `china-comps`。')
  })

  it('names nested command files with colon-separated directories', () => {
    const dir = join(ROOT, 'nested')
    writeFile(join(dir, 'commands', 'db', 'migrate.md'), '---\ndescription: migrate\n---\nrun it\n')
    const files = resolveClaudeCommandFiles(dir)
    expect(files.map((f) => f.name)).toEqual(['db:migrate'])
  })

  it('loads command paths declared in the manifest and deduplicates ./commands', () => {
    const dir = join(ROOT, 'declared')
    writeFile(join(dir, 'commands', 'a.md'), '---\ndescription: a\n---\nA\n')
    writeFile(join(dir, 'extra', 'b.md'), '---\ndescription: b\n---\nB\n')
    const commands = loadClaudeCommands(dir, 'declared-plugin', {
      commands: ['./commands', './extra', './extra/b.md'],
    })
    expect(commands.map((c) => c.name).sort()).toEqual(['a', 'b'])
  })

  it('expands ${CLAUDE_PLUGIN_ROOT} in the command body', () => {
    const dir = join(ROOT, 'root-placeholder')
    writeFile(join(dir, 'commands', 'paths.md'), 'Read ${CLAUDE_PLUGIN_ROOT}/data/rules.txt\n')
    const commands = loadClaudeCommands(dir, 'placeholder')
    expect(commands[0]!.content).toBe(`Read ${dir}/data/rules.txt`)
  })

  it('skips non-markdown files and empty bodies', () => {
    const dir = join(ROOT, 'skips')
    writeFile(join(dir, 'commands', 'good.md'), 'work\n')
    writeFile(join(dir, 'commands', 'notes.txt'), 'not a command\n')
    writeFile(join(dir, 'commands', 'empty.md'), '---\ndescription: empty\n---\n   \n')
    const commands = loadClaudeCommands(dir, 'skipper')
    expect(commands.map((c) => c.name)).toEqual(['good'])
  })
})

describe('expandClaudeCommand', () => {
  const base = {
    name: 'demo',
    plugin: 'p',
    description: '',
    content: '',
    sourcePath: '',
  }

  it('substitutes $ARGUMENTS with the whole argument string', () => {
    const cmd = { ...base, content: 'Analyze $ARGUMENTS.' }
    expect(expandClaudeCommand(cmd, ['688059', '002008'])).toBe('Analyze 688059 002008.')
  })

  it('substitutes positional $1..$n and leaves missing positions empty', () => {
    const cmd = { ...base, content: 'target=$1 peers=$2 third=$3' }
    expect(expandClaudeCommand(cmd, ['688059', '002008'])).toBe('target=688059 peers=002008 third=')
  })

  it('appends arguments when the command names no placeholder', () => {
    const cmd = { ...base, content: '加载并遵循 skill `china-comps`。' }
    expect(expandClaudeCommand(cmd, ['688059', '002008'])).toBe(
      '加载并遵循 skill `china-comps`。\n\nARGUMENTS: 688059 002008',
    )
  })

  it('does not append when there are no arguments', () => {
    const cmd = { ...base, content: 'do the thing' }
    expect(expandClaudeCommand(cmd, [])).toBe('do the thing')
  })

  it('does not re-expand $1 inside an argument value', () => {
    const cmd = { ...base, content: '$ARGUMENTS / $1' }
    expect(expandClaudeCommand(cmd, ['$1'])).toBe('$1 / $1')
  })
})

describe('plugin command registry', () => {
  const cmd = (plugin: string, name: string) => ({
    name,
    plugin,
    description: name,
    content: `${name} body`,
    sourcePath: '',
  })

  it('registers, resolves and lists commands', () => {
    const result = registerClaudeCommands('p', [cmd('p', 'china-comps')])
    expect(result.registered).toEqual(['/china-comps'])
    expect(getClaudeCommand('/china-comps')?.name).toBe('china-comps')
    expect(listClaudeCommands().map((c) => c.name)).toEqual(['china-comps'])
  })

  it('never shadows a reserved built-in name', () => {
    setReservedCommandNames(['/help'])
    const result = registerClaudeCommands('p', [cmd('p', 'help'), cmd('p', 'china-dcf')])
    expect(result.registered).toEqual(['/china-dcf'])
    expect(result.skipped).toEqual(['/help'])
    expect(getClaudeCommand('/help')).toBeUndefined()
  })

  it('refuses a name another plugin already provides', () => {
    registerClaudeCommands('first', [cmd('first', 'shared')])
    const second = registerClaudeCommands('second', [cmd('second', 'shared')])
    expect(second.registered).toEqual([])
    expect(second.skipped).toEqual(['/shared'])
    expect(getClaudeCommand('/shared')?.plugin).toBe('first')
  })

  it('re-registering the same plugin replaces its previous commands', () => {
    registerClaudeCommands('p', [cmd('p', 'old')])
    registerClaudeCommands('p', [cmd('p', 'new')])
    expect(getClaudeCommand('/old')).toBeUndefined()
    expect(getClaudeCommand('/new')?.name).toBe('new')
  })

  it('unregistering removes only that plugin commands', () => {
    registerClaudeCommands('a', [cmd('a', 'one')])
    registerClaudeCommands('b', [cmd('b', 'two')])
    unregisterClaudeCommands('a')
    expect(getClaudeCommand('/one')).toBeUndefined()
    expect(getClaudeCommand('/two')?.name).toBe('two')
  })
})
