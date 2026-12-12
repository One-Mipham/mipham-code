# 设计：CRSI 弱链接仪表化 + 确定性「选择/判断」任务

> **日期**：2026-12-12
> **状态**：待批准
> **上游**：`2026-11-20-crsi-eval-governance-design.md`（捕获率 / sealed / 试用期）；
> `2026-12-12-crsi-probation-instrument-pinning-design.md`（电池摘要）
> **外部参照**：Anthropic Institute Working Paper 2026-04《Recursive Self-Improvement
> and the Pace of AI Progress》§5（弱链接决定长期上限）与 §8（evals 偏向可验证域）。
> **只借判据，不借数字**；不引入该文的宏观参数估计。

## 一、意图

现有 17 道 gate/sealed 题**全部**是 `category: 'test-driven'` 的编码生成题。
`/crsi bench` 因此只能回答「生成得对不对」，看不见 CRSI 闭环里最像「研究品味」
的那一环：**在两个都过得去眼的修复里选对那个不破坏不变量的**。

论文 §5 的弱链接（θ）给出可操作的判据：长期改进由**最难改进的任务**封顶，
而资源会天然流向容易进步的可验证任务。我们要做的不是复刻宏观模型，而是把
「最容易进步」与「最可能被落下」的两类任务放进**同一条测量链**，让读数自己说话。

## 二、目标 / 非目标 / 反目标

**目标**

1. 任务电池支持第二种题型 `select`（选择题）：确定性判定，无 LLM 裁判。
2. `/crsi bench --capture` 增加**按类别**的捕获率表（含重采样区间）。
3. 弱链接只作为**读数**：给出「哪一类最低」，并在样本不足时明说不可判定。
4. 首批 3 道判断题绑定到现有 skill，自动进入 bench / 改进轨 / 试用期同一条链。

**非目标**

- 不改捕获率公式、sealed 语义、40 条机制契约、改进判定的 `verdict` / `minEffect`。
- 不加新 slash 命令；读数长在 `/crsi bench` 里。
- 不把判断题放进 sealed（留出集语义不同，见 §九）。
- 不做跨类别加权总分 —— 那会把「弱链接」藏回一个聚合数里。

**反目标（技术上跑通也算失败）**

- 选择题用 LLM 当裁判，或接受自由文本评分。
- 猜中率被当成能力：没有 off 臂 / 没标 n / 没写「样本不足」的表。
- 类别表影响任何闸门、试用期裁定或合并决定。
- 两个候选里有一个明显荒谬（没有判断价值），或两个都过隐藏套件（真值不唯一）。

## 三、现状与约束（已核）

- `PerformanceTask`：`{ id, category, prompt, testCode, skill?, oracleCode, split? }`；
  `category` 目前是 `'test-driven' | 'bug-fix'`，`bug-fix` 尚无题。
- 三条消费路径都按 `t.skill` 取题：
  `capture-measure.ts` 按 `skill === name && split === 'gate'`；
  `runTaskPerformance` 的旧参数 `skill` 按名字过滤；
  `measureSkillDeltaRepeated` 按解析出的 skill 名过滤。
  ⇒ **判断题只要打 skill 标签，就自动进入这三条链**，不需要新编排。
- 捕获率是纯算术（`capture-rate.ts`）：每题每臂 0–100，`(on−off)/(100−off)`，
  题级重采样 CI，`null ≠ 0`。
- `judgeGeneratedCode(testCode, solution)` 写临时目录跑 `bun test`，是唯一判定器。
- 电池守卫 `test/integrity/task-battery.test.ts` 冻结题数 / 分组 / 每题
  `oracleCode` 过冻结测试。
- 合并后仪器钉住（前一设计）：电池内容一变，`batteryDigest` 变 ⇒ 在途试用期
  窗口作废。**本设计加题会触发它，这是刻意的一致性，不是回归。**

## 四、方案（已选 A）

| 方案          | 做法                                                                      | 否决 / 采纳理由                                                                   |
| ------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **A（采纳）** | 扩展现有任务模型为判别联合；选择题复用同一 off/on/oracle 三臂与捕获率公式 | 只有它是**同一条测量链**：skill 改动在两类任务上都出 before/after，弱链接才可比较 |
| B             | 独立判断电池 + `/crsi judge`                                              | 风险低，但 skill 改动不会自动在判断类上做前后测，弱链接只能当旁证                 |
| C             | 只加类别报告                                                              | 现有 17 题一个类别，表里只有一行，等于没仪表化                                    |

## 五、设计

### 5.1 任务模型

`PerformanceTask` 变为判别联合，**缺省 `kind` 即 `'generate'`**（旧 JSON 零改动）：

```ts
interface GenerateTask {
  kind?: 'generate'
  id: string
  category: 'test-driven' | 'bug-fix'
  prompt: string
  testCode: string
  oracleCode: string
  skill?: string
  split?: 'gate' | 'sealed'
}

interface SelectTask {
  kind: 'select'
  id: string
  category: 'judgment'
  /** 题面（不渲染测试与候选；渲染由 renderTaskPrompt 统一做）。 */
  prompt: string
  /** 给模型看的复现测试：**所有**候选都必须能过它。 */
  visibleTestCode: string
  /** 隐藏套件：**恰好一个**候选能过。永不进提示词。 */
  testCode: string
  options: Array<{ label: string; code: string }>
  /** 过隐藏套件的那个 label —— 真值。 */
  correct: string
  skill?: string
  split?: 'gate' | 'sealed'
}

type PerformanceTask = GenerateTask | SelectTask
```

`PerformanceTaskCategory` 增加 `'judgment'`。类别是**任务域**（考什么），`kind` 是
**执行形态**（怎么判），两者不合并。

### 5.2 渲染与判定（确定性）

- `renderTaskPrompt(task)`：generate 返回 `prompt`；select 返回
  `prompt + 复现测试 + 候选（A/B…）+「只输出正确候选的字母，不要解释」`。
  **`testCode`（隐藏套件）永不渲染。**
- `parseSelection(text, labels)`：trim 后找**唯一**一个独立出现的 label 字符
  （容忍 `A.`、`答案：A`；`AB` 这种多字母 ⇒ `null`，不猜第一个）。
  `null` ⇒ 判错（内容失败），不是仪器故障。
- `judgeTaskAnswer(task, text)`：
  - generate → `judgeGeneratedCode(task.testCode, text)`；
  - select → `parseSelection(...) === task.correct`。
- `taskOraclePasses(task)`：
  - generate → `judgeGeneratedCode(testCode, oracleCode).passed`；
  - select → `judgeGeneratedCode(testCode, correct 选项的 code).passed`。
- 空答案闸：select 的空文本解析必为 `null` ⇒ 永远不能通过；`countEmptySolutionPasses`
  跳过 select（守卫另测 `parseSelection('') === null`）。
- **失败详情不得携带答案 key**：select 判错时 `TaskPerformanceResult.detail` 固定为
  `未选中正确候选` —— 不写「选了哪个」，也不写正确 label。原因：`detail` 会进
  `composeFailureDigest`、落改进台账，并被 `/crsi propose --prose` 注入提议者提示词；
  把答案 key 交给同一个将被该电池评分的模型，等于让 on 臂自抬。
  **边界**：电池 JSON 本身在仓库里（gate 题本就可见），本规则守的是**提示词注入**
  这条通路，不是仓库读取权限。

### 5.3 运行器

`runTaskPerformance` 每题的 `collectGeneratedCode(llm, renderTaskPrompt(task), systemPrompt)`
之后改走 `judgeTaskAnswer`；`description` 仍取 `task.prompt`（题面，不把候选灌进报告），
select 的 `detail` 走 §5.2 的不透明规则。
`truncated` / `uncertain` / `measurable` / failure composition 的现有语义一律不变：
选错 = `wrong`，截断 = `truncated`，零文本零 usage = `uncertain`。

### 5.4 按类别读数（弱链接表）

纯函数 `computeCaptureByCategory(tasks, offResults, onResults)`：

1. 用 `perTaskValue` 把两臂摊成每题 0–100；
2. 按 `task.category` 分组，组内复用 `computeCapture`（同一重采样）；
3. 返回每类 `{ category, n, tasksTotal, offMean, onMean, capture }`。
   **`n` = 可计配对题数（`capture.tasksUsed`），不是组内题数**；表里同时显示
   `可计/组内`（如 `2/3`）。no-headroom / 配对剔除的题不冒充样本。

`/crsi bench --capture` 在总捕获率之后打印：

```text
### 按类别（弱链接读数）
| 类别        | 可计/组内 | off  | on   | 捕获率 | 95% CI      |
| test-driven | 6/6       | 40.0 | 70.0 | 50.0%  | 20.0%–80.0% |
| judgment    | 2/2       | 50.0 | 75.0 | 50.0%  | 0.0%–100.0% |
读数最低：judgment 与 test-driven 并列 50.0%（可计 6 与 2）——
样本不足，**不作弱链接结论**；只作读数，不进裁决。
```

判定纪律：

- **整轮无效 ⇒ 不出表**：`oraclePassed === false`、正对照不为 0、或任一臂有不可测运行
  时，类别表与总捕获率同命运 —— 只打一行「类别表随整轮作废（原因同上）」，
  不展示任何类别率（复用 `--capture` 既有的三条前提旗标）。
- 任一类 `capture.rate === null`（无 headroom / 全被剔除）⇒ 明说「该类不可读」，
  **不出任何最低/弱链接结论**；
- **全部**类别的可计 `n ≥ 5` ⇒ 允许把读数最低的一类称为「弱链接（读数）」；
  任一类 `n < 5` ⇒ 仍显示「读数最低：X（可计 n=…）」与全部表格，但整句降级为
  「样本不足，不作弱链接结论」；
- 永不打印单一加权总分，也永不把表喂给 `verdict` / 闸门。

### 5.5 首批 3 题（seed）

全部 `split: 'gate'`，2 个候选（猜中率 50%，由 off 臂/捕获率吸收），label 平衡
（正确项至少覆盖 A 与 B 各一次，守卫机械检查）：

| id                           | skill       | 考什么（真值判据）                                                                                                                      |
| ---------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `perf-judge-unique-rename`   | safe-coding | 两候选都过复现测试；只有「保留输入中的名字」那个过隐藏边界 `['a','a_2','a'] → ['a','a_2','a_3']`、`['x','x','x_2'] → ['x','x_3','x_2']` |
| `perf-judge-dual-render`     | safe-coding | 两候选都过单列复现；只有「text 从 json 派生」那个在多列、列名含数字时两种表示一致                                                       |
| `perf-judge-throw-not-clamp` | tdd         | 两候选都过 `"42" → 42`；只有「非法输入抛错」那个过隐藏套件（`"abc"` / `"0"` / `"-3"`），静默钳制判错                                    |

这三题直接复用 2026-12-03 的缺陷不变量（唯一性、双表示、禁止静默修正）。

### 5.6 守卫与计数

`task-battery.test.ts` 扩展为**按 kind 分派**：

- generate：维持 `oracleCode` 必填且过冻结测试；
- select：label 唯一、`correct ∈ options`、**所有**候选过 `visibleTestCode`、
  **恰好一个**候选过 `testCode`、且它就是 `correct`；
- select 的 **label 可判性**：`judgeTaskAnswer(t, t.correct)` 必须通过、
  错误 label 必须被拒、所有 label 是单个 `A–Z`。oracle 直接比 label，
  而模型作答要过 `parseSelection` —— 两者不一致时（小写 / 非 ASCII / 多字母
  label）整轮照样「有效」，judgment 类别却每次作答都被判错。此判据配一条
  **正对照**：小写 label 的毒题 oracle 仍绿、判题全错，守卫必须拒绝它；
- 正确 label 分布：至少各出现一次（防止全部答案都是 A）；
- 题数 / 分组更新：17 → 20（gate 14 → 17，sealed 3 不变）；
  `safe-coding 7 → 9`、`tdd 5 → 6`、`untagged 5`。

## 六、代价与边界

- **捕获率分母变了**：加 3 题后，旧捕获率读数不可与新读数直接比较（与
  2026-12-03 加两题同一条代价）。`batteryDigest` 变 ⇒ 在途试用期作废（#1 会显示原因）。
- **token 成本上升**：每道判断题的提示词包含复现测试 + 2 份候选；`k=5` 的
  `measureSkillDeltaRepeated` 每题每臂各一次 LLM 调用。只记录在 RSI Tax，不设新上限。
- **统计功效**：每类 n=2–6，CI 会很宽。本设计的产出是「把此前完全看不见的类别
  测出来」，不是「证明弱链接」。任何门禁要等每类 ≥5 题且多轮读数。
- **off 臂可能已高分**：两候选都「看起来对」时，模型可能本来就选得不错；
  headroom 小 ⇒ 捕获率分母小，读数会更诚实，但可能得到 `null`（无率）。
- **候选顺序固定**：靠 label 平衡控制位置偏置，不做每次运行随机化
  （随机化会让真值随运行变化，破坏可复现性）。

## 七、测试计划

- 纯函数：`parseSelection`（容忍格式 / 多字母为 null / 空串为 null）、
  `renderTaskPrompt`（隐藏套件绝不出现）、`computeCaptureByCategory`（分组、
  无 headroom、重采样边界）。
- 运行器：select 题选对 100 / 选错 0 / 空文本 wrong / truncated 不计分；
  generate 题行为逐字不变（回归）。
- 电池守卫：三类分派校验 + 计数 + label 平衡。
- 命令面：`/crsi bench --capture` 出现类别表、`n < 5` 的降级文案、
  无率时的「不可读」文案、整轮无效时不出表；总捕获率与旧行为一致（分类表是纯增量）。
- 泄漏守卫：select 判错的 `detail` 与 `composeFailureDigest` 输出都不含正确 label
  （也不含候选 code）；`renderTaskPrompt` 不含隐藏 `testCode`。
- 仪器：加题后 `performanceBatteryDigest()` 变化；在途试用期作废（复用 #1 的用例路径）。

## 八、实施顺序（供 plan）

1. 类型与渲染 / 判定纯函数（含单测）。
2. 运行器分派 + 空答案闸 + capture oracle 改走 `taskOraclePasses`。
3. `computeCaptureByCategory` + bench 类别表（含降级文案）。
4. 3 道 seed 题 + 电池守卫扩展 + 计数回填（CLAUDE.md）。
5. 全量套件 / typecheck / lint / format / integrity。

## 九、未采纳

- **判断题放 sealed**：sealed 的语义是「永不进裁定、只当过拟合旁证」；判断题要的是
  「同类前后对比」，两者目的不同，混在一起会让 sealed 读数失去单义。
- **LLM 裁判**：判断题的真值由冻结测试机械给出，引入裁判只会把确定性换成自评分。
- **跨类别加权总分**：会重新掩盖弱链接；表就是结论的形态。
- **三候选以上**：降低猜中率但拉长提示词；先用 2 候选 + off 臂校正，等题池稳定再评估。
