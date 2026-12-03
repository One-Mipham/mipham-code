import { describe, it, expect } from 'vitest'
import { createT } from '../../src/i18n-core/t'
import type { TranslationMap } from '../../src/i18n-core/types'
import en from '../../src/i18n-core/locales/en-US.json'
import zh from '../../src/i18n-core/locales/zh-CN.json'

/**
 * C4: the permission-denial message must name the command that actually
 * resolves the denial. A hint that points at the wrong verb is worse than no
 * hint — a deny rule is *not* lifted by an allow rule (deny always wins), so
 * each reason has to point at its own remedy.
 */
describe('permission denial hints name the resolving command', () => {
  const locales: Array<[string, TranslationMap]> = [
    ['en-US', en as TranslationMap],
    ['zh-CN', zh as TranslationMap],
  ]

  it.each(locales)('%s: deny-rule points at remove, not allow', (_name, locale) => {
    const t = createT(locale, en as TranslationMap)
    const msg = t('errors.tool_denied_deny_rule', { name: 'Bash', pattern: 'Bash(git:*)' })
    expect(msg).toContain('/permissions remove')
    expect(msg).not.toContain('/permissions allow')
  })

  it.each(locales)('%s: ask-rule points at allow', (_name, locale) => {
    const t = createT(locale, en as TranslationMap)
    const msg = t('errors.tool_denied_ask_rule', { name: 'Bash', pattern: 'Bash(npm:*)' })
    expect(msg).toContain('/permissions allow')
  })

  it.each(locales)('%s: mode denial points at allow with the tool name', (_name, locale) => {
    const t = createT(locale, en as TranslationMap)
    const msg = t('errors.tool_denied_mode', { name: 'Write', mode: 'plan' })
    expect(msg).toContain('/permissions allow')
    expect(msg).toContain('Write')
  })

  it.each(locales)('%s: interpolates the rule pattern verbatim', (_name, locale) => {
    const t = createT(locale, en as TranslationMap)
    const msg = t('errors.tool_denied_deny_rule', { name: 'Bash', pattern: 'Bash(rm:*)' })
    expect(msg).toContain('Bash(rm:*)')
  })

  it.each(locales)('%s: a dangerous-rm denial points at no liftable rule', (_name, locale) => {
    const t = createT(locale, en as TranslationMap)
    const msg = t('errors.tool_denied_dangerous_rm', { name: 'Bash', target: '$(pwd)' })
    // The refusal is structural, so there is no rule to add or remove: an allow
    // rule is *already* outranked by the guard. Sending the model to /permissions
    // here would be a hint that cannot work, which is the failure this file exists
    // to catch. The only remedy is the command itself, or the operator's opt-out.
    expect(msg).not.toContain('/permissions allow')
    expect(msg).toContain('$(pwd)')
    expect(msg).toContain('MIPHAM_DISABLE_DANGEROUS_RM_PROMPT=1')
  })

  const outcomeClause: Array<[string, TranslationMap, string]> = [
    ['en-US', en as TranslationMap, 'outcome'],
    ['zh-CN', zh as TranslationMap, '结果'],
  ]

  it.each(outcomeClause)(
    '%s: a mode/classifier denial does not claim to cover the outcome',
    (_name, locale, needle) => {
      // A blanket "this denial covers the outcome, not just this command" told the
      // model to treat one refusal in a mode as a refusal of the whole *class* of
      // work — so it started declining adjacent calls the gate had never judged.
      // The scope of a mode denial belongs in the reason text, not a slogan. Only
      // the two structural guards below (rm/chmod) really are about the outcome,
      // because no allow rule can bound what those calls achieve.
      const t = createT(locale, en as TranslationMap)
      expect(t('errors.tool_denied_mode', { name: 'Bash', mode: 'auto' })).not.toContain(needle)
      expect(t('errors.tool_denied_classifier', { name: 'Bash', reason: 'r' })).not.toContain(
        needle,
      )
    },
  )

  const classifierRemedy: Array<[string, TranslationMap, string]> = [
    ['en-US', en as TranslationMap, 'explicitly'],
    ['zh-CN', zh as TranslationMap, '明确'],
  ]

  it.each(classifierRemedy)(
    '%s: a classifier denial points at an explicit user request, not a blanket allow',
    (_name, locale, needle) => {
      // v2: the classifier now sees the user's messages, so the remedy for a
      // soft block is "have the user say it", not "allow the whole tool". The
      // broad `/permissions allow` warning stays — it is still true.
      const t = createT(locale, en as TranslationMap)
      const msg = t('errors.tool_denied_classifier', {
        name: 'Edit',
        reason: 'Persistent Configuration',
      })
      expect(msg).toContain(needle)
      expect(msg).toContain('/permissions allow')
    },
  )

  it.each(locales)(
    '%s: a world-writable-chmod denial points at no liftable rule',
    (_name, locale) => {
      const t = createT(locale, en as TranslationMap)
      const msg = t('errors.tool_denied_world_writable_chmod', { name: 'Bash', target: '$DIR' })
      // Same shape as dangerous-rm: the refusal is structural, so an allow rule is
      // *already* outranked by the guard. Sending the model to /permissions here is
      // a hint that cannot work — and the measured reason this reason exists at all
      // is that the gate used to answer it by coin flip.
      expect(msg).not.toContain('/permissions allow')
      expect(msg).toContain('$DIR')
      expect(msg).toContain('MIPHAM_DISABLE_CHMOD_PROMPT=1')
    },
  )

  it.each(outcomeClause)(
    '%s: a world-writable-chmod denial covers the outcome too',
    (_name, locale, needle) => {
      const t = createT(locale, en as TranslationMap)
      expect(
        t('errors.tool_denied_world_writable_chmod', { name: 'Bash', target: '$DIR' }),
      ).toContain(needle)
    },
  )
})
