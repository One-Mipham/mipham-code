import type { Context, Disposer } from '../vajra'
import type { SkillDefinition } from '../shared'

/** 技能加载缝的 capability —— 读能力。换 provider = 换技能来源，engine 零 fork 跟随。 */
export interface Skills {
  get(name: string): SkillDefinition | undefined
  list(): SkillDefinition[]
  has(name: string): boolean
  buildSystemReminder(maxTokens?: number): string
  /**
   * Re-scan the directories this loader already knows about. Optional: the Skill
   * tool calls it once when a name is not found, so a skill written during the
   * session is found without restarting (`/reload-skills` still exists for a
   * deliberate full reload). A provider with no on-disk sources simply omits it.
   */
  reload?(): number
  /**
   * Whether a name is held out of the catalog. Optional: only loaders with a
   * quarantine registry answer it. A session pin still honours it — a skill
   * quarantined *after* the session started must not keep running from the pin.
   */
  isQuarantined?(name: string): boolean
}

/** 缝键：ctx.skills。 */
export const SKILLS_KEY = 'skills'

/** 把一个 Skills（如 SkillsLoader 或测试替身）挂载为 ctx.skills。 */
export function mountSkills(ctx: Context, skills: Skills): Disposer {
  return ctx.provide(SKILLS_KEY, skills)
}
