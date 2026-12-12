import { createHash } from 'node:crypto'

/**
 * 一条教训的**内容键** —— 撤回台账用它认「同一段内容」。
 *
 * 归一化只做两件事：折叠空白、忽略大小写。段落的标题与建议都在键里，
 * 所以「换个标题、同样的建议」也算同一段内容（撤回后不会再被自动加回）。
 * 反过来，建议改一个字就是另一段内容 —— 人改过的版本要能存在。
 *
 * 键的输入形状与 lesson 文件一致：标题是 `## category: title` 去掉 `## ` 后的
 * `category: title`，建议是 `- 建议:` 那一行的值。两边都由同一组解析器产出。
 */
export function revocationKey(title: string, suggestion: string): string {
  const normalized = `${title}\n${suggestion}`.replace(/\s+/g, ' ').trim().toLowerCase()
  return createHash('sha256').update(normalized).digest('hex')
}

/** 从信号形状（category + title + suggestion）算同一个键。 */
export function revocationKeyForSignal(signal: {
  category: string
  title: string
  suggestion: string
}): string {
  return revocationKey(`${signal.category}: ${signal.title}`, signal.suggestion)
}
