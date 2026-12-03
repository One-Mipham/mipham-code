# 项目验证基线（观察式）设计

> 状态：待批准（2026-12-03）
> 上游分析：收尾评审闸门已落地；本设计补它的机械盲区
> 关联：`docs/superpowers/specs/2026-12-03-review-gate-design.md`

## 1. 意图与为什么

收尾评审闸门的 reviewer 是**只读**的，它能读代码、找逻辑缺陷，但无法知道
`cargo fmt --check` / `tsc --noEmit` / `pytest` 这类**机械检查到底跑没跑**。
csvstat 会话的事故形态是：`cargo fmt` 一次都没跑，而最终答复写「全部验证通过」。

本设计加一道**观察式**验证基线：

1. 从 cwd 的清单文件识别项目类型，得出该项目的基线检查清单；
2. 记录**本轮实际执行过的命令**（只观察，不执行）；
3. 写码轮次收尾时，把「已跑 / 未跑」摊开；有未跑项就阻塞**一轮**，
   要求作者要么去跑，要么在最终答复里明写「未验证」；
4. 未跑项随评审请求一起交给 reviewer，作为已知缺口。

**为什么不自动跑**：引擎执行 `npm test` / `cargo clippy` / `eslint` 等于绕过权限层
运行仓库自带代码（test 脚本、`build.rs`、eslint config 都可执行）。这是
security-sensitive 的边界，本设计**不新开执行面**。

## 2. 目标

- 零配置：无需项目声明，从 `Cargo.toml` / `package.json` / `pyproject.toml` / `go.mod` 推导。
- 只读探测：清单检测与命令比对都不执行项目代码；读失败一律静默跳过（fail-open）。
- 双路径同源：主引擎与子代理（含 fork 技能、workflow agent）执行的 Bash 都计入本轮。
- 一轮封顶：每轮最多阻塞一次；预算耗尽只告警。
- 与评审闸门同触发条件：仅当本轮**写了该项目的源码文件**时启用。

## 3. 非目标

- 不执行任何检查命令，不解析命令输出内容，不验证退出码的真实性（只记工具结果的成败）。
- 不解析最终答复里是否真的写了收据（收据是提示词要求，不是机械判定）。
- 不做 monorepo 子项目递归探测（只看 cwd 顶层清单）。
- 不覆盖 MCP 工具或外部进程里的命令。
- 不替代评审闸门；两者串行，基线在前。

## 4. 基线的形状

### 4.1 项目类型与清单

| 清单文件         | 类型   | 期望检查（匹配命令）                                                                                                                                             |
| ---------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Cargo.toml`     | rust   | `cargo fmt ... --check`；`cargo clippy`；`cargo test`                                                                                                            |
| `package.json`   | node   | 读取 `scripts`，按名字取：`test`、`lint`、`typecheck`/`tsc --noEmit`、`format:check`/`format`；命令前缀取锁文件对应者（pnpm/npm/yarn/bun），缺锁文件用 `npm run` |
| `pyproject.toml` | python | `ruff check`；`ruff format --check`；`pytest`                                                                                                                    |
| `go.mod`         | go     | `gofmt -l`；`go vet`；`go test`                                                                                                                                  |

- 「已跑」判定按**命令段前缀匹配**，不是子串匹配：
  1. 先把命令行按 `&&` / `||` / `;` / `|` 切成段（`cd apps/cli && pnpm test` 的第二段是 `pnpm test`）；
  2. 每段按空白分词；期望检查是一组**前缀 token**（如 `cargo fmt`），段首 token 必须逐字相同；
  3. 需要标志位的检查（`cargo fmt ... --check`、`tsc ... --noEmit`、`gofmt ... -l`）还要求该标志出现在段内；
  4. 段内含 `--help` / `-h` 的不算已跑（`pnpm test --help` 不执行测试）；
  5. 不做大小写折叠 —— 命令区分大小写。
     这样 `echo cargo test`、`grep 'cargo test'` 不会误判为已跑；`pnpm -r test` 也不会被当成
     子包脚本 `pnpm test` 的证明（方向是**多问一次**，不是静默放过）。
     `package.json` 的脚本形式接受 `${runner} <script>` 与 `${runner} run <script>` 两种，
     runner 由锁文件决定（pnpm-lock.yaml / package-lock.json / yarn.lock / bun.lockb，缺省 npm）。
- 同一次命令无论成败都记为「已跑」，成败作为读数保留；失败是作者要处理的信息，
  不是「没跑」。
- **时序**：一次命令只有在**最近一次源码写入之后**执行，才算覆盖对应检查；更早的运行标为
  `stale`（列在摘要里，但不计入覆盖）。先跑测试再改代码的常见顺序不能算作对最终状态的验证。
- 项目里不存在对应工具链（`package.json` 没有 lint 脚本）时，该项不进清单。

### 4.2 触发条件

- 本轮 `turnWrites` 非空，且至少一个写入路径的扩展名属于该类型的源码集合
  （rust `.rs`；node `.ts/.tsx/.js/.jsx/.mjs/.cjs`；python `.py`；go `.go`）。
- 只改 README/配置的轮次不触发。

### 4.3 收尾行为（stopCheck 第四来源）

顺序：用户 Stop 钩子 → **验证基线** → 评审闸门 → 数字判定。

- 有未跑项且本轮尚未因基线阻塞过：`block` 一次，原因文本列出
  「已跑（含成败）」与「未跑」，并要求最终答复按「已验证 / 未验证」两栏呈现；
  同时把同一份摘要作为 `systemMessage` 展示给用户。
- 再次收尾时不再阻塞（一轮一次），未跑项进入评审请求。
- `roundsLeft <= 0`：只告警，不阻塞（与现有闸门同）。
- 探测或读取异常：静默跳过，不产生任何提示。

### 4.4 与评审闸门的关系

`ReviewRequest` 增加可选字段：

```ts
baseline?: {
  expected: string[]
  ran: { command: string; ok: boolean }[]
  missing: string[]
}
```

`buildReviewPrompt` 渲染该段，并注明：**未运行的检查不得当作已通过**；
reviewer 仍是只读，不执行任何命令。

## 5. 命令记录（双路径）

与写入探针同形态，避免「只接一条路径」：

- `ToolContext` 增加 `onCommand?: (command: string, ok: boolean) => void`。
- 主引擎 `executeTool`：Bash 工具成功/失败后**都**调用（`ok = result.success`）。
- 子代理 `runExecution`：**成功与失败都调用**（放在 `if (result.success)` 之外，
  与写入探针刻意不同 —— 写入只看成功，命令的失败本身就是读数）；fork 技能与
  workflow agent 已继承 `toolContext`，自动覆盖。
- 引擎维护 `turnCommands: {command, ok}[]`，与 `reviewWriteOps` 同批重置；
  `reviewTurnGeneration` 同样约束迟到的命令回调。

命令提取放在新文件 `src/core/command-taps.ts` 的 `commandFor(toolName, params)`，
只认 `Bash` 的 `command` 字段；其余工具返回 `undefined`。

## 6. 配置

- 用户级 `settings.json`：`verification: { enabled?: boolean }`，默认 **开**；
  setter 形如 `setVerificationBaseline({ enabled, cwd: string | (() => string) })`，
  `cwd` 在探测时求值（CLI 传 `() => process.cwd()`，`/cd` 后跟着走；daemon 传
  会话 cwd 字符串，与 reviewer 一致）。
  项目级同键被忽略（与 `reviewGate` 同策略：仓库不能关掉自检）。
- 不需要自定义命令清单（那属于已否决的「完整可配置执行」方案）。
- 加载器 `loadVerificationConfig()` 与 `loadReviewGateConfig()` 同形态：
  读用户级、坏文件回落默认、不抛。

## 7. 新文件与改动点

| 文件                                                  | 责任                                                                                                                 |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `src/core/verification-baseline.ts`（新）             | 项目探测、清单推导、命令匹配、摘要生成                                                                               |
| `src/core/command-taps.ts`（新）                      | `commandFor()`：从工具调用提取命令                                                                                   |
| `src/core/engine.ts`                                  | `turnCommands` 状态、Bash 漏斗记录、`stopCheck` 第四来源、`setVerificationConfig`、`getToolContext` 增加 `onCommand` |
| `src/agent/sub-agent.ts`                              | 子代理成功执行后回调 `onCommand`                                                                                     |
| `src/shared/types.ts`                                 | `ToolContext.onCommand?`                                                                                             |
| `src/core/review-gate.ts`                             | `ReviewRequest.baseline?` + 提示词渲染                                                                               |
| `src/config/loader.ts`                                | `loadVerificationConfig()`                                                                                           |
| `src/index.tsx` / `src/daemon/engine-capabilities.ts` | 装配（对等守卫要求两处）                                                                                             |
| `i18n-core/locales/{en-US,zh-CN}.json`                | 阻塞原因与告警文案                                                                                                   |

## 8. 测试计划

- `test/core/verification-baseline.test.ts`：四种清单的探测与清单推导；缺失脚本不入清单；
  命令匹配：`cargo fmt --all -- --check` 算、`cd apps/cli && pnpm test` 算、
  `echo cargo test` / `grep 'cargo test'` / `pnpm test --help` / `pnpm -r test` 不算；
  最近一次源码写入之前的运行标 `stale` 且不计覆盖；源码扩展名触发过滤；只读轮次不触发。
- `test/agent/sub-agent-command-tap.test.ts`：子代理内 Bash 计入（与写入探针同形态）。
- `test/core/engine-verification.test.ts`（fake runner，不碰 provider）：
  未跑 → 阻塞一次并带两项清单；再次收尾不再阻塞；跑齐 → 不阻塞；
  `roundsLeft <= 0` → 只告警；探测异常 → 静默；未跑项进入 `ReviewRequest.baseline`。
- `test/config/verification-loader.test.ts`：默认开、`enabled:false`、项目级忽略、坏文件不抛。
- `test/integrity/` 既有对等守卫自动覆盖新 setter。
- 全量套件与活数字同批回填。

## 9. 已知边界

- 「跑了但失败」不算未跑；失败读数进入摘要，修不修由作者/reviewer 判断。
- 命令匹配是段前缀启发式：换别名（`just fmt`、`make lint`）或加宽范围
  （`pnpm -r test`）不会被识别为已跑，会多出一次阻塞提示 —— 噪声方向是
  「多问一次」，不是「静默放过」。已知的残留误判：把检查命令写进另一个命令行
  参数里（如 `bash -c 'cargo test'`）不会被识别，同样只是多问一次。
- 只在 cwd 顶层探测清单；monorepo 子目录里的项目本轮不覆盖。
- 收据的「两栏」是提示词要求，不解析最终答复；闸门只保证「未跑项被摊开」。
- daemon 沿用会话 cwd 探测清单；daemon 工具 cwd 的既有缺口见评审闸门设计 §5.5。
  两者不一致时方向的判定：若会话 cwd 有清单而进程 cwd 没有，结果是**多问一次**
  （检查记录对不上）；若进程 cwd 有清单而会话 cwd 没有，基线不启用 —— 与评审闸门
  相同的已知边界，根因在 daemon 工具 cwd，不在这条基线。

## 10. 回滚

默认开启即行为变更；用户级 `settings.json` 写 `"verification": { "enabled": false }`
即可关闭，不需要发版。本设计不 bump 版本号。
