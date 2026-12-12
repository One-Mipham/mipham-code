# 设计：CRSI 试用期的仪器钉住（模型 + 任务电池）

> **日期**：2026-12-12
> **状态**：已实现（未提交）
> **上游**：`2026-11-20-crsi-eval-governance-design.md` 的试用期观察窗
> **外部参照**：Anthropic Institute Working Paper 2026-04《Recursive Self-Improvement
> and the Pace of AI Progress》§7 的测量纪律 —— 指数构成变化后，前后读数不可比。
> **只借判据，不借数字**（该文的宏观参数估计不适用于本仓的 17 题电池）。

## 一、问题

`ProbationRecord` 的 `baselineScores` 在**合并时**采集，`checks` 是**之后**多轮重测。
此前记录里没有仪器身份：观察窗内切换过 active model、或任务电池加过题 / 改过题面，
`mean(checks) − mean(baselineScores)` 就会把「换仪器」记成 `improved` / `regressed`。
这与 SIM 模型轴的既有纪律不一致（`improvement-track.ts` 只比两边都已知的轴）。

## 二、已选方案

| 落点 | 内容                                                                                                                                                                                            |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 记录 | `ProbationRecord` 增加 `model?` 与 `batteryDigest?`（合并时的仪器身份）                                                                                                                         |
| 摘要 | `performanceBatteryDigest()`：`sha256(JSON.stringify(任务电池 JSON))` 前 16 位。取自**打包进二进制的 JSON**，测什么就记什么                                                                     |
| 结算 | `settleProbation(skill, score, instrument?)`：任一条**两边都已知**的轴不等 ⇒ 窗口**立即**作废，`invalidated` 落 `model-changed` / `battery-changed` / `model-and-battery-changed`，不出 verdict |
| 形态 | 作废 ≠ `inconclusive`：前者是「前后不是同一台仪器」，后者是「同一台仪器没测出效果」                                                                                                             |
| 呈现 | `/crsi stats` 与 `/crsi bench` 明说作废原因；不打印 `git revert` 建议                                                                                                                           |

## 三、判据

- 缺一侧（旧记录 / 挂载了不暴露模型的 `ctx.llm`）⇒ 该轴**不可比**，不当成不同。
  与 `improvement-track` 的 SIM 模型轴同一条尺子。
- 作废后窗口关闭：后续重测返回 `null`，不再接续读数（作废那次保留在 `checks` 里作为依据）。
- 所有字段只记录 / 只作废，**不改变任何奖赏闸或合并闸**。

## 四、非目标

- 不把 `model` / `batteryDigest` 放进改进判定（`verdict` / `minEffect` 不看它们）。
- 不做跨模型的自动重新基线 —— 换模型后重开窗由人显式发起。
- 不改捕获率的题级重采样、sealed 池与 40 条机制契约。

## 五、已知边界

- 电池摘要对**任何**题变化都敏感（含与某 skill 无关的题）⇒ 会保守地作废其他 skill
  的在途窗口。这是刻意选择：加题本就改变捕获率分母，旧读数不可与新读数直接比较。
- 摘要覆盖不到**运行环境**（`bun` 版本、超时阈值、温度等）；这些仍不在仪器身份里。
- `noInstrument` 记录不参与比较（它本来就没有基线）。

## 六、测试

- `test/core/probation.test.ts`：模型变 / 电池变 / 双变 / 同仪器照常结算 /
  旧记录未知轴不误伤 / 作废窗口不接续 / stats 文案。
- `test/ui/crsi-bench-capture.test.ts`：bench 把当轮仪器交给观察窗；作废时明说而非「观察中」。
- `test/ui/crsi-probation-instrument.test.ts`：手工 modify 的开窗落点；
  挂载自定义 `llm` 时模型记缺席，不拿注册表冒充。
