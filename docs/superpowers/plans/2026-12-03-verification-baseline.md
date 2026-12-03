# 观察式项目验证基线 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 写码轮次收尾时，把「该项目应有的机械检查」与「本轮实际跑过的命令」摊开，缺失项阻塞一轮并要求作者给出「已验证 / 未验证」收据。

**Architecture:** 纯函数模块从 cwd 清单推导检查清单并做命令段前缀匹配；引擎在 `stopCheck` 里作为第四来源（Stop 钩子之后、评审闸门之前）调用它，只观察不执行；未跑项随 `ReviewRequest` 交给只读 reviewer。命令记录与写入探针同形态走双路径（主引擎 + 子代理），`onCommand` 挂在 `ToolContext` 上。

**Tech Stack:** TypeScript strict、Bun/Node `node:fs`、Vitest 5、React/Ink CLI、pnpm monorepo（`apps/cli`）。

**Spec:** `docs/superpowers/specs/2026-12-03-verification-baseline-design.md`（已批准 2026-12-03）

## Global Constraints

- **不执行任何项目命令**：只读清单文件与命令字符串；零新增执行面。
- 配置只读**用户级** `settings.json` 的 `verification`，默认 `enabled: true`；项目级同键忽略。
- 仅当本轮写了该项目的**源码文件**（rust `.rs`；node `.ts/.tsx/.js/.jsx/.mjs/.cjs`；python `.py`；go `.go`）时启用；只改 README/配置不触发。
- 每轮最多阻塞一次；`roundsLeft <= 0` 只告警；探测/读取异常一律静默跳过。
- 命令匹配 = **段前缀**（按 `&&`/`||`/`;`/`|` 切段，段首 token 逐字），需要标志位的检查还要求标志在段内；含 `--help`/`-h` 不算。
- 命令必须在**最近一次源码写入之后**执行才算覆盖；更早的标 `stale`。
- 命令无论成败都记为「已跑」，`ok` 保留成败；失败不是「未跑」。
- 提交遵循本仓固定规则：**用户未明确要求前不执行 commit/push**；计划里的 Commit 步骤同样暂缓，除非用户当次明确批准。
- 新增测试后必须同批回填 `apps/cli/CLAUDE.md` 活数字与三份 `package-info`（`scripts/sync-counts.ts --test-report`）。

## Review Focus

1. **清单文件存在但坏掉/不可读**（非法 `package.json`、`Cargo.toml` 只有一行垃圾）——合理预期是「基线不启用」，绝不能把一轮对话打崩。→ Task 1 测试 `malformed package.json yields null`。
2. **检查跑了但失败**——合理预期是「列进读数、不算未跑」，作者/评审者看得到失败，而不是被要求重跑。→ Task 1 测试 `failed run is ran, not missing`；Task 3 断言 FAIL 读数进入 `baseline.ran`。
3. **先跑测试再改代码**——合理预期是这次运行不再算最终状态的验证。→ Task 1 测试 `stale match does not cover`。
4. **只改 README / 配置**——合理预期是不触发任何基线提示。→ Task 1 测试 `hasSourceWrite` 过滤；Task 3 测试 README-only 轮次。
5. **后台代理在本轮结束后才回报命令**——合理预期是它不能为下一轮作证。→ Task 2 测试 `ignores a command callback from a previous turn`。

---

### Task 1: 基线探测、匹配与摘要

**Files:**

- Create: `apps/cli/src/core/verification-baseline.ts`
- Test: `apps/cli/test/core/verification-baseline.test.ts`

**Interfaces:**

- Consumes: 无（纯 `node:fs` / `node:path`）
- Produces:
  - `type ProjectKind = 'rust' | 'node' | 'python' | 'go'`
  - `interface CheckMatcher { prefix: string[]; requiredFlags?: string[] }`
  - `interface ExpectedCheck { id: string; label: string; matcher: CheckMatcher }`
  - `interface ProjectBaseline { kind: ProjectKind; manifest: string; sourceExtensions: string[]; checks: ExpectedCheck[] }`
  - `interface TurnCommand { command: string; ok: boolean; seq: number }`
  - `interface BaselineReport { expected: string[]; ran: Array<{ command: string; ok: boolean; stale: boolean }>; missing: string[] }`
  - `detectProjectBaseline(cwd: string): ProjectBaseline | null`
  - `commandCovers(matcher: CheckMatcher, command: string): boolean`
  - `hasSourceWrite(baseline: ProjectBaseline, paths: Iterable<string>): boolean`
  - `evaluateBaseline(baseline: ProjectBaseline, commands: TurnCommand[], lastSourceWriteSeq: number): BaselineReport`

- [ ] **Step 1: 写失败测试**

```ts
// apps/cli/test/core/verification-baseline.test.ts
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  detectProjectBaseline,
  commandCovers,
  hasSourceWrite,
  evaluateBaseline,
} from '../../src/core/verification-baseline'

const dirs: string[] = []
function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'vb-'))
  dirs.push(dir)
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  return dir
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('detectProjectBaseline', () => {
  it('detects a Cargo project and its checks', () => {
    const b = detectProjectBaseline(fixture({ 'Cargo.toml': '[package]\nname="x"\n' }))!
    expect(b.kind).toBe('rust')
    expect(b.checks.map((c) => c.label)).toEqual([
      'cargo fmt --check',
      'cargo clippy',
      'cargo test',
    ])
  })

  it('derives node checks from scripts and the lockfile', () => {
    const b = detectProjectBaseline(
      fixture({
        'package.json': JSON.stringify({ scripts: { test: 'vitest', lint: 'eslint .' } }),
        'pnpm-lock.yaml': '',
      }),
    )!
    expect(b.checks.map((c) => c.label)).toEqual(['pnpm test', 'pnpm lint'])
  })

  it('malformed package.json yields null', () => {
    expect(() => detectProjectBaseline(fixture({ 'package.json': '{nope' }))).not.toThrow()
    expect(detectProjectBaseline(fixture({ 'package.json': '{nope' }))).toBeNull()
  })

  it('no manifest yields null', () => {
    expect(detectProjectBaseline(fixture({ 'README.md': '' }))).toBeNull()
  })
})

describe('commandCovers', () => {
  const rustFmt = detectProjectBaseline(fixture({ 'Cargo.toml': '' }))!.checks[0]!.matcher
  const rustTest = detectProjectBaseline(fixture({ 'Cargo.toml': '' }))!.checks[2]!.matcher

  it('matches after cd and with extra flags', () => {
    expect(commandCovers(rustFmt, 'cargo fmt --all -- --check')).toBe(true)
    expect(commandCovers(rustTest, 'cd apps/cli && cargo test --quiet')).toBe(true)
  })

  it('does not match echo, grep, help, or wider-scope forms', () => {
    expect(commandCovers(rustTest, 'echo cargo test')).toBe(false)
    expect(commandCovers(rustTest, "grep 'cargo test' README.md")).toBe(false)
    expect(commandCovers(rustTest, 'cargo test --help')).toBe(false)
    expect(commandCovers(rustTest, 'pnpm -r test')).toBe(false)
  })
})

describe('hasSourceWrite', () => {
  const rust = detectProjectBaseline(fixture({ 'Cargo.toml': '' }))!

  it('accepts source files only', () => {
    expect(hasSourceWrite(rust, ['/r/src/main.rs'])).toBe(true)
    expect(hasSourceWrite(rust, ['/r/README.md', '/r/Cargo.toml'])).toBe(false)
  })
})

describe('evaluateBaseline', () => {
  const rust = detectProjectBaseline(fixture({ 'Cargo.toml': '' }))!

  it('failed run is ran, not missing', () => {
    const r = evaluateBaseline(rust, [{ command: 'cargo test', ok: false, seq: 3 }], 1)
    expect(r.missing).not.toContain('cargo test')
    expect(r.ran).toEqual([{ command: 'cargo test', ok: false, stale: false }])
  })

  it('stale match does not cover', () => {
    const r = evaluateBaseline(rust, [{ command: 'cargo test', ok: true, seq: 1 }], 5)
    expect(r.missing).toContain('cargo test')
    expect(r.ran[0]).toEqual({ command: 'cargo test', ok: true, stale: true })
  })

  it('fresh matches clear the checklist', () => {
    const r = evaluateBaseline(
      rust,
      [
        { command: 'cargo fmt --check', ok: true, seq: 2 },
        { command: 'cargo clippy', ok: true, seq: 3 },
        { command: 'cargo test', ok: true, seq: 4 },
      ],
      1,
    )
    expect(r.missing).toEqual([])
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/cli && pnpm vitest run test/core/verification-baseline.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 `apps/cli/src/core/verification-baseline.ts`**

要点（签名与测试已定，其余自选）：

- 探测顺序：`Cargo.toml` → `package.json` → `pyproject.toml` → `go.mod`，先命中先得；读/解析失败返回 `null`。
- node：runner 由 `pnpm-lock.yaml`/`package-lock.json`/`yarn.lock`/`bun.lockb` 决定（缺省 `npm`）；检查按 `scripts` 里存在的名字生成，label 为 `${runner} ${script}`，matcher `prefix: [runner, script]`。
  匹配时若 `prefix[0]` 是包管理器（`pnpm`/`npm`/`yarn`/`bun`），段里的可选 `run` token 允许跳过（`pnpm run test` 等价 `pnpm test`）；该规则**只**对这些 runner 生效，避免 `cargo run test` 误配 `cargo test`。
- rust：fmt matcher `prefix: ['cargo','fmt']` + `requiredFlags: ['--check']`；clippy/test 无标志要求。
- python：`ruff check`；`ruff format` + `['--check']`；`pytest`。
- go：`gofmt` + `['-l']`；`go vet`；`go test`。
- `commandCovers`：按 `/[;&|]{1,2}/` 切段；每段 trim 后分词；含 `--help`/`-h` 的段跳过；段首 token 与 `prefix` 逐字相等（node 允许 `[runner,'run',...prefix]`）；`requiredFlags` 全部出现在段 token 里。
- `evaluateBaseline`：`ran` 收所有命中任一检查的命令（`stale = seq <= lastSourceWriteSeq`）；`missing` = 没有 `seq > lastSourceWriteSeq` 命中的检查 label。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/cli && pnpm vitest run test/core/verification-baseline.test.ts`
Expected: PASS（全部用例）

- [ ] **Step 5: Commit（暂缓，见 Global Constraints）**

```bash
git add apps/cli/src/core/verification-baseline.ts apps/cli/test/core/verification-baseline.test.ts
git commit -m "feat(cli): detect project verification baselines"
```

---

### Task 2: 命令探针（双路径 + 轮次状态）

**Files:**

- Create: `apps/cli/src/core/command-taps.ts`
- Modify: `apps/cli/src/shared/types.ts:661-715`（`ToolContext` 增加 `onCommand`）
- Modify: `apps/cli/src/agent/sub-agent.ts:841-850`（成功分支之外记录）
- Modify: `apps/cli/src/core/engine.ts`（字段、重置、`recordCommand`、Bash 漏斗、`getToolContext`）
- Test: `apps/cli/test/agent/sub-agent-command-tap.test.ts`
- Test: `apps/cli/test/core/engine-command-tap.test.ts`

**Interfaces:**

- Consumes: `TurnCommand`（Task 1）
- Produces:
  - `commandFor(toolName: string, params: Record<string, unknown>): string | undefined`（`command-taps.ts`）
  - `ToolContext.onCommand?: (command: string, ok: boolean) => void`
  - `QueryEngine.setVerificationBaseline(config: { enabled: boolean; cwd: string | (() => string) }): void`、`private turnCommands: TurnCommand[]`、`private turnWriteEvents: Array<{ path: string; seq: number }>`

- [ ] **Step 1: 写失败测试**

```ts
// apps/cli/test/agent/sub-agent-command-tap.test.ts
// 复用 test/agent/sub-agent-write-tap.test.ts 的 mockProvider/mockRegistry 形状；
// 工具名用 'Bash'，input { command: 'cargo test' }，execute 返回 success true / false。
it('reports a successful Bash command', async () => {
  /* onCommand 收到 ['cargo test', true] */
})
it('reports a failed Bash command', async () => {
  /* onCommand 收到 ['cargo test', false] */
})
```

```ts
// apps/cli/test/core/engine-command-tap.test.ts
// buildEngine 形状同 test/core/engine-review-gate.test.ts；工具表加 Bash 与 Spawn：
it('records a Bash command in the turn', async () => {
  // provider: Bash tool_use(command:'cargo test') → text
  // 读 engine 私有 turnCommands（cast），expect [{command:'cargo test', ok:true, seq>0}]
})
it('ignores a command callback from a previous turn', async () => {
  // Spawn 工具捕获 ctx.onCommand；第 1 轮结束后启动第 2 轮，
  // 在 reset 之后调用捕获的回调；第 2 轮 turnCommands 仍为空
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/cli && pnpm vitest run test/agent/sub-agent-command-tap.test.ts test/core/engine-command-tap.test.ts`
Expected: FAIL（`onCommand`/`commandFor` 不存在）

- [ ] **Step 3: 实现**

1. `command-taps.ts`：`commandFor` 仅当 `toolName === 'Bash'` 且 `params.command` 是非空字符串时返回它，否则 `undefined`。
2. `shared/types.ts` 的 `ToolContext` 在 `onFileWrite` 旁加 `onCommand?: (command: string, ok: boolean) => void`。
3. `sub-agent.ts`：在 `tool.execute` 之后、`if (result.success)` **之外**，`const cmd = commandFor(tu.name, effectiveInput); if (cmd !== undefined) toolContext.onCommand?.(cmd, result.success)`。导入放文件顶部。
4. `engine.ts`：
   - 字段 `turnCommands: TurnCommand[]`、`turnWriteEvents: Array<{path,seq}>`、`turnOpSeq = 0`；
   - `process()` 重置三者为空/0（与 `reviewWriteOps` 同批）；
   - `recordWrite(path)` 改为同时 `turnOpSeq++` 并 push `turnWriteEvents`；
   - 新增 `recordCommand(command, ok)`：`turnCommands.push({ command, ok, seq: ++turnOpSeq })`；
   - `executeTool` 在写记录旁：`const cmd = commandFor(name, effectiveParams); if (cmd !== undefined && writeGeneration === this.reviewTurnGeneration) this.recordCommand(cmd, result.success)`（成败都记）；
   - `setVerificationBaseline(config)` 存 `private verificationConfig?`；`getToolContext()` 返回对象加同样受 generation 约束的 `onCommand`。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/cli && pnpm vitest run test/agent/sub-agent-command-tap.test.ts test/core/engine-command-tap.test.ts test/agent/sub-agent-write-tap.test.ts`
Expected: PASS

- [ ] **Step 5: Commit（暂缓）**

```bash
git add apps/cli/src/core/command-taps.ts apps/cli/src/shared/types.ts apps/cli/src/agent/sub-agent.ts apps/cli/src/core/engine.ts apps/cli/test/agent/sub-agent-command-tap.test.ts apps/cli/test/core/engine-command-tap.test.ts
git commit -m "feat(cli): tap executed commands on both tool paths"
```

---

### Task 3: 收尾第四来源 + 评审请求携带基线

**Files:**

- Modify: `apps/cli/src/core/engine.ts`（`stopCheck`、`checkVerificationBaseline`、review 请求）
- Modify: `apps/cli/src/core/review-gate.ts`（`ReviewRequest.baseline` + 提示词渲染）
- Modify: `apps/cli/src/i18n-core/locales/en-US.json`、`zh-CN.json`
- Test: `apps/cli/test/core/engine-verification.test.ts`
- Test: `apps/cli/test/core/review-gate.test.ts`（追加一条提示词用例）

**Interfaces:**

- Consumes: `detectProjectBaseline`、`evaluateBaseline`、`hasSourceWrite`、`BaselineReport`（Task 1）；`turnCommands`、`turnWriteEvents`（Task 2）
- Produces: `ReviewRequest.baseline?: BaselineReport`；`QueryEngine` 私有 `baselineReport?: BaselineReport`、`verificationBlocked: boolean`

- [ ] **Step 1: 写失败测试**

```ts
// apps/cli/test/core/engine-verification.test.ts
// 在临时 cwd 写 Cargo.toml；engine.setVerificationBaseline({enabled:true, cwd})；
// 工具表：Write（写 /r/src/main.rs）与 Bash；runner = vi.fn(...)。
it('blocks once when checks are missing', async () => {
  // 第 1 轮 Write → stop：runner 未被调用；chunks 含 warning，文本含 'cargo test'
  // 继续轮次（provider 再给文本）→ stop：不再阻塞；runner 被调用一次，
  // 且 runner.mock.calls[0][0].baseline.missing 含 'cargo test'
})
it('does not block when every check ran after the write', async () => {
  // 第 1 轮 Write + Bash×3（fmt/clippy/test）→ stop：无 warning，runner 收到 missing: []
})
it('does not block when only non-source files were written', async () => {
  // 只写 README.md → 无基线 warning
})
it('warns instead of blocking when roundsLeft is spent', async () => {
  // 直接构造 turn 状态后 stopCheck(0)：block 为 null，systemMessage 含缺失项
})
it('failed check is reported but not missing', async () => {
  // Write + 三条 Bash，test 返回 success:false → baseline.ran 含 ok:false；missing 为空
})
```

```ts
// apps/cli/test/core/review-gate.test.ts 追加
it('renders the baseline gaps in the review prompt', () => {
  const prompt = buildReviewPrompt({
    cwd: '/r',
    userPrompt: 'x',
    changedFiles: ['/r/a.rs'],
    round: 1,
    maxRounds: 2,
    baseline: { expected: ['cargo fmt --check', 'cargo test'], ran: [], missing: ['cargo test'] },
  })
  expect(prompt).toContain('cargo test')
  expect(prompt).toContain('未运行')
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/cli && pnpm vitest run test/core/engine-verification.test.ts test/core/review-gate.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

1. `review-gate.ts`：`ReviewRequest` 加 `baseline?: BaselineReport`（`import type` 自 `verification-baseline`）；`buildReviewPrompt` 在有 `baseline` 时追加一段：期望清单、已跑（含成败/stale）、未跑，并写「未运行的检查不得当作已通过」。
2. `engine.ts`：
   - 字段 `baselineReport?: BaselineReport`、`verificationBlocked = false`，`process()` 重置；
   - `checkVerificationBaseline(roundsLeft)`：配置缺省/`enabled=false` ⇒ 空结果；`detectProjectBaseline(cwd)` 为 null 或 `!hasSourceWrite` ⇒ 空结果；否则 `lastSourceWriteSeq = max(turnWriteEvents 中源码路径的 seq, -1)`，`evaluateBaseline(...)` 存入 `baselineReport`；`missing.length === 0` ⇒ 空结果；`roundsLeft <= 0` ⇒ `{ block: null, systemMessage: t('errors.verification_budget_spent', {missing}) }`；`verificationBlocked` 已 true ⇒ 空结果；否则置 true 并返回 block（source `'verification-baseline'`，text `t('errors.verification_missing', {missing})`），同时给 systemMessage；
   - `stopCheck`：在 Stop 钩子之后、`checkReviewGate` 之前调用；有 block 立即返回；
   - `checkReviewGate` 构造 `ReviewRequest` 时带 `baseline: this.baselineReport`。
3. i18n 两个 locale 加 `errors.verification_missing`（含「已验证 / 未验证」两栏要求）与 `errors.verification_budget_spent`。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/cli && pnpm vitest run test/core/engine-verification.test.ts test/core/review-gate.test.ts test/core/engine-review-gate.test.ts`
Expected: PASS

- [ ] **Step 5: Commit（暂缓）**

```bash
git add apps/cli/src/core/engine.ts apps/cli/src/core/review-gate.ts apps/cli/src/i18n-core/locales apps/cli/test/core/engine-verification.test.ts apps/cli/test/core/review-gate.test.ts
git commit -m "feat(cli): block once when baseline checks did not run"
```

---

### Task 4: 配置加载与两入口装配

**Files:**

- Modify: `apps/cli/src/config/loader.ts:1026-1057`（旁加 `loadVerificationConfig`）
- Modify: `apps/cli/src/index.tsx:888-899`（review gate 装配之后）
- Modify: `apps/cli/src/daemon/engine-capabilities.ts:231-243`
- Test: `apps/cli/test/config/verification-loader.test.ts`

**Interfaces:**

- Consumes: `setVerificationBaseline`（Task 2/3）
- Produces: `interface VerificationSettings { enabled: boolean }`、`DEFAULT_VERIFICATION`、`loadVerificationConfig(): VerificationSettings`

- [ ] **Step 1: 写失败测试**

```ts
// apps/cli/test/config/verification-loader.test.ts
// 形态照抄 test/config/review-gate-loader.test.ts（用 MIPHAM_HOME / 临时 home 写 settings.json）
it('defaults to enabled', ...)                       // 无文件 → { enabled: true }
it('honors enabled: false at user level', ...)        // → { enabled: false }
it('ignores project-level verification', ...)         // 临时 cwd 的 .mipham/settings.json 不生效
it('returns defaults on a malformed file', ...)       // 坏 JSON 不抛
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/cli && pnpm vitest run test/config/verification-loader.test.ts`
Expected: FAIL（导出不存在）

- [ ] **Step 3: 实现**

1. loader：`DEFAULT_VERIFICATION = { enabled: true }`；`loadVerificationConfig()` 只读 `settingsPathFor('user')`，`typeof obj.enabled === 'boolean' ? obj.enabled : true`，catch 返回默认。
2. `index.tsx`：在 `engine.setReviewGate(...)` 之后：

```ts
engine.setVerificationBaseline({
  ...loadVerificationConfig(),
  cwd: () => process.cwd(),
})
```

3. `engine-capabilities.ts`：review gate 装配之后同样调用，`cwd: opts.cwd`。

- [ ] **Step 4: 跑测试与对等守卫确认通过**

Run: `cd apps/cli && pnpm vitest run test/config/verification-loader.test.ts test/integrity/daemon-capability-parity.test.ts`
Expected: PASS（新 setter 两处都已接）

- [ ] **Step 5: Commit（暂缓）**

```bash
git add apps/cli/src/config/loader.ts apps/cli/src/index.tsx apps/cli/src/daemon/engine-capabilities.ts apps/cli/test/config/verification-loader.test.ts
git commit -m "feat(cli): wire the verification baseline in CLI and daemon"
```

---

### Task 5: 全量验证与计数回填

**Files:**

- Modify: `apps/cli/CLAUDE.md`（活数字）
- Modify: `apps/cli/src/shared/package-info.ts`、`packages/shared/src/package-info.ts`、`packages/shared/package-info.json`

**Interfaces:**

- Consumes: 前四任务的产出
- Produces: 无

- [ ] **Step 1: 全量套件**

Run: `cd apps/cli && pnpm test`
Expected: 0 failed；记录文件数与 passed/skipped 读数

- [ ] **Step 2: typecheck / lint / format**

Run: `cd apps/cli && pnpm typecheck && cd ../.. && pnpm lint && cd apps/cli && pnpm exec prettier --check <本批改动文件>`
Expected: typecheck 0；lint 0 errors；prettier clean

- [ ] **Step 3: 回填计数**

Run: `cd apps/cli && pnpm vitest run --reporter=json --outputFile=coverage/vitest-report.json && bun run scripts/sync-counts.ts --test-report coverage/vitest-report.json`
然后改 `apps/cli/CLAUDE.md`：头部测试行、目录树行、`pnpm test` 行、测试目录表对应行与合计行（数值取上一步真实输出）。

- [ ] **Step 4: 复跑 integrity**

Run: `cd apps/cli && pnpm vitest run test/integrity`
Expected: PASS（`published-counts` 与落盘值一致）

- [ ] **Step 5: Commit（暂缓）**

```bash
git add apps/cli/CLAUDE.md apps/cli/src/shared/package-info.ts packages/shared/src/package-info.ts packages/shared/package-info.json
git commit -m "test(cli): backfill suite counts"
```

---

## Self-Review

- **Spec coverage:** §4.1 探测/清单/匹配 → Task 1；§4.2 触发 → Task 1 `hasSourceWrite` + Task 3；§4.3 收尾行为 → Task 3；§4.4 reviewer → Task 3；§5 双路径 → Task 2；§6 配置/cwd getter → Task 2/4；§7 文件表 → Task 1-4 全覆盖；§8 测试计划 → Task 1-4；§10 回滚 → 配置项在 Task 4。
- **Type consistency:** `TurnCommand`/`BaselineReport` 在 Task 1 定义，Task 2/3 只消费；`setVerificationBaseline` 签名在 Task 2 定义、Task 3/4 使用，一致。
- **Review Focus:** 5 条均已挂到具体任务与用例（见各条尾部）。
- **Proportion:** 计划篇幅 ≈ 设计文档 1.5 倍，测试代码是断言级、实现写签名与判定规则，无整段实现转录。
