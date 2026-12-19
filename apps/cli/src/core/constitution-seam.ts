import type { Context, Disposer, Constitution } from '../vajra'
import { CONSTITUTION_KEY } from '../vajra'
import { ConstitutionLoader, DEFAULT_CONSTITUTION } from './constitution-loader'

/**
 * 默认对齐缝实现：桥接 ConstitutionLoader，校验声明的原则 id 均为已知原则。
 *
 * 已知集合包含内置基线的原则 id：用户的 `ai-guardrails.yml` 可以增删审定原则，
 * 但工具 Service 声明遵守的基线契约不随那份文件消失 —— 否则一份只写了自己原则的
 * 配置会让所有工具在挂载前被对齐门拒绝，系统看起来「启动成功」却一个工具都没有。
 * 自定义文件仍可声明新原则；只有拼错或不存在的 id 会被拒绝。
 */
export function createConstitution(loader: ConstitutionLoader): Constitution {
  return {
    check(aligned) {
      const known = new Set([
        ...DEFAULT_CONSTITUTION.principles.map((p) => p.id),
        ...loader.load().principles.map((p) => p.id),
      ])
      return { violations: aligned.filter((id) => !known.has(id)) }
    },
  }
}

/** 把一个 Constitution 挂载为 ctx.constitution（对齐缝）。 */
export function mountConstitution(ctx: Context, constitution: Constitution): Disposer {
  return ctx.provide(CONSTITUTION_KEY, constitution)
}
