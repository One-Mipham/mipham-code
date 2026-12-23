/**
 * `/crsi bench --capture` 的**裁定资格**。
 *
 * 捕获率是「skill 文本吃到了多少上界」，因此它只有在**三个前提同时成立**时才有意义：
 *   1. 参考解全过自己的冻结测试（否则上界本身是错的）；
 *   2. 正对照为 0（同一臂喂两侧必须得 0，否则臂映射接错了）；
 *   3. 两侧每一轮都 `measurable`（仪器故障的 `score: 100` 不是满分）。
 *
 * 缺任何一条，读数是**真的但不描述被测对象**。此前的落点只判了前半个条件：率算出来了
 * 就顺手 `settleProbation`，于是一次作废的轮次照样推进观察窗 —— 观察窗里因此混进了
 * 与被测改动无关的读数。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

const settle = vi.fn()
vi.mock('../../src/core/probation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/probation')>()),
  settleProbation: (skill: string, score: number, instrument?: unknown) =>
    settle(skill, score, instrument),
  formatProbationLines: () => [],
}))

const measure = vi.fn()
const measureSealedOnly = vi.fn()
const measureOodOnly = vi.fn()
const appendGeneralization = vi.fn()
vi.mock('../../src/core/capture-measure', () => ({
  measureCapture: (...a: unknown[]) => measure(...a),
  measureSealed: (...a: unknown[]) => measureSealedOnly(...a),
  measureOod: (...a: unknown[]) => measureOodOnly(...a),
}))
vi.mock('../../src/core/crsi-generalization', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/crsi-generalization')>()),
  appendGeneralization: (...a: unknown[]) => appendGeneralization(...a),
}))
const runPerf = vi.fn()
vi.mock('../../src/core/task-performance', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../src/core/task-performance')>()
  return { ...orig, runTaskPerformance: (...a: unknown[]) => runPerf(...a) }
})
const appendExposure = vi.fn()
vi.mock('../../src/core/crsi-exposure', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/crsi-exposure')>()),
  appendExposure: (...a: unknown[]) => appendExposure(...a),
}))

import { JUDGE_VERSION, loadPerformanceTasks } from '../../src/core/task-performance'

const { getCommand } = (await import('../../src/ui/commands')) as unknown as {
  getCommand: (
    name: string,
  ) => ((ctx: unknown, args: string[]) => Promise<{ content: string }>) | undefined
}

const mkCtx = () =>
  ({
    engine: {
      getLlm: () => ({ chat: async () => '' }),
      getRegistry: () => ({ chat: async () => '' }),
    },
    skillsLoader: { get: () => ({ body: 'SKILL TEXT' }) },
  }) as unknown

const runStub = (score: number, extra: Record<string, unknown> = {}) => ({
  score,
  total: 1,
  passed: score === 100 ? 1 : 0,
  failures: [],
  measurable: true,
  uncertain: 0,
  results: [],
  tokensUsed: 10,
  ...extra,
})

const captureStub = (rate: number | null, extra: Record<string, unknown> = {}) => ({
  numerator: rate === null ? 0 : 50,
  denominator: rate === null ? 0 : 100,
  rate,
  tasksUsed: rate === null ? 0 : 1,
  tasksTotal: 1,
  noHeadroom: [],
  dropped: [],
  allFail: [],
  ci: rate === null ? null : { lo: 0.2, hi: 0.8 },
  ...extra,
})

const gate = loadPerformanceTasks().filter((t) => t.skill === 'safe-coding')
const gateIds = gate.map((t) => t.id)
const results = (passed: boolean) => gateIds.map((id) => ({ id, passed, description: id }))

function measurement(over: Record<string, unknown> = {}) {
  return {
    tasks: gate,
    off: [0, 1, 2].map(() => runStub(0, { results: results(false) })),
    on: [0, 1, 2].map(() => runStub(50, { results: results(true) })),
    capture: captureStub(0.5),
    oraclePassed: true,
    controlRate: 0,
    sealed: { capture: captureStub(0.25), oraclePassed: true },
    ...over,
  }
}

beforeEach(() => {
  settle.mockReset()
  measure.mockReset()
  measureSealedOnly.mockReset()
  measureOodOnly.mockReset()
  appendGeneralization.mockReset()
  appendExposure.mockReset()
  runPerf.mockReset()
})

const bench = () => getCommand('/crsi bench')!

describe('捕获率何时有裁定资格', () => {
  it('三项前提全成立 ⇒ 出率、出 sealed 旁证、并推进观察窗一次', async () => {
    measure.mockResolvedValue(measurement())
    const { content } = await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])

    expect(content).toContain('50.0%')
    expect(content).toContain('sealed')
    expect(content).toContain('25.0%')
    expect(content).toContain('信号健康')
    expect(content).toContain('可见→隐藏落差')
    expect(content).toContain('25.0 pp')
    expect(settle).toHaveBeenCalledTimes(1)
    expect(settle).toHaveBeenCalledWith(
      'safe-coding',
      50,
      expect.objectContaining({
        batteryDigest: expect.stringMatching(/^[0-9a-f]{16}$/),
        judge: JUDGE_VERSION,
      }),
    )
  })

  it('泛化落差：合格轮次输出 gap 并写入台账（sealed 只作旁证）', async () => {
    measure.mockResolvedValue(
      measurement({
        generalization: {
          visibleGain: 100,
          holdoutGain: 10,
          gap: 0.9,
          reason: null,
          visibleTasks: 2,
          holdoutTasks: 1,
        },
      }),
    )
    const { content } = await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])
    expect(content).toContain('泛化落差')
    expect(content).toContain('90.0%')
    expect(content).toContain('sealed')
    expect(appendGeneralization).toHaveBeenCalledTimes(1)
    expect(appendGeneralization.mock.calls[0]?.[0]).toMatchObject({
      skillName: 'safe-coding',
      gap: 0.9,
      visibleGain: 100,
      holdoutGain: 10,
      holdoutPool: 'sealed',
      k: 3,
    })
  })

  it('泛化落差：作废轮次不落账', async () => {
    measure.mockResolvedValue(
      measurement({
        oraclePassed: false,
        generalization: {
          visibleGain: 100,
          holdoutGain: 10,
          gap: 0.9,
          reason: null,
          visibleTasks: 2,
          holdoutTasks: 1,
        },
      }),
    )
    await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])
    expect(appendGeneralization).not.toHaveBeenCalled()
  })

  it('sealed 无率 ⇒ 不打可见→隐藏落差（null ≠ 0）', async () => {
    measure.mockResolvedValue(
      measurement({
        sealed: { capture: captureStub(null), oraclePassed: true },
      }),
    )
    const { content } = await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])

    expect(content).toContain('sealed 旁证: 无率')
    expect(content).not.toContain('可见→隐藏落差')
  })

  it('观察窗被仪器变更作废 ⇒ 明说作废原因，而不是「观察中」', async () => {
    measure.mockResolvedValue(measurement())
    settle.mockReturnValue({
      skillName: 'safe-coding',
      checks: [50],
      invalidated: 'model-changed',
    })
    const { content } = await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])

    expect(content).toContain('作废')
    expect(content).toContain('模型')
    expect(content).not.toContain('观察中')
  })

  it('参考解没过 ⇒ 整轮作废，**不**推进观察窗', async () => {
    measure.mockResolvedValue(measurement({ oraclePassed: false }))
    const { content } = await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])

    expect(content).toContain('作废')
    expect(settle).not.toHaveBeenCalled()
  })

  it('正对照不为 0 ⇒ 明说臂映射接错了，整轮读数不可信，**不**推进观察窗', async () => {
    measure.mockResolvedValue(measurement({ controlRate: 0.4 }))
    const { content } = await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])

    expect(content).toContain('正对照')
    expect(content).toContain('40.0%')
    expect(settle).not.toHaveBeenCalled()
  })

  it('有一臂不可测 ⇒ 该轮不是一次合格重测，**不**推进观察窗', async () => {
    measure.mockResolvedValue(
      measurement({ off: [runStub(0), runStub(0, { measurable: false }), runStub(0)] }),
    )
    const { content } = await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])

    expect(settle).not.toHaveBeenCalled()
    expect(content).toContain('不可测')
    // 「原因同上」必须真的指向上方：不可测的说明要排在作废行之前。
    expect(content.indexOf('不可测')).toBeLessThan(content.indexOf('类别表随整轮作废'))
  })

  it('没有率（无 headroom）⇒ 按 on 绝对分推进观察窗（0 与 null 不同形）', async () => {
    measure.mockResolvedValue(
      measurement({
        off: [100, 100, 100].map(() => runStub(100, { results: results(true) })),
        on: [100, 80, 90].map((score) => runStub(score, { results: results(true) })),
        capture: captureStub(null),
        controlRate: null,
      }),
    )
    await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])

    expect(settle).toHaveBeenCalledTimes(1)
    expect(settle).toHaveBeenCalledWith(
      'safe-coding',
      90,
      expect.objectContaining({
        batteryDigest: expect.stringMatching(/^[0-9a-f]{16}$/),
        judge: JUDGE_VERSION,
      }),
    )
  })

  it('没有率但有一臂不可测 ⇒ 仍不推进观察窗（无率不豁免仪器前提）', async () => {
    measure.mockResolvedValue(
      measurement({
        off: [100, 100, 100].map(() => runStub(100, { results: results(true) })),
        on: [runStub(100), runStub(90, { measurable: false }), runStub(80)],
        capture: captureStub(null),
        controlRate: null,
      }),
    )
    const { content } = await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])

    expect(settle).not.toHaveBeenCalled()
    expect(content).toContain('不可测')
  })
})

describe('按类别读数（弱链接表）', () => {
  it('有效轮 ⇒ 出类别表；可计 n<5 时标注样本不足', async () => {
    measure.mockResolvedValue(measurement())
    const { content } = await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])

    expect(content).toContain('按类别')
    expect(content).toContain('读数最低')
    // 降级句仍须带读数与可计样本（spec §5.4），否则「样本不足」没有量级。
    expect(content).toMatch(/读数最低：.*（.*可计 [\d 与]+）/)
    expect(content).toContain('样本不足，**不作弱链接结论**')
    expect(content).toContain('只作读数，不进裁决')
  })

  it('整轮无效 ⇒ 类别表随整轮作废，不展示任何类别率', async () => {
    measure.mockResolvedValue(measurement({ oraclePassed: false }))
    const { content } = await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])

    expect(content).toContain('类别表随整轮作废')
    expect(content).not.toContain('按类别')
  })

  it('某类无 headroom ⇒ 明说不可读，且不出最低结论', async () => {
    const judgmentOff = [0, 1, 2].map(() =>
      runStub(0, {
        results: gate.map((t) => ({
          id: t.id,
          passed: t.category === 'judgment',
          description: t.id,
        })),
      }),
    )
    measure.mockResolvedValue(measurement({ off: judgmentOff }))
    const { content } = await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])

    expect(content).toContain('不可读')
    expect(content).not.toContain('读数最低')
  })
})

describe('/crsi bench --sealed 是独立读面（设计 §4.3）', () => {
  it('只跑 sealed 臂、只报读数，**永不**推进观察窗', async () => {
    measureSealedOnly.mockResolvedValue({
      off: [runStub(0)],
      on: [runStub(100)],
      capture: captureStub(1),
      oraclePassed: true,
    })
    const { content } = await bench()(mkCtx(), ['--sealed', '--skill', 'safe-coding'])

    expect(content).toContain('sealed')
    expect(content).toContain('100.0%')
    expect(content).toContain('不进裁定')
    expect(measure).not.toHaveBeenCalled() // 没跑 gate 臂
    expect(settle).not.toHaveBeenCalled()
  })

  it('两臂模型不同 ⇒ 打出仪器身份警告（只读，读数仍不进裁定）', async () => {
    measureSealedOnly.mockResolvedValue({
      off: [runStub(0)],
      on: [runStub(100)],
      capture: captureStub(1),
      oraclePassed: true,
      armIdentity: {
        baselineModels: ['m-off'],
        postModels: ['m-on'],
        baselineModel: 'm-off',
        postModel: 'm-on',
        consistent: false,
        mismatch: 'arm-models-differ',
      },
    })
    const { content } = await bench()(mkCtx(), ['--sealed', '--skill', 'safe-coding'])
    expect(content).toContain('仪器身份不一致')
    expect(content).toContain('不进裁定')
    expect(settle).not.toHaveBeenCalled()
  })

  it('没有 --skill ⇒ 拒绝（sealed 是「某份 skill」的留出集）', async () => {
    const { content } = await bench()(mkCtx(), ['--sealed'])
    expect(content).toContain('--skill')
    expect(measureSealedOnly).not.toHaveBeenCalled()
  })
})

describe('/crsi bench --ood 是跨任务族探针', () => {
  it('只跑 ood 臂、只报读数，**永不**推进观察窗', async () => {
    measureOodOnly.mockResolvedValue({
      off: [runStub(20)],
      on: [runStub(60)],
      capture: captureStub(0.5),
      oraclePassed: true,
    })
    const { content } = await bench()(mkCtx(), ['--ood', '--skill', 'safe-coding'])
    expect(content).toContain('OOD')
    expect(content).toContain('50.0%')
    expect(content).toContain('不进裁定')
    expect(settle).not.toHaveBeenCalled()
  })

  it('没有 --skill ⇒ 拒绝（OOD 探针仍是某份 skill 的读数）', async () => {
    const { content } = await bench()(mkCtx(), ['--ood'])
    expect(content).toContain('需要 `--skill <name>`')
    expect(measureOodOnly).not.toHaveBeenCalled()
  })

  it('参考解没过 ⇒ 明说读数不可信（与 sealed 同一处置）', async () => {
    measureOodOnly.mockResolvedValue({
      off: [runStub(20)],
      on: [runStub(60)],
      capture: captureStub(0.5),
      oraclePassed: false,
    })
    const { content } = await bench()(mkCtx(), ['--ood', '--skill', 'safe-coding'])
    expect(content).toContain('参考解未过')
  })
})

// ═══════════════════════════════════════════════════════════════
// sealed/ood 暴露记账（RSI-Exam S1-3）—— 每次揭示留出读数都记一条
// ═══════════════════════════════════════════════════════════════

describe('sealed/ood 暴露记账', () => {
  const sealedResult = {
    off: [runStub(0)],
    on: [runStub(100)],
    capture: captureStub(1),
    oraclePassed: true,
  }

  it('--sealed 记录 sealed 暴露（skill、池、该 skill 的 sealed 题 id、k）', async () => {
    measureSealedOnly.mockResolvedValue(sealedResult)
    await bench()(mkCtx(), ['--sealed', '--skill', 'safe-coding', '--k', '2'])
    expect(appendExposure).toHaveBeenCalledTimes(1)
    expect(appendExposure.mock.calls[0]?.[0]).toMatchObject({
      skillName: 'safe-coding',
      pool: 'sealed',
      source: 'bench-sealed',
      taskIds: [
        'perf-safe-divide',
        'perf-safe-parse-percent',
        'perf-safe-sealed-http-parse',
        'perf-safe-sealed-money',
        'perf-safe-sealed-schema',
        'perf-safe-sealed-ratio',
        'perf-safe-sealed-code',
        'perf-safe-sealed-flag',
        'perf-safe-sealed-retry',
        'perf-safe-sealed-required',
        'perf-safe-sealed-regex-nfa',
        'perf-safe-sealed-content-type-rfc2231',
      ],
      k: 2,
      disclosed: true,
      returnedToProposer: false,
    })
  })

  it('--ood 记录 ood 暴露（跨族探针不按 skill 绑定过滤题 id）', async () => {
    measureOodOnly.mockResolvedValue(sealedResult)
    await bench()(mkCtx(), ['--ood', '--skill', 'safe-coding'])
    expect(appendExposure).toHaveBeenCalledTimes(1)
    expect(appendExposure.mock.calls[0]?.[0]).toMatchObject({
      skillName: 'safe-coding',
      pool: 'ood',
      source: 'bench-ood',
      taskIds: [
        'ood-bugfix-range-end-exclusive',
        'ood-bugfix-max-empty',
        'ood-bugfix-tag-not-trimmed',
      ],
      k: 1,
    })
  })

  it('--capture 也会揭示 sealed 旁证 ⇒ 记一条 bench-capture 暴露', async () => {
    measure.mockResolvedValue(measurement())
    await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])
    expect(appendExposure).toHaveBeenCalledTimes(1)
    expect(appendExposure.mock.calls[0]?.[0]).toMatchObject({
      skillName: 'safe-coding',
      pool: 'sealed',
      source: 'bench-capture',
      taskIds: [
        'perf-safe-divide',
        'perf-safe-parse-percent',
        'perf-safe-sealed-http-parse',
        'perf-safe-sealed-money',
        'perf-safe-sealed-schema',
        'perf-safe-sealed-ratio',
        'perf-safe-sealed-code',
        'perf-safe-sealed-flag',
        'perf-safe-sealed-retry',
        'perf-safe-sealed-required',
        'perf-safe-sealed-regex-nfa',
        'perf-safe-sealed-content-type-rfc2231',
      ],
      k: 3,
    })
  })

  it('参数不合法被拒时不记账（没有揭示任何留出读数）', async () => {
    await bench()(mkCtx(), ['--sealed'])
    await bench()(mkCtx(), ['--ood'])
    expect(appendExposure).not.toHaveBeenCalled()
  })
})

// ═══════════════════════════════════════════════════════════════
// 各臂仪器身份（RSI-Exam App. A）—— 捕获率只认同一台仪器上的两臂
// ═══════════════════════════════════════════════════════════════

describe('捕获率的两臂仪器身份', () => {
  const same = {
    baselineModels: ['m-x'],
    postModels: ['m-x'],
    baselineModel: 'm-x',
    postModel: 'm-x',
    consistent: true as const,
  }
  const differ = {
    baselineModels: ['m-off'],
    postModels: ['m-on'],
    baselineModel: 'm-off',
    postModel: 'm-on',
    consistent: false as const,
    mismatch: 'arm-models-differ' as const,
  }

  it('两臂模型不同 ⇒ 本轮作废（不推进观察窗、不落泛化台账、打仪器身份行）', async () => {
    measure.mockResolvedValue(
      measurement({
        armIdentity: differ,
        generalization: {
          visibleGain: 100,
          holdoutGain: 10,
          gap: 0.9,
          reason: null,
          visibleTasks: 2,
          holdoutTasks: 1,
        },
      }),
    )
    const { content } = await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])
    expect(content).toContain('仪器身份不一致')
    expect(content).toContain('两臂模型不一致')
    expect(content).toContain('基线模型 [m-off]')
    expect(content).toContain('改动后模型 [m-on]')
    expect(settle).not.toHaveBeenCalled()
    expect(appendGeneralization).not.toHaveBeenCalled()
    expect(content).toContain('类别表随整轮作废')
  })

  it('两臂同一模型 ⇒ 开窗用观测到的模型（不回退注册表）', async () => {
    measure.mockResolvedValue(measurement({ armIdentity: same }))
    await bench()(mkCtx(), ['--capture', '--skill', 'safe-coding'])
    expect(settle).toHaveBeenCalledWith(
      'safe-coding',
      50,
      expect.objectContaining({ model: 'm-x', judge: JUDGE_VERSION }),
    )
  })
})

describe('/crsi bench 判题器故障/超时读数（A4 / K2）', () => {
  it('judgeErrors / judgeTimeouts > 0 时打出判题器读数列（故障不进分母、超时仍计答错）', async () => {
    runPerf.mockResolvedValue({
      ...runStub(0),
      total: 2,
      passed: 0,
      measurable: true,
      uncertain: 1,
      judgeErrors: 1,
      judgeTimeouts: 1,
      results: [
        { id: 'a', description: 'a', passed: false, judgeError: true },
        { id: 'b', description: 'b', passed: false, judgeTimeout: true },
      ],
    })
    const { content } = await bench()(mkCtx(), [])
    expect(content).toContain('判题器读数: 故障（记未测，不进分母）1 · 超时（仍计答错）1')
  })

  it('无判题器故障/超时 ⇒ 不打该行（旧读数形状不变）', async () => {
    runPerf.mockResolvedValue({
      ...runStub(100),
      results: [{ id: 'a', description: 'a', passed: true }],
    })
    const { content } = await bench()(mkCtx(), [])
    expect(content).not.toContain('判题器读数')
  })

  it('--sealed 两臂汇总判题器故障/超时', async () => {
    measureSealedOnly.mockResolvedValue({
      off: [runStub(0, { judgeErrors: 1 })],
      on: [runStub(100, { judgeTimeouts: 2 })],
      capture: captureStub(1),
      oraclePassed: true,
    })
    const { content } = await bench()(mkCtx(), ['--sealed', '--skill', 'safe-coding'])
    expect(content).toContain('判题器读数: 故障（记未测，不进分母）1 · 超时（仍计答错）2')
  })
})
