/**
 * 引用完整性守卫 —— 抓住「引用了不存在的东西，且没有守卫能抓」这一类缺陷。
 *
 * 本仓库已发生四次同类事故，共同点都是**引用方与被引用方分处不同文件**，
 * 于是类型检查与既有测试都看不见：
 *   1. `core/rules-loader.ts` 只定义不接线（`setRulesLoader` 全仓库零调用点）
 *      （**现已于 2.37.3 接线**；daemon 侧是同类残留，由 `daemon-capability-parity.test.ts`
 *      在 T5 收口 —— 这条留着是因为它记的是**缺陷类**，不是某个文件的历史状态）
 *   2. 内置 `superpower` skill 残留上游技能名（`brainstorming` / `mcp-builder` 等）
 *   3. VS Code 扩展注入 `MIPHAM_IDE` 环境变量，CLI 侧零消费者
 *   4. `/todos` 的提示词、参考表与 locale 文案引用 `TaskCreate` / `TaskList` 等
 *      不存在的工具名（真实工具只有一个 `Task`，动作走 `action` 参数）
 *
 * 本文件用七段机器可校验的契约：前四段覆盖上述缺陷类，第五段守的是文档体积与
 * 两张变更记录表的**去向**（CLAUDE.md 拆分后 17 小时内又长回 56k，约定此前只存在于
 * 记忆里、未落到纸面也无人守；2026-09-19 起两表整体移出，正文只留指针），第六段守
 * **事实计数声明**（提供商 / 模型总数 —— 2026-09-22 补：它夹在被守着的工具总数与技能清单
 * 之间，一直没人守，实测已漂到「10 家提供商，45+ 模型」），第七段（2026-09-29 补）是第一段的
 * **姊妹件**，专补第一段**只认大写开头**这个结构盲区（`graft` 与 `logAutoloopIteration`
 * 两次都漏在它手里）。守卫的价值取决于**不误报**——
 * 实测（2026-09-15）扫描命中 6 个幻影名（分布在 10 处），误报 0；被排除的合法词
 * `GitHub` / `GitLab` / `ConfigChange` 见 ALLOWED_NON_TOOL_WORDS。误报的处理方式是
 * **加白名单并写明理由**，不是放宽规则、更不是删掉守卫。
 */

import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

import { INSTRUCTION_BUDGET_CHARS, InstructionsLoader, gitRoot } from '../../src/core/instructions'
import { DEFAULT_PROVIDERS } from '../../src/shared/constants'
import { createToolRegistry } from '../../src/tools/index'

/**
 * 向上走到仓库根（以 `pnpm-workspace.yaml` 为锚），而不是数 `..` 的层数。
 *
 * 数层数只在「本文件恰好处在真实树里那个深度」时成立，而这个前提并不牢靠：
 * Stryker 把整个包复制到 `apps/cli/.stryker-tmp/sandbox-N/` 里跑测试，文件比真实树
 * **深一层**，于是原本的 `join(CLI_DIR, '..', '..')` 会停在 `apps/cli` 而不是仓库根。
 * 以标记文件为锚则与嵌套深度无关。本文件自带此函数而不抽公共模块，是全仓库守卫
 * 一贯的约定（每个守卫文件自足）。
 */
function findRepoRoot(from: string): string {
  let dir = from
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir
    const parent = dirname(dir)
    if (parent === dir) throw new Error(`未能在 ${from} 之上找到仓库根（pnpm-workspace.yaml）`)
    dir = parent
  }
}

const CLI_DIR = join(import.meta.dirname, '..', '..')
const REPO_ROOT = findRepoRoot(CLI_DIR)

/** 扫描面 = `src/` + `bin/`，含 `.json`。locale JSON 必须在内，见下。 */
const SCAN_ROOTS = [join(CLI_DIR, 'src'), join(CLI_DIR, 'bin')]
const SCANNED_EXTENSIONS = ['.ts', '.tsx', '.json']

/**
 * 时间点记录 —— 自证定格、或本身就是逐版本流水。里面的旧数字在写下时是对的，
 * 改它等于篡改一份有日期的记录：
 *   - `CHANGELOG.md`：逐版本流水，每条记的是发布当时的事实
 *   - `PRODUCT.md`：抬头写明 `Version 1.0.0 | Date 2026-06-10` 的定格规格书，
 *     通篇是 0.5.x 时代的事实（8 providers / 16 tools / 13 skills / 28+ models）。
 *     它不是「被漏改」，是**不该改** —— 其 §5.1 的 16 正是那张表的真实行数，自洽。
 *     （真问题是 `apps/cli/README.md` 把它当「当前规格」链出去，属另一件事。）
 *
 * 同类另见 `docs/superpowers/**`（设计规格与实施计划）、`docs/claude-md-history.md`、
 * `docs/mipham-code-v0.5.9-wechat-article.md` —— 它们本就不在扫描面内。
 *
 * 但**扫描面必须铺到全部活文档**：只扫「已经修好的那几个」的守卫是空转的，那正是
 * 本文件开头警告的静默恒真。
 *
 * **扫描面按「载体」枚举，不按扩展名**：上面那条 `endsWith('.md')` 只捞得到 Markdown，
 * 于是任何**非 .md 的载体**同样写着工具总数却一路全绿 —— `infrastructure/vscode/package.json`
 * 的 `description`（Marketplace 列表页正文）就这样带着 `30 tools` 活到 2026-09-20。
 * 新增载体时把它加进下面这个数组，**不要**把判据放宽成「扫到就算」。
 *
 * **本数组是模块级的、供本文件各段守卫共用**（不是「抽公共模块」—— 那个约定禁止的是跨文件
 * 共用，见上面 `findRepoRoot` 的注释）。提供商 / 模型总数与工具总数写在**同一批载体**上，
 * 各段各枚举一份，两边的扫描面就会各自漂走。
 */
const POINT_IN_TIME_ROOT_DOCS = new Set(['CHANGELOG.md', 'PRODUCT.md'])
const liveDocs = [
  ...readdirSync(REPO_ROOT)
    .filter((f) => f.endsWith('.md') && !POINT_IN_TIME_ROOT_DOCS.has(f))
    .map((f) => join(REPO_ROOT, f)),
  join(CLI_DIR, 'README.md'),
  join(REPO_ROOT, 'infrastructure', 'vscode', 'README.md'),
  // 非 .md 载体：扩展清单。它进 VSIX、直接渲染在 Marketplace 列表页，与 README 同为公开文案。
  join(REPO_ROOT, 'infrastructure', 'vscode', 'package.json'),
  // 从 CLAUDE.md 的 `prompt-exclude` 文档章节迁出的参考资料（仍属活文档，计数声明照旧受守卫）。
  join(REPO_ROOT, 'docs', 'cli-reference.md'),
  join(REPO_ROOT, 'docs', 'crsi-overview.md'),
  join(REPO_ROOT, 'docs', 'testing-overview.md'),
]

/**
 * 形如「已注册工具名 + 大写开头的后缀」但不是已注册工具名的词。
 * 这类词是真正的危险信号：它长得像工具名，模型和人都会当成工具名去调用。
 * 其余 CamelCase 词（`Mipham`、`JsonSchema` 之类）不在此列，故不报。
 */
const ALLOWED_NON_TOOL_WORDS = new Map<string, string>([
  ['GitHub', '服务商名，前缀恰好撞上 Git 工具'],
  ['GitLab', '服务商名，前缀恰好撞上 Git 工具'],
  ['ConfigChange', 'hooks 事件名（core/hooks.ts），是事件而非工具'],
  ['SkillJack', 'survey arXiv:2611.37168 的跨代污染攻击概念名，前缀撞上 Skill 工具'],
])

/** 取出源码里所有字符串字面量的内容，跳过注释；模板字面量按整段处理。 */
function stringLiterals(src: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]!
    if (c === "'" || c === '"' || c === '`') {
      i++
      let buf = ''
      while (i < src.length && src[i] !== c) {
        if (src[i] === '\\') {
          buf += src[i + 1] ?? ''
          i += 2
          continue
        }
        buf += src[i]!
        i++
      }
      i++
      out.push(buf)
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++
    } else if (c === '/' && src[i + 1] === '*') {
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++
      i += 2
    } else i++
  }
  return out
}

function walkFiles(roots: string[], extensions: string[] = SCANNED_EXTENSIONS): string[] {
  const found: string[] = []
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry)
      if (statSync(p).isDirectory()) visit(p)
      else if (extensions.some((ext) => p.endsWith(ext)) && !/\.test\.|__mocks__/.test(p)) {
        found.push(p)
      }
    }
  }
  for (const root of roots) visit(root)
  return found
}

describe('工具名引用完整性', () => {
  const registered = new Set(createToolRegistry().keys())
  const bases = [...registered].filter((n) => /^[A-Z]/.test(n))

  it('注册表非空，且全部为大写开头（判据本身的前提）', () => {
    expect(registered.size).toBeGreaterThan(0)
    expect(bases.length).toBe(registered.size)
  })

  it('提示词 / 参考表 / locale 文案里不出现「像工具名但不存在的工具名」', () => {
    const hits = new Map<string, { base: string; files: Set<string> }>()

    for (const file of walkFiles(SCAN_ROOTS)) {
      const rel = file.slice(CLI_DIR.length + 1)
      for (const literal of stringLiterals(readFileSync(file, 'utf-8'))) {
        for (const match of literal.matchAll(/\b([A-Z][a-zA-Z0-9]{2,})\b/g)) {
          const token = match[1]!
          if (registered.has(token) || ALLOWED_NON_TOOL_WORDS.has(token)) continue
          for (const base of bases) {
            if (
              token.length > base.length &&
              token.startsWith(base) &&
              /[A-Z]/.test(token[base.length]!)
            ) {
              let hit = hits.get(token)
              if (!hit) hits.set(token, (hit = { base, files: new Set() }))
              hit.files.add(rel)
              break
            }
          }
        }
      }
    }

    const report = [...hits]
      .sort()
      .map(
        ([token, h]) =>
          `  ${token}（前缀 ${h.base}，疑为不存在的工具）← ${[...h.files].sort().join(', ')}`,
      )
      .join('\n')

    expect(
      report,
      hits.size === 0
        ? ''
        : `发现 ${hits.size} 个像工具名但不存在的引用：\n${report}\n\n` +
            '若确为误报，加入 ALLOWED_NON_TOOL_WORDS 并写明理由；若是真实引用，改成注册表中的真实工具名。',
    ).toBe('')
  })
})

/**
 * ── 提示词里的可调用物引用完整性（2026-09-29 补） ──
 *
 * 上一段守的是「**长得像**工具名的幻影名」，判据是 `\b[A-Z][a-zA-Z0-9]{2,}\b`
 * ⇒ **结构上**只认大写开头，看不见同族的另外两种缺陷。2026-09-29 一轮之内连撞两次，
 * 两次都是它漏的：
 *   1. `core/instructions.ts` 把 `graft` 并列进「Read, Grep, Glob, or graft tools」——
 *      它**不是工具**，是仓库被 graft 索引后经 Bash 运行的 CLI（当天已改）；
 *   2. `ui/commands.ts` 让模型调 `logAutoloopIteration("<id>", "<summary>")` ——
 *      那是**模块导出不是工具**，模型根本没有调用它的通道（当天已改）。
 * 两者都不是「像工具名」，而是**把不可调用的东西说成可调用的**，故另立两条臂。
 *
 * **为什么不干脆把上一段的正则放宽到小写**：小写不是判据。实测「任意小写 `name(`」
 * 在干净树上命中 **442 个不同 token / 2,081 处** —— 本仓库把**整段 JS 程序**存在字符串里
 * （`src/skills/bundled-skill-assets.ts` 内嵌 web-access 的 CDP 脚本、
 * `src/core/task-performance-tasks.json` 内嵌带参考解的题面），而系统提示里列的
 * `judge()` / `parallel()` / `pipeline()` / `phase()` / `log()` **都是真原语**
 * （`src/workflow/runtime.ts:176-183` 逐个 `sealValue` 进 vm 沙箱）⇒ 宽正则的误报率近 100%。
 * 守卫的价值取决于**不误报**（见上一段注释），故两条臂都取**紧**形状。
 *
 * 边界（如实记，别把绿读成覆盖）：两条臂的召回都**窄** ——
 *   - C 臂只抓「教调用语法**且实参是占位符**」那一形态（`f("<x>")`）；裸 `f("x")` 的散文不报；
 *   - L 臂只抓**以 `tools` 收尾**、且成员里已有 ≥2 个真工具名的枚举；
 *     「Read、Grep 与 graft 这些工具」这种不在枚举里的写法不报。
 * 不报的部分靠人看，不靠这两条臂；写成全称就是谎。
 */
const NON_TOOL_CALL_RE = /\b([a-z][a-zA-Z0-9_]*)\s*\([^()\n]{0,80}["'`]\s*<[a-zA-Z][^>]*>/g

/** 枚举成员：排除 `or` / `and`，否则 `A, B, or C` 会把 `or` 吃成一个成员。 */
const TOOL_ENUM_MEMBER = '(?!(?:or|and)\\b)[A-Za-z][A-Za-z0-9_]*'
const TOOL_ENUM_RE = new RegExp(
  `\\b(${TOOL_ENUM_MEMBER}(?:(?:\\s*(?:,|or|and)\\s*)+${TOOL_ENUM_MEMBER})*)\\s+tools?\\b`,
  'g',
)

/** 在一段字符串字面量里跑两条臂，返回人可读的命中描述。 */
function scanCallables(literal: string, registered: Set<string>): string[] {
  const out: string[] = []
  for (const m of literal.matchAll(NON_TOOL_CALL_RE)) {
    out.push(`非工具调用语法: ${m[0]!.replace(/\s+/g, ' ')}`)
  }
  for (const m of literal.matchAll(TOOL_ENUM_RE)) {
    const members = m[1]!
      .split(/\s*(?:,|or|and)\s*/)
      .map((s) => s.trim())
      .filter(Boolean)
    const known = members.filter((x) => registered.has(x))
    const unknown = members.filter((x) => !registered.has(x))
    if (known.length < 2 || unknown.length === 0) continue
    out.push(`枚举混进非工具: [${members.join(' | ')}] —— 非注册: ${unknown.join(', ')}`)
  }
  return out
}

describe('提示词里的可调用物引用完整性', () => {
  const registered = new Set(createToolRegistry().keys())

  /**
   * 判据本身的前提 —— 两条臂必须对**当天修前的原文**各命中一次。
   * 没有这条，任何一次正则笔误都会让下面那次扫描「全绿」，而它绿的原因是**什么都没扫到**。
   * 两段原文逐字取自 `a35127eb^`（`src/core/instructions.ts` / `src/ui/commands.ts`），
   * 只把原文里的模板插值换成了具体值（`${sessionId}` → `session-id`）。
   */
  it('两条臂对当天修前的原文各命中一次（判据本身的前提）', () => {
    const e3 =
      'something is missing — you MUST first read the actual code with the\n' +
      'Read, Grep, Glob, or graft tools. Do not infer or assert from memory,\n' +
      'naming conventions, or static tool lists.'
    const g9 = 'Use the autoloop-journal module: logAutoloopIteration("session-id", "<summary>").'

    expect(scanCallables(e3, registered)).toHaveLength(1)
    expect(scanCallables(g9, registered)).toHaveLength(1)
  })

  it('提示词 / 参考表 / locale 文案里不把非工具说成可调用的', () => {
    const hits: string[] = []
    for (const file of walkFiles(SCAN_ROOTS)) {
      const rel = file.slice(CLI_DIR.length + 1)
      for (const literal of stringLiterals(readFileSync(file, 'utf-8'))) {
        for (const hit of scanCallables(literal, registered)) hits.push(`  ${hit} ← ${rel}`)
      }
    }
    const unique = [...new Set(hits)].sort()
    const report = unique.join('\n')

    expect(
      report,
      unique.length === 0
        ? ''
        : `发现 ${unique.length} 处「把非工具说成可调用」的引用：\n${report}\n\n` +
            '若确为误报，在 scanCallables 旁加一条白名单并写明理由；若是真实引用，' +
            '改成注册表中的真实工具名，或如实写出它的真实运行方式（如经 Bash 调的 CLI）。',
    ).toBe('')
  })
})

describe('工具总数声明完整性', () => {
  const registered = createToolRegistry().size

  /**
   * 工具总数声明，形如 `31 个工具` / `16 tools`。
   *
   * 中文侧要求带「个」是有意的：`（1/34 工具）`（CLAUDE.md 待办一节）说的是
   * Obsidian MCP 服务器自己的第 1/34 个工具，不是本项目的工具总数，不匹配才不误报。
   * 与技能清单守卫同理 —— 守卫的成败取决于不误报。
   *
   * 英文侧必须容忍中间夹着的 `Built-in`：README 惯用「数字 + Built-in Tools」这种写法，
   * 数字与 `tools` 并不相邻，原先的 `(\d+)\+?\s+tools?\b` 因此**根本扫不到它** ——
   * 扫描面里那两行正是靠这个漏洞一直活着（2026-09-15 补，先红后绿）。
   */
  const TOOL_TOTAL_RE = /(\d+)\s*个(?:内置)?工具|(\d+)\s*\+?\s*(?:Built-in\s+)?[Tt]ools?\b/g

  it('活文档里的工具总数声明与注册表一致', () => {
    const problems: string[] = []
    let claims = 0

    for (const file of liveDocs) {
      const rel = file.slice(REPO_ROOT.length + 1)
      readFileSync(file, 'utf-8')
        .split('\n')
        .forEach((line, i) => {
          for (const match of line.matchAll(TOOL_TOTAL_RE)) {
            claims++
            const declared = Number(match[1] ?? match[2])
            if (declared !== registered) {
              problems.push(
                `  ${rel}:${i + 1}: 声明 ${declared} 个工具，注册表实际 ${registered} 个`,
              )
            }
          }
        })
    }

    expect(claims, '没有扫到任何工具总数声明——正则可能已与文档写法脱节').toBeGreaterThan(0)
    expect(
      problems.join('\n'),
      `工具总数声明与注册表不一致：\n${problems.join('\n')}\n\n` +
        `真源是 createToolRegistry()（${registered} 个）。` +
        '若某处并非本项目的工具总数（例如第三方服务器的工具数），改写措辞使其不匹配，不要放宽正则。',
    ).toBe('')
  })
})

describe('提供商与模型总数声明完整性', () => {
  const registeredProviders = DEFAULT_PROVIDERS.length
  const registeredModels = DEFAULT_PROVIDERS.reduce((n, p) => n + p.models.length, 0)

  /**
   * 供应商 / 模型总数声明，形如 `12 家提供商` / `12 providers` / `48 个模型`。
   *
   * 为什么要这条守卫（2026-09-22）：根 `README.md` 曾同时写着「10 家提供商，45+ 模型」、
   * 模型表**整行缺 ollama**、OpenAI 少一个模型、MiphamAI 的 status 标 `Upcoming` 而真值是
   * `active`（`shared/types.ts` 的 `status?: 'active' | 'upcoming'`）—— 一条都不红。原因与
   * 工具总数那次同形：**这几个数没有真源守卫**。工具总数被守着（上一段）、技能清单被守着
   * （下一段），夹在两者之间的提供商 / 模型数正好落在缝里。而真源就在本文件的依赖图上。
   *
   * 中文侧要求带「家」/「个」是有意的（同上一段）：放开成 `(\d+)\s*模型` 会去匹配
   * 「3 个模型可选」这类**别的**计数 —— 守卫的成败取决于不误报。
   *
   * **已知边界**：因此 `45+ 模型`（无「个」）这一形态**不**被模型那半匹配 —— 2026-09-22
   * 修掉的那行原本正是这个写法，它是靠同一句里的 `10 家提供商` 被逮住的。这是取舍不是漏洞：
   * 收紧一侧换来的是零误报。
   */
  const PROVIDER_TOTAL_RE = /(\d+)\s*家(?:提供商|供应商)|(\d+)\s*providers?\b/g
  const MODEL_TOTAL_RE = /(\d+)\s*个模型|(\d+)\s*models?\b/g

  it('活文档里的提供商 / 模型总数声明与注册表一致', () => {
    const problems: string[] = []
    let providerClaims = 0
    let modelClaims = 0

    for (const file of liveDocs) {
      const rel = file.slice(REPO_ROOT.length + 1)
      readFileSync(file, 'utf-8')
        .split('\n')
        .forEach((line, i) => {
          for (const match of line.matchAll(PROVIDER_TOTAL_RE)) {
            providerClaims++
            const declared = Number(match[1] ?? match[2])
            if (declared !== registeredProviders) {
              problems.push(
                `  ${rel}:${i + 1}: 声明 ${declared} 家提供商，注册表实际 ${registeredProviders} 家`,
              )
            }
          }
          for (const match of line.matchAll(MODEL_TOTAL_RE)) {
            modelClaims++
            const declared = Number(match[1] ?? match[2])
            if (declared !== registeredModels) {
              problems.push(
                `  ${rel}:${i + 1}: 声明 ${declared} 个模型，注册表实际 ${registeredModels} 个`,
              )
            }
          }
        })
    }

    expect(
      providerClaims,
      '没有扫到任何提供商总数声明 —— 正则可能已与文档写法脱节',
    ).toBeGreaterThan(0)
    expect(modelClaims, '没有扫到任何模型总数声明 —— 正则可能已与文档写法脱节').toBeGreaterThan(0)
    expect(
      problems.join('\n'),
      `提供商 / 模型总数声明与注册表不一致：\n${problems.join('\n')}\n\n` +
        `真源是 DEFAULT_PROVIDERS（src/shared/constants.ts）—— ${registeredProviders} 家 / ` +
        `${registeredModels} 个模型。若某处并非本项目的总数（例如第三方服务商数），` +
        '改写措辞使其不匹配，不要放宽正则。',
    ).toBe('')
  })
})

describe('技能清单引用完整性', () => {
  // 真实内置技能名 = 磁盘上的技能文件名。bundled-skills.ts 由同一目录生成，
  // 故它不是独立真源，这里不读它。
  const namesIn = (dir: string, suffix: string): string[] =>
    readdirSync(dir)
      .filter((f) => f.endsWith(suffix))
      .map((f) => f.slice(0, -suffix.length))
      .sort()

  const real = {
    Standard: namesIn(join(CLI_DIR, 'skills', 'standard'), '.SKILL.md'),
    Mipham: namesIn(join(CLI_DIR, 'skills', 'mipham'), '.mipham-skill.md'),
  }
  const allReal = new Set([...real.Standard, ...real.Mipham])

  /**
   * 声明式清单，形如 `**Standard (22)**: a, b, c` / `**Mipham Exclusive（6）**: …`。
   * 只扫这种写法，不扫散文——散文里出现的 kebab-case 词大多是普通术语，
   * 按词扫描必然大量误报，而守卫的成败就取决于不误报。
   */
  const INVENTORY_RE =
    /\*\*(Standard|Mipham)(?:\s+Exclusive)?\s*[（(]\s*(\d+)\s*[)）]\s*\*\*\s*[:：]\s*(.+)/g
  /** 总分声明，形如 `ships with 17 built-in skills` / `28 个内置技能`。 */
  const TOTAL_RE = /ships with (\d+) built-in skills|(\d+)\s*个内置技能/g

  const docs = [
    ...walkFiles([join(CLI_DIR, 'skills')], ['.md']),
    join(REPO_ROOT, 'CLAUDE.md'),
    join(REPO_ROOT, 'docs', 'cli-reference.md'),
  ]

  it('磁盘上确实有技能（判据本身的前提）', () => {
    expect(real.Standard.length).toBeGreaterThan(0)
    expect(real.Mipham.length).toBeGreaterThan(0)
  })

  it('声明式技能清单里的名字都存在，且数量自洽', () => {
    const problems: string[] = []
    let inventories = 0

    for (const file of docs) {
      const rel = file.slice(REPO_ROOT.length + 1)
      const src = readFileSync(file, 'utf-8')

      for (const match of src.matchAll(INVENTORY_RE)) {
        inventories++
        const [, track, countStr, listStr] = match
        const trackName = track as 'Standard' | 'Mipham'
        const declared = Number(countStr)
        const listed = listStr!
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)

        const unknown = listed.filter((n) => !allReal.has(n))
        if (unknown.length > 0) {
          problems.push(`  ${rel}: 不存在的技能名 ${unknown.join(', ')}`)
        }

        const wrongTrack = listed.filter((n) => !real[trackName].includes(n))
        if (wrongTrack.length > 0) {
          problems.push(`  ${rel}: 归入 ${trackName} 轨但不在该轨 ${wrongTrack.join(', ')}`)
        }

        if (declared !== listed.length) {
          problems.push(`  ${rel}: 声明 ${trackName}(${declared}) 但列了 ${listed.length} 个`)
        }
        if (declared !== real[trackName].length) {
          problems.push(
            `  ${rel}: 声明 ${trackName}(${declared})，实际 ${real[trackName].length} 个 —— 磁盘上未列出的：` +
              real[trackName].filter((n) => !listed.includes(n)).join(', '),
          )
        }
      }
    }

    // 写法变了就会静默恒真，所以先确认确实扫到了清单。
    expect(inventories, '没有扫到任何声明式技能清单——正则可能已与文档写法脱节').toBeGreaterThan(0)
    expect(problems.join('\n'), `技能清单与磁盘不一致：\n${problems.join('\n')}`).toBe('')
  })

  it('总分声明与磁盘实际数量一致', () => {
    const problems: string[] = []
    let claims = 0

    for (const file of docs) {
      const rel = file.slice(REPO_ROOT.length + 1)
      for (const match of readFileSync(file, 'utf-8').matchAll(TOTAL_RE)) {
        claims++
        const declared = Number(match[1] ?? match[2])
        if (declared !== allReal.size) {
          problems.push(`  ${rel}: 声明 ${declared} 个内置技能，实际 ${allReal.size} 个`)
        }
      }
    }

    expect(claims, '没有扫到任何总分声明——正则可能已与文档写法脱节').toBeGreaterThan(0)
    expect(problems.join('\n'), `内置技能总数声明与磁盘不一致：\n${problems.join('\n')}`).toBe('')
  })
})

describe('IDE 扩展环境变量契约', () => {
  const EXTENSION = join(REPO_ROOT, 'infrastructure', 'vscode', 'extension.js')

  it('扩展注入 CLI 进程的 MIPHAM_* 环境变量都有 CLI 侧读取点', () => {
    const extSource = readFileSync(EXTENSION, 'utf-8')

    // 注入形式覆盖两种：createTerminal({ env: { ... } }) 与 env.MIPHAM_X = ...
    const injected = new Set<string>()
    for (const match of extSource.matchAll(/env:\s*\{([^}]*)\}/g)) {
      for (const key of match[1]!.matchAll(/\b(MIPHAM_[A-Z0-9_]+)\b/g)) injected.add(key[1]!)
    }
    for (const match of extSource.matchAll(/\benv\.(MIPHAM_[A-Z0-9_]+)\s*=/g)) {
      injected.add(match[1]!)
    }

    const cliSource = walkFiles(SCAN_ROOTS, ['.ts', '.tsx'])
      .map((f) => readFileSync(f, 'utf-8'))
      .join('\n')

    const unread = [...injected].filter(
      (name) =>
        !new RegExp(`process\\.env\\.${name}\\b|process\\.env\\['${name}'\\]`).test(cliSource),
    )

    expect(
      unread.join(', '),
      `扩展注入但 CLI 从不读取：${unread.join(', ')} —— 删掉注入，或补上消费者`,
    ).toBe('')
    // 注：当前扩展不注入任何 MIPHAM_* 变量，故本条目前恒真。
    // 它是绊线——新增注入而没有消费者时会立刻变红，正是 MIPHAM_IDE 当初的形态。
  })
})

/**
 * 变更记录表的**去向**与文档体积。
 *
 * 守的是一类与「引用了不存在的东西」不同的缺陷：**没有上限的累积**。
 * CLAUDE.md 的 `## 最近提交` 曾是 5 行滚动窗口（2026-09-18 收窄至 3），但这条约定在拆分之前的全仓库
 * 文档里一字未写（grep `5 行` / `滚动` / `上限` 零命中），于是 `### 修订历史`
 * 无人看管地长到 8 行 / 26,229 字符 = 全文 60%，拆分 17 小时后整份文件从
 * 21,193 长回 56,001 字符（+164%），二次越过当初触发拆分的 40k 红线。
 * 成文 + 守卫 + 把旧条目搬进 `docs/claude-md-history.md`，三者缺一不可。
 *
 * **2026-09-19（2.66.0）契约换向：两张表整体移出，正文只留指针。** 收紧窗口治不了本 ——
 * 窗口只约束**行数**，而 prettier 把列宽设成**最宽那一行**、全表按它补齐 ⇒ 新增一行的边际
 * 成本 ≈ 最宽行宽 × 行数；只要表还住在文件里，每次改动就必然增长（实测「挤掉最宽行换更窄的」
 * 这一手最多净省 2,102 字符，而移出的是 8,230 = 全文 21.9%）。代价是**存档与指针从此都是
 * 承重的**，故断言换向：两段**零数据行** + 各段正文**含指向存档的链接** + **存档在位、两张
 * 全表都还在**。最后一条补的是一个真实的洞 —— 此前全仓库无任何测试读 `docs/claude-md-history.md`
 * （`ARCHIVE` 当时只是报错文案里的一个字符串），删掉它是一条全绿的路径。
 *
 * 刻意**不用** `prompt-exclude` / 按标题剥整段的办法来「减重」：按标题剥会把
 * `> 完整记录 → docs/claude-md-history.md` 那行指针一起剥掉，读者反而失去去路
 * （拆分提交 a278151 已记录此教训）。指针现在是那两段**唯一**的内容，更剥不得。
 *
 * **2026-09-28 尺子换向：从「单份文件 ≤40k」改成「本仓自己那一份载荷 ≤40k」。**
 *
 * 旧尺量的是 `CLAUDE.md` **这一份文件在磁盘上的字符数**（`readFileSync(...).length`），而启动告警
 * （`formatInstructionSizeNotice`）量的是**装载器实际拼进系统提示的全部文本**。两把尺子互不相干，
 * 于是**「守卫绿」与「告警响」可以同时成立** —— 实测就是如此（同一快照，2026-09-28）：
 * `CLAUDE.md` 单份渲染 32,223、本仓载荷 39,129，两者都在 40,000 之内，而装载总额 58,572，
 * 告警照响、守卫照绿。旧尺还漏得更多：它看不见 `MIPHAM.md`、看不见 CRSI 教训块、
 * 也看不见每份文本前面的那段 `<!-- 级别 (路径) -->` 渲染前缀。
 *
 * 新尺量**装载器自己报的读数**（`sizeReport()`，与 `buildSystemPrompt` 同一投影），
 * 只取本仓那一份，与**同一个常量** `INSTRUCTION_BUDGET_CHARS` 比。换向前后：
 * 本仓载荷 39,129（余量 871）→ 37,648（余量 2,352，搬走「下一步计划」已完成批次所致）；
 * 随后的文档订正（指针里的实测数字 + 上面这段换尺说明）⇒ 37,809；
 * 活文档数字回填（3,625 → 3,628 等五处）与 CI 读数回填后 ⇒ 37,818；
 * 安全审计 F2-2 / F1-2 的修复与随之而来的活文档回填（3,643 → 3,664）后 ⇒ 37,809。
 * **2026-12-11 重测：现读数 12,269（余量 27,731）** —— 37,809 是 0.85.15 prompt-exclude
 * 瘦身前的旧账；本次指令截断顺序修复后按同一投影重取。
 * （上一版这一行把余量写成 182 —— 预算是 40,000，40,000 − 37,818 = 2,182，掉了一位。）
 *
 * **这条读数是快照**：装载器只读 `CLAUDE.md` / `MIPHAM.md` / 本仓的 CRSI 教训投影，
 * 故改本文件不影响它；但任何改动那几份的提交都可能使其过期 —— 动到尺寸时重测一次
 * （探针：`sizeReport().files` 过滤 `gitRoot + sep`，与下面那条测试同一个投影）。
 *
 * **诚实的边界**：换尺之后「守卫绿 + 告警响」仍可能并立 —— 告警的总额里有 19,443 字符来自
 * **集团/公司层的 `CLAUDE.md`、`MIPHAM.md`**，那些文件不由本仓的提交改变（在 CI 的 checkout 里
 * 干脆不存在），拿它们判本仓的红会得到「本机红、CI 绿」。故尺子的**归属**落在本仓自己那一份：
 * 本仓再也不能把自己的载荷养过预算而这把尺子看不见。
 */
describe('变更记录表的去向与文档体积', () => {
  const CLAUDE_MD = join(REPO_ROOT, 'CLAUDE.md')
  /**
   * 体积预算 —— **与启动时的 `⚠ Instruction files total …` 告警是同一个常量**，
   * 不是各写一份的 40,000。见下面那条测试的注释。
   */
  const MAX_CHARS = INSTRUCTION_BUDGET_CHARS
  /** 两张表的搬运目的地：正文指针必须指向它，它本身也必须真的还在。 */
  const ARCHIVE = 'docs/claude-md-history.md'
  const ARCHIVE_PATH = join(REPO_ROOT, ARCHIVE)
  /**
   * 两段的**段名**。
   *
   * 按名字定位、不按 `#` 层级 —— CLAUDE.md 里是 `### 修订历史`、存档里是 `## 修订历史`，
   * 层级是排版细节，名字才是锚。
   */
  const SECTIONS = ['最近提交', '修订历史']

  const HEADING_RE = /^#{2,}\s/

  /** 该行是不是标题「name」（`##` 及以上层级）。 */
  function isHeading(line: string, name: string): boolean {
    return HEADING_RE.test(line) && line.replace(/^#+\s+/, '').trim() === name
  }

  /**
   * 取「name」那一段的行（标题之后 → 下一个标题 / `---` / 文末）；**标题不存在时返回 `null`**。
   *
   * `null` 与空数组必须分开：重命名标题与「段内确实没有内容」是两件事，混成一个就会让
   * 「标题被改名」读成「表已经没有了」而**静默恒真** —— 那正是本文件一开始要防的那种假绿。
   */
  function section(src: string, name: string): string[] | null {
    const lines = src.split('\n')
    const start = lines.findIndex((l) => isHeading(l, name))
    if (start === -1) return null

    const out: string[] = []
    for (let i = start + 1; i < lines.length; i++) {
      const line = lines[i]!
      // 下一个标题（任意层级）或分隔线即段末。
      if (HEADING_RE.test(line) || line.startsWith('---')) break
      out.push(line)
    }
    return out
  }

  /**
   * 从一段正文里取第一张表的数据行。
   *
   * 用**结构**判定而非列名：markdown 表必定是 `表头 | 分隔行 | 数据…`，故分隔行
   * 之前的一律不算数据。这样列名一改、列序一调，判定都不会跟着错——按列名匹配
   * 正是那种「文档写法一变守卫就静默恒真」的写法。
   */
  function tableRows(lines: string[]): string[] {
    const rows: string[] = []
    let inTable = false
    for (const line of lines) {
      if (!line.startsWith('|')) {
        if (inTable) break // 表格结束
        continue
      }
      if (/^\|[\s|:-]+\|$/.test(line)) {
        inTable = true // 分隔行：其后才是数据行
        continue
      }
      if (inTable) rows.push(line)
    }
    return rows
  }

  it('两段标题都还在，且正文各留指向存档的指针', () => {
    const src = readFileSync(CLAUDE_MD, 'utf-8')

    for (const name of SECTIONS) {
      const body = section(src, name)
      // 标题一改名，下面每条断言都会静默恒真，所以先确认标题还在。
      expect(body, `CLAUDE.md 里没有标题「${name}」——这段去哪了？`).not.toBeNull()
      expect(
        body?.join('\n'),
        `「${name}」段正文没有指向 ${ARCHIVE} 的链接——表移出后，指针是唯一的去路`,
      ).toContain(`](${ARCHIVE})`)
    }
  })

  it('两张变更记录表都已移出 CLAUDE.md——段内不得再有数据行', () => {
    const src = readFileSync(CLAUDE_MD, 'utf-8')

    for (const name of SECTIONS) {
      const body = section(src, name)
      expect(body, `CLAUDE.md 里没有标题「${name}」`).not.toBeNull()

      const rows = tableRows(body!)
      expect(
        rows.length,
        `「${name}」段里还有 ${rows.length} 行表数据——表住在 CLAUDE.md 里就必然随每次改动增长` +
          `（prettier 按最宽行补齐，一行代价 ≈ 最宽行宽 × 行数）；全表在 ${ARCHIVE}`,
      ).toBe(0)
    }
  })

  it('存档文件在位，且两张全表都还在里面', () => {
    expect(
      existsSync(ARCHIVE_PATH),
      `${ARCHIVE} 不存在——表移出 CLAUDE.md 之后，它是唯一的全量记录`,
    ).toBe(true)

    const src = readFileSync(ARCHIVE_PATH, 'utf-8')
    for (const name of SECTIONS) {
      const body = section(src, name)
      expect(body, `${ARCHIVE} 里没有标题「${name}」`).not.toBeNull()

      const rows = tableRows(body!)
      expect(
        rows.length,
        `${ARCHIVE} 的「${name}」表只剩 ${rows.length} 行——CLAUDE.md 已不再保留任何条目，` +
          `被挤出的行全落在这里，删空即内容不可恢复`,
      ).toBeGreaterThan(0)
    }
  })

  /**
   * 「下一步计划」的**已完成批次** —— 2026-09-28 与两张表同样搬出（搬走 1,767 字符）。
   *
   * 它进不了 `SECTIONS`：那一段的存档断言按**表**判定（`tableRows(...) > 0`），而这里是编号
   * 列表，一张表都没有 —— 混进去只会得到一条恒红的用例。故单列一条，判据换成**列表的形状**：
   * `1. ✅ …` 这种行在正文里 0 条、在存档里 > 0 条（与表格那条同构）。留下的**待办**是活的，
   * 所以只数 ✅ 行，不数整个列表。
   */
  it('「下一步计划」的已完成批次在存档里，正文只留待办与指针', () => {
    const doneItems = (lines: string[]) => lines.filter((l) => /^\d+\.\s*✅/.test(l))
    const planName = '下一步计划'

    const body = section(readFileSync(CLAUDE_MD, 'utf-8'), planName)
    expect(body, `CLAUDE.md 里没有标题「${planName}」——这段去哪了？`).not.toBeNull()
    expect(
      body?.join('\n'),
      `「${planName}」段没有指向 ${ARCHIVE} 的链接——已完成批次移出后，指针是唯一的去路`,
    ).toContain(`](${ARCHIVE})`)
    expect(
      body?.join('\n'),
      `「${planName}」段里没有待办清单了——搬走的只是已完成批次，待办是活的、该留在原处`,
    ).toContain('**待办**：')
    expect(
      doneItems(body!).length,
      `「${planName}」段里还有 ${doneItems(body!).length} 条 \`N. ✅\` —— 已收口的批次全在 ${ARCHIVE}，` +
        '正文只留待办与指针（它每收口一次就必然增长，而每次会话都要带上它）',
    ).toBe(0)

    const archived = section(readFileSync(ARCHIVE_PATH, 'utf-8'), '下一步计划（已完成归档）')
    expect(
      archived,
      `${ARCHIVE} 里没有标题「下一步计划（已完成归档）」——已完成的批次没有别的容身处`,
    ).not.toBeNull()
    expect(
      doneItems(archived!).length,
      `${ARCHIVE} 的「下一步计划（已完成归档）」只剩 ${doneItems(archived!).length} 条——` +
        'CLAUDE.md 已不再保留它们，删空即内容不可恢复',
    ).toBeGreaterThan(0)
  })

  it('本仓的指令载荷保持在体积预算内——与启动告警同一把尺子', () => {
    const root = gitRoot(REPO_ROOT)
    const loader = new InstructionsLoader()
    loader.loadAll(REPO_ROOT)
    const report = loader.sizeReport()

    // 只看本仓自己那一份：`loadAll` 还会读集团/公司层的 `CLAUDE.md`、`MIPHAM.md`
    // 与用户层 `~/.mipham/USER.md`，那些文件不由本仓的提交改变。
    const own = report.files.filter((f) => f.path.startsWith(root + sep))
    expect(own.length, `git 根 ${root} 下一份指令文件都没被读进来——判据退化成空和`).toBeGreaterThan(
      0,
    )

    const chars = own.reduce((n, f) => n + f.chars, 0)
    const foreign = report.totalChars - chars
    const breakdown = own.map((f) => `  ${f.chars}  ${relative(root, f.path)}`).join('\n')

    expect(
      chars,
      `本仓指令载荷 ${chars} 字符，预算 ${MAX_CHARS}——每一条请求都要带上它。\n${breakdown}\n` +
        `（本次装载总额 ${report.totalChars}，其中 ${foreign} 不属于本仓，故不在此尺之内。）\n` +
        `新增解释性内容写进表外散文；整段只供回看的，搬到 docs/ 下的存档（表内一格会让全表各行补一次 pad）。`,
    ).toBeLessThanOrEqual(MAX_CHARS)
  })
})
