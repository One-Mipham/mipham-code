/**
 * 插件安装审阅卡 —— `plugin-review.ts`
 *
 * 安装前的最后一次机会，让操作者看见：这是哪个版本、字节从哪来（摘要）、
 * 许可证是什么、它到底会加进来哪些能力。判据落在真实文件系统与真实摘要上，
 * 不落在文案上。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { digestPluginDir, renderReviewCard, reviewPlugin } from '../../src/plugin/plugin-review'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mipham-plugin-review-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function miphamPlugin(
  name: string,
  manifest: Record<string, unknown> = {},
  layout: (dir: string) => void = () => {},
): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify({ name, version: '1.2.3', ...manifest }, null, 2),
    'utf-8',
  )
  layout(dir)
  return dir
}

function writeSkill(dir: string, file: string): void {
  const skills = join(dir, 'skills')
  mkdirSync(skills, { recursive: true })
  writeFileSync(join(skills, file), '# skill\n', 'utf-8')
}

describe('reviewPlugin — 身份与来源', () => {
  it('报告名称、版本、格式、来源与许可证', () => {
    const dir = miphamPlugin('review-me', { license: 'MIT' })
    const review = reviewPlugin(dir, 'local:/tmp/review-me')

    expect(review.name).toBe('review-me')
    expect(review.version).toBe('1.2.3')
    expect(review.format).toBe('mipham')
    expect(review.source).toBe('local:/tmp/review-me')
    expect(review.license).toBe('MIT')
    expect(review.digest).toMatch(/^[0-9a-f]{64}$/)
    expect(review.errors).toEqual([])
  })

  it('manifest 没写许可证时退回 package.json 的 license', () => {
    const dir = miphamPlugin('pkg-license')
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'pkg-license', license: 'Apache-2.0' }),
      'utf-8',
    )
    expect(reviewPlugin(dir, dir).license).toBe('Apache-2.0')
  })

  it('任何地方都没有许可证 ⇒ 警告（不是静默通过）', () => {
    const dir = miphamPlugin('no-license')
    const review = reviewPlugin(dir, dir)
    expect(review.license).toBe('not declared')
    expect(review.warnings.join('\n')).toMatch(/no license declared/i)
    expect(review.errors).toEqual([]) // 缺声明不是硬拒，但必须说出来
  })
})

describe('digestPluginDir — 摘要描述的是插件自己的文件', () => {
  it('同样内容两次摘要相同；改一个字节就不同', () => {
    const dir = miphamPlugin('stable')
    writeSkill(dir, 'a.SKILL.md')
    const first = digestPluginDir(dir)
    expect(digestPluginDir(dir)).toBe(first)

    writeFileSync(join(dir, 'skills', 'a.SKILL.md'), '# changed\n', 'utf-8')
    expect(digestPluginDir(dir)).not.toBe(first)
  })

  it('文件名进摘要（同一内容换个名字不能同摘要）', () => {
    const a = miphamPlugin('named-a')
    const b = miphamPlugin('named-b')
    expect(digestPluginDir(a)).not.toBe(digestPluginDir(b))
  })

  it('排除 node_modules/ 与 .git/（它们不会被插件加载器读取）', () => {
    const dir = miphamPlugin('excluded')
    writeSkill(dir, 'a.SKILL.md')
    const before = digestPluginDir(dir)

    mkdirSync(join(dir, 'node_modules', 'dep'), { recursive: true })
    writeFileSync(join(dir, 'node_modules', 'dep', 'index.js'), 'noise', 'utf-8')
    mkdirSync(join(dir, '.git'), { recursive: true })
    writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf-8')
    expect(digestPluginDir(dir)).toBe(before)

    // 正控：非排除目录里的文件仍然改变摘要。
    writeFileSync(join(dir, 'extra.txt'), 'real content', 'utf-8')
    expect(digestPluginDir(dir)).not.toBe(before)
  })
})

describe('能力清单 —— 只报会被加载的东西', () => {
  it('列出 MCP 服务器、hooks 事件、技能数与代理数', () => {
    const dir = miphamPlugin(
      'capable',
      {
        hooks: [
          { event: 'PreToolUse', type: 'command', command: 'echo ok' },
          { event: 'Stop', type: 'command', command: 'echo bye' },
          { type: 'command', command: 'echo no-event' }, // 加载器会丢弃
        ],
      },
      (d) => {
        const mcp = join(d, 'mcp-servers')
        mkdirSync(mcp, { recursive: true })
        writeFileSync(
          join(mcp, 'alpha.json'),
          JSON.stringify({ name: 'alpha', command: 'alpha-bin' }),
          'utf-8',
        )
        writeFileSync(join(mcp, 'broken.json'), JSON.stringify({ name: 'broken' }), 'utf-8')
        writeSkill(d, 'one.SKILL.md')
        writeSkill(d, 'two.mipham-skill.md')
        writeSkill(d, 'notes.txt') // 不是技能
        const agents = join(d, 'agents')
        mkdirSync(agents, { recursive: true })
        writeFileSync(join(agents, 'helper.md'), '# agent\n', 'utf-8')
        writeFileSync(join(agents, 'ignore.txt'), 'x', 'utf-8')
      },
    )

    const review = reviewPlugin(dir, dir)
    expect(review.capabilities.mcpServers).toEqual(['alpha'])
    expect(review.capabilities.hooks).toEqual(['PreToolUse', 'Stop'])
    expect(review.capabilities.skills).toBe(2)
    expect(review.capabilities.agents).toBe(1)
    // 被丢弃的 MCP 声明仍然由校验器报告 —— 审阅卡不另造一套静默。
    expect(review.warnings.join('\n')).toContain('broken')
  })

  it('Claude 格式：skills/commands 计数，hooks 仍明说不会加载', () => {
    const dir = join(root, 'claude-plugin')
    mkdirSync(join(dir, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(dir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'cc-plugin',
        version: '0.1.0',
        license: 'MIT',
        mcpServers: { remote: { url: 'https://example.com/mcp' }, empty: {} },
        hooks: { PreToolUse: [] },
      }),
      'utf-8',
    )
    mkdirSync(join(dir, 'skills', 'foo'), { recursive: true })
    writeFileSync(join(dir, 'skills', 'foo', 'SKILL.md'), '# foo\n', 'utf-8')
    writeFileSync(join(dir, 'skills', 'SKILL.md'), '# root\n', 'utf-8')
    mkdirSync(join(dir, 'commands'), { recursive: true })
    writeFileSync(join(dir, 'commands', 'go.md'), '# go\n', 'utf-8')
    mkdirSync(join(dir, 'agents'), { recursive: true })
    writeFileSync(join(dir, 'agents', 'helper.md'), '# agent\n', 'utf-8')

    const review = reviewPlugin(dir, dir)
    expect(review.format).toBe('claude')
    expect(review.capabilities.skills).toBe(2)
    expect(review.capabilities.agents).toBe(1)
    expect(review.capabilities.commands).toBe(1)
    expect(review.capabilities.mcpServers).toEqual(['remote'])
    const unmapped = review.capabilities.unmapped.join('\n')
    expect(unmapped).not.toMatch(/commands/)
    expect(unmapped).toMatch(/hooks/)
  })
})

describe('许可证合规闸', () => {
  it.each([['GPL-3.0'], ['GPL-2.0-or-later'], ['AGPL-3.0'], ['LGPL-2.1']])(
    'copyleft 许可证 %s 阻断安装',
    (license) => {
      const dir = miphamPlugin('copyleft', { license })
      const review = reviewPlugin(dir, dir)
      expect(review.errors.join('\n')).toMatch(/copyleft/i)
      expect(review.errors.join('\n')).toContain(license)
    },
  )

  it('license 写成 { type } 也认', () => {
    const dir = miphamPlugin('copyleft-object', { license: { type: 'AGPL-3.0-only' } })
    expect(reviewPlugin(dir, dir).errors.join('\n')).toMatch(/copyleft/i)
  })

  it('宽松许可证不拦（正控：上面的闸不是恒真）', () => {
    for (const license of ['MIT', 'Apache-2.0', 'BSD-3-Clause', 'ISC']) {
      const dir = miphamPlugin('permissive-' + license.toLowerCase().replace(/[^a-z0-9]/g, ''), {
        license,
      })
      expect(reviewPlugin(dir, dir).errors).toEqual([])
    }
  })
})

describe('renderReviewCard', () => {
  it('把身份、许可证、摘要、能力与「什么都没装」放在同一张卡上', () => {
    const dir = miphamPlugin('card', { license: 'MIT' }, (d) => {
      writeSkill(d, 'one.SKILL.md')
    })
    const review = reviewPlugin(dir, 'local:/plugins/card')
    const card = renderReviewCard(review)

    expect(card).toContain('card')
    expect(card).toContain('1.2.3')
    expect(card).toContain('MIT')
    expect(card).toContain(`sha256:${review.digest}`)
    expect(card).toContain('skills: 1')
    expect(card).toMatch(/nothing was installed/i)
    expect(card).toContain('--approve')
  })

  it('有阻断错误时卡片说明安装被拦住', () => {
    const dir = join(root, 'nope')
    mkdirSync(dir, { recursive: true })
    const review = reviewPlugin(dir, dir)
    const card = renderReviewCard(review)

    expect(review.errors.join('\n')).toMatch(/no plugin manifest/i)
    expect(card).toMatch(/blocked/i)
    expect(card).not.toContain('--approve')
  })
})
