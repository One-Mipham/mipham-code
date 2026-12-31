import { describe, it, expect } from 'vitest'
import {
  buildReviewPrompt,
  createReviewRunner,
  parseReviewVerdict,
  writtenPathsFor,
} from '../../src/core/review-gate'
import type { ChatRequest, ProviderInstance, ProviderRegistry } from '../../src/providers/registry'
import type { StreamChunk } from '../../src/shared/index.ts'

describe('writtenPathsFor', () => {
  it('extracts Write/Edit paths', () => {
    expect(writtenPathsFor('Write', { file_path: '/a.txt' })).toEqual(['/a.txt'])
    expect(writtenPathsFor('Edit', { file_path: '/b.txt' })).toEqual(['/b.txt'])
  })

  it('extracts Bash write redirects', () => {
    expect(writtenPathsFor('Bash', { command: 'echo hi > /tmp/x.txt' })).toContain('/tmp/x.txt')
  })

  it('ignores read-only tools', () => {
    expect(writtenPathsFor('Read', { file_path: '/a.txt' })).toEqual([])
    expect(writtenPathsFor('Bash', { command: 'cat /tmp/x.txt' })).toEqual([])
  })

  it('does not count 2>/dev/null as a write', () => {
    expect(writtenPathsFor('Bash', { command: 'ls -la 2>/dev/null' })).toEqual([])
  })
})

describe('parseReviewVerdict', () => {
  it('parses PASS case-insensitively', () => {
    expect(parseReviewVerdict('notes\nverdict: pass')?.verdict).toBe('pass')
  })

  it('keeps FAIL findings written before the verdict line (the prompt convention)', () => {
    const v = parseReviewVerdict('- a.ts:1 wrong\n\nVERDICT: FAIL')
    expect(v?.verdict).toBe('fail')
    expect(v && v.verdict === 'fail' ? v.findings : '').toContain('a.ts:1')
  })

  it('also accepts findings after the verdict line', () => {
    const v = parseReviewVerdict('VERDICT: FAIL\n- a.ts:1 wrong')
    expect(v && v.verdict === 'fail' ? v.findings : '').toContain('a.ts:1')
  })

  it('returns null without a verdict', () => {
    expect(parseReviewVerdict('looks fine')).toBeNull()
  })

  it('tolerates Markdown decoration and a full-width colon', () => {
    expect(parseReviewVerdict('**VERDICT: PASS**')?.verdict).toBe('pass')
    expect(parseReviewVerdict('- **VERDICT：PASS**')?.verdict).toBe('pass')
    const v = parseReviewVerdict('**发现:** a.ts:1 问题\n\n**VERDICT：FAIL**')
    expect(v?.verdict).toBe('fail')
    expect(v && v.verdict === 'fail' ? v.findings : '').toContain('a.ts:1')
  })

  it('uses the last VERDICT line when the review mentions one earlier', () => {
    const v = parseReviewVerdict('VERDICT: PASS\nsome notes\nVERDICT: FAIL\n- bug')
    expect(v?.verdict).toBe('fail')
  })
})

describe('buildReviewPrompt', () => {
  it('renders the baseline gaps in the review prompt', () => {
    const prompt = buildReviewPrompt({
      cwd: '/r',
      userPrompt: 'x',
      changedFiles: ['/r/a.rs'],
      round: 1,
      maxRounds: 2,
      baseline: {
        expected: ['cargo fmt --check', 'cargo test'],
        ran: [],
        missing: ['cargo test'],
      },
    })
    expect(prompt).toContain('cargo test')
    expect(prompt).toContain('未运行')
  })

  it('carries the requirement, files, and the round-2 context', () => {
    const p = buildReviewPrompt({
      cwd: '/repo',
      userPrompt: 'write csvstat',
      changedFiles: ['/repo/src/main.rs'],
      round: 2,
      maxRounds: 2,
      previousFindings: 'P1 collision',
      authorResponse: 'fixed in main.rs',
    })
    expect(p).toContain('write csvstat')
    expect(p).toContain('/repo/src/main.rs')
    expect(p).toContain('P1 collision')
    expect(p).toContain('fixed in main.rs')
    expect(p).toContain('VERDICT: PASS')
  })

  it('names the three failure invariants explicitly', () => {
    const prompt = buildReviewPrompt({
      cwd: '/r',
      userPrompt: 'x',
      changedFiles: [],
      round: 1,
      maxRounds: 2,
    })
    expect(prompt).toContain('不相交')
    expect(prompt).toContain('交叉一致')
    expect(prompt).toContain('静默修正')
  })

  it('requires a VERDICT line even when the reviewer cannot verify', () => {
    const prompt = buildReviewPrompt({
      cwd: '/r',
      userPrompt: 'x',
      changedFiles: [],
      round: 1,
      maxRounds: 2,
    })
    expect(prompt).toContain('最后一行都必须给出 VERDICT')
    expect(prompt).toContain('无法读取文件或证据不足')
  })
})

function runnerRegistry(provider: ProviderInstance): ProviderRegistry {
  const models = [
    {
      id: 'mock-model',
      name: 'Mock Model',
      providerId: 'mock',
      contextWindow: 128000,
      maxOutput: 4096,
    },
  ]
  return {
    getActive: () => provider,
    getActiveModel: () => 'mock-model',
    listModels: () => models,
    findModel: (id: string) => models.find((m) => m.id === id),
    async *chat(req: ChatRequest): AsyncGenerator<StreamChunk> {
      yield* provider.chat(req)
    },
  } as unknown as ProviderRegistry
}

function mockProvider(behaviour: StreamChunk[] | 'throw'): ProviderInstance {
  return {
    config: { id: 'mock', name: 'Mock', protocol: 'openai-compatible', apiKey: '', models: [] },
    async *chat(_req: ChatRequest): AsyncGenerator<StreamChunk> {
      if (behaviour === 'throw') throw new Error('boom')
      for (const chunk of behaviour) yield chunk
    },
    async listModels() {
      return []
    },
    async healthCheck() {
      return true
    },
  }
}

const request = {
  cwd: '/repo',
  userPrompt: 'build it',
  changedFiles: ['/repo/a.ts'],
  round: 1,
  maxRounds: 2,
}

describe('createReviewRunner', () => {
  it('maps provider output to a verdict', async () => {
    const runner = createReviewRunner({
      registry: runnerRegistry(
        mockProvider([{ type: 'text', content: 'VERDICT: PASS' }, { type: 'stop' }]),
      ),
      toolRegistry: new Map(),
    })
    await expect(runner(request)).resolves.toEqual({ status: 'pass' })
  })

  it('maps a thrown provider error to status error', async () => {
    const runner = createReviewRunner({
      registry: runnerRegistry(mockProvider('throw')),
      toolRegistry: new Map(),
    })
    await expect(runner(request)).resolves.toMatchObject({ status: 'error' })
  })

  it('returns non-empty findings for a prompt-shaped FAIL review', async () => {
    const runner = createReviewRunner({
      registry: runnerRegistry(
        mockProvider([
          { type: 'text', content: '- a.ts:1 collision\n- b.ts:2 silent clamp\n\nVERDICT: FAIL' },
          { type: 'stop' },
        ]),
      ),
      toolRegistry: new Map(),
    })
    const result = await runner(request)
    expect(result.status).toBe('fail')
    expect(result.status === 'fail' ? result.findings : '').toContain('collision')
  })

  it('maps an output without a verdict to status error', async () => {
    const runner = createReviewRunner({
      registry: runnerRegistry(
        mockProvider([{ type: 'text', content: 'looks fine to me' }, { type: 'stop' }]),
      ),
      toolRegistry: new Map(),
    })
    await expect(runner(request)).resolves.toMatchObject({ status: 'error' })
  })

  it('names the reviewer reply excerpt when no VERDICT line was produced', async () => {
    const runner = createReviewRunner({
      registry: runnerRegistry(
        mockProvider([
          {
            type: 'text',
            content:
              'I could not read /dev/null as a source file.\nPlease check the changed files.',
          },
          { type: 'stop' },
        ]),
      ),
      toolRegistry: new Map(),
    })
    const result = await runner(request)
    expect(result.status).toBe('error')
    const message = result.status === 'error' ? result.message : ''
    expect(message).toContain('reviewer produced no VERDICT line')
    expect(message).toContain('I could not read /dev/null')
  })

  it('bounds the excerpt in the missing-verdict error', async () => {
    const runner = createReviewRunner({
      registry: runnerRegistry(
        mockProvider([{ type: 'text', content: 'x'.repeat(500) }, { type: 'stop' }]),
      ),
      toolRegistry: new Map(),
    })
    const result = await runner(request)
    expect(result.status).toBe('error')
    const message = result.status === 'error' ? result.message : ''
    expect(message).toContain('x'.repeat(20))
    expect(message).toContain('…')
    expect(message.length).toBeLessThan(300)
  })

  it('says the reviewer reply was empty when there is no verdict and no text', async () => {
    const runner = createReviewRunner({
      registry: runnerRegistry(mockProvider([{ type: 'stop' }])),
      toolRegistry: new Map(),
    })
    await expect(runner(request)).resolves.toMatchObject({
      status: 'error',
      message: expect.stringContaining('empty reply'),
    })
  })

  it('still obtains a verdict after the reviewer spends its tool turns reading', async () => {
    // 评审者前 7 轮都在调 Read；第 8 轮（最后一轮）不再拿到工具，模型据此作答并给
    // VERDICT —— 这正是之前「reviewer produced no VERDICT line (… 8-turn limit)」的成因。
    let calls = 0
    const provider: ProviderInstance = {
      config: { id: 'mock', name: 'Mock', protocol: 'openai-compatible', apiKey: '', models: [] },
      async *chat(req: ChatRequest): AsyncGenerator<StreamChunk> {
        calls++
        if (req.tools && req.tools.length > 0) {
          yield {
            type: 'tool_use',
            toolUse: { type: 'tool_use', id: `c${calls}`, name: 'Read', input: {} },
          }
        } else {
          yield { type: 'text', content: 'looks fine\n\nVERDICT: PASS' }
        }
        yield { type: 'stop' }
      },
      async listModels() {
        return []
      },
      async healthCheck() {
        return true
      },
    }
    const readTool = {
      name: 'Read',
      description: 'read',
      category: 'file' as const,
      permission: 'self' as const,
      parameters: {},
      execute: async () => ({ success: true, content: 'file body' }),
    }
    const runner = createReviewRunner({
      registry: runnerRegistry(provider),
      toolRegistry: new Map([['Read', readTool]]),
    })
    await expect(runner(request)).resolves.toEqual({ status: 'pass' })
    expect(calls).toBe(8)
  })

  it('names a turn-limit partial result instead of the generic missing-verdict error', async () => {
    const runner = createReviewRunner({
      registry: runnerRegistry(
        mockProvider([
          {
            type: 'text',
            content:
              '[partial result — sub-agent reached its 8-turn limit; task may be incomplete.]\n\nlooked around',
          },
          { type: 'stop' },
        ]),
      ),
      toolRegistry: new Map(),
    })
    await expect(runner(request)).resolves.toMatchObject({
      status: 'error',
      message: expect.stringContaining('8-turn limit'),
    })
  })
})
