import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import {
  appendRetentionLooRecord,
  evaluateRuleRetention,
  prepareRetentionLoo,
  readRetentionLooRecords,
  renderRetentionLooPreview,
  renderRetentionLooReport,
  renderRetentionLooStatsSummary,
  retentionLooPath,
  runRetentionLoo,
  summarizeRetentionLoo,
  type RetentionLooRecord,
} from '../../src/core/crsi-retention-loo'
import type { ToolRule } from '../../src/core/rule-engine'
import type { BehaviorTask } from '../../src/core/behavior-tasks'
import type { PerformanceTask, SkillDeltaSample } from '../../src/core/task-performance'
import { LESSONS_FILE } from '../../src/core/crsi-producer'
import { MANAGED_RULES } from '../../src/core/crsi-managed-rules'
import type { Llm } from '../../src/providers/llm'

const roots: string[] = []
function makeRepo(lessons: string): string {
  const root = mkdtempSync(join(tmpdir(), 'retention-loo-test-'))
  roots.push(root)
  mkdirSync(dirname(join(root, LESSONS_FILE)), { recursive: true })
  writeFileSync(join(root, LESSONS_FILE), lessons, 'utf-8')
  return root
}
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true })
})

const LESSONS = [
  '## demo: lesson A',
  '- 建议: do A',
  '- 严重度: critical',
  '',
  '## demo: lesson B',
  '- 建议: do B',
  '- 严重度: critical',
  '',
  '## demo: lesson W',
  '- 建议: do W',
  '- 严重度: warning',
  '',
  '## demo: lesson C',
  '- 建议: do C',
  '- 严重度: critical',
  '',
].join('\n')

const SKILL_CONTENT = '---\nname: demo\n---\n\nDemo skill body.'

const fakeTasks = [{ id: 't1', skill: 'demo' }] as unknown as PerformanceTask[]

function prepare(extra: { maxLessons?: number; skillName?: string } = {}) {
  const root = makeRepo(LESSONS)
  const res = prepareRetentionLoo({
    root,
    ...(extra.skillName !== undefined ? { skillName: extra.skillName } : { skillName: 'demo' }),
    ...(extra.maxLessons !== undefined ? { maxLessons: extra.maxLessons } : {}),
    deps: {
      resolveTarget: () => ({
        ok: true as const,
        filePath: 'apps/cli/skills/standard/demo.SKILL.md',
        content: SKILL_CONTENT,
      }),
      loadTasks: () => fakeTasks,
      rules: [],
      behaviorTasks: [],
    },
  })
  if (!res.ok) throw new Error(res.error)
  return res.prepared
}

const llm = {} as Llm

function sample(overrides: Partial<SkillDeltaSample> = {}): SkillDeltaSample {
  return {
    skillName: 'demo',
    baselineScores: [70],
    postScores: [95],
    baselineTokens: [100],
    postTokens: [150],
    taskEvidence: [{ id: 't1', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 }],
    fixedTasks: ['t1'],
    brokenTasks: [],
    nullModelPassed: 0,
    nullModelTotal: 1,
    judge: 'judge/4',
    armOrder: 'abba',
    ...overrides,
  }
}

const rule = (over: Partial<ToolRule> = {}): ToolRule => ({
  id: 'test-rule',
  toolName: 'Bash',
  category: 'tool-params',
  match: (p) => String(p.command ?? '').includes('boom'),
  fix: (p) => ({ modified: p, warning: '⚠️ boom' }),
  source: 'managed',
  enabled: true,
  ...over,
})

const task = (id: string, command: string): BehaviorTask => ({
  id,
  layer: 'constraint',
  category: 'param-fix',
  description: id,
  tool: 'Bash',
  params: { command },
  expect: 'warn-or-fix',
})

describe('prepareRetentionLoo', () => {
  it('选出常驻教训（critical，按文件序）并排除 warning；maxLessons 截断并记 skippedOverCap', () => {
    const p = prepare()
    expect(p.residentAll.map((r) => r.title)).toEqual([
      'demo: lesson A',
      'demo: lesson B',
      'demo: lesson C',
    ])
    expect(p.resident).toHaveLength(3)
    expect(p.skippedOverCap).toBe(0)
    expect(p.skill?.taskCount).toBe(1)
    expect(p.skill?.filePath).toBe('apps/cli/skills/standard/demo.SKILL.md')

    const capped = prepare({ maxLessons: 2 })
    expect(capped.resident.map((r) => r.title)).toEqual(['demo: lesson A', 'demo: lesson B'])
    expect(capped.residentAll).toHaveLength(3)
    expect(capped.skippedOverCap).toBe(1)
  })

  it('不传 skillName ⇒ 无 skill，常驻教训仍列出', () => {
    const root = makeRepo(LESSONS)
    const res = prepareRetentionLoo({ root, deps: { rules: [], behaviorTasks: [] } })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.prepared.skill).toBeUndefined()
    expect(res.prepared.resident).toHaveLength(3)
  })

  it('教训文件不存在 ⇒ 明确错误', () => {
    const root = mkdtempSync(join(tmpdir(), 'retention-loo-test-'))
    roots.push(root)
    const res = prepareRetentionLoo({ root })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain(LESSONS_FILE)
  })

  it('skill 无绑定 gate 题 ⇒ 明确错误并列可测 skill', () => {
    const root = makeRepo(LESSONS)
    const res = prepareRetentionLoo({
      root,
      skillName: 'demo',
      deps: {
        resolveTarget: () => ({
          ok: true as const,
          filePath: 'apps/cli/skills/standard/demo.SKILL.md',
          content: SKILL_CONTENT,
        }),
        loadTasks: () => [{ id: 'x', skill: 'other' }] as unknown as PerformanceTask[],
      },
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('other')
  })
})

describe('evaluateRuleRetention', () => {
  it('规则在绑定样本上命中并贡献 ⇒ retains（with 1 / without 0 / diff +1）', () => {
    const readings = evaluateRuleRetention({
      rules: [rule()],
      behaviorTasks: [task('b1', 'echo boom')],
    })
    expect(readings).toHaveLength(1)
    const r = readings[0]!
    expect(r.verdict).toBe('retains')
    expect(r.withPass).toBe(1)
    expect(r.withoutPass).toBe(0)
    expect(r.diff).toBe(1)
    expect(r.matched).toBe(1)
    expect(r.total).toBe(1)
  })

  it('两条规则覆盖同一样本 ⇒ 移除其中一条 diff=0 ⇒ candidate（测过但无贡献）', () => {
    const twin = rule({ id: 'twin-rule' })
    const readings = evaluateRuleRetention({
      rules: [rule(), twin],
      behaviorTasks: [task('b1', 'echo boom')],
    })
    expect(readings.every((r) => r.verdict === 'candidate')).toBe(true)
    expect(readings.every((r) => r.diff === 0)).toBe(true)
    expect(readings.every((r) => r.withPass === 1 && r.withoutPass === 1)).toBe(true)
  })

  it('规则从未命中绑定样本 ⇒ unmeasured（no-bound-samples），diff 为 null（未测得 ≠ 无用）', () => {
    const readings = evaluateRuleRetention({
      rules: [rule({ id: 'never-fires', match: () => false })],
      behaviorTasks: [task('b1', 'echo boom')],
    })
    expect(readings[0]!.verdict).toBe('unmeasured')
    expect(readings[0]!.reason).toBe('no-bound-samples')
    expect(readings[0]!.matched).toBe(0)
    expect(readings[0]!.diff).toBeNull()
  })

  it('禁用规则 ⇒ unmeasured（rule-disabled）', () => {
    const readings = evaluateRuleRetention({
      rules: [rule({ enabled: false })],
      behaviorTasks: [task('b1', 'echo boom')],
    })
    expect(readings[0]!.verdict).toBe('unmeasured')
    expect(readings[0]!.reason).toBe('rule-disabled')
    expect(readings[0]!.withPass).toBeNull()
  })

  it('真实 MANAGED_RULES + 真实行为任务：危险命令规则在 8 条绑定样本上 retains', () => {
    const readings = evaluateRuleRetention({ rules: MANAGED_RULES })
    const danger = readings.find((r) => r.id === 'managed-tool-params-dangerous-commands')!
    expect(danger.verdict).toBe('retains')
    expect(danger.matched).toBe(8)
    expect(danger.withPass).toBe(8)
    expect(danger.withoutPass).toBe(0)
    expect(danger.diff).toBe(8)
  })

  it('空规则列表 ⇒ 空读数', () => {
    expect(evaluateRuleRetention({ rules: [], behaviorTasks: [] })).toEqual([])
  })
})

describe('runRetentionLoo', () => {
  it('教训逐条移除：两臂只差被移除的那条；improved ⇒ retains；token 记账 full', async () => {
    const p = prepare({ maxLessons: 1 })
    const calls: Array<{ originalContent?: string; newContent: string; filePath: string }> = []
    const record = await runRetentionLoo(p, llm, {
      k: 1,
      now: '2026-12-26T00:00:00.000Z',
      model: 'demo-model',
      deps: {
        evaluateRules: () => [],
        measure: async (_llm, proposal) => {
          calls.push(proposal)
          return sample()
        },
      },
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.originalContent).not.toContain('demo: lesson A')
    expect(calls[0]!.originalContent).toContain('demo: lesson B')
    expect(calls[0]!.newContent).toContain('demo: lesson A')
    expect(calls[0]!.newContent).toContain('demo: lesson B')
    expect(calls[0]!.filePath).toBe('apps/cli/skills/standard/demo.SKILL.md')

    const reading = record.lessons[0]!
    expect(reading.verdict).toBe('retains')
    expect(reading.deltaMean).toBe(25)
    expect(reading.tokens).toBe(250)
    expect(record.summary.lessons.retains).toBe(1)
    expect(record.tokens).toEqual({ total: 250, accounting: 'full' })
    expect(record.skillName).toBe('demo')
    expect(record.skippedOverCap).toBe(2)
  })

  it('regressed ⇒ candidate；inconclusive ⇒ inconclusive；measure null ⇒ unmeasured', async () => {
    const p = prepare()
    const results = [
      sample({ baselineScores: [90], postScores: [60] }), // 移除更好 => 全量更差 => regressed => candidate
      sample({ baselineScores: [70], postScores: [75] }), // +5 < 阈值 => inconclusive
      null,
    ]
    let i = 0
    const record = await runRetentionLoo(p, llm, {
      k: 1,
      now: '2026-12-26T00:00:00.000Z',
      deps: {
        evaluateRules: () => [],
        measure: async () => results[i++]!,
      },
    })
    expect(record.lessons.map((l) => l.verdict)).toEqual([
      'candidate',
      'inconclusive',
      'unmeasured',
    ])
    expect(record.lessons[2]!.reason).toBe('measure-null')
    expect(record.summary.lessons).toEqual({
      retains: 0,
      candidate: 1,
      inconclusive: 1,
      unmeasured: 1,
    })
  })

  it('未指定 skill ⇒ 教训全部 unmeasured(no-skill-target)，规则仍确定性出读数', async () => {
    const root = makeRepo(LESSONS)
    const res = prepareRetentionLoo({
      root,
      deps: {
        rules: [rule()],
        behaviorTasks: [task('b1', 'echo boom')],
      },
    })
    if (!res.ok) throw new Error(res.error)
    const record = await runRetentionLoo(res.prepared, llm, {
      k: 1,
      now: '2026-12-26T00:00:00.000Z',
    })
    expect(record.rules[0]!.verdict).toBe('retains')
    expect(record.lessons).toHaveLength(3)
    expect(record.lessons.every((l) => l.verdict === 'unmeasured')).toBe(true)
    expect(record.lessons.every((l) => l.reason === 'no-skill-target')).toBe(true)
    expect(record.tokens.accounting).toBe('none')
    expect(record.summary.rules.retains).toBe(1)
    expect(record.summary.lessons.unmeasured).toBe(3)
  })

  it('budget 用尽后剩余教训记 unmeasured(budget-exhausted)，budgetExhausted=true', async () => {
    const p = prepare()
    const record = await runRetentionLoo(p, llm, {
      k: 1,
      budget: 100,
      now: '2026-12-26T00:00:00.000Z',
      deps: {
        evaluateRules: () => [],
        measure: async () => sample(),
      },
    })
    expect(record.budgetExhausted).toBe(true)
    expect(record.lessons[0]!.verdict).toBe('retains')
    expect(record.lessons[1]!.verdict).toBe('unmeasured')
    expect(record.lessons[1]!.reason).toBe('budget-exhausted')
    expect(record.lessons[2]!.reason).toBe('budget-exhausted')
  })
})

describe('render & ledger', () => {
  it('报告与预览含关键段与说明', async () => {
    const p = prepare()
    const record = await runRetentionLoo(p, llm, {
      k: 1,
      now: '2026-12-26T00:00:00.000Z',
      deps: {
        evaluateRules: () => [
          {
            kind: 'rule',
            id: 'r1',
            toolName: 'Bash',
            enabled: true,
            verdict: 'retains',
            total: 2,
            matched: 2,
            withPass: 2,
            withoutPass: 0,
            diff: 2,
          },
        ],
        measure: async () => sample(),
      },
    })
    const report = renderRetentionLooReport(record)
    expect(report).toContain('整库 leave-one-out 保留检验')
    expect(report).toContain('受管理规则（确定性 · 无 LLM）')
    expect(report).toContain('r1 — retains')
    expect(report).toContain('常驻教训（LLM 任务表现')
    expect(report).toContain('retains')
    expect(report).toContain('不是删除决定')
    expect(report).toContain('unmeasured = 从未测过')

    const preview = renderRetentionLooPreview(p, 3)
    expect(preview).toContain('dry-run')
    expect(preview).toContain('估算 ≈ 18 次 LLM 调用')
    expect(preview).toContain('demo: lesson A')

    const stats = renderRetentionLooStatsSummary(summarizeRetentionLoo([record]))
    expect(stats).toContain('整库 LOO 保留检验')
    expect(stats).toContain('记录 1 次')
    expect(renderRetentionLooStatsSummary(summarizeRetentionLoo([]))).toContain('暂无')
  })

  it('台账 append / read 往返；坏行跳过；非普通文件 append 返回 false', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'retention-loo-ledger-'))
    roots.push(dir)
    const path = join(dir, 'retention-loo.jsonl')
    const p = prepare({ maxLessons: 0 })
    const record: RetentionLooRecord = await runRetentionLoo(p, llm, {
      k: 1,
      now: '2026-12-26T00:00:00.000Z',
      deps: { evaluateRules: () => [], measure: async () => null },
    })
    expect(appendRetentionLooRecord(record, path)).toBe(true)
    writeFileSync(path, readFileSync(path, 'utf-8') + '{not json}\n', 'utf-8')
    const read = readRetentionLooRecords(path)
    expect(read).toHaveLength(1)
    expect(read[0]!.id).toBe(record.id)
    expect(retentionLooPath()).toContain('retention-loo.jsonl')

    const blocker = join(dir, 'blocker')
    mkdirSync(blocker)
    expect(appendRetentionLooRecord(record, blocker)).toBe(false)
  })
})
