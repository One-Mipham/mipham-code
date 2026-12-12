import type { SkillDefinition } from '../shared'
import type { Skills } from './seam'
import { buildSkillsReminder } from './loader'

/**
 * 会话级技能目录快照。
 *
 * 一个长命会话（尤其 daemon 里一次开几小时的）不该因为中途有人升级了某个技能，
 * 就从下一次请求开始换一套行为。这里钉住的是**会话开始时已存在的定义**：
 *
 * - 已存在的名字 → 永远返回快照里那一版（升级、覆盖、删除都不影响）；
 * - 开始时还不存在的名字 → 照常从 live 读；`reload()` 也只采纳**新名字**。
 *   模型在会话中自己写的技能仍然找得到（Skill 工具 miss 时会 reload）。
 * - 隔离（quarantine）永远优先于钉子：人在 `/skill-doctor` 里把某个技能关掉，
 *   不能因为它在快照里就继续可调用。
 *
 * 新会话拿的是新快照，所以升级对「下一个会话」立即生效。要迁移进行中的会话，
 * 由调用方显式重新 `setSkills`（即重新钉一次），不做隐式热切换。
 */
export class PinnedSkills implements Skills {
  private readonly frozen = new Map<string, SkillDefinition>()

  constructor(private readonly live: Skills) {
    for (const skill of live.list()) this.frozen.set(skill.name, skill)
  }

  get(name: string): SkillDefinition | undefined {
    if (this.live.isQuarantined?.(name)) return undefined
    return this.frozen.get(name) ?? this.live.get(name)
  }

  has(name: string): boolean {
    return this.get(name) !== undefined
  }

  list(): SkillDefinition[] {
    const merged = new Map<string, SkillDefinition>()
    for (const [name, skill] of this.frozen) {
      // Quarantine wins over the pin: a held skill is not callable in any view.
      if (!this.live.isQuarantined?.(name)) merged.set(name, skill)
    }
    for (const skill of this.live.list()) {
      if (!merged.has(skill.name) && !this.live.isQuarantined?.(skill.name)) {
        merged.set(skill.name, skill)
      }
    }
    return [...merged.values()]
  }

  buildSystemReminder(maxTokens: number = 5000, mode: 'full' | 'compact' | 'off' = 'full'): string {
    return buildSkillsReminder(this.list(), maxTokens, mode)
  }

  /**
   * Rescan the live source, then adopt only names the session did not start with.
   * An existing name keeps its pinned definition — that is the whole point.
   */
  reload(): number {
    this.live.reload?.()
    for (const skill of this.live.list()) {
      if (!this.frozen.has(skill.name)) this.frozen.set(skill.name, skill)
    }
    return this.list().length
  }

  /** What this session is pinned to, for diagnostics (`/skill-doctor`). */
  pinned(): Array<{ name: string; version: string }> {
    return [...this.frozen.values()].map((s) => ({ name: s.name, version: s.version }))
  }
}
