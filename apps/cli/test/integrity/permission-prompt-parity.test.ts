/**
 * 权限段文案 ↔ 运行时审批行为对等守卫。
 *
 * 2026-12-07 的实测暴露了漂移：0.85.56 把 `default` 从「ask 即硬拒」改成
 * 「弹窗三选一」之后，`buildPermissionBlock` 仍写着「Tools marked as requiring
 * approval will be blocked」，尾句更把 Bash / WebSearch / network / Workflow
 * 说成「all blocked in this mode」。模型照这句话行事 —— 它一次 Bash 都没试，
 * 于是无法编译验证、手写了（错误的）预期输出。
 *
 * 行为侧的真源是 `isPromptable`（`default` / `acceptEdits` 在
 * `PROMPTING_MODES` 里），文案侧是 `buildPermissionBlock`。两者必须同时改；
 * 只改一边这里就红。
 */

import { describe, it, expect } from 'vitest'
import { buildPermissionBlock } from '../../src/core/instructions'
import { isPromptable } from '../../src/core/approval-prompt'
import { ALL_MODES } from '../../src/core/permission-config'

const PROMPTABLE_MODES = ['default', 'acceptEdits'] as const

describe('权限段文案与运行时审批行为对等', () => {
  it.each(PROMPTABLE_MODES)('%s 运行时会弹窗，文案必须说「询问用户」而不是「被挡」', (mode) => {
    expect(isPromptable(mode, 'tool-default'), '行为侧：该档应当可弹窗').toBe(true)

    const block = buildPermissionBlock(mode)
    expect(block).toMatch(/pause and ask the user|ask the user to allow/i)
    expect(block).not.toMatch(/all blocked/i)
    expect(block).not.toMatch(/requiring approval will be blocked/i)
  })

  it('plan 不弹窗，文案必须说被挡', () => {
    expect(isPromptable('plan', 'tool-default'), '行为侧：plan 不弹窗').toBe(false)

    const block = buildPermissionBlock('plan')
    expect(block).toMatch(/blocked/i)
    expect(block).not.toMatch(/pause and ask the user/i)
  })

  it('auto 说的是分类器，不是一刀切挡死', () => {
    const block = buildPermissionBlock('auto')
    expect(block).toMatch(/classifier/i)
    expect(block).not.toMatch(/all blocked/i)
  })

  it('bypassPermissions 说全部允许，不再声称有东西被挡', () => {
    const block = buildPermissionBlock('bypassPermissions')
    expect(block).toMatch(/all tools are allowed/i)
    expect(block).not.toMatch(/all blocked/i)
  })

  it('每个合法模式都有文案；空串只留给未知值', () => {
    for (const mode of ALL_MODES) {
      expect(buildPermissionBlock(mode), `${mode} 不应为空`).not.toBe('')
    }
    // 负对照：未知值仍然返回空串，证明上一条不是因为函数恒返回非空。
    expect(buildPermissionBlock('bypass')).toBe('')
  })
})

/**
 * P1：可运行代码的验证指引。
 *
 * 把权限文案改对只解决了「模型以为自己不能跑」；还缺一句「能跑就去跑」。
 * 这条必须与执行权限绑定：`plan` 禁止执行 ⇒ 不能给「优先实跑」的指令；
 * `auto` / `bypassPermissions` 可以跑但不会弹窗 ⇒ 不得说「弹窗不是拒绝」。
 */
const VERIFICATION_CASES = [
  { mode: 'default', hintsRun: true, mentionsPrompt: true },
  { mode: 'acceptEdits', hintsRun: true, mentionsPrompt: true },
  { mode: 'auto', hintsRun: true, mentionsPrompt: false },
  { mode: 'bypassPermissions', hintsRun: true, mentionsPrompt: false },
  { mode: 'plan', hintsRun: false, mentionsPrompt: false },
] as const

describe('验证指引与执行权限对等', () => {
  it.each(VERIFICATION_CASES)(
    '$mode 的验证指引与其执行权限一致',
    ({ mode, hintsRun, mentionsPrompt }) => {
      const block = buildPermissionBlock(mode)

      if (hintsRun) {
        expect(block).toMatch(/prefer running it to verify/i)
        expect(block).toMatch(/label it unverified/i)
      } else {
        expect(block).not.toMatch(/prefer running it to verify/i)
      }

      if (mentionsPrompt) {
        expect(block).toMatch(/approval prompt is not a denial/i)
      } else {
        expect(block).not.toMatch(/approval prompt is not a denial/i)
      }
    },
  )
})
