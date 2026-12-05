import { describe, it, expect } from 'vitest'
import { resolveMcpTrustPolicy, selectMcpServersForTrust } from '../../src/mcp/trust'
import type { McpServerConfig } from '../../src/shared/types'

const userServer = { name: 'user-srv', command: 'true', source: 'user' } as McpServerConfig
const projectServer = { name: 'project-srv', command: 'true', source: 'project' } as McpServerConfig
const untaggedServer = { name: 'untagged', command: 'true' } as McpServerConfig

describe('resolveMcpTrustPolicy', () => {
  it('safe mode never connects any server', () => {
    expect(resolveMcpTrustPolicy(true, true)).toBe('none')
    expect(resolveMcpTrustPolicy(true, false)).toBe('none')
  })

  it('an untrusted workspace only allows user-level servers', () => {
    expect(resolveMcpTrustPolicy(false, false)).toBe('user-only')
  })

  it('a trusted workspace allows everything', () => {
    expect(resolveMcpTrustPolicy(false, true)).toBe('all')
  })
})

describe('selectMcpServersForTrust', () => {
  it('all keeps every server', () => {
    const { active, skipped } = selectMcpServersForTrust(
      [userServer, projectServer, untaggedServer],
      'all',
    )
    expect(active.map((s) => s.name)).toEqual(['user-srv', 'project-srv', 'untagged'])
    expect(skipped).toEqual([])
  })

  it('user-only keeps user servers and fails closed on untagged ones', () => {
    const { active, skipped } = selectMcpServersForTrust(
      [userServer, projectServer, untaggedServer],
      'user-only',
    )
    expect(active.map((s) => s.name)).toEqual(['user-srv'])
    expect(skipped.map((s) => s.name)).toEqual(['project-srv', 'untagged'])
  })

  it('none skips every server', () => {
    const { active, skipped } = selectMcpServersForTrust([userServer, projectServer], 'none')
    expect(active).toEqual([])
    expect(skipped.map((s) => s.name)).toEqual(['user-srv', 'project-srv'])
  })
})
