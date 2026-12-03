# 收尾评审闸门 (Review Gate) 设计

> 状态:已批准(2026-12-03)
> 日期:2026-12-03
> 决策:A 引擎内建 / 默认开启 / 失败阻塞并自动修

## 1. 意图与为什么

2026-12-03 的对照实验:自动模式产出的 `~/csvstat` 41 个测试全绿、clippy 0 警告,但独立评审仍查出 4 个可修问题(重名表头撞名、文本/JSON 列号不一致、`-n 0` 静默改值、rustfmt 未跑)。会话日志显示:评审类技能调用 0 次、`cargo fmt` 0 次。

根因是结构性的:**作者写的测试与实现共享同一心智模型**,所以"我的测试全绿"证明不了正确;而现有评审技能要么明说不找 bug(`self-review`),要么只审 diff(全新项目无 diff),要么靠模型自觉(拉取式)。

本设计把"独立冷启动评审"从**人的事后发现**变成**流程内的收尾步骤**。

成功标准:

- 本轮有文件写入的会话,收尾前必然跑过一次 fresh-context 评审;
- 评审 FAIL 时主模型收到 findings 并继续修,同一轮最多评审 2 次;
- 闸门自身出错时不卡死会话(fail-open + 告警);
- 交互式 CLI、print 模式、daemon 三处行为一致(同一引擎路径)。

## 2. 目标 / 非目标 / 反目标

**目标**

- G1 触发:仅当"本轮有文件写入"且闸门启用。
- G2 评审者:独立上下文的子代理,只拿到「本轮用户输入 + 改动文件 + 会话 cwd」,不拿作者的推理链。
- G3 判定:FAIL → findings 注入上下文并继续;PASS → 放行;最多 `maxRounds` 次评审(默认 2)。
- G4 配置:用户级 `settings.json` 的 `reviewGate` 键;默认 `{ enabled: true, maxRounds: 2 }`。
- G5 装配:CLI 与 daemon 走同一 setter,受 `daemon-capability-parity` 守卫约束。

**非目标**

- 不改 `self-review` / `code-review` 技能本身;
- 不替代安全审计、不替代用户配置的 Stop 钩子;
- 不自动执行 git commit / push;
- 不解析 findings 后自行改代码(修不修、怎么修由主模型决定)。

**反目标**

- 坏 reviewer 卡死会话(必须 fail-open);
- 每个回复都评审(仅写文件的轮);
- 无限循环(`maxRounds` 封顶,且仍有 `MAX_TOOL_TURNS` 总预算)。

## 3. 约束(已核实)

- `engine.ts` 的 `stopCheck()` 已有"阻塞 → 注入原因 → `continueWithTools` 续跑"的机制,预算由 `MAX_TOOL_TURNS` 约束(`engine-stop-hook-budget.test.ts` 覆盖)。闸门复用这套,不新造循环。
- `SubAgent` 用 prompt 起独立消息列表,天然 fresh context;`agentDef.model = 'inherit'` 会落到父模型。
- `agentDef.tools` 是逗号分隔的允许清单,`selectAgentTools` 会真正裁剪;`Agent` 工具不在清单内 ⇒ reviewer 不能再派生子代理。
- daemon 与 CLI 的能力对等由 `test/integrity/daemon-capability-parity.test.ts` 静态枚举 `engine.setX(` 保证:新 setter 必须两个入口都接。
- 用户级 settings 已有"只读用户级、坏文件不炸启动"的范式(`loadDisabledMcpServers`)。
- daemon 的会话 cwd ≠ `process.cwd()`,必须由入口显式传入。

## 4. 方案与取舍

- **A 引擎内建(选定)**:`stopCheck` 增加第三个阻塞来源;引擎持有 gate 配置与 runner。三入口共用同一路径,可测、可回滚。
- B Stop 钩子外挂:零引擎改动,但钩子是 shell 命令,拿不到本轮改动列表,也无法创建独立子代理;且默认不生效。
- C 手动 `/review` 命令:最便宜,但正是当前失效的"靠自觉"模式,不满足 P0 的强制性。

## 5. 设计

### 5.1 新模块 `src/core/review-gate.ts`

```ts
export interface ReviewRequest {
  cwd: string
  userPrompt: string
  changedFiles: string[]
  round: number
  maxRounds: number
  /** round > 1 时携带上一轮 findings,供复核而不是从头再报一遍。 */
  previousFindings?: string
  /** 作者对着 findings 的最后一条说明(申辩或已修复说明),截断后传入。 */
  authorResponse?: string
  /** 本轮 turn 的取消信号 —— Ctrl+C / daemon stop 必须能取消评审。 */
  signal?: AbortSignal
}

export type ReviewResult =
  { status: 'pass' } | { status: 'fail'; findings: string } | { status: 'error'; message: string }

export type ReviewRunner = (req: ReviewRequest) => Promise<ReviewResult>
```

- `parseReviewVerdict(text)`:识别首个 `VERDICT: PASS` 或 `VERDICT: FAIL`(大小写不敏感);FAIL 时把其后的正文作为 findings。找不到 verdict ⇒ `null`(由调用方按 error 处理)。
- `buildReviewPrompt(req)`:包含「你只读审查,不改文件」「假设存在缺陷」「每条 finding 给 file:line + 推理 + **建议的**复现步骤(你无法执行命令)」「最后一行必须是 `VERDICT: PASS` 或 `VERDICT: FAIL`」,以及 userPrompt、changedFiles;`round > 1` 时附上一轮 findings 与作者的说明。
- `createReviewRunner(deps)`:用 `SubAgent` 构造 reviewer:
  - `agentDef = { name: 'review-gate', description, systemPrompt, tools: 'Read,Grep,Glob', model: 'inherit', permissionMode: 'plan', maxTurns: 8, source: 'builtin' }`
  - `sub.execute(prompt, 'review gate', { type: 'general', agentDef, cwd, maxTurns: 8, signal })`
  - 把 `engine.getSubAgentServices()` 原样传下去(与 `agent` 工具同一条 gate/DLP 链)。
  - 子代理抛错 ⇒ `{ status: 'error' }`。

**为什么没有 Bash**:`plan` 模式下非只读工具解析为 `ask`(`permission.ts:1019-1021`),而子代理遇到 `ask` 直接拒绝(`sub-agent.ts:817-831`)——Bash 属于 `exec`/`ask`(`tools/exec/bash.ts:855`),给了也用不了。因此 reviewer 是**纯只读**(Read/Grep/Glob);findings 要求给「file:line + 推理 + **建议的**复现步骤」,而不是已执行的命令。这也消除了 reviewer 改文件的残余风险。

### 5.2 引擎改动 `src/core/engine.ts`

配置与注入:

```ts
setReviewGate(config: {
  enabled: boolean
  maxRounds: number
  cwd: string
  runner: ReviewRunner
}): void
```

按轮次状态(在 `process(input)` 开头重置):

- `reviewWriteOps: number` —— 每发生一次写入工具调用 +1;
- `turnWrites: Set<string>` —— 本轮写入路径(用于 reviewer 提示);
- `reviewedAtOps: number` —— 已评审到哪个写入代次;
- `reviewRounds: number`;
- `turnPrompt: string` —— 本轮用户输入。

写入识别(在现有 `trackTouchedFile` 内):

- `Write` / `Edit` / `NotebookEdit` 的 `file_path`;
- `Bash` 经 `extractBashFileAccess(command)` 解析出的 write 路径。

`stopCheck(roundsLeft)` 顺序:`用户 Stop 钩子 → 评审闸门 → 数字出处判定`,先到先得。

写入识别有**两条路径**(与遥测双路径计数同一教训):主引擎的 `trackTouchedFile`,以及子代理执行工具时的回调(`SubAgentOptions.onWrite` ← `ToolContext.onFileWrite`)。后者必须接,否则「把实现委派给 subagent」这一最常见形态会让 `reviewWriteOps` 恒为 0,闸门静默不触发。

闸门判定:

1. `!enabled || reviewWriteOps === 0 || reviewedAtOps === reviewWriteOps` ⇒ 不阻塞;
2. `reviewRounds >= maxRounds` ⇒ 告警(预算耗尽)+ 标记已评审 + 不阻塞;
3. 调 runner(带 `signal`):
   - `pass` ⇒ `reviewedAtOps = reviewWriteOps`,放行;
   - `fail` 且 `roundsLeft > 0` ⇒ `reviewRounds++`,返回 block:`{ source: 'review-gate', text: 截断后的 findings, reason: '评审发现 N 个问题' }`;`checkStopHook` 已负责注入并续跑;
   - `fail` 且 `roundsLeft <= 0` ⇒ **不阻塞**,把 findings 作为 warning 返回(本轮已无预算,阻塞只会被丢弃;但结论必须让人看见);
   - `error` ⇒ 告警(fail-open),`reviewedAtOps = reviewWriteOps`(不重复跑坏 reviewer)。

告警/提示使用 i18n 新增键:`errors.review_gate_budget_spent`、`errors.review_gate_error`。

### 5.3 配置 `src/config/loader.ts`

新增 `loadReviewGateConfig()`:

- 只读**用户级** `~/.mipham/settings.json`(与 `loadDisabledMcpServers` 同范式);
- 键形如 `"reviewGate": { "enabled": false, "maxRounds": 3 }`;
- 默认 `{ enabled: true, maxRounds: 2 }`;`maxRounds` 夹到 `[1, 5]`;
- 文件损坏/类型不对 ⇒ 返回默认值,不抛(启动路径)。

用户级 only 的理由:项目文件不得静默关闭自检(那是放宽)。

### 5.4 装配

- `src/index.tsx`:`engine.setReviewGate({ ...loadReviewGateConfig(), cwd: process.cwd(), runner: createReviewRunner({...}) })`
- `src/daemon/engine-capabilities.ts` 的 `wireDaemonEngine`:`cwd` 用 `opts.cwd`;registry 用 `opts.registry`;tools/permission/services 从 `engine.getTools()/getPermission()/getSubAgentServices()` 取。
- 两个入口都调同一个 setter ⇒ 对等守卫自动满足。
- `SubAgentOptions` 增加中性的 `cwd?: string`(只决定工具执行目录,**不**进入 worktree/信任分支);`worktreePath` 语义不变。不能复用 `worktreePath` 传会话 cwd:daemon 下它会给会话目录写一条 workspace-trust 记录,改变之后该项目 hooks 是否被信任。`execCwd` 的取值顺序:`options.cwd || options.worktreePath || process.cwd()`。

### 5.5 已知边界(如实记录)

- 写入识别覆盖:主引擎与子代理两条路径上的 Write/Edit/NotebookEdit,以及 `extractBashFileAccess` 能解析的 Bash 重定向/`tee`/`sed -i`;`context: fork` 技能与 workflow `agent()` 通过继承 `toolContext` 计入;MCP 工具与纯外部进程的写入不触发闸门。
- daemon 的工具仍按进程 cwd 执行(`Engine.executeTool` 的 `resolveExistingCwd()`),而 reviewer 按**会话 cwd** 读盘 —— 两者不同时 reviewer 可能读不到本轮写入。这是既有的 daemon 工具 cwd 缺口,不在本设计范围内,另行跟踪。
- reviewer 与作者同模型,可能产生假阳性;`maxRounds` 封顶,第 2 轮会带上上一轮 findings 与作者说明复核,仍 FAIL 则预算耗尽后放行。
- reviewer 是**纯只读**(Read/Grep/Glob,`plan` 模式),不能执行命令;findings 里的复现步骤是建议,未被闸门验证。
- 评审 PASS **不**登记 `merge-gate` 的 `reviewLedger`:合并门禁仍只认 `code-review`/`self-review`/`security-review`。收尾闸门与合并门禁是两个概念,刻意不互相顶替。
- daemon 在引擎创建时读取配置,修改 `settings.json` 需重启 daemon(与现有 skills/hooks 缓存同)。
- 成本:每个写文件的轮次最多 `maxRounds` 次额外模型调用;reviewer 自身 `maxTurns=8`。

## 6. 测试计划

- `test/core/review-gate.test.ts`:verdict 解析(PASS / FAIL / 大小写 / 缺失);prompt 含需求、文件清单;round > 1 携带上一轮 findings 与作者说明。
- `test/core/engine-review-gate.test.ts`(注入 fake runner,不碰 provider):
  1. 关闭 ⇒ 不调用;
  2. 开启但本轮无写入 ⇒ 不调用;
  3. PASS ⇒ 只调用一次、不阻塞;
  4. FAIL → 修复 → PASS ⇒ 调用两次、注入一次 block;
  5. FAIL 连续 ⇒ 达 `maxRounds` 后告警放行;
  6. runner 抛错 ⇒ 告警放行,且不重复调用;
  7. `roundsLeft <= 0` 时 FAIL ⇒ 只出 warning、不阻塞;
  8. 取消信号 ⇒ runner 收到 `signal`,abort 后按 error 放行。
- `test/agent/sub-agent-write-tap.test.ts`(双路径):主引擎 Write 与子代理内 Write 都进入同一个写入计数;漏接任一条即红(与遥测双路径计数同一形态)。
- `test/agent/sub-agent-cwd.test.ts`:新增的 `cwd` 选项决定执行目录,且**不**产生 workspace-trust 记录;`worktreePath` 分支行为不变。
- `test/config/review-gate-loader.test.ts`:默认值、`enabled:false`、`maxRounds` 夹取、项目级键被忽略、坏文件不抛。
- 对等守卫:`daemon-capability-parity` 会枚举新 setter,两入口已接 ⇒ 自动绿。
- 全量 `pnpm -r typecheck`、`pnpm lint`、`cd apps/cli && pnpm test`;新增用例数同批回填 CLAUDE.md 的活数字。

## 7. 发布与回滚

- 默认开启即行为变更;回滚 = 用户级 `settings.json` 写 `"reviewGate": { "enabled": false }`,不需要发版。
- 本设计不 bump 版本号;是否发布由用户另行决定。

## 8. 留给实现者的决定

- reviewer 提示词的具体措辞与长度;
- findings 注入上限(倾向复用 `capHookContext` 的 4k 上限);
- 评审开始时是否显示一行状态(当前方案:只在 FAIL/预算/错误时产生 warning)。
