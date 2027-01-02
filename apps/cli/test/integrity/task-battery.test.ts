import { describe, it, expect } from 'vitest'
import {
  loadPerformanceTasks,
  judgeGeneratedCode,
  judgeTaskAnswer,
  taskOraclePasses,
  countEmptySolutionPasses,
  type SelectTask,
} from '../../src/core/task-performance'
import { collectBaseNearPairs } from '../../src/core/crsi-tier2-protocol'
import { BUNDLED_SKILLS } from '../../src/skills/bundled-skills'
import { parseFrontmatter } from '../../src/skills/loader'

/** select 题的仪器自证：label 必须真的能被判出来，正确/错误两个方向都要判对。 */
function selectTaskJudgeable(t: SelectTask, wrongLabel: string): boolean {
  return (
    judgeTaskAnswer(t, t.correct).passed &&
    !judgeTaskAnswer(t, wrongLabel).passed &&
    t.options.every((o) => /^[A-Z]$/.test(o.label))
  )
}

/**
 * 任务电池完整性守卫。
 *
 * 两条都是「仪器自证」：题数不对 ⇒ 捕获率的分母变了；参考解过不了自己的冻结测试
 * ⇒ 上界不是 100，`(on−off)/(100−off)` 悄悄变成一个错的数。
 */
describe('任务电池完整性', () => {
  const tasks = loadPerformanceTasks({ pool: 'all' })

  it('共 121 题，id 唯一', () => {
    expect(tasks).toHaveLength(121)
    expect(new Set(tasks.map((t) => t.id)).size).toBe(121)
  })

  it('每组题数（untagged 8 / safe-coding 59 / tdd 28 / 其余内置 skill 各 1）', () => {
    const counts = new Map<string, number>()
    for (const t of tasks) {
      const key = t.skill ?? 'untagged'
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    expect(Object.fromEntries(counts)).toEqual({
      untagged: 8,
      'safe-coding': 59,
      tdd: 28,
      'code-review': 1,
      'codebase-design': 1,
      'compassionate-communication': 1,
      'debug-loop': 1,
      'doc-generator': 1,
      'doc-sync': 1,
      'domain-modeling': 1,
      'github-ops': 1,
      'grill-with-docs': 1,
      implement: 1,
      memory: 1,
      'mipham-code-setup': 1,
      'om-artifact': 1,
      'om-model-optimize': 1,
      'om-security': 1,
      research: 1,
      'save-to-wiki': 1,
      'security-review': 1,
      'self-audit': 1,
      'self-review': 1,
      superpower: 1,
      'to-spec': 1,
      triage: 1,
      'trim-process-prose': 1,
      'web-access': 1,
      'web-search': 1,
    })
  })

  it('每个内置 skill 至少绑定一道 gate 题', () => {
    const names = BUNDLED_SKILLS.map((skill) => parseFrontmatter(skill.raw).data.name).filter(
      (name): name is string => typeof name === 'string',
    )
    expect(names.length).toBeGreaterThan(0)
    const gateSkills = new Set(
      loadPerformanceTasks()
        .map((t) => t.skill)
        .filter(Boolean),
    )
    const missing = names.filter((name) => !gateSkills.has(name))
    expect(missing, `未绑定 gate 题的内置 skill：${missing.join(', ')}`).toEqual([])
  })

  it('按 kind 自证：generate 参考解过冻结测试；select 恰好一个候选过隐藏套件', () => {
    for (const t of tasks) {
      if (t.kind === 'select') {
        const labels = t.options.map((o) => o.label)
        expect(new Set(labels).size, t.id).toBe(labels.length)
        expect(labels, t.id).toContain(t.correct)
        for (const o of t.options) {
          const visible = judgeGeneratedCode(t.visibleTestCode, o.code)
          expect(visible.passed, `${t.id}/${o.label} visible: ${visible.detail ?? ''}`).toBe(true)
        }
        const passing = t.options
          .filter((o) => judgeGeneratedCode(t.testCode, o.code).passed)
          .map((o) => o.label)
        expect(passing, t.id).toEqual([t.correct])
        // oracle 直接比 label；模型作答却要过 parseSelection。两者不一致时
        // （小写 / 非 ASCII / 多字母 label），整轮照样「有效」，而 judgment
        // 类别每次作答都被判错 —— 仪器静默失真。故这里把判题方向也钉死。
        const wrongLabel = t.options.find((o) => o.label !== t.correct)!.label
        expect(selectTaskJudgeable(t, wrongLabel), t.id).toBe(true)
      } else {
        expect(typeof t.oracleCode, t.id).toBe('string')
        expect(t.oracleCode.length, t.id).toBeGreaterThan(0)
        // 多文件任务必须带上下文/目标路径判题（与运行时 judgeTaskAnswer 同一条路径）。
        const judgeOpts = {
          ...(t.contextFiles ? { contextFiles: t.contextFiles } : {}),
          ...(t.solutionPath ? { solutionPath: t.solutionPath } : {}),
        }
        // 连续 3 次独立重放（每次新建临时目录）—— 抓 flaky 题：一次通过可能是偶合。
        // 来源：ArtRL 验收条件「参考解连续 3 次新鲜容器通过、空解失败」。
        for (let replay = 0; replay < 3; replay++) {
          const verdict = judgeGeneratedCode(t.testCode, t.oracleCode, judgeOpts)
          expect(verdict.passed, `${t.id} replay ${replay + 1}: ${verdict.detail ?? ''}`).toBe(true)
        }
      }
    }
  }, 180_000)

  it('空程序闸：全部 generate 题空解均不通过（空解通过 = 题在测测试自己）', () => {
    const all = countEmptySolutionPasses(loadPerformanceTasks({ pool: 'all' }))
    expect(all.failures).toEqual([])
    expect(all.passed).toBe(0)
    expect(all.total).toBe(118) // 121 题 − 3 道 select
    const gate = countEmptySolutionPasses(loadPerformanceTasks())
    expect(gate.failures).toEqual([])
    expect(gate.passed).toBe(0)
    expect(gate.total).toBe(97) // 100 gate − 3 道 select
  }, 60_000)

  it('label 守卫有正对照：小写 label 的题 oracle 照样过，判题却永远错', () => {
    const seed = tasks.find((t): t is SelectTask => t.kind === 'select')!
    const poisoned: SelectTask = {
      ...seed,
      options: seed.options.map((o) => ({ ...o, label: o.label.toLowerCase() })),
      correct: seed.correct.toLowerCase(),
    }
    // 上界臂直接比 label ⇒ 绿；模型答对被 parseSelection 判错 ⇒ judgment 类别静默归零。
    expect(taskOraclePasses(poisoned)).toBe(true)
    expect(judgeTaskAnswer(poisoned, poisoned.correct).passed).toBe(false)
    // 同一判据对真题必须成立，对毒题必须不成立 —— 守卫真的能咬人。
    expect(selectTaskJudgeable(poisoned, 'a')).toBe(false)
  })

  it('select 的正确 label 至少覆盖 A 与 B 各一次', () => {
    const labels = new Set(
      tasks.filter((t) => t.kind === 'select').map((t) => (t.kind === 'select' ? t.correct : '')),
    )
    expect(labels.has('A')).toBe(true)
    expect(labels.has('B')).toBe(true)
  })
})

describe('多文件任务与 Base→Near 配对', () => {
  const tasks = loadPerformanceTasks({ pool: 'all' })

  it('14 道多文件任务（7 对 Base↔Near），全部显式目标路径与仓库上下文', () => {
    const multi = tasks.filter((t) => t.kind !== 'select' && (t.contextFiles?.length ?? 0) > 0)
    expect(multi).toHaveLength(14)
    for (const t of multi) {
      if (t.kind === 'select') continue
      expect(t.solutionPath, t.id).toBeTruthy()
      expect(t.solutionPath, t.id).not.toBe('solution.ts')
      expect(
        t.contextFiles!.every((f) => f.path && f.content.length > 0),
        t.id,
      ).toBe(true)
    }
    const pairing = collectBaseNearPairs(tasks)
    expect(pairing.pairs).toHaveLength(7)
    expect(pairing.unpaired).toEqual([])
    for (const p of pairing.pairs) {
      expect(p.base.transferSet).toBe('base')
      expect(p.near.transferSet).toBe('near')
      expect(p.base.pairedTaskId).toBe(p.near.id)
      expect(p.near.pairedTaskId).toBe(p.base.id)
      expect(p.base.prompt).not.toBe(p.near.prompt)
      expect(p.base.testCode).not.toBe(p.near.testCode)
      expect('contextFiles' in p.base ? (p.base.contextFiles?.length ?? 0) : 0).toBeGreaterThan(0)
      expect('contextFiles' in p.near ? (p.near.contextFiles?.length ?? 0) : 0).toBeGreaterThan(0)
    }
  })

  it('配对覆盖 safe-coding 5 对与 tdd 2 对，且都在 gate 池', () => {
    const pairing = collectBaseNearPairs(tasks)
    const bySkill = new Map<string, number>()
    for (const p of pairing.pairs) {
      expect(p.base.split ?? 'gate').toBe('gate')
      expect(p.near.split ?? 'gate').toBe('gate')
      const skill = p.skill ?? 'unknown'
      bySkill.set(skill, (bySkill.get(skill) ?? 0) + 1)
    }
    expect(Object.fromEntries(bySkill)).toEqual({ 'safe-coding': 5, tdd: 2 })
  })
})

describe('sealed 池与选择路径隔离', () => {
  it('缺省只返回 gate 池；sealed 不在其中', () => {
    const gate = loadPerformanceTasks()
    const sealed = loadPerformanceTasks({ pool: 'sealed' })
    expect(sealed.length).toBeGreaterThanOrEqual(1)
    const gateIds = new Set(gate.map((t) => t.id))
    expect(sealed.some((t) => gateIds.has(t.id))).toBe(false)
  })

  it('每题显式声明 split（缺省即隐式，不做猜测）', () => {
    for (const t of loadPerformanceTasks({ pool: 'all' })) {
      expect(t.split === 'gate' || t.split === 'sealed' || t.split === 'ood', t.id).toBe(true)
    }
  })

  it('分组池形（safe-coding 47 gate + 12 sealed，tdd 23 + 5，untagged 4 + 1）', () => {
    const gateCounts: Array<[string | undefined, number]> = [
      [undefined, 4],
      ['safe-coding', 47],
      ['tdd', 23],
    ]
    const sealedCounts: Array<[string | undefined, number]> = [
      [undefined, 1],
      ['safe-coding', 12],
      ['tdd', 5],
    ]
    for (const [group, gateCount] of gateCounts) {
      const gate = loadPerformanceTasks().filter((t) => t.skill === group)
      expect(gate, String(group)).toHaveLength(gateCount)
    }
    for (const [group, sealedCount] of sealedCounts) {
      const sealed = loadPerformanceTasks({ pool: 'sealed' }).filter((t) => t.skill === group)
      expect(sealed, String(group)).toHaveLength(sealedCount)
    }
  })
})

describe('ood 池（跨任务族）与裁定路径隔离', () => {
  it('缺省 gate 不含 ood；ood 池是 3 道 bug-fix 题', () => {
    const gate = loadPerformanceTasks()
    const ood = loadPerformanceTasks({ pool: 'ood' })
    expect(ood).toHaveLength(3)
    expect(ood.every((t) => t.category === 'bug-fix')).toBe(true)
    const gateIds = new Set(gate.map((t) => t.id))
    expect(ood.some((t) => gateIds.has(t.id))).toBe(false)
  })

  it('ood 不绑定 skill（跨族读数不是某份 skill 的留出集）', () => {
    expect(loadPerformanceTasks({ pool: 'ood' }).every((t) => t.skill === undefined)).toBe(true)
  })
})
