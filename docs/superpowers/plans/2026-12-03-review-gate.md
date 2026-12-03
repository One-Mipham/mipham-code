# Review Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在本轮有文件写入时,收尾前强制跑一次独立上下文的评审;FAIL 则把 findings 注入并继续修,预算耗尽后放行。

**Architecture:** 引擎 `stopCheck()` 增加第三个阻塞来源(用户 Stop 钩子 → 评审闸门 → 数字出处)。评审者是由 `createReviewRunner` 构造的 `SubAgent`(只读工具、独立上下文、`inherit` 模型)。写入识别走两条路径:主引擎 `trackTouchedFile` 与子代理执行工具的 `ToolContext.onFileWrite` 回调。CLI 与 daemon 在同一 setter 上装配,受能力对等守卫约束。

**Tech Stack:** TypeScript(strict)、Bun/Node 22+、Vitest 5、React/Ink TUI(不涉及 UI 渲染)。

**Spec:** `docs/superpowers/specs/2026-12-03-review-gate-design.md`

## Global Constraints

- 评审者只读:`tools: 'Read,Grep,Glob'`、`permissionMode: 'plan'`、`model: 'inherit'`、`maxTurns: 8`;不给 Bash(plan 模式下 `ask` 会被子代理拒绝)。
- 默认 `{ enabled: true, maxRounds: 2 }`,只读**用户级** `~/.mipham/settings.json`;`maxRounds` 夹到 `[1, 5]`;坏文件返回默认值不抛。
- 闸门自身错误/verdict 缺失 ⇒ fail-open + warning,绝不卡死会话。
- 同一轮最多 `maxRounds` 次评审;`roundsLeft <= 0` 时 FAIL 只出 warning 不阻塞。
- 评审 PASS 不写 `merge-gate` 的 `reviewLedger`。
- 每个写文件的轮次最多 `maxRounds` 次额外模型调用。
- 仓库规则:提交需用户明确批准,计划中的提交步骤一律**等待批准**,不自动执行。

## Review Focus

1. **纯聊天轮**(无任何写入)不得触发评审,也不得产生额外模型调用。
2. **委派写入**(主模型调用 `Agent` 工具,子代理内部 Write/Edit)必须被计入并触发评审;漏接任一写入路径即 P0 承诺失效。
3. **reviewer 输出没有 `VERDICT:`** 时按 gate error 处理:warning 放行,不得反复重试或阻塞。
4. **Ctrl+C / daemon stop 发生在评审中**时,评审必须收到 abort,会话不得挂住。
5. **daemon 会话 cwd ≠ `process.cwd()`** 时,reviewer 必须在会话目录里读文件,且不得因此写入一条 workspace-trust 记录。

---

## File Structure

| 文件                                                          | 责任                                                                        |
| ------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `apps/cli/src/core/review-gate.ts`(新)                        | 类型、verdict 解析、提示词、runner 工厂、写入路径提取                       |
| `apps/cli/src/core/engine.ts`(改)                             | `setReviewGate`、按轮写入计数、`stopCheck(roundsLeft, signal)` 增加评审来源 |
| `apps/cli/src/agent/types.ts`(改)                             | `SubAgentOptions.cwd`、`SubAgentOptions` 不变的其他字段                     |
| `apps/cli/src/agent/sub-agent.ts`(改)                         | `execCwd` 取 `options.cwd`;成功写入后调用 `onFileWrite`                     |
| `apps/cli/src/shared/types.ts`(改)                            | `ToolContext.onFileWrite?: (path: string) => void`                          |
| `apps/cli/src/config/loader.ts`(改)                           | `loadReviewGateConfig()`                                                    |
| `apps/cli/src/index.tsx`(改)                                  | 交互式入口装配                                                              |
| `apps/cli/src/daemon/engine-capabilities.ts`(改)              | daemon 入口装配                                                             |
| `apps/cli/src/i18n-core/locales/{en-US,zh-CN}.json`(改)       | 两个新 warning 键                                                           |
| `docs/superpowers/specs/2026-12-03-review-gate-design.md`(改) | 状态改为已批准                                                              |

测试:

- `apps/cli/test/core/review-gate.test.ts`(新)
- `apps/cli/test/core/engine-review-gate.test.ts`(新)
- `apps/cli/test/agent/sub-agent-write-tap.test.ts`(新)
- `apps/cli/test/agent/sub-agent-cwd.test.ts`(新)
- `apps/cli/test/config/review-gate-loader.test.ts`(新)

---

### Task 1: 写入双路径探针

**Files:**

- Modify: `apps/cli/src/shared/types.ts:661-701`(`ToolContext`)
- Modify: `apps/cli/src/core/review-gate.ts`(本任务先建文件,只放 `writtenPathsFor`)
- Modify: `apps/cli/src/core/engine.ts:1670-1710`
- Modify: `apps/cli/src/agent/sub-agent.ts:820-850`
- Test: `apps/cli/test/core/review-gate.test.ts`、`apps/cli/test/agent/sub-agent-write-tap.test.ts`

**Interfaces:**

- Produces:
  - `writtenPathsFor(toolName: string, params: Record<string, unknown>): string[]`
  - `ToolContext.onFileWrite?: (path: string) => void`
- Consumes: `extractBashFileAccess(command)` from `src/core/permission-rules.ts`。

- [ ] **Step 1: Write the failing tests**

`test/core/review-gate.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { writtenPathsFor } from '../../src/core/review-gate'

describe('writtenPathsFor', () => {
  it('extracts Write/Edit paths', () => {
    expect(writtenPathsFor('Write', { file_path: '/a.txt' })).toEqual(['/a.txt'])
    expect(writtenPathsFor('Edit', { file_path: '/b.txt' })).toEqual(['/b.txt'])
  })
  it('extracts Bash write redirects', () => {
    expect(writtenPathsFor('Bash', { command: 'echo hi > /tmp/x.txt' })).toContain('/tmp/x.txt')
  })
  it('ignores read-only tools', () => {
    expect(writtenPathsFor('Read', { file_path: '/a.txt' })).toEqual([])
    expect(writtenPathsFor('Bash', { command: 'cat /tmp/x.txt' })).toEqual([])
  })
})
```

`test/agent/sub-agent-write-tap.test.ts`(镜像 `test/agent/sub-agent.test.ts` 的 fake provider/tool 脚手架):

```ts
it('invokes the inherited onFileWrite for a successful Write', async () => {
  const writes: string[] = []
  // fake provider emits one tool_use {name:'Write', input:{file_path:'/tmp/w.txt'}},
  // then a final text; toolRegistry has a stub Write returning {success:true}
  // run SubAgent.execute(..., { toolContext: { onFileWrite: (p) => writes.push(p) } })
  expect(writes).toEqual(['/tmp/w.txt'])
})

it('does not invoke onFileWrite for a failed Write', async () => {
  // stub Write returns {success:false}; expect writes to be []
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/cli && pnpm vitest run test/core/review-gate.test.ts test/agent/sub-agent-write-tap.test.ts`
Expected: FAIL — `writtenPathsFor` is not exported; `onFileWrite` never called.

- [ ] **Step 3: Implement the tap**

- `shared/types.ts` 的 `ToolContext` 增加:

```ts
/** Called after a tool successfully wrote a file. Used by the review gate's
 *  second write path: sub-agent loops call tools directly and bypass
 *  `Engine.executeTool`, so the engine's own tracker never sees them. */
onFileWrite?: (path: string) => void
```

- `core/review-gate.ts`(新文件):

```ts
import { extractBashFileAccess } from './permission-rules'

export function writtenPathsFor(toolName: string, params: Record<string, unknown>): string[] {
  if (toolName === 'Bash') {
    const command = params.command
    return typeof command === 'string' ? extractBashFileAccess(command).write : []
  }
  if (toolName !== 'Write' && toolName !== 'Edit') return []
  const p = params.file_path
  return typeof p === 'string' && p.length > 0 ? [p] : []
}
```

- `engine.ts` 的 `executeTool` 里,把 `onFileWrite: (p) => this.recordWrite(p)` 加进交给工具的 context;并在 `tool.execute` 成功后:

```ts
if (result.success) {
  for (const p of writtenPathsFor(name, effectiveParams)) this.recordWrite(p)
}
```

- `sub-agent.ts`:`execCwd` 改为 `options.cwd || options.worktreePath || process.cwd()`;在 `tool.execute` 成功后:

```ts
if (result.success) {
  for (const p of writtenPathsFor(tu.name, effectiveInput)) toolContext.onFileWrite?.(p)
}
```

- `tools/agent/agent.ts:181` 已传 `toolContext: ctx`,无需改。

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/cli && pnpm vitest run test/core/review-gate.test.ts test/agent/sub-agent-write-tap.test.ts`
Expected: PASS.

- [ ] **Step 5: Typecheck**

Run: `cd apps/cli && pnpm typecheck`
Expected: exit 0.

- [ ] **Step 6: Commit(等待用户批准后执行)**

```bash
git add apps/cli/src/shared/types.ts apps/cli/src/core/review-gate.ts apps/cli/src/core/engine.ts apps/cli/src/agent/sub-agent.ts apps/cli/test/core/review-gate.test.ts apps/cli/test/agent/sub-agent-write-tap.test.ts
```

---

### Task 2: 评审模块(类型 / 解析 / 提示词 / runner)

**Files:**

- Modify: `apps/cli/src/core/review-gate.ts`
- Modify: `apps/cli/src/agent/types.ts:50-110`(`SubAgentOptions.cwd`)
- Test: `apps/cli/test/core/review-gate.test.ts`

**Interfaces:**

- Consumes: `SubAgent`(`src/agent/sub-agent.ts`)、`ProviderRegistry`、`PermissionSystem`、`SubAgentServices`。
- Produces:
  - `ReviewRequest`、`ReviewResult`、`ReviewRunner`
  - `parseReviewVerdict(text: string): { verdict: 'pass'; findings: '' } | { verdict: 'fail'; findings: string } | null`
  - `buildReviewPrompt(req: ReviewRequest): string`
  - `createReviewRunner(deps): ReviewRunner`
  - `SubAgentOptions.cwd?: string`

- [ ] **Step 1: Write the failing tests**

```ts
describe('parseReviewVerdict', () => {
  it('parses PASS case-insensitively', () => {
    expect(parseReviewVerdict('notes\nverdict: pass')?.verdict).toBe('pass')
  })
  it('keeps FAIL findings', () => {
    const v = parseReviewVerdict('VERDICT: FAIL\n- a.ts:1 wrong')
    expect(v?.verdict).toBe('fail')
    expect(v && v.verdict === 'fail' ? v.findings : '').toContain('a.ts:1')
  })
  it('returns null without a verdict', () => {
    expect(parseReviewVerdict('looks fine')).toBeNull()
  })
})

describe('buildReviewPrompt', () => {
  it('carries the requirement, files, and the round-2 context', () => {
    const p = buildReviewPrompt({
      cwd: '/repo',
      userPrompt: 'write csvstat',
      changedFiles: ['/repo/src/main.rs'],
      round: 2,
      maxRounds: 2,
      previousFindings: 'P1 collision',
      authorResponse: 'fixed in main.rs',
    })
    expect(p).toContain('write csvstat')
    expect(p).toContain('/repo/src/main.rs')
    expect(p).toContain('P1 collision')
    expect(p).toContain('fixed in main.rs')
    expect(p).toContain('VERDICT: PASS')
  })
})
```

runner 测试(用 fake provider,`chat` 返回 `VERDICT: PASS` 文本;第二个用例 `chat` 抛错):

```ts
it('maps provider output to a verdict', async () => {
  /* expect status 'pass' */
})
it('maps a thrown provider error to status error', async () => {
  /* expect status 'error' */
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/cli && pnpm vitest run test/core/review-gate.test.ts`
Expected: FAIL — functions not exported.

- [ ] **Step 3: Implement**

- `agent/types.ts` 的 `SubAgentOptions` 增加:

```ts
/** Tool-execution cwd. Unlike `worktreePath` this does NOT enter the worktree
 *  branch and does NOT write a workspace-trust entry (daemon sessions rely on it). */
cwd?: string
```

- `review-gate.ts` 增加上述类型与函数。`createReviewRunner` 的关键实现:

```ts
const agentDef: AgentDefinition = {
  name: 'review-gate',
  description: 'Independent read-only reviewer for the review gate',
  systemPrompt: REVIEW_SYSTEM_PROMPT,
  tools: 'Read,Grep,Glob',
  model: 'inherit',
  permissionMode: 'plan',
  maxTurns: 8,
  source: 'builtin',
}
const sub = new SubAgent(
  deps.registry,
  deps.toolRegistry,
  deps.permission,
  undefined,
  undefined,
  undefined,
  deps.services,
)
const out = await sub.execute(buildReviewPrompt(req), 'review gate', {
  type: 'general',
  agentDef,
  cwd: req.cwd,
  maxTurns: 8,
  signal: req.signal,
})
const parsed = parseReviewVerdict(out)
return parsed
  ? { status: parsed.verdict, findings: parsed.verdict === 'fail' ? parsed.findings : '' }
  : { status: 'error', message: 'reviewer produced no VERDICT line' }
```

`REVIEW_SYSTEM_PROMPT` 必须包含:只读、假设存在缺陷、每条 finding 给 file:line + 推理 + 建议复现步骤、最后一行 `VERDICT: PASS|FAIL`、不修改文件、不派生子代理。

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/cli && pnpm vitest run test/core/review-gate.test.ts`
Expected: PASS.

- [ ] **Step 5: Typecheck**

Run: `cd apps/cli && pnpm typecheck`
Expected: exit 0.

- [ ] **Step 6: Commit(等待批准)**

---

### Task 3: 引擎闸门集成

**Files:**

- Modify: `apps/cli/src/core/engine.ts`
- Modify: `apps/cli/src/i18n-core/locales/en-US.json`、`zh-CN.json`(errors 段)
- Test: `apps/cli/test/core/engine-review-gate.test.ts`

**Interfaces:**

- Consumes: `ReviewRunner`、`ReviewRequest`(Task 2)、`writtenPathsFor`(Task 1)、`capHookContext`。
- Produces: `setReviewGate(config: { enabled: boolean; maxRounds: number; cwd: string; runner: ReviewRunner }): void`

- [ ] **Step 1: Write the failing tests**

用 fake runner(**不碰 provider**),通过 `setReviewGate` 注入;写入用 fake `Write` 工具 + fake provider 的 `tool_use`(镜像 `test/core/engine.test.ts:369` 的形状)。

```ts
it('does not call the runner when disabled')
it('does not call the runner when the turn wrote nothing')
it('passes once and does not block')
it('FAIL → fix → PASS: calls twice and injects one block')
it('stops after maxRounds with a budget warning')
it('runner error: warns once and does not retry')
it('roundsLeft <= 0: FAIL surfaces a warning instead of a block')
it('forwards the turn signal to the runner')
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/cli && pnpm vitest run test/core/engine-review-gate.test.ts`
Expected: FAIL — `setReviewGate` does not exist.

- [ ] **Step 3: Implement**

- 字段:`reviewGate?`、`reviewWriteOps=0`、`turnWrites=new Set()`、`reviewedAtOps=-1`、`reviewRounds=0`、`turnPrompt=''`、`lastReviewFindings?`。
- `process(userInput, signal)` 开头(空输入检查之后)重置上述状态,并记录 `currentTurnSignal = signal`。
- `recordWrite(path)`:`reviewWriteOps++; turnWrites.add(path)`。
- `stopCheck(roundsLeft, signal)`;`checkStopHook` 调用处传入 `signal`。
- 顺序:用户 Stop 钩子 → `checkReviewGate` → 数字出处。
- `checkReviewGate` 按设计 §5.2 的四个分支实现;block text 用 `capHookContext` 截断;FAIL 时更新 `lastReviewFindings`、**不**更新 `reviewedAtOps`;PASS/error/预算耗尽时更新 `reviewedAtOps = reviewWriteOps`。
- `lastAssistantText()`:取 `context.getMessages()` 中最后一条 `role === 'assistant'` 的文本(string,或 ContentBlock 里的 `text`),截断后作为 `authorResponse`。
- i18n 两个键(en/zh):`errors.review_gate_error`、`errors.review_gate_budget_spent`。

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/cli && pnpm vitest run test/core/engine-review-gate.test.ts test/core/engine-stop-hook-budget.test.ts`
Expected: PASS(含既有预算测试不回归)。

- [ ] **Step 5: Typecheck**

Run: `cd apps/cli && pnpm typecheck`
Expected: exit 0.

- [ ] **Step 6: Commit(等待批准)**

---

### Task 4: 用户级配置加载

**Files:**

- Modify: `apps/cli/src/config/loader.ts`
- Test: `apps/cli/test/config/review-gate-loader.test.ts`

**Interfaces:**

- Produces: `loadReviewGateConfig(): { enabled: boolean; maxRounds: number }`
- Consumes: `readSettingsDoc`、`settingsPathFor('user')`。

- [ ] **Step 1: Write the failing tests**

```ts
it('defaults to enabled with 2 rounds')
it('honours enabled:false')
it('clamps maxRounds into [1,5]')
it('ignores a project-level reviewGate')
it('returns defaults for a malformed settings file')
```

测试通过 `vi.mock` 或临时 `MIPHAM_HOME` 指向 tempdir(镜像现有 config 测试的做法)。

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/cli && pnpm vitest run test/config/review-gate-loader.test.ts`
Expected: FAIL — not exported.

- [ ] **Step 3: Implement `loadReviewGateConfig()`**

按设计 §5.3:只读用户级、默认 `{enabled:true,maxRounds:2}`、`maxRounds` 夹取、`catch` 返回默认值。

- [ ] **Step 4: Run to verify they pass**

Run: `cd apps/cli && pnpm vitest run test/config/review-gate-loader.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit(等待批准)**

---

### Task 5: 两个入口装配与守卫

**Files:**

- Modify: `apps/cli/src/index.tsx`
- Modify: `apps/cli/src/daemon/engine-capabilities.ts`
- Test: `apps/cli/test/integrity/daemon-capability-parity.test.ts`(既有,自动覆盖)

**Interfaces:**

- Consumes: `loadReviewGateConfig`、`createReviewRunner`、`engine.getTools()/getPermission()/getSubAgentServices()`。

- [ ] **Step 1: 先在两个入口加调用,再跑守卫证明它本来是红的**

先只改 `index.tsx` 一处,运行:

Run: `cd apps/cli && pnpm vitest run test/integrity/daemon-capability-parity.test.ts`
Expected: FAIL —— setter 未在 daemon 接线。

- [ ] **Step 2: 补 daemon 装配**

`wireDaemonEngine` 末尾:

```ts
engine.setReviewGate({
  ...loadReviewGateConfig(),
  cwd: opts.cwd,
  runner: createReviewRunner({
    registry: opts.registry,
    toolRegistry: engine.getTools(),
    permission: engine.getPermission(),
    services: engine.getSubAgentServices(),
  }),
})
```

`index.tsx`:

```ts
engine.setReviewGate({
  ...loadReviewGateConfig(),
  cwd: process.cwd(),
  runner: createReviewRunner({
    registry,
    toolRegistry: tools,
    permission,
    services: engine.getSubAgentServices(),
  }),
})
```

- [ ] **Step 3: Run the guard and the wiring tests**

Run: `cd apps/cli && pnpm vitest run test/integrity/daemon-capability-parity.test.ts`
Expected: PASS.

- [ ] **Step 4: Typecheck**

Run: `cd apps/cli && pnpm typecheck`
Expected: exit 0.

- [ ] **Step 5: Commit(等待批准)**

---

### Task 6: 全量验证与文档数字回填

**Files:**

- Modify: `apps/cli/CLAUDE.md`(活数字:测试总数与对应行)

- [ ] **Step 1: 跑全量测试**

Run: `cd apps/cli && pnpm test`
Expected: 全绿;记下新的 passed/skipped 与文件数。

- [ ] **Step 2: 跑类型检查与 lint**

Run: `cd apps/cli && pnpm typecheck`;`cd /Users/sarvadaya/Rismed_Ronxin_Capital/One_Mipham_Corporation/mipham-code && pnpm lint`
Expected: exit 0。

- [ ] **Step 3: 运行格式化检查**

Run: `cd /Users/sarvadaya/Rismed_Ronxin_Capital/One_Mipham_Corporation/mipham-code && pnpm format:check`
Expected: 无 diff;若有,先 `pnpm format` 再复跑。

- [ ] **Step 4: 回填 CLAUDE.md 活数字**

用第 1 步的真实读数更新 `apps/cli/CLAUDE.md` 里的测试总数与 `test/` 表中受影响的目录行(core/agent/config 的新增文件与用例数)。只改**活读数**,不改历史修订行。

- [ ] **Step 5: 复跑受影响的 integrity 守卫**

Run: `cd apps/cli && pnpm vitest run test/integrity/`
Expected: PASS。

- [ ] **Step 6: 汇报(不提交)**

输出:各命令的真实读数、新增/修改文件清单、未验证项(如有)。

---

## Self-Review

- **Spec coverage:** 设计 §5.1(Task 1/2)、§5.2(Task 3)、§5.3(Task 4)、§5.4(Task 1 `cwd` + Task 5)、§5.5(约束与边界写进任务)、§6(各任务的测试步骤)、§7(默认值与回滚开关)均有任务。
- **Step scan:** 每个实现步只给签名/分支/测试断言,不给整段函数体;测试步给出具体断言。
- **Type consistency:** `ReviewRequest/ReviewResult/ReviewRunner` 在 Task 2 定义,Task 3 消费;`writtenPathsFor` Task 1 定义,Task 1/3 消费;`setReviewGate` Task 3 定义,Task 5 消费;命名一致。
- **Review Focus:** 5 条分别落在 Task 3(无写入、无 verdict、roundsLeft、signal)、Task 1(委派写入双路径)、Task 5(daemon cwd + 信任副作用)。daemon cwd/信任的测试在 Task 1 的 `sub-agent-cwd.test.ts` 中补:断言 `options.cwd` 决定 `toolContext.cwd` 且不调用 `getWorkspaceTrust` 的写路径。
- **Proportion:** 计划略长于设计文档,但实现步以签名和断言为主,未转写函数体。

## Execution Handoff

- 推荐:**Native** —— 本计划任务间共享 `review-gate.ts` 与 `engine.ts` 的接口,任务数少(6 个),串行实现最快;最后由一个独立 reviewer 复核整条分支。
- 备选:**Subagent-driven** —— 每个任务一个 fresh subagent + fresh reviewer,最彻底,但 6 个任务的接口耦合会让交接成本高于收益。
