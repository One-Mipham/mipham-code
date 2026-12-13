import { describe, it, expect } from 'vitest'
import { buildCapabilityReport, type CapabilitySources } from '../../src/core/capability-inventory'
import { InstructionsLoader } from '../../src/core/instructions'

function stubEngine(overrides: Partial<CapabilitySources> = {}): CapabilitySources {
  return {
    getRuleEngine: () => ({
      getActiveRules: () => [
        { source: 'builtin' },
        { source: 'pattern-analyzer' },
        { source: 'manual' },
      ],
    }),
    getPatternAnalyzer: () => ({ analyzeAllAgents: () => [{}, {}] }),
    getAutoMemory: () => ({ accumulatedInsights: [{}, {}, {}] }),
    getMetaRuleEngine: () => ({ analyze: () => ({ metaRules: [{}, {}] }) }),
    getErrorSignatureDB: () => ({
      getStats: () => ({
        total: 3,
        active: 2,
        degraded: 1,
        retired: 0,
        fixable: 2,
        avgSuccessRate: 0.82,
        totalInterceptions: 10,
      }),
    }),
    getConstitutionLoader: () => ({
      load: () => ({
        version: '1.0.0',
        principles: [
          { facet: 'prajna' },
          { facet: 'prajna' },
          { facet: 'prajna' },
          { facet: 'vajra' },
          { facet: 'vajra' },
          { facet: 'vajra' },
          { facet: 'vajra' },
          { facet: 'vajra' },
        ],
        preamble: '愿力（序言）',
      }),
    }),
    getSelfCritique: () => ({ getConfig: () => ({ enabled: false }) }),
    ...overrides,
  }
}

describe('buildCapabilityReport', () => {
  it('reflects persisted CRSI/SIS/constitution state, not a static tool list', () => {
    const report = buildCapabilityReport(stubEngine())

    // 🧠 学习 (CRSI) — 规则/模式/洞察/元规则均来自 getter 返回值
    expect(report).toContain('活跃规则 | 3 (内置 1 · 自动 1 · 手动 1)')
    expect(report).toContain('已检测模式 | 2')
    expect(report).toContain('反思洞察 | 3')
    expect(report).toContain('元规则 | 2')

    // 🛡️ 免疫 (SIS) — 签名计数 + 成功率来自 getStats()
    expect(report).toContain('错误签名 | 3 条')
    expect(report).toContain('平均成功率 | 82%')

    // 🔒 宪法 (对齐) — 8 原则 + facet 映射来自 load()
    expect(report).toContain('原则 | 8 条 (悲 0 · 智 3 · 金刚 5)')
    expect(report).toContain('愿力序言 | 已注入 self-critique')

    // ⚠️ 未接线 — self-critique 状态
    expect(report).toContain('未启用 (opt-in)')
  })

  it('shows — for the average fix rate when no signature has an actionable fix', () => {
    const report = buildCapabilityReport(
      stubEngine({
        getErrorSignatureDB: () => ({
          getStats: () => ({
            total: 10,
            active: 10,
            degraded: 0,
            retired: 0,
            fixable: 0,
            avgSuccessRate: 0,
            totalInterceptions: 202,
          }),
        }),
      }),
    )
    // A warn-only store has no fix to rate; `0%` would read as "the fix fails".
    expect(report).toContain('平均成功率 | —')
  })

  // A number in a "report" is worthless unless it says where it came from —
  // the 2026-11-26 self-assessment put a doc quote in a "measured" table and
  // then called it "测出".
  it('stamps every live number with its in-process source', () => {
    const report = buildCapabilityReport(stubEngine())
    expect(report).toContain('| 活跃规则 | 3 (内置 1 · 自动 1 · 手动 1) | now（getRuleEngine） |')
    expect(report).toContain('| 错误签名 | 3 条 (🟢2 · 🟡1 · ⚫0) | now（getErrorSignatureDB） |')
    expect(report).toContain('| 版本 | 1.0.0 | now（getConstitutionLoader） |')
    expect(report).toContain('| self-critique | ⚫ 未启用 (opt-in) | now（getSelfCritique） |')
    expect(report).toContain('不引用文档数字')
  })

  it('reports ledger numbers with the ledger file and the entry timestamp', () => {
    const report = buildCapabilityReport(stubEngine(), {
      lastEval: { score: 100, passed: 40, total: 40, timestamp: '2026-11-25T07:12:14.923Z' },
      improvements: {
        count: 2,
        verdicts: { improved: 1, inconclusive: 1 },
        latestTimestamp: '2026-11-25T07:20:35.024Z',
      },
      probation: { count: 1, latestTimestamp: '2026-11-25T07:20:40.244Z' },
    })
    expect(report).toContain('| 最近机制 eval | 40/40（score 100） |')
    expect(report).toContain('ledger:eval-scores.jsonl@2026-11-25T07:12:14.923Z')
    expect(report).toContain('improved 1')
    expect(report).toContain('ledger:improvements.jsonl@2026-11-25T07:20:35.024Z')
    expect(report).toContain('ledger:probation.jsonl@2026-11-25T07:20:40.244Z')
  })

  it('says 无记录 instead of fabricating zero for an absent ledger', () => {
    const report = buildCapabilityReport(stubEngine())
    expect(report).toContain('| 最近机制 eval | 无记录 |')
    expect(report).not.toContain('| 最近机制 eval | 0/0（score 0）')
  })

  it('handles uninitialized subsystems gracefully without crashing', () => {
    const report = buildCapabilityReport({})
    expect(report).toContain('能力自报告')
    expect(report).toContain('_未初始化_')
    expect(report).toContain('未启用 (opt-in)')
  })

  it('renders the RSI positioning block when the command supplies it', () => {
    const report = buildCapabilityReport(stubEngine(), {
      rsiPositioning: '### 🧭 RSI 档位自评\n\n| 结构 | L3 |',
    })
    expect(report).toContain('### 🧭 RSI 档位自评')
    expect(report).toContain('| 结构 | L3 |')
  })

  it('marks self-critique as enabled when wired', () => {
    const report = buildCapabilityReport(
      stubEngine({ getSelfCritique: () => ({ getConfig: () => ({ enabled: true }) }) }),
    )
    expect(report).toContain('已启用')
  })
})

describe('instructions capability-report rule', () => {
  it('buildSystemPrompt injects the /crsi inventory rule', () => {
    const loader = new InstructionsLoader()
    const prompt = loader.buildSystemPrompt()
    expect(prompt).toContain('/crsi inventory')
  })
})
