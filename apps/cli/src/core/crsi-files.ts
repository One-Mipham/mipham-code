/**
 * CRSI 受管文件的相对路径常量。
 *
 * 单独成文件是为了打破 import 环：`crsi-screener.ts` 需要这两个路径，
 * 而 `crsi-producer.ts` 现在需要 `crsi-screener.ts` 的 `isLessonTextSafe`
 * 在渲染教训时判断一段证据/事故键是否过得了内容闸。
 * `crsi-producer.ts` 原样 re-export，既有调用方的 import 路径不变。
 */

import { join } from 'node:path'
import { miphamHome } from './paths'

/** 教训文件（相对仓库根）。预建，沙箱只能改已存在文件。 */
export const LESSONS_FILE = 'apps/cli/crsi-lessons.md'

/** 用户级教训文件（安装版用户没有 mipham-code 仓库时在线自学习的落点）。 */
export function userLessonsPath(): string {
  return join(miphamHome(), 'crsi', 'lessons.md')
}

/** 新建用户级教训文件的头（不是教训条目，抽取器会忽略前言）。 */
export const USER_LESSONS_HEADER = '# CRSI Lessons\n\n'

/** 受管理规则文件（相对仓库根）。 */
export const MANAGED_RULES_FILE = 'apps/cli/src/core/crsi-managed-rules.ts'
