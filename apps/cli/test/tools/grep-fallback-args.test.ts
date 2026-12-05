import { describe, it, expect } from 'vitest'
import { buildSearchFallback } from '../../src/tools/file/grep'

/**
 * rg 缺失时的回退命令构造。POSIX 是 find + grep；Windows 上 `find` 是另一个
 * 程序（cmd 的 find.exe 搜文本），旧回退必然失败，改用 findstr。
 * 模式经临时文件（/G:）传递，避开 Windows 命令行对空格/引号的二次解析。
 */

describe('buildSearchFallback — POSIX', () => {
  it('darwin/linux：find -type f -exec grep -Hn（逐字保持原形状）', () => {
    const result = buildSearchFallback({
      platform: 'darwin',
      pattern: 'TODO',
      searchPath: '/work',
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.cmd).toEqual([
      'find',
      '/work',
      '-type',
      'f',
      '-exec',
      'grep',
      '-Hn',
      'TODO',
      '{}',
      '+',
    ])
  })
})

describe('buildSearchFallback — Windows', () => {
  it('目录目标展开成 <dir\\*>，模式走 /G:<pattern file>', () => {
    const result = buildSearchFallback({
      platform: 'win32',
      pattern: 'TODO.*fix',
      searchPath: 'C:\\work',
      patternFile: 'C:\\tmp\\pattern.txt',
      isDirectory: true,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.cmd).toEqual([
      'findstr',
      '/S',
      '/N',
      '/R',
      '/G:C:\\tmp\\pattern.txt',
      'C:\\work\\*',
    ])
  })

  it('文件目标原样传递（不追加通配符）', () => {
    const result = buildSearchFallback({
      platform: 'win32',
      pattern: 'x',
      searchPath: 'C:\\work\\a.ts',
      patternFile: 'C:\\tmp\\p.txt',
      isDirectory: false,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.cmd.at(-1)).toBe('C:\\work\\a.ts')
  })

  it('没有模式文件时拒绝构造（不退回会错的 find）', () => {
    const result = buildSearchFallback({
      platform: 'win32',
      pattern: 'x',
      searchPath: 'C:\\work',
      isDirectory: true,
    })
    expect(result.ok).toBe(false)
  })
})
