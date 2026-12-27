# CRSI Lessons

本文件由 CRSI producer（`/crsi propose`）自动追加教训。每条教训由 CrsiSandbox 跑全量测试验证、经人类批准后合入。

<!-- CRSI lessons are appended below this line. -->

## security-rule: 命令替换 $() 的 blanket 拦截是误伤

- 建议: 安全规则只拦「具体危险内容」，不拦「合法语法本身」。$() / 反引号命令替换是 Bash 合法特性，其危险内容（curl|sh、base64 -d、python -c、eval、bash -c、source 等）应被具体模式覆盖，而非一棒子拦掉整个语法。
- 严重度: warning
- 生成时间: 2026-08-24
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- `apps/cli/src/tools/exec/bash.ts` 的 `/\$\(/` blanket 拦了 `echo $(pwd)` 等合法命令，会话日志「Pattern matched: \$\(」误伤 ×2
- 修复：删 blanket 拦截，危险内容仍被 curl|sh / base64 -d / python -c / eval 等具体模式扫到（含 $() 内部）
- 同类隐患：`src/security/gate.ts` 的 `SecurityGate.checkBashCommand` 也有同样误伤，一并修

## simplicity: 未要求的功能是负债（违反简洁优先）

- 建议: 不添加未被真实用户要求的功能。每个没人用的功能 = 维护成本 + bug 风险；功能要「用户请它才来」，不是「它挡用户路」。**差异化/创新本身不是加功能的理由**——「为创新而创新、为特色而特色」是同一坑的更隐蔽形态：给没人要的功能披上「我们与众不同」的外衣，最终仍是负债 + bug 温床。
- 严重度: critical
- 生成时间: 2026-08-24
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- vim 模式（2026-08-21 添加）无真实用户需求，主用户（非技术）不使用，却引入 Esc 切换陷阱
- 用户实测「打不出字 / 回车不了 / 冻住」——根因是 Esc 误触 vim 普通/搜索模式
- 修复：整个删除 vim 模式（7 文件 −521 行），输入框回归单一 `>` 提示符
- 6 权限模式里的 auto/dontAsk 两档（2026-08-25 复盘）：为「对标 Claude Code 之外再加特色」而加，非真实需求；`auto` 与 legacy config 字段 `auto` 同名不同义，映射错 → 用户启动即落入「全自动执行」静默改文件。修复：收敛回 Claude Code 的 4 档（default/acceptEdits/plan/bypassPermissions）
- 后续对账（2026-10）：`dontAsk` 确已删除，但 `auto` 后来被重新加回为一等模式——`permission-config.ts` 明说「auto sits between acceptEdits and bypassPermissions — the same rung Claude Code puts it on」。当前实为 **5 档**（`default | acceptEdits | plan | auto | bypassPermissions`，见 `shared/types.ts` 的 `PermissionMode`），非本教训所记的「4 档」——该句已陈旧。

## doc-drift: help 文案必须与实现一致

- 建议: 面向用户的文案（/permissions 输出、占位符、错误提示）必须与真实行为一致。文案漂移比没文案更糟——它误导用户往错误方向排查。
- 严重度: warning
- 生成时间: 2026-08-24
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- `/permissions` 显示旧的 3 级 auto/ask/bypass，与真实 6 模式不符，用户找不到如何授权 bash
- 占位符写「Esc 取消」，但空闲时 Esc 实际切 vim 模式——文案与行为矛盾
- 修复：重写 /permissions 显示真实 6 模式 + Shift+Tab；占位符改「Esc 清空」；拒绝提示补指引

## onboarding: 用户「愣建文件夹」是产品缺引导，非用户错

- 建议: 用户不会自觉走规范流程，产品必须主动引导——检测到空目录/未初始化项目时温和提示 `mipham init`，而非假设用户知道、让用户自己摸索。修根因（补引导入口）优先于怪用户「冷建立文件」。
- 严重度: warning
- 生成时间: 2026-08-25
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 用户「愣建文件夹/冷建立文件」→ 缺项目脚手架：`/init` 被「用户 config」占用（同名不同义），`/setup 1` 只生成 MIPHAM.md 不含 CLAUDE.md/README.md
- 修复：新增 `mipham init` 脚手架（CLAUDE.md/MIPHAM.md/README.md + 可选 git init）+ 空目录启动提示

## reproducibility: 一次性抽取工具必须入库（勿放 /tmp）

- 建议: 任何「一次性」但未来可能复用的工具（PDF 抽取、数据清洗、迁移脚本）都必须固化入库并提交，不能留在 /tmp 或未提交的工作区。工具是「数据的钥匙」——丢了工具等于丢了重做数据的能力。可复现性 = 源数据 + 抽取工具 + 配方三者都进版本控制（大体积源数据可 gitignore，但工具与配方必须入库）。
- 严重度: warning
- 生成时间: 2026-08-26
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 高中课标（20 科）PDF 抽取脚本 2026-08-25 一次性放 /tmp、未入库，事后连同 pdftotext 依赖一起丢失，无法复现抽取
- 义务教育课标（16 科，1829 页图片型 PDF）2026-08-26 被迫从零重建抽取工具：装 pymupdf + pyobjc-Vision、重写 OCR 脚本、排查「无文本层需 OCR」
- 修复：本次把 `extract_pdf_ocr.py` + `extract_dir_ocr.py` 固化进 `backend/scripts/` 并提交，杜绝二次丢失

## research: 调研判断必须先读自身代码库再下结论

- 建议: 对外部项目做「可借鉴点」分析时，声称「我们缺 X」之前必须先读自己的代码库验证是否真的缺。未经验证的判断写进交付报告，等于制造 doc-drift——把「我猜的」当「事实」给用户。
- 严重度: warning
- 生成时间: 2026-08-26
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 本次调研 A 项「启动 digest 回读」：报告称「CRSI 缺启动 digest 回读，值得补」，实际 `instructions.ts` 已实现（loadCrsiLessons + buildCrsiLessonsBlock + crsi-lessons-recall.test.ts 6 个测试）
- 同一会话第二次：默认「/crsi propose 适用」却没读 selectCrsiSignal 的 autoApplicable 过滤（仅 timeout/tool-params），直到读码才发现不匹配

## correctness: 自我纠错必须闭环——发现错误要回改产物，不只写教训

- 建议: 自我纠错不止「发现错误 → 沉淀教训」。发现自己交付的产物（笔记/报告/代码/文档）里有错误时，必须**先回去改掉错误产物本身**，再沉淀教训。教训是给「未来」的防复发机制，但「现在」的错误产物会继续误导读者/用户——只写教训不修产物 = 半成品纠错。
- 严重度: warning
- 生成时间: 2026-08-27
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 2026-08-26 RSI 调研会话：写 wiki 笔记 `rsi-open-source-research.md`，其中 A 项「启动 digest 回读应立即做」错误（`instructions.ts` 早已实现 loadCrsiLessons + buildCrsiLessonsBlock + crsi-lessons-recall.test.ts 6 测试）
- AI 事后读码发现自己错了，commit 了教训 `0039122`（「调研判断必须先读自身代码库」），但没回去把错误笔记的 A 项改掉——错误产物原样留在 wiki，未来读者仍会被误导
- 正确顺序：发现错误 → ① 立即回改错误产物 → ② 沉淀教训防复发（两步都要做，缺一是半成品）

## borrow-analysis: 借鉴外部项目必须同时查许可 + 安全/执行边界

- 建议: 对外部项目做「可借鉴点」分析时，不能只记「机制/架构」，必须同时核查三样：① 许可证（能否抄代码/权重 vs 只能借思想）② 安全/执行边界（它怎么跑不可信代码、隔离强度如何）③ 自身是否真缺（避免声称「我们缺 X」）。三样都查清才可下结论，否则「拿来主义」会踩 CC BY-NC 等许可地雷，或误判安全强度。
- 严重度: warning
- 生成时间: 2026-08-27
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- OpenRSI（FrontisAI）调研：许可证是 **CC BY-NC 4.0（非商用）**，昨晚笔记只标了 HyperAgents 的 CC BY-NC-SA，漏了头号推荐 OpenRSI 的许可——Mipham Code（Apache-2.0 商业）不能抄代码/权重，只能借思想
- OpenRSI 执行隔离：OpenMLE Sandbox = Docker/Podman **断网容器 + 资源/文件系统限制**（OS 级隔离、无 gVisor），自动评分在隔离容器内跑——强度「够用非顶级」
- 可借鉴机制（思想层，不受许可限制）：① 四原子算子（Draft/Improve/Debug/Crossover）→ CRSI producer 补 **Crossover 算子** ②「改进率本身当优化目标」→ CRSI eval 从「分数不退化」升级「改进率不退化」 ③ 可验证任务环境规模化（5758 可执行任务）→ eval harness 扩展方向

## crsi-design: 受约束 vs 无约束自改进——隔离与回滚是安全分水岭

- 建议: 评估自改进系统时，「隔离」与「回滚」是安全的分水岭，比「许可证能否抄」更重要。无约束自改进（in-process exec / 猴子补丁、无沙箱、无快照）即便 MIT 许可可抄实现，也不该抄——那是生产级漏洞的根源。真正值得抄的是「接口层抽象」：把 reward/evaluate 显式化为 `policy → feedback` 接口，让评估器可插拔。
- 严重度: warning
- 生成时间: 2026-08-27
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- Godel_Agent（北大 ArvidYin，**MIT 许可**）：`action_run_code` 用 `exec(code, globals())` + `subprocess.run(shell=True)` **无沙箱**执行；`action_adjust_logic` 用 `exec(compile())` + `setattr` 猴子补丁自修改；**无 snapshot/rollback**，改坏自己只靠 `evolve≥100` 的 `sys.exit(1)` 兜底；`goal_prompt` 明授 "unrestricted access / install external libraries"（可 `pip install` 任意包）
- 对比：OpenRSI（CC BY-NC）有 Docker/Podman 断网容器隔离；CRSI 有 worktree + 全量测试 + diff + approve/reject + PROTECTED_PATHS + 分数不退化闸
- 结论：**MIT 可抄 ≠ 该抄实现**；该抄的是「reward function = policy→feedback」这类接口抽象，落到 CRSI = `/crsi eval` 的 evaluate 抽成 `RewardFn` 接口（wiki 行动清单 D/E 延伸）

## self-eval: 隔离须默认 fail-closed + 自报分数不可信

- 建议: 自改进系统的两条执行安全铁律：① 隔离必须是**默认**且 fail-closed——找不到隔离设施就拒绝执行，不能「opt-in 才隔离、默认裸跑」；② **模型自报的分数不可信**，只能作诊断，父代选择/合入必须靠独立评估（沙箱重跑），不采纳模型自评。
- 严重度: warning
- 生成时间: 2026-08-27
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- OpenRSI（CC BY-NC）源码核实：`run_task_process` 默认 `execution_mode="process"`（宿主机裸跑），`isolated` 是 opt-in——虽有 `test_isolated_mode_never_falls_back` 保证不静默降级，但「默认裸跑」仍是盲点；对比其 isolated 模式加固（`--cap-drop ALL` / `--no-new-privileges` / `--network none` / `--read-only` / `noexec,nosuid tmpfs` / pids·mem·cpu 上限）是认真做的
- OpenRSI `overview.md` 反作弊：模型自报分数默认不作父代选择依据（`trust_model_validation_score=false`）
- 映射 CRSI：CrsiSandbox 已用 worktree 隔离（比容器更保守）、eval harness 已独立评估（分数不退化闸）——本轮价值 = ① 把「隔离默认 fail-closed」显式固化 ② 把「自报分数只作诊断」显式进 eval harness 契约

## eval-rigor: 晋升须统计严谨——因果归因 + 误提升预算 + 最小效应量

- 建议: 自改进的「晋升/固化」不能只靠「整体分数不退化」这一道闸，须统计严谨：① **因果归因**——只有单组件变更（其余全同）才标因果，多组件/替换永不标因果（防「改 A 碰巧 B 变好」）② **误提升预算**——campaign 级 alpha 预留 + 块不相交道，防「试到够多总能过」③ **最小效应量**——置信区间须越过最小效应，而非「分数≥阈值」④ **原子激活**——不可变 manifest + 指针 CAS 替换，读者要么见旧要么见新。
- 严重度: warning
- 生成时间: 2026-08-27
- 来源: 会话复盘（human + Claude Code，手动沉淀）
- 落地: ④ 原子激活已实现（2026-09-01 `f852214`）——`improvement-track.ts` 台账 `appendImprovement` 走 `atomicWriteFileSync`（temp+rename）、`readImprovements` 坏行跳过不抛、`setPendingVerdict` 由易失内存变量升级为 `pending-verdict.json` 原子 manifest；① ② ③ 早由同文件落地（causal / minEffect / Wilson）。

### 证据

- autocontext（Apache-2.0）`docs/context-bundles.md`：晋升八道检查，核心三条——「只有当比较恰好只省略一个 `(kind,key,digest)` 且其余全同时，才转 `causal_attribution.json`；替换/多组件永不标因果」、「campaign 级持久 alpha 预留 + 块不相交道」、「自适应确认置信区间须越过最小效应量」；激活 = 单个 `active.json` 原子指针替换 + compare-and-swap
- 对照 CRSI：`/crsi eval` 冻结 21 契约但用「整体分数不退化」单道闸——缺因果归因、缺误提升预算、缺最小效应量，可逐条补强（延伸 blastRadius 教训 + wiki 行动 D）
- kernel-evolution 补一句：「独立 primary/confirmation + per-case floor，不用一个聚合分掩盖某工作负载失败」

## boundary: 自改进边界 ≠ 执行安全，语义边界优于路径黑名单

- 建议: 评估自改进系统要把「自改进边界」和「执行安全」分开看，二者可独立强弱——一个项目可能「自改进保守、执行裸跑」。自改进边界用**语义**划分（「不可变基础 prompt」vs「可编辑补充状态」）比路径黑名单更清晰、更不易漏。
- 严重度: warning
- 生成时间: 2026-08-27
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- prime-agent（MIT）`refinement.ts`：base system prompt「immutable and MUST NOT be rewritten」、只改 harness 状态、Never edit source files directly、快照 rollback——自改进边界保守 ✅；但 README 明说「用用户权限执行模型生成 Python/命令，worker/kernel 是**生命周期**隔离、**不是安全沙箱**」——执行安全裸跑 ❌。两层独立，之前 wiki 把「更保守」误写成「更安全」
- `/refine` 要求每条 edit 附 scope metadata「帮助未来 review 理解预期 blast radius」——CRSI `blastRadius` 闸门的真实产品实现，验证 2.17.0 方向
- 映射 CRSI：`crsi-sandbox.ts` 的 `PROTECTED_PATHS` 是路径黑名单，可改为显式「immutable base」语义清单

## learning: 失败先分类再学习 + 自改进只路由不禁用

- 建议: 自改进系统的学习必须两步：① **失败先分类**——学习前先判「可恢复/环境性/用户驱动 vs 真缺陷」，可恢复失败只记录、不进成功率分母，否则会把成功率拉低、诱导系统误杀能用的能力；② **只路由、不禁用**——固化规则时加语义护栏，拒绝「禁用某内置能力」的 blanket 规则，强制改写成「prefer X over Y」。
- 严重度: warning
- 生成时间: 2026-08-27
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- opencrabs（MIT）`feedback_policy.rs` `is_recoverable_tool_failure`：stale-hash 重试 / channel 未连接 / bash 环境性失败 ≠ 工具缺陷，若混入成功率会「拖着 RSI 禁用能用的工具」（#236 把 hashline_edit 升级成 blanket DO NOT USE）
- `self_improve_guards.rs` `bans_builtin_tool`：语义精确拒绝「禁用内置工具」规则（区分禁用对象 / 推荐替代 / 非工具），强制「路由」
- 映射 CRSI：producer 固化规则（`crsi-managed-rules.ts`）有同样风险——可加 ① 失败分类（SIS/EffectivenessTracker 学习前先判可恢复性）② 禁用护栏（拒绝「禁用某能力」规则，只许路由）

## borrow-landing: 教训≠实现——借鉴调研须「落地对账」，别把「记了该做」当成「写了代码」

- 建议: 对外部项目做「可借鉴点」调研后，产出必须显式对账三态：① **已写代码**（文件 + 行数）② **只记了教训**（markdown，未实现）③ **仍是待办**（教训里列「可借鉴」但没动工）。三者混进一个「已落地/已实现」清单，会把「记下了该做 X」误读成「X 已实现」——教训是「意图」，代码是「交付」，边界必须钉死。
- 严重度: warning
- 生成时间: 2026-08-27
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 2026-08-26 RSI 五家调研（OpenRSI / opencrabs / autocontext / prime-agent / Godel_Agent）→ 产出 6 条教训 + 1 份计划，被误记为「借鉴代码进仓库」
- 实际落地对账：① **代码** = `recoverable-failure.ts`（27 行，open crabs 失败分类）唯一落地；② **教训** = `crsi-lessons.md` 6 条（borrow-analysis / crsi-design / self-eval / eval-rigor / boundary / learning）；③ **待办** = 因果归因、最小效应量、误提升预算、原子激活、语义边界、RewardFn、Crossover（都在教训里列为「可借鉴」，未写代码）
- 事后对账（2026-09-01）：上条「待办」7 项已全部落地 → 因果归因/最小效应量/误提升预算/原子激活 = `improvement-track.ts`（`causal` L66 / `computeMinEffect` / `wilsonInterval` + `improvementSignalStrong` / `atomicWriteFileSync` + `pendingVerdictPath`）；语义边界 = `crsi-sandbox.ts` `PROTECTED_ROLES`；RewardFn = `reward-fn.ts`；Crossover = `crsi-producer.ts` `produceCrossoverProposal`。待办清零。
- 混淆根因：Mipham Code(deepseek) 把 `recoverable-failure.ts` 的「失败分类」错叫「因果归因的第一步」，又把 eval-rigor 教训里「记了该做因果归因」当成「因果归因已实现」——「教训」与「代码」边界不清
- 修复：本教训 + wiki `rsi-open-source-research.md` 补「落地对账」表，钉死「五家 → 6 教训 + 1 文件 + 若干待办」真实状态

## read-first: 回答代码问题前必须先读代码（未读就下结论是禁止的）

- 建议: 回答任何关于本代码库的问题（文件/函数/功能是否存在、如何工作、我们缺什么）前，必须先调 Read/Grep/Glob/graft 读实际代码；凭记忆/命名/静态清单下结论、答错后再认错，是禁止的。这条覆盖一切代码问答，不止调研/借鉴分析。
- 严重度: critical
- 生成时间: 2026-08-28
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- Mipham Code 终端功能测试会话：连续多次草率回答用户代码问题后再认错，未先读代码
- 现有 `research: 调研判断必须先读自身代码库` 教训只覆盖借鉴分析场景，漏出通用代码问答
- 根因：教训是软摘要（低优先级召回），不是顶层硬约束；本次同步在 `instructions.ts` 加系统提示顶层铁律块（Read-Code-First Rule）

## correctness: argv 解析必须做引号感知 tokenize（裸 split 拆散带空格的参数）

- 建议: 用 argv 数组 spawn 子进程时，绝不能 `command.split(/\s+/)` 裸拆——它不做引号解析，`-m "multi word"` 会被拆成多个参数（空格变分隔符、引号变字面字符）。必须用引号感知的 tokenizer（单引号/双引号/反斜杠转义），否则任何带空格的参数（commit message、`--author="John Doe"`、含空格文件名）都会失效。
- 严重度: warning
- 生成时间: 2026-08-29
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- `git.ts:118` 用 `command.split(/\s+/)` 拆 `git commit -m "docs: add ..."` → `-m` 只吃到 `"docs:`，其余词全变 pathspec，报 `pathspec 'add' did not match`
- 根因：`split(/\s+/)` 按空白正则拆分、不做 shell 引号解析；`bash.ts` 走 `bash -c` 交给 shell 解析所以无此 bug，只有 git 工具有
- 修复：新增 `splitCommand()`（单/双引号 + 反斜杠转义），替换裸 split；+6 测试（1 集成捕获 argv + 5 单元），issue #22 关闭

## security-rule: 安全正则须区分「执行」与「描述」——config user.* blanket 误拦说明文本

- 建议: 危险命令正则（`DANGEROUS_GIT_PATTERNS` 等）对**命令字符串**做 blanket 匹配时，无法区分「我正要执行这个命令」vs「我在描述一个例子」（如 issue body / 说明文本里出现 `git config user.name` 字面量）。同一类「把合法描述当危险命令」的过度拦截，与教训 #1（`$()` blanket）同源——安全规则只拦「具体危险动作」，不拦「字面提及」。
- 严重度: warning
- 生成时间: 2026-08-29
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 建 issue #22 时，`gh issue create --body "..."` 里「影响面示例」出现 `git config user.name` 字面量，被 `bash.ts` 引入的 `DANGEROUS_GIT_PATTERNS`（`/\bconfig\s+.*user\./`）误判「身份伪造」拦截
- 根因：`bash.ts` 把针对 git 命令的 `DANGEROUS_GIT_PATTERNS` 应用到**所有** bash 命令文本，`config user.*` 正则命中 body 里的描述性字面量
- 状态：**已修复（2026-09-01 2.28.0）**——`bash.ts` 加 git 前缀门 `/(?:^|[\s;&|])git\s+/`，只对含 `git ` 子命令的文本扫 `DANGEROUS_GIT_PATTERNS`，`gh` 不再扫；`bash.test.ts:156-173` 锁死「`gh issue create --body "git config user.name"` 放行」+「`git config user.name "attacker"` 拦截」

## verify-before-build: 对标外部生态前先核实「标准是否真实存在」+「自身是否已实现」

- 建议: 收到「对标 X / 兼容 X 生态」的需求时，动手写码前必须过三道核实：① **外部标准真实性**——查官方文档/真实生态，确认标准究竟是什么（文件格式、确切文件名、schema），禁止凭命名臆测；② **自身现状**——grep/read/graft 查自己是否已实现，禁止凭印象说「我们缺 X」；③ **目标是否回退**——读目标 CHANGELOG 后续版本段，确认该机制/修复没被 Revert / Changed back；上游自己否定的方案不照抄。缺任一道核实就开发 = 返工。
- 严重度: critical
- 生成时间: 2026-08-31
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 用户要求「兼容 AGENTS.md / SKILLS.md 等生态文件」，Claude 凭臆测发明 SKILLS.md / HOOKS.md / PLUGINS.md / MCP.md 四个 .md「标准」并开发对应读取代码（instructions.ts），用户点破这些 .md 根本不存在——真实生态是 SKILL.md 单文件约定 + settings.json（permissions+hooks）+ plugin.json（.claude-plugin）+ .mcp.json，**全是 JSON 不是 .md**
- 用户再问「是否对标开发 hooks/plugins/MCP 走 JSON」，Claude 凭印象以为「没做」，读码才发现 executeHook（hooks-executor.ts）、loadHookConfigs（hooks-config.ts）、loadMcpJson（loader.ts）、claude-plugin.ts 早已实现——真正缺的只有 loadHookConfigs 零调用点（没接线到 settings.json 读取）
- 双重弯路同一根因：① 未核实外部标准真实性 → 开发了不存在的东西；② 未查自身现状 → 差点从零重复造已存在的轮子
- ③ 的实演（2026-09-04）：Claude Code 2.1.259 加了「Read() deny 规则扩展到 Bash 参数」，2.1.260 直接回退（"Reverted the 2.1.259 change applying Read() deny rules to Bash arguments; it denied `npm run build` under a `Read(./**/build/**)` rule in every mode and made `cd … && grep` prompt even in auto mode"）。Mipham v0.72.0（`7446106`，#52+#44）独立落地了同类 Read→Bash deny 扩展，但范围更保守（只扫 reader/writer 命令白名单 + 重定向，不扫任意参数/选项值），天然避开上游两个假阳性。教训：只读 2.1.259 会以为该机制值得照抄，读到 2.1.260 才知上游自己否掉了它。落地：P0 回归测试锁死 `npm run build` / `cd src && grep foo` 不被 `Read(./**/build/**)` 误拦（permission-rules.test.ts）。
- 判据补充（原建议中的示例已由本证据覆盖）：把「SKILL.md 单文件约定」臆测成「SKILLS.md」、把 settings.json / plugin.json / .mcp.json 臆测成 HOOKS.md / PLUGINS.md / MCP.md，都是命名臆测；上游「加了又回退」= 上游自己否定该方案，照抄只会复刻被否方案。三道核实都没做就直接开发 = 先造空中楼阁再返工。

## security-benchmark: 对标安全漏洞须验证前提——黑名单缺模式 ≠ 有漏洞

- 建议: 对标外部项目的安全修复时，不能「它修了 X 类型漏洞、我黑名单没这个模式 → 我也缺 X」。必须先追「这条命令在自身权限模型里到底走哪条路径」：漏洞成立的前提（如「按内容自动放行看似无害命令」的启发式）在自身架构里是否真的存在。黑名单是「阻断侧」（deny），漏洞通常出在「放行侧」（auto-approve）——只读黑名单、没读放行侧决策流程就下「确认缺失」，是机械套用。白名单 auto-approve + 默认 ask 的架构，漏洞前提天然不成立。
- 严重度: warning
- 生成时间: 2026-09-01
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 对标 Claude Code v2.1.251「Bash 权限自动放行整数 shell 变量算术赋值（OPTIND=1/0、RANDOM=2+2）」：初版只读黑名单 `security/gate.ts:30-38`（4 条 DANGEROUS_BASH_PATTERNS，无算术赋值模式）就断言「确认缺失，建议做」
- 误判根因：未读 Bash 权限决策流程。真相——Bash 默认 `permission: 'ask'`（`bash.ts:313`），唯一「按内容自动放行」路径是 acceptEdits 模式的 `isVerificationCommand`（`permission.ts:17-61`），是**白名单**（L22 排除 shell 元字符 + 只匹配 pnpm test/tsc/git status 等显式命令），`OPTIND=1/0` 不含白名单命令名 → 落到 ask，**无自动放行路径**
- Claude Code 漏洞前提 =「auto mode 黑名单分类器按内容自动放行」；Mipham =「白名单 auto-approve + 默认 ask」，前提不成立 → 结论应为「不适用」而非「确认缺失」
- 修复：对标文档 #1 改「不适用」+ 新增 §三 专项核查 + §附 误判复盘；本条教训固化进 crsi-lessons.md

## causal-memory: Zeva 因果交互记忆——对齐 CRSI + 2 条因果归因深化缺口

- 建议: Zeva（arXiv 2608.30880）核心论点「存 action→state-change 的**因果关系**，而非 observation 片段」对齐 Mipham CRSI 的「不 retrain、只注入」路线，但暴露 2 条「因果归因」可深化的真缺口：① **阶段条件检索**——Zeva 用 phase token 按任务阶段索引记忆，Mipham recall 只有 TF-IDF cosine + category + path，缺「阶段」维度（编码任务天然有 读码→规划→实现→测试→review）② **结构化因果边**——Zeva 显式存 (action, state-change, 方向) 三元组，Mipham 的 `causal: changeSet.length === 1` 是粗布尔，非「哪个改动→哪个效果→哪个方向」的一等对象 ③ 确定性相似度合并——已实现（见证据「已实现」项）。
- 严重度: warning
- 生成时间: 2026-09-01
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- Zeva（清华 AIR + 域变换）三组件：Causal Interaction Extractor（CTE 融合视觉 latent + 动作 + 观测到的状态变化 → phase token + causal signal）、双时标记忆（BIT 近期 attempt 内 + PIM 跨 attempt 相似度合并）、In-Context Policy Injection（phase-conditioned retrieval → Causal Prompt → 注入冻结 diffusion policy 的 full-attention 块）
- 对齐（已覆盖 / 领先）：冻结参数 + 记忆侧学习 = CRSI 核心；自进化随经验提升 = improvement-track（verdict + improvementRate + Wilson CI）；防错误经验积累 = eval harness 33 契约 + 分数不退化闸 + 只拦 regressed（**领先**——这是 Zeva 明列的 open challenge，我们已有确定性格门）；因果归因 = `causal`；合并 = crossover 算子；双时标 = session-log vs memory/lessons
- 不适用（别硬套）：视觉 latent / diffusion policy / full-attention 注入是具身 VLA 实现细节，Mipham 对应物是 prompt 注入（已覆盖）；连续物理状态空间 vs 编码任务离散状态（测试通过/失败、diff）
- 深化方向（2 真缺口，但**无观察痛点、暂不实现**——2026-09-04 决策）：① phase 维度检索键 ② 结构化因果边 (change→effect→方向)。属 borrow-driven 非 pain-driven，按 `simplicity` 教训搁置（「差异化/创新本身不是加功能的理由」）；等真实需求（召回误阶段 / 因果误判）出现再动，接 eval-rigor #11 方向
- 已实现（verify-before-build 复现）：③ 确定性相似度合并——初判为缺口，读码发现 `memory-manager.ts` 早有 `findNearDuplicate`（写时去重，`DEDUP_THRESHOLD` 0.65，同 type 余弦>阈值→合并 union relevance）+ `consolidateAutoMemories`（贪心聚簇 auto-* → lesson-*，`CONSOLIDATE_THRESHOLD` 0.5），都是确定性 cosine 无 LLM。误判根因：把 LESSON 的 LLM crossover 与 MEMORY 的确定性去重混为一谈
- 转帖标题出入（verify-before-build 复现）：转帖写「In-Context Causal Interaction Memory for Embodied Action Generalization」，arXiv 实为「In-Context Causal Learning for Generalizable Embodied Manipulation」——「Causal Interaction Memory」是机制名不是标题

## network-fallback: 网络降级只能靠 CDP，curl/Jina/DuckDuckGo 是伪改进

- 建议: 联网工具（WebFetch/WebSearch）遇网络直连受限（GFW）时，「加 curl/Jina 降级」或「加 DuckDuckGo 免 key 回退」是伪改进——它们同样被墙。唯一可靠通道是用户 Chrome（CDP，web-access skill）。落地应是「失败信号明确提示改用 web-access」，保持模型编排回退，而非工具层硬编码降级（避免耦合 web-access 的 localhost:3456 proxy）。
- 严重度: warning
- 生成时间: 2026-09-02
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 实测本机（2026-09-02）：原生 fetch（WebFetch 用）、curl → raw.githubusercontent.com、curl → r.jina.ai（Jina）均超时（exit 28，GFW 封锁）；唯一成功的是 CDP（用户 Chrome，web-access skill 走 localhost:3456），拿到 604KB changelog
- 结论：DuckDuckGo / Brave / Jina 全是被墙对象，「免 key 回退」与「curl/Jina 降级」在 GFW 环境同样失败，属「改了也没用」
- 落地：WebFetch/WebSearch 失败信号 + 无 key 场景补「建议走 web-access(CDP)」提示（web-fetch.ts / web-search.ts）；不加工具层自动降级，回退决策仍在模型

## tool-fallback-worse-than-primary: 工具回退路径不能比主路径更糟——exit 2（权限）≠ 未安装

- 建议: 工具「主路径失败 → 回退」时，必须区分「主工具未安装」与「主工具报错退出」。rg exit 2（如 macOS 保护目录 `Operation not permitted`）≠ rg 未装，不应路由到更慢的 `find -type f -exec grep` 回退——回退会撞同样的不可读路径、慢一个量级，把「秒级错误」放大成「分钟级超时」。顶层目录（家目录/根目录）搜索是病态输入，应 fail-fast 让模型指定项目目录，而非硬扫。落地：Grep 加 `isTopLevelScope` 守卫 + exit 2 直接返回（find 回退仅留给 `Bun.spawn` 抛 ENOENT）。
- 严重度: warning
- 生成时间: 2026-09-04
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 用户长期反馈「从家目录/子目录启动 Mipham Code，Grep 特别慢、有时 15 分钟无响应」
- 复现：家目录 400GB（Rismed_Ronxin_Capital 295G + Downloads 49G + Library 40G）；`rg "编程助手" ~` 撞 ~/Library 的 macOS 保护目录（Operation not permitted, os error 1）退出 code 2，几秒即退；但 grep.ts 把 exit 2 当「rg 出错」→ 回退 `find -type f -exec grep -Hn {} +`，硬扫 400GB 超过 120s GREP_TIMEOUT_MS 超时；模型拿「超时」原样重扫 → 反复 120s × N = 15 分钟，最终 TURN_TIMEOUT_MS(15min) 兜底掐断（表象「没消息了」）
- 误判根因：`find` 回退本意是「rg 未安装」兜底（`Bun.spawn` 抛 ENOENT 进 catch），却把「rg 安装但 exit 2」也路由进回退（代码里 exit 2 落穿到 find）
- 修复（81da469）：① `isTopLevelScope` 顶层范围 fail-fast ② exit 2 返回部分结果/清晰报错 ③ 修正 symlink 测试 mock（exit 2 → spawn ENOENT）

## code-review-gate: PR 合并前必须 code-review（不能靠「碰巧触发」）

- 建议: 合并 PR 或提交未经 review 的改动前，必须先跑 code-review（`/code-review` 命令或 code-review skill）并处理其发现，不能依赖「用户恰好问起」才被动触发 review。主动 review 是合并流程的固定环节，不是可选步骤。
- 严重度: critical
- 生成时间: 2026-09-05
- 来源: om-1 会话沉淀（human + Claude Code，手动沉淀）

### 证据

- om-1 会话（2026-09-05）：用户问起 PR #3 才顺带触发 code-review → 发现 15 个 bug；若只查 COS 进度、不主动 review，这些修复就走不到
- 教训：review 不应依赖「碰巧触发」，应作为合并前的固定闸门

## correctness: 判断「是否已完成」必须查完整性（size/hash），不能只查存在

- 建议: 判断任务/文件/传输「是否已完成」，必须校验 size / hash 等完整性指标，不能只查「存在」——半截状态是中断的常态，`if exists` 会把截断产物误当完整。
- 严重度: warning
- 生成时间: 2026-09-05
- 来源: om-1 会话沉淀（human + Claude Code，手动沉淀）

### 证据

- om-1 会话：`head_object` 不查 size、截断输出被 `if exists` 当完整、gzip 截断在 `decompress` + `is_tarfile` 两处抛 EOFError
- 教训：中断恢复后判断「已完成」必须核对体积/校验和，而非只看文件/对象是否存在

## diagnosis: 诊断日志必须读到实际执行结果，别停在脚本回显/关键词命中

- 建议: 查 CI/日志判断条件步骤（if/else）的真实结果时，必须读到「实际执行标记」（`> Task :xxx`、`BUILD SUCCESSFUL/FAILED`、`##[error]`、exit code），不能停在关键词命中或脚本回显。GitHub Actions 会先回显整个 run 脚本（含 if/else 两分支的 echo 文字）再执行，grep 命中的「X not set」可能是 else 分支的 echo 脚本原文，不代表 else 真执行了——关键词命中 ≠ 行为发生。
- 严重度: warning
- 生成时间: 2026-09-09
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 发版 v0.77.1 时误判「JetBrains token 空、插件没上架」：`grep "not set"` 命中 `echo "JETBRAINS_MARKETPLACE_TOKEN not set — skipping"` 这行，实为 run 块脚本回显、非执行结果
- 真实执行在后面：`> Task :publishPlugin` + `BUILD SUCCESSFUL in 14s`，证明 token 有效、发布成功
- 代价：用户白生成 token、白改 2FA、虚惊一场；教训 = 要看匹配行之后的实际执行行，别停在回显

## verify-mechanism-currency: 推荐修复方案前先核实机制当前可行性（外部机制可能已下线/变更）

- 建议: 推荐「用什么 token 类型 / 用哪个 CI 特性 / 调哪个 API / 用哪个 CLI 子命令」这类**外部机制**作为修复方案前，必须先核实该机制**当下是否仍存在、仍可行**——工具链会被下线、改名、改语义，而记忆不会自动更新。凭旧记忆推荐一个已废弃的机制，等于把「我猜的当前可行」当「事实」给用户，浪费一整轮。与现有教训的分工：`read-first` 管「答代码题前先读代码」，`verify-before-build` 管「对标前核实标准真实性 + 自身现状」，本条管「推荐外部机制前核实其当下存在性」——「核实」家族的第三个触发面，非重复。
- 严重度: warning
- 生成时间: 2026-09-11
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 发版 v0.78.0 修 npm 2FA（2026-09-11）：我凭旧记忆推荐「用 Automation token 绕过 2FA」，用户纠正「前天走过没走通，因为现在没有 Automation」；查证 Automation token 已于 **2025-12 被 npm 下线**，granular token 也不绕 2FA（必报 EOTP）
- 正解 = OIDC trusted publishing（不存 token、不要 OTP）；但「推荐已下线机制」这一步纯属浪费——若先核实「Automation 当下是否仍存在」就不会推荐错
- 复发面广：npm token 类型、GitHub Actions 特性、API 端点、CLI 子命令都会在无感时被废弃/改名/改语义，推荐前须查官方当前文档而非依赖记忆

## dependency-blast-radius: 依赖 major 升级须跑全仓验证，不能只看子项目

- 建议: 升级跨包共享的依赖（尤其 `@types/react`/`@types/node` 这类类型包，或任何多包共用的依赖）时，必须跑全 workspace 的 typecheck + build（`pnpm -r typecheck` + `pnpm -r build`），不能只跑改了依赖的那个子项目。major 升级会经 pnpm 提升/peer 解析波及兄弟包——**子项目全绿 ≠ 全仓全绿**；且不能只拿 Release 管线（常只 build CLI）当验证。
- 严重度: warning
- 生成时间: 2026-09-12
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- v0.80.0 升级 CLI 的 `@types/react` 18→19（Ink 7 需要），只验了 CLI 的 typecheck/test/build 全绿就发版
- pnpm 把 `@types/react@19` 提升到共享位置 `.pnpm/node_modules/@types/react`，`next@15.5` 的 `.d.ts` 里 `import 'react'` 解析到 @19，与 web 的 @18 冲突 → CI build-web + typecheck 双双红（TS2322 ReactNode bigint + TS2742 Element 非可移植）
- Release workflow（只 build CLI）绿了、完整 CI 红了——验证面错误，把「CLI 子项目绿」误当「全仓绿」
- 修复：web 统一升 React 19（Next 15.5 官方支持），全 workspace 收敛单一 `@types/react` 版本

## verify-root-cause: 根因未证伪就发版——浪费周期 + 侵蚀信任

- 建议: 修复间歇性/渲染类 bug，静态分析 + 上游 issue 类比得出的根因假设不足以支撑发版。必须 ① 真实环境复现，或 ② 让用户实测证伪后，才宣称「已修复」。基于单一假设发版，假设错了 = 白费一个发版周期 + 让用户白测一轮 + 侵蚀信任。
- 严重度: warning
- 生成时间: 2026-09-12
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- banner 重复 bug 先判「Ink 5.2.1 输出层 diff bug」（类比上游 issue #909）→ 升 Ink 5→7 + React 19 发 v0.80.0 → 用户实测仍复现、证伪
- 二次定位才找到真根因：MCP 注册/连接消息用 `process.stderr.write` 直写 stderr，绕过 Ink `patchConsole` 的光标追踪 → banner 首行 ghost/重复（跨 Ink 5/7 复现，非版本 bug）
- 修复：改 `console.log`/`console.error` 走安全路径；v0.80.1 用户实测无重复，根因坐实
- 教训：渲染类 bug 的「输出层 diff」判断，要真实终端实测，不能类比上游 issue 就发版

## signal-discrimination: 用信号下结论前，先确认「没修好」时长什么样

- 建议: 任何用来判定「安全 / 已修复 / 能力可用」的信号，必须先确认它在**反例**下的取值——不具区分度的信号会把「失败」读成「成功」。常见两种形态：① 匹配模式在失败态下**同样命中**；② 状态码**不是产生它的那一层**的语义。下结论前问：**如果它没修好，我看到的会是什么？** 答案相同时这个信号作废，换一个。
- 严重度: critical
- 生成时间: 2026-09-14
- 来源: 服务器安全加固会话（human + Claude Code，手动沉淀）

### 证据

- **误报一（TLS 协议）**：以 `openssl s_client -tls1 … | grep -c "Cipher is"` 判定 TLS 1.0/1.1 可协商，据此向用户报告「实测可协商，违反集团 CLAUDE.md §一」。实际该串**同样匹配握手失败的 `Cipher is (NONE)`** —— 把「被拒绝」数成了「可协商」。正确读法是看输出的 `Protocol` 字段。同一解析错误还制造了第二份误报「TLS 1.3 拒绝」（经复测 3 次 + 对照 cloudflare.com 证伪）
- **误报二（REST 批量端点）**：POST `/?rest_route=/batch/v1` 内层用 `GET` 得 HTTP 400，据此差点判定「端点已加固」。实为 WordPress **先校验参数、后查权限** —— 400 是参数校验报的，不证明鉴权生效；换成规范的内层 `POST` 后返回 **207 Multi-Status**，批量外壳未经认证即已执行。修复后重测：**外层 207 → 401，而内层那个 401 自始至终是幌子**
- 两个误报同一根因，且发生在同一天、同一类任务（安全加固复核）上 —— 说明这不是偶发手误，是判据层面的系统性缺口
- 闭环：错误产物（写有错误结论的记忆文件）已就地证伪改正，非只写教训 —— 见 `correctness`
- 与 `diagnosis` 的分工（移自原建议）：那条讲「命中的文本没被执行」（CI 脚本回显），本条讲「命中的文本本身没有区分力」——信号是真的、也执行了，只是它不区分成败。

## verify-target: 校验命令的默认目标可能不是运行中的那一份

- 建议: 跑「校验 / 语法检查」类命令（`nginx -t`、`configtest`、`lint --config` 等）前，先确认它检查的是**运行时真正加载的那份文件 / 配置**。工具无参数时的默认路径可能与实际运行实例不一致 —— 绿灯只证明「被检查的那份」没问题，不证明线上没问题。判据：看运行中进程的启动参数（`ps`），以它的 `-c` / `--config` 为准。与同族 `verify-*` 的分工：`verify-before-build` 管「对标前核实标准真实性」，`verify-mechanism-currency` 管「推荐外部机制前核实其当下存在性」，`verify-root-cause` 管「发版前证伪根因」，本条管「跑校验前核实它瞄的是哪个对象」。
- 严重度: warning
- 生成时间: 2026-09-14
- 来源: 服务器安全加固会话（human + Claude Code，手动沉淀）

### 证据

- 宝塔环境下 `nginx -t` 默认读 `/etc/nginx/nginx.conf`（另一个独立的 2484 B 文件），而运行中的 master 用的是 `-c /www/server/nginx/conf/nginx.conf`。改完四个 vhost 后 `nginx -t` 的绿灯**与线上实际加载的配置无关** —— 必须 `/www/server/nginx/sbin/nginx -t -c /www/server/nginx/conf/nginx.conf`
- 同源坑（同一环境）：`nginx -s reload` 报 `invalid PID number "" in /run/nginx.pid`，宝塔的 pid 在 `/www/server/nginx/logs/nginx.pid` —— 操作对象与运行实例脱节，会同时污染「校验」与「重载」两个动作，故 reload 也要走 `/etc/init.d/nginx reload`

## config-provenance: 生产服务器上的手工配置会静默丢失——须入库，且 push ≠ 部署

- 建议: 手工落在生产服务器上的配置（vhost、mu-plugin、systemd unit、面板配置）必须纳入版本控制，并在库内**显式标明它不是自动部署的**。这类文件有两种独立死法：① 被安全扫描当可疑物扫进隔离归档；② 无人知道它该在跑，重装/迁移后消失。两者都**不留任何痕迹** —— 出事后连「它曾经存在过」都无法证明。入库时镜像线上绝对路径，并把「投递命令 + 哈希比对方式」写进同目录 README。与 `reproducibility` 的分工：那条管「一次性工具别放 /tmp」（本地可复现性），本条管「生产侧手工配置的留痕」（线上可审计性）。
- 严重度: warning
- 生成时间: 2026-09-14
- 来源: 服务器安全加固会话（human + Claude Code，手动沉淀）

### 证据

- 2026-07 入侵后，同一入口（REST 批量端点 `/batch/v1`）**从未真正关闭** —— 2026-09-14 复核时仍可匿名派发（207），直到 `mipham-rest-batch-guard.php` 部署才封死。期间 `mu-plugins/` 下的 `wp2shell-batch-guard.php`（716 B）在 2026-07-20 的清理里与恶意件 `hostinger-auto-updates.php` 一并删除、归入恶意文件（入侵复盘注为「持久化后门」）；它究竟是攻击者后门还是我方封堵件，两份当时的记录相互矛盾，取证归档 `/root/forensics/malware-20260720/` 现已不存 ⇒ **无法定案**。可确定的是：它只存在于服务器上，**没有任何 git 历史能证明它曾经存在过**，也无人知晓它该在跑
- 同一目录另有 `mipham-security.php`、`disable-google-fonts.php` 两份，同样是服务器独占状态；2026-09-14 三份一并收进 `websites` 仓库新建的 `server/` 目录（镜像线上绝对路径），PR One-Mipham/websites#8
- 后续对账（2026-10）：仓库里那三个 mu-plugin 实为 `mipham-rest-batch-guard.php`（v1.0.0，首次部署 2026-09-14）、`mipham-security.php`、`disable-google-fonts.php` —— 上条记的 `wp2shell-batch-guard.php` 在仓库中不存在，是 2026-07-20 被删的那份服务器文件的记录名，与这三份不是同一件东西（vault 会话记录的清理第 2 步可对照）；`wp2shell` 同时是攻击者 UA（`mipham-rest-batch-guard.php` 文件头 docblock 明写「UA 为 `wp2shell` 的攻击者」）。
- **`scp` 只覆盖不删除** —— 仓库缺一个文件时投递不会报错，所以两侧对账必须比对 sha256，不能靠「投过了」判断；判断是否被覆盖同理不能比大小（同名同大小不同字节已实际发生过，见 `correctness`）
- 目录看起来像代码，最容易被误当「提交即生效」—— 该目录 README 已把「push ≠ 部署」写成显式警告

## merge-absorption: 判「是否已并入主干」必须比树，不能数提交——squash 对提交级信号不可见

- 建议: 核对一条分支的工作是否已进主干时，判据的**粒度必须与合并操作的粒度对齐**。squash 合并把 N 个提交压成 1 个，于是两类提交级信号会**假报「未合并」**：① `git log main..branch` 列出全部 N 个「独有」提交——单个提交不再是 main 的祖先；② `git cherry main branch` 全报 `+`——patch-id 逐个对不上。两者对 squash 都是盲的。唯一可靠的判据是**比树**：`git diff --name-status branch main` 无 `D`/`A` 项、且 `M` 项方向全部朝主干，才说明分支内容 ⊆ 主干。**写侧同理**：登记提交 SHA 的工件（`.git-blame-ignore-revs`、文档里的 commit 引用、suppression 清单）必须在合并后回填 —— rebase/squash 都会重写 SHA，旧值静默失效（2026-11-22 PR #39 rebase 落地后 `25e8791`→`d5f002a`，ignore-revs 指向的对象只待在被删分支上）。与 `signal-discrimination` 的分工：那条讲信号在**同一状态下**不区分成败（失败态也命中同样的串）；本条讲信号**测量对象错了**——ancestry 与 patch-id 度量的是提交，而问题问的是内容，粒度不匹配，信号本身是准的。与 `correctness`（判断是否完成须查 size/hash）的分工：那条管单个产物的完整性，本条管分支的并入状态。
- 严重度: warning
- 生成时间: 2026-09-14
- 来源: gitlink 收口会话（human + Claude Code，手动沉淀）

### 证据

- **实例一**：`release/1.0.1-signoff` 若按 `git log origin/main..release/1.0.1-signoff` 判断，会列出 **16 个**「独有」提交，看着像整批未合并的发布工作。实际是 PR #1 squash 成 `7900d48` 一个提交。树比较判明已并入：无 `D`/`A` 项、3 个 `M` 项方向全部朝 main，且分支的 `build-binaries.yml` blob `81894706` **正是 main 上 `7900d48` 的 blob**
- **实例二**：`fix/windows-deploy-key-format` 的 `git cherry origin/main branch` 三个提交全报 `+`（未吸收），与「该分支刚被 squash 合并成 `432830f`」**直接矛盾**。改用树比较（`git diff --name-status 83c49cf origin/main` 仅 2 个 `M`、无 `D`）才判明已吸收。同一天两次踩同一个坑
- 两次都发生在**删分支前的安全检查**上——若信了提交级信号，会得出「未合并、不能删」的反向结论；反过来在「确认已完成」的场景里，同一个盲区会让人**重放已落地的工作**（重复合并、重复施加同一改动）
- 补充：删掉 squash 分支不会丢粒度历史——GitHub 在 `refs/pull/<N>/head` 下保留该 PR 的全部提交，仍可按需回溯

## failure-is-not-rollback: 失败的运行不是回滚——副作用可能已经落地

- 建议: 把「运行失败」当作**可能已部分生效**，而不是未生效：多步骤流水线在收尾处失败时，传输类步骤可能早已完成。判据是查副作用端点本身（文件是否落地、mtime、哈希），不是看 run 结论。两条推论：① 做旁路隔离风险时，必须枚举并短路该流水线的**全部**副作用端点，只短路最显眼的那个不算隔离；② 验证性运行不要跑在真实生产端点上；若必须跑，边界画在「产生副作用**之前**」。
- 严重度: critical
- 生成时间: 2026-09-14
- 来源: WVP 安装包分叉取证会话（human + Claude Code，手动沉淀；经人类批准合入）

### 证据

- 2026-09-14 查清：`wealth-vault-pro` 的 run `#34810733483` 在 run 列表上记 **failure**，但其 `Deploy installers to onemipham.com` 步骤的 **`scp` 传输已经完成**——失败的是其后的 `Remove-Item $key -Force` 清理（ACL 被设为只读 `(R)`，叠加步骤开头的 `$ErrorActionPreference = "Stop"`，把一次清理失败升级成 job 失败）。净效果：**产物流进了生产**，而它只是一条失败记录
- 该 run 是**手动触发在临时分支 `cc86b2c` 上的验证运行**，提交信息自述「临时分支 —— 短路 Release 覆盖，仅验证 deploy 步骤」。作者**确实**做了隔离——但只短路了「向 Release 发布」这一个端点，**没短路服务器投递**。结果：**临时分支的构建进了生产，Release 反而干净**。`短路 Release 覆盖` 只保护了 Release，**防错了对象**
- 后果不是理论上的：官网 `/api/download?platform=windows` 直读 `private-downloads/`，**用户实际下载到的是那个从未合并的分支的产物**。分叉在数日后才因哈希对不上被发现——当时三处副本同名、**同大小（6,303,744 B）**、字节不同
- 同坑的更隐蔽形态：失败步骤在 run 日志里显示红色，读日志的人自然推断「这步没成功 → 没有效果」。而 `rsync` / `scp` 这类工具具有**部分完成**语义，前半段照样生效——**红色不代表没做事**
- 正确的对照做法（同日验证 deploy 密钥两处修复时采用）：临时 workflow 只做 `ssh <host> "echo ..."`，**不 `scp` 任何文件**，实现零生产写入。隔离的边界画在「副作用之前」，而不是「最显眼的副作用之前」
- 分工说明（移自原建议）：与 `signal-discrimination`——那条讲信号在**同一状态下**不区分成败（失败态命中同样的串）；本条讲**状态迁移是部分的**，信号本身是准的但「失败」标签覆盖整次运行。与 `verify-target`——那条是**检查**瞄错对象，本条是**防护**瞄错对象；与 `verify-root-cause`——那条管「发版前证伪根因」，本条管「看 run 结论前核实副作用是否已落地」。
- 原建议示例已保留于本证据：只短路「向 Release 发布」而放行 `scp` / `rsync` 投递，隔离就是摆设；清理阶段失败（如 `Remove-Item`）也会让已完成的传输留在生产端点上。

## guard-dimension: 守卫必须量在「体积主项」那一维，别量最容易数的那一维

- 建议: 给「无上限累积」类缺陷设守卫时，先量清主项落在哪一维，再决定守卫去量什么 —— 高频错法是按**最好数的维度**（行数）设上限，而体积主项在**另一维**（行长）。判据：把阈值**故意压到当前值以下**跑一次，必须报红；不红就说明守卫只是在**记录**一个旧上限，不是在**拦**。收窄产物与改守卫常数必须同批，否则窗口收窄了、守卫还在守旧阈值。与 `signal-discrimination` 的区别：那条讲信号**不区分成败**，本条讲守卫**量的不是那个会长大的维度** —— 信号本身是准的，只是它守的那一维不承重。
- 严重度: warning
- 生成时间: 2026-09-18
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 2026-09-18 `mipham-code` 处理 CLAUDE.md 逼近 40k 告警时发现：守卫 `apps/cli/test/integrity/tool-reference-integrity.test.ts` 的 `MAX_ROWS = 5` 只约束**行数**，而两表收窄前的体积主项是 prettier 表头 + 分隔行的**对齐空白 —— 正比于最长那一行**。这两行合计 **3,147 字符 = 全文 8%**，真散文只有 237。行数守卫对这两行**零作用**
- 反直觉点正是本条的动机：**行一变长，对齐空白要跟着长两遍**（表头 + 分隔行各补一次）⇒ 只数行数会得出「早就合规了」的错误安心；压散文也只省得下几百字符
- 负控（本条判据自己跑了）：把 `MAX_ROWS` 临时压到 2 ⇒ 红（「『最近提交』有 3 行，上限 2」）；恢复 3 ⇒ 45/45 绿。**守卫咬得住是测出来的，不是推出来的**
- 后续对账（2026-10）：本守卫现已从「行数」改量「字符」——`MAX_ROWS = 5` 已不在文件中，取而代之的是 `MAX_CHARS = INSTRUCTION_BUDGET_CHARS`（`tool-reference-integrity.test.ts`，40k 字符预算，与启动告警共用同一常量），且两张表已整体移出 CLAUDE.md。即本教训自身已被应用：守卫改量了「体积主项真正所在的维度」。`MAX_ROWS` 消失 = 教训落地，而非失守。

## deferral-expiry: 推迟的决定必须同时记下「它在等的条件」

- 建议: 凡「暂不做 / 攒着做 / 等 X」的决定，落笔时**必须同时写下它在等的那个条件**，不能只写「暂不」。条件一旦消失没人会回来 —— 因为读到的仍然只是「暂不」。可检验形式：任何「攒着 / 暂缓 / 等 X」条目，三个月后应能一眼判出**它到期了没有**；判不出来就是记法不合格。与 `verify-root-cause` 的区别：那条管「根因未证伪就发版」，本条管「前提已消失仍照旧不做」—— 两者都是**用旧状态指导现在的动作**，但一个发生在发布前、一个发生在推迟后。
- 严重度: warning
- 生成时间: 2026-09-18
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 2026-09-18 父仓 `One_Mipham_Corporation` 的 `models` gitlink 从 `3577fd8` 落后到 `e28834a`（6 个 PR / 12 文件 / +516 −52）才 bump。当初不 bump 的**理由是有前提的**：「`models` 在别的会话**未合并的 feature 分支**上，动指针等于把父仓钉到未合入的尖端」。该前提随 feature 分支合入**自动失效**，而「攒着」这个结论本身**没有任何东西会提醒它失效**
- 代价是**可测的**：同一前提在两天内被**两次**读成「是不是有人忘了」，两次都要重新查一遍才排掉。说明缺的是**到期标记**，不是判断力
- 修法落点：父仓修订历史 4.6.23 行现已写明「原先不动的理由是 X，该前提现已消失」—— **期满的决定要留下它到期的样子**，而不只是留下决定本身

## platform-prerequisite-swap: 修「本机缺前提」时换成另一个平台的专有依赖，等于把症状搬到对方平台

- 建议: 遇到「这个工具在本机不存在」时，先分清它是**安装问题**还是**编码问题**：`grep -rn '<工具名>' docs/ README.md`，若仓库已把它写成前提（连各平台怎么办都写了），那它是安装问题 —— 正确动作是**补齐前提**或**全局**去掉这一前提，而不是改一处代码绕开它。**判据必须在「判据所在的平台」上成立**：只在出问题的那台机器上验证，等于只验证了症状消失、没验证方案成立。要复现对方的失败，就去**复现缺失**（把工具从 PATH 里拿掉），不是在本地装上对方那一份。动手前先 `grep -rn '<工具名>' scripts/ tests/` **数清调用点 —— 修一类不修一处**。与 `verify-target` 的区别：那条讲「校验的默认目标不是运行中的那一份」（**对象**错），本条讲「验证所在的平台不是判据所在的平台」（**场地**错）。
- 严重度: warning
- 生成时间: 2026-09-18
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 2026-09-18 `One-Mipham/MiphamAI`：`scripts/wiki-lock.sh` 的 meta-lock 用 `flock(1)`（Linux 有、macOS 无），`a38bea2` 因本机 macOS 跑不通换成了 `shlock(1)`（macOS 有、**Linux 无** —— Ubuntu 上由 `inn2` 提供，`ubuntu-latest` 默认不装）⇒ `shlock: command not found`，CI **连续 15 次红、跨度 9 天**（最后绿 `f912d2e` → 首红 `c6f9cc6` → 再绿 `8853378`）。逐字取证：`git show f912d2e:scripts/wiki-lock.sh | sed -n 156p` 是 `flock -x -w 5 9`，`git show a38bea2:...` 是 `shlock -f ...` —— **最后一次绿是前者的 run，其后全红**
- **平台专有依赖的可用性是「或」关系，不是「与」**：两个专有工具恰好各覆盖一半平台，交换它们**不改变并集的大小，只改变哪一半在挨打**。**这看起来像修复，因为它确实改变了症状的位置** —— 而那笔修复只在问题出现的机器上验过（验证条件「`shlock` 存在」与研究条件「`flock` 缺失」在同一台机器上同时成立，所以「换掉它」永远看起来是净收益）
- **它违反了这个仓库自己写下的契约**：`docs/dragonscale-guide.md:53` 有一节标题就叫 **「Universal prerequisite: flock」**，写明 `flock` 是通用前提、给出诊断命令 `command -v flock`、给出 macOS 的处置方式（`util-linux`），并明确 **「Treat that as a blocker」**。即「macOS 上没有 `flock`」**早已是文档化的前提**，面对它选择的却是**改代码绕开**
- **只改了一处，故障从「两台都不好用」变成「一台好一台死」**：`grep -rn 'flock -x' scripts/` 只剩 `scripts/allocate-address.sh:36` ⇒ macOS 上 `make test` **在第一个目标就死**（`flock: command not found` / `could not acquire address allocator lock within 5s`，rc=1），**九个目标一个都跑不到**（其余八个逐条单跑全过）；而 **CI 全绿**（`ubuntu-latest` 自带 `flock`）⇒ 一个**只在开发机生效的盲区**。**「文档说 X 是前提、代码里两处用 X 一处不用」这种矛盾不会被任何测试报出来** —— 平台的可用性不是任何断言的对象
- **测量工具也携带平台**：本地复现 CI 时受限 PATH 里的 `wc` 解析到 BSD `/usr/bin/wc`（读管道补齐到 7 列）给出 `got '      10'`，而真实 CI 日志是 GNU 的 `got '0'`（不补位）⇒ 差点据此去「修正」那个其实是对的断言。**两边量出不同的数，先怀疑尺子**
- **遮蔽类仪器必须配正对照**：最初用一个**悬空**软链遮蔽 `shlock`，`command -v` **跳过它继续搜**并找到 `/usr/bin/shlock`、调用退出 0 ⇒ 测试「16/16 全过」什么都没证明。正确的遮蔽要让该路径不可用（或不在 PATH 里），且遮蔽之后须**当场证明它不可达**（`command -v` 找不到 + 报 `command not found` + 退出码与 CI 一致）
- 修法（`45c49e8` + `8853378`）：改用同文件 `_cmd_acquire` 同族的**零外部依赖**原语 —— `link(2)` 发布（`O_EXCL` 先建名后写 pid，并发读者会看到 0 字节锁文件把活锁误判为过期）+ `rename(2)` 回收（原子 ⇒ 争抢同一过期锁恰好一个成功；`rm` 会让两个回收者都「成功」再各自重建，把两个写者同时放进临界区）+ PID 存活判定 —— ⚠️ **第三项 2026-09-27 被实测证伪**：它作为**回收触发条件**是自证的（持有者正常退出即跑 EXIT trap 删锁 ⇒「PID 已死」蕴含「它那一代文件已不在」⇒ 回收动作能搬到的一定是别人之后那一代），详见 `stale-reap`。结果 `test_wiki_lock.sh` `Pass: 2 Fail: 15` → **`Pass: 16 Fail: 0`**（本地复现条件与 CI 日志逐字一致），另一把锁 `test_concurrent_write.sh` `Pass: 2 Fail: 13` → **`Pass: 6 Fail: 0`**（连跑 5 次）—— 注意这两个绿灯**当时就没能覆盖**上面那一项：`test_concurrent_write.sh` 只有 10 路，2026-09-27 实测它在坏触发条件下仍然全绿
- **2026-09-27 复发：同一条教训第二次咬人，中间隔了 9 天** —— 这条教训最刺眼的自证就在它自己的证据里：第 486 行已逐字写出「`grep -rn 'flock -x' scripts/` 只剩 `scripts/allocate-address.sh:36`」，而修法**只动了 `wiki-lock.sh`**。逐字复核：`git show --stat 45c49e8 8853378 | grep -c allocate-address` = **0**；`git log -- scripts/allocate-address.sh` 至今只有 `496a9e1`（Initial commit）⇒ **它从出生起带着 `flock`，一直带到用户 2026-09-27 把它当成新错误报回来**。教训的建议里明明写着「数清调用点 —— **修一类不修一处**」：**它知道规则、也点出了落点，却没有强制点**，于是它的寿命就是到下一个受害者为止
- **落点现已补上**（`tests/test_lock_portability.sh` + `make test-portability`）：扫 `scripts/*.sh` + `bin/*.sh`；**先剥注释再扫**（否则会红在 `wiki-lock.sh:191` 那段**解释这个坑的注释**上 —— 一个红在解释文本上的守卫活不过一周）；配三条「守卫必须能失败」的对照（正对照：写死一个 `flock` 必须被检出；`bin/` 也被扫；空扫断言 `scanned N scripts`，防「零命中」与「探针没读到」同形）。接在 `make test` 的**第一个**前置 —— `make` 首败即停，排最后的目标**恰在它最该起作用时不可见**。负控已跑：在 `scripts/wiki-lock.sh` 注入 `flock -x 9` ⇒ `make test` 退出 2、只跑了 portability 一个 target、`test-address` 跑了 **0** 次、点名 `wiki-lock.sh:440`；还原后 sha256 `2e855c171011f8d9…` 与注入前**逐字相符**
- **本条自身的边界**：这个守卫守的是「别再引入平台专有锁工具」这**一**维。换掉原语之后**新引入的并发缺陷它一个也看不见** —— 同一轮里换完原语就亲手引入了两个（见 `stale-reap`）。**「换掉前提」与「换对前提」是两次独立的验收。**

## confound-decoupling: 两个候选原因共用一个观测时，先拆开再采数据

- 建议: 若多个候选原因在**当前配置下映射到同一个可观测量**（典型：`local_rank` 恰等于物理卡号 ⇒ 「崩在 rank 4」与「崩在 phys 4」不可分辨），则样本再多也分不开 —— 第一动作不是加采样、也不是限制结论，而是**改配置让候选可分辨**，再收数据。判据：逐一写下每个候选会产生的观测值，任意两个候选给出同一观测时，该实验对这两个候选**零信息量**，此时「再跑几趟」是纯浪费。附带两条：① 拆开往往**零成本**（换个排列即可）——贵的不是拆，是**没想到要拆**；② 拆开后必须用**系统实映射**（`nvidia-smi --query-compute-apps` 取 pid + `/proc/<pid>/environ` 读 RANK）确认「谁在哪张卡」，**不采信声明值**。与 `eval-rigor`① 的分工：那条是**断言的门槛**（多组件同时变更时不许标因果），本条是**实验的设计动作**（把不可分辨的候选改造成可分辨）—— 一个管「什么时候能说」，一个管「怎么让它变得能说」。与 `signal-discrimination` 的分工：那条讲信号在失败态下**不区分成败**（信号本身作废，换一个即可），本条讲信号是准的、但**两个候选共用它** ⇒ 换信号没用，得换设计。
- 严重度: warning
- 生成时间: 2026-09-21
- 来源: om-1 会话沉淀（human + Claude Code，手动沉淀）

### 证据

- 2026-09-21 om-1 30B MoE FSDP 冒烟三趟 IMA 崩溃（均 `_flat_param.py:1689`，`cast_grad_to_param_dtype_if_needed`）。默认 `torchrun --nproc_per_node=6` 下 `local_rank` **就是**物理卡号 ⇒ 「崩在 rank 4」与「崩在 phys 4」**完全混淆**：三趟读数（rank4 / rank4 / rank5）看着像在收敛，实际**无法判定它跟的是进程还是卡** —— 这三趟数据对这个问题**零信息量**
- 拆开只花一个环境变量：`CUDA_VISIBLE_DEVICES=4,1,2,3,0,5`（只对调 rank0 ↔ rank4）。归属判读：崩点**既不跟 rank4**（挪到 phys0 后没崩）**也不跟 phys4**（rank0 占着它活到被 SIGTERM），落在 **rank5 = phys5**
- **系统实映射（非声明值）**：`nvidia-smi --query-compute-apps` 取 pid → `/proc/<pid>/environ` 读 RANK ⇒ R0→phys4 / R1→phys1 / R2→phys2 / R3→phys3 / **R4→phys0** / R5→phys5。这一步是必需的：`CUDA_VISIBLE_DEVICES` 只是重排，「rank N 落在哪」不查就不能说
- 重排后才拿到的新信息（不重排永不可得）：三趟 IMA（phys4/phys4/phys5）**全落在 NUMA1 两卡**，NUMA0 一趟没崩；均匀零假设 P≈3.7%
- **反向限制（必须同时记）**：IMA 是**异步上报**的 ⇒ 本判据给出的是「**上报点**落在哪张卡」，**不等于**「哪张卡出错」。本条只主张「候选已被拆开、可分辨」，**不主张已经归因**

## phase-coupling: 资源类失败取决于步内相位，不是总容量

- 建议: 同一步内**同一个操作**的成败可以取决于它在步内**落在哪一刻**，而不是总容量够不够。看到 OOM / 分配失败时，先问「这是这一步的哪一刻」，再问「还差多少」；**判据**：若把该操作挪到步内另一个相位就从失败变通过，则根因是相位不是容量，而**挪动比扩容便宜得多**。两条推论：① **单点采样测的是相位、不是趋势** —— 被测量若随步内相位周期性起伏，相隔一分钟的两次读数可差一个数量级，据几个单点判「震荡/平稳」是无效的；判趋势须**锚 step 落盘**固定相位，或步内连采。②「**没有 OOM**」**不等于**「资源无辜」—— 峰值余量可能只剩 1%。与 `guard-dimension` 的分工：那条讲度量/守卫量的**维度**错（量了行长却去守行数），本条讲量的**时刻**错 —— 量的是对的量，但在周期里取错了相位。
- 严重度: warning
- 生成时间: 2026-09-21
- 来源: om-1 会话沉淀（human + Claude Code，手动沉淀）

### 证据

- 2026-09-20/21 om-1 30B MoE FSDP checkpoint 快照：**同一进程、同一调用**，把快照从 `clip_grad_norm_` **之后**挪到 `optimizer.zero_grad` **之后**（代码只动了调用位置，**没有任何容量参数变化**），从「六卡中五个同时 OOM（余 ~7.6 GiB、瞬时申请 14.84 GiB）」变成 **37.52 s 一次过**（余 ~32 GiB）⇒ **是相位不是容量**
- 相位支配读数的直接测量：同一批卡**相邻 60 秒**的 `memory.used` = 56,279 ↔ **80,991** MiB，**差 ~25 GiB**；据 5 个单点采样判出的「带内震荡」实为这 5 个点**恰好都落在高相位** —— 15 分钟单点采样测的是相位不是趋势
- 同批量到的余量与偏斜：峰值 80,991 / 81,920 MiB ⇒ **余 ~929 MiB（98.9%）**；六卡相位**不同步**；卡 0 在高相位稳定高出 ~3.7 GiB（低相位仅 ~0.5）⇒ 与 `signal-discrimination` 的联动：**「没崩」这个信号在余量 1% 时同样出现**，故它不区分「宽裕」与「濒临」
- 本条判据自己跑了正反两向：把操作挪到不同相位**结果不同** ⇒ 判为相位；若要判容量，必须在**固定相位的同一时刻**比余量（这正是「锚 step 落盘」的用途）

## stale-reap: 「持有者已死」不能当锁的回收触发条件 —— 它是自证的，只会搬到别人那一代

- 建议: 文件锁 / 分布式锁的过期回收，触发条件**只看资源自身的年龄**（锁里记的 epoch），**不看持有者进程是否存活**。理由是自证：正常退出会跑 EXIT trap 把锁删掉，所以「持有者已死」蕴含「它那一代文件已经不在了」—— 而「读记录 → 判死活 → `mv`」之间隔着若干次 fork，于是回收动作执行时**能搬到的一定是别人之后发布的那一代**。**判据一行就够，别靠推理**：在回收分支记下 `judged`（读到的那条记录）与 `moved`（真搬走的那条），**两者不等即是此错**，相等才说明判对了。两条推论：① **`age=0` 的锁被回收是唯一不需要解释的红旗** —— 没有任何过期语义能适用于一个刚发布的锁。② 并发缺陷的验收强度（几路）必须**显式声明**，「跑了并发测试」不算数。与 `guard-dimension` 的分工：那条讲守卫量错了**维度**，本条讲触发条件**在逻辑上不可能正确** —— 不是覆盖不足，是自我否定。
- 严重度: warning
- 生成时间: 2026-09-27
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 2026-09-27 `One-Mipham/MiphamAI`：**同一族原语两处独立犯此错**。`scripts/allocate-address.sh` 的回收触发是 `[ -z "$hpid" ] || ! kill -0 "$hpid" || age > 60`；`scripts/wiki-lock.sh` 的 meta-lock 触发是 `[ -z "$hpid" ] || ! is_alive "$hpid" || [ "$age" -gt "$STALE_AFTER_SEC" ]` —— 后者由 2026-09-18 那轮「去掉 `flock`/`shlock`」的修法（`45c49e8` + `8853378`）引入，其注释当时写着「both happen inside ONE process, so the holder's PID is meaningful」，**把这一项当成了设计而不是缺陷**（`platform-prerequisite-swap` 的证据里同样把它列为修法的一部分）
- **「读不到记录」被判成「无限老」**：两处都是 `hepoch` 默认 `0` ⇒ `age = now - 0 ≈ 1.79e9`，越过任何 backstop。`allocate-address.sh` 实测 12 路并发下 **8 个进程同时进临界区、50 次分配只得 31 个唯一地址**；`wiki-lock.sh` 的 meta-lock 实测 **200 次调用（50 路 × 4 轮，工作负载中不存在任何过期锁）回收 89 次**，每一次都自证搬的是活锁 —— **`mv` 成功了**，而 `rename(2)` 只能对存在的文件成功 ⇒「读时文件不存在」+「`mv` 成功」⇒ 两次操作之间有人刚发布
- **`kill -0` 那一项单独也是错的（不是冗余）**：把它从 `allocate-address.sh` 的触发里去掉、其余不动，50 路并发从 **47 个唯一地址升到 50/50**；**放回去仍是 47/50**
- **决定性读数**（`wiki-lock.sh`，用上面那条判据）：同一压测 **35 次 `mv`，`judged ≠ moved` 命中 35 次、搬对 0 次**，逐字样本 `age=0 judged=[85621 1790497371] moved=[85822 1790497372]` —— **不同 pid、不同秒**。改成**只按年龄**触发后，同一压测 **`mv` 次数 = 0**（日志文件根本没生成），而正对照（植入 `epoch-300` 的锁）仍被正确回收且 `judged == moved`
- **仓库自带的并发测试两次都放过了它**：`allocate-address.sh` 的 `Test 5` 只有 10 路，坏实现下**照样通过**，到 50 路才现形；`wiki-lock.sh` 的 `test_concurrent_write.sh` 10 路在坏触发条件下**至今全绿**（`Pass: 6 Fail: 0`）。**「10 路绿」证明的是「10 路看不见」，不是「锁是对的」**
- **失败形态与修法形状**：`allocate-address.sh` 的坏锁会产出**撕裂读**（计数器被并发写坏 ⇒ `ERR: counter file content is not a positive integer:` 且值为空）。修法两处同形 —— ① 记录缺失 / 不可解析时**等一轮再判**（两条 `continue` 前移了截止时间检查，否则永远查不到截止）；② 回收改为**按年龄唯一触发**，③ `mv` 之后**核对世代**（不匹配就放回去，别丢掉活锁）。修后 N=10/50 反复零重复零噪声，N=100 唯一数 == 总数（只是 >5s 超时 —— 瓶颈是 fork 成本，与轮询间隔无关）

## doc-tables: 表格单元格里的字面竖线会吃掉末列，且全链无一处报错

- 建议: 往 Markdown 表格的单元格里写字面竖线（包括 `` `|delta|` ``、`` `| tail` `` 这类命令行内代码）必须转义成 `\|`，或改用不含竖线的表述 —— GFM / prettier 一律把竖线当列分隔符，该行因此**多出一列**，而 prettier 的对齐逻辑随后**静默丢弃末尾那一格**。三个特征让它极难自查：① **没有任何工具报警** —— prettier 退出码 0、CI 全绿；② 丢的**恰是最后一格**，而那一列往往同值重复，肉眼扫过去「看着还在」；③ 破损行**恰是刚写的那一行**，写的人记得自己写了什么，于是不会去读渲染结果。判据：写完数该行**未转义**竖线的根数，应等于表头列数 + 1。⚠️ 全仓反例扫描必须**跳过代码围栏**（三个反引号包起来的段落）**并忽略 `\|`**，否则会把正确转义误报成缺陷、把代码块里的管道当真列 —— 本次第一版扫描就是这么误报的。与 `signal-discrimination` 的分工：那条讲**判据在反例下不区分**，本条讲**渲染器自己就是破坏者**，且整条工具链（prettier → CI）全程不报错。
- 严重度: warning
- 生成时间: 2026-10-11
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 2026-10-11 `One-Mipham/wealth-vault-pro` v1.5.0 发版：`CLAUDE.md` 与 `docs/claude-md-history.md` 的 1.5.0 行都含 `` `|delta| < 0.001` ``，两行各多出一列，两个文件的「维护人」格**被静默截掉**。抓到时**两行已经合入 main** —— 缺陷是随版本号一起发出去的，不是发版前拦下的
- 同仓还躺着一处**上一个版本**的同类：`docs/claude-md-history.md` 的 1.4.1 行，竖线写在行内代码 `` `| tail`） `` 里，末格同样丢失 —— 说明这不是一次手误，是这一类内容的系统性写法缺口
- **无告警的实锤**：该仓 `.lintstagedrc` 跑的就是 `prettier --write`，即**它自己**是造成截断的那一步，退出码 0；CI 的 lint / typecheck / build 全绿，没有任何一环会对此发话
- **判据可复用**：本次巡检用 `re.findall(r'(?<!\\)\|', line)` 并跳过围栏，全仓只剩 `apple/README.md` 一处**既有**错行（本次有意未动）。朴素 `line.count('|')` 会把 `\|` 与代码块一起算进去，实测误报 2 个文件
- **修复形状**：`` `|delta|` `` → 改写成「差额绝对值 < 0.001」；`` `| tail`） `` → 转义为 `` `\| tail`） ``；两处畸形表头分隔行一并收敛回真实列数
- **归错要归对**：同一轮里我自己的探针错了三次（原始字符串里 `re.search(r'\|…')` 匹配的是**反斜杠 + 竖线**，不是竖线；断言的计数常量写 1、而窗口里其实有 5 条命中；末格判定拿 `endswith` 比引号，被 prettier 的补位空格顶掉）—— 那属于**判据不具区分度**，已由 `signal-discrimination` 覆盖，不计入本条
- **同类扩散面已扫完（同批补）**：这条写就时只扫了 `wealth-vault-pro`，父仓与另两仓当时标的是「未扫，不声称已核」。2026-10-11 按同一判据（`(?<!\\)\|` 计数 + 跳过围栏）把**父仓 + `wealth-vault-pro` + `websites` + `mipham-code` 四仓 312 个 .md / 938 张表**过了一遍：父仓两处已修（父仓 PR #55 → `79283a0`：4.6.43 的 `Tests 2960 passed | 2 skipped (2962)`、4.6.19 的 `Mean: 0\.000|Mean: 0\.900`，两行各 6 根裸竖线、末格「技术委员会」整格消失，**两行都已合入 main 才发现**）；其余三仓再修 **15 行**（13 个数据行 + 2 个分隔行），四仓复查后父仓归零，余下的只有下面那条**不同类**的缺格 / 多格
- **扫出另一条独立子缺陷（同类内容、不同机理）**：`2026-08-06-inference-hooks-dlp-design.md`（表头 2 列 / 分隔行 3 列）与 `2026-08-07-phase-8-security-hardening-design.md`（表头 2 列 / 分隔行 **10** 列）里，**分隔行的格数 ≠ 表头格数** ⇒ 按 GFM「表头必须与分隔行格数相同」，**整张表不被识别**，每一行都当普通文本渲染、竖线裸露在外。**光转义管道不够**，分隔行必须一并收敛回表头列数。判据不能只用「数竖线」——得看**分隔行**（本次两处就是靠渲染实测 `<table>` 缺失才现形）

## doc-tables-arity: 行格数与表头不符（与竖线无关）—— 多出格被丢、短行补空列

- 建议: `doc-tables` 那类（字面竖线）之外还有**另一类**表格缺陷：某行切出来的**格数与表头不符**，与竖线无关 —— 渲染器对**短行补空列**、对**多出的格整格丢弃**（`marked` 实测：表头 3 列而 `| **Hero** | 描述 |` 出 3 个 `<td>`、末格空；表头 2 列而多写一格，那格在 HTML 里**根本不存在**）。判据＝按**未转义竖线**切格、把**行格数**与**表头格数**比（跳过代码围栏、忽略 `\|`）；⚠️ 分隔行格数 ≠ 表头格数更狠：GFM **整张表不识别**，每行当普通文本渲染、竖线裸露。这类**没有唯一机械正解**，要先裁定「表头该几列」，而裁定**只取仓内既有证据、不发明内容**：补值抄相邻行、拆列找同形表、像 bullet 列表或表外注释的正解往往是**搬出表外**（本次「删掉从没填过的 `#` 列」优于「补 1/2/3/4」，就因为行里写的是 Section 名不是序号）。⚠️ 判据必须落在**渲染层**（数每行 `<td>` == 表头列数、看末格内容）—— **补空列与丢格在 diff 上都「看着对」**，而 `prettier --check` 对形状错是**绿**的。与 `doc-tables` 的分工：那条讲**渲染器被竖线骗**，本条讲**渲染器按格数自行改写**，且正解要靠内容裁定而非转义。
- 严重度: warning
- 生成时间: 2026-10-12
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- **从「已扫净」里回来的那条**：2026-10-11 按 `doc-tables` 判据扫完四仓（312 个 .md / 938 张表）后，这一类的 28 行 / 6 处落点被记为「**需内容裁定**」而**有意未动**；2026-10-12 逐处裁定后修完，三仓各一笔 PR 全数合并：`mipham-code` #53 → `003e5261`、`websites` #37 → `fc613ce`、`wealth-vault-pro` #49 → `11cd23d`。**扫描判据只覆盖一类**这件事被记成待办后真的回来关，不是当作「已扫净」翻篇
- **内容整体左移**（`websites` 两份副本 `docs/superpowers/specs/2026-05-15-theme-i18n-design.md` 85–90）：表头 3 列 `# | Section | Content`、4 行数据只写 2 格 ⇒ `**Hero**` / `**Mid-1**` 落进「#」列、描述落进「Section」列，**「Content」列整列空**。正解＝**删掉从没填过的 `#` 列**（行里写的是 Section 名不是序号，补 1/2/3/4 属**发明内容**）：删列只动表头 + 分隔行，**4 行数据一字未改**
- **bullet 伪装成表格行**（`wealth-vault-pro` `apple/README.md` 142–149）：3 列表（版本 / 日期 / 变更）的 1.0 行把变更内容写成 **8 条单格伪行** ⇒ bullet 文字全落进「版本」列，「日期」「变更」两列空着。正解＝8 条并进同一格的同一条里、`<br>` 换行（GFM 单元格装不下真列表），**零内容增删**、文案逐字照搬
- **`mipham-code` 四处、四种形状**：`ROADMAP.md` 1523/1546 **多一格**（渲染里本就被吞 ⇒ 删掉不改变可见结果）、`docs/claude-md-history.md` 196 **缺一格**（值抄相邻行 `技术委员会`）、graph-engineering 设计稿 115–122 **缺整列** 8 行（按行内唯一的 `→` 拆成两列，依据是**同文件 230 起**那张同形表）、t2 设计稿 322 只有 1 格的长段落（实为 321「成本上限」的补充说明 ⇒ **搬出表外**为段落）
- ⚠️ **两个 prettier 坑**（都实测过）：① `prettier --check` 对**表格形状错**是**绿**的 —— 不能拿它当判据；② 紧贴表格的普通文本行会被当成**单格表格行**、`--write` 把竖线**加回去**（t2 那处去表格后文件一度与 HEAD **逐字节相同**），前方插一个空行才留得住。改列数还会让 prettier **整表重排内边距**（无关行一起变）⇒ 先证明 HEAD 本是绿的（把 `git show HEAD:<file>` 写进**仓内**，放 /tmp 则配置不解析、测了等于没测）
- ⚠️ `websites` 仓**无 prettier 闸门**（无 `.prettierrc`、CI 只跑 lint/typecheck/build）⇒ 该仓不跑 prettier，本次也没跑
- **渲染层复核**：四处改完都拿 `marked` 数每行 `<td>` 与表头列数比、并打印末格内容 —— 修前 websites 是「表头 3 / 每行补成 3 格（末格空）」、WVP 是「3 列而「版本」列装着 bullet」，修后全部**异常行 0**

## correctness: 生成标识必须与现有集合不相交,双表示必须交叉一致

- 建议: 任何「改名/去重/生成标识」的逻辑,必须断言结果与**已有集合**不相交(包括后面才出现的原名);同一事实有两种表示(文本/JSON、CLI/库)时,必须逐列/逐项交叉断言,不能各写一遍。
- 严重度: warning
- 生成时间: 2026-12-03
- 来源: 会话复盘(human + Claude Code,手动沉淀;csvstat 产物审计)

### 证据

- 重名表头 `['a','a_2','a']`:改名结果 `a_2` 撞上真实列名,输出两列同名
- 同一张表的文本视图与 JSON 视图列号不一致(一个 0-based、一个 1-based)
- 对应 ground-truth: `perf-safe-unique-rename` / `perf-safe-dual-render`(gate 池);评审提示词三条不变量

## measurement: gate 池饱和时 before/after 差恒为 0，先查 headroom 再改

- 建议: 在做 skill 散文改动与 before/after 测量之前，先跑一次现状基线确认 gate 池还有 headroom（存在当前会失败的题）。若基础臂与候选臂都能全过，deltaMean 必然落进噪声为 0 的 inconclusive，无法区分「改动无效」与「题太简单」。此时应先扩充或加难任务池、补人写基线，而不是把 inconclusive 当成改动无效的证据。
- 严重度: warning
- 生成时间: 2026-12-20
- 来源: 会话复盘（human + Claude Code，P0 闭环实测）

### 证据

- 2026-12-20 实测 `/crsi bench --skill safe-coding` 100/100（8/8）、`/crsi bench --skill tdd` 100/100（5/5）：两池均已饱和、无 headroom
- 在饱和池上做 modify 测量时，基础臂与候选臂同分 ⇒ delta 0、噪声 0、minEffect 20 ⇒ 判定 inconclusive；这只说明量具没有余量，不说明改动有效或无效

## validation: safe-coding 外部输入约定题在无 skill 臂失败（gate 6 题有 headroom）

- 建议: 在 safe-coding skill 现有校验规则中补充外部输入契约的显式覆盖（金额/除法/JSON 对象/端口/十六进制/IPv4 等）与错误类型/消息一致性；保持现有标题结构，只在既有规则追加条目。
- 组件: experiential
- 严重度: warning
- 独立事故 (distinctTasks): 6
- 生成时间: 2026-12-25T06:17:35.017Z
- 来源: CRSI inbox (auto-collected)

### 证据

- P4 扩池基线 /crsi bench --capture --skill safe-coding --k 1：off 均分 79.0/100，on 均分 100.0/100；6/29 题有 headroom，rate 100.0%
- safe-coding on 臂重复诊断 3 轮：100/100（29/29）、100/100（29/29）、93/100（27/29；2 次 LLM 空输出，非内容失败）
- 另有 1 条原始证据含内容闸敏感片段（基准标识 / 判题私有窗口等），不内嵌提示文本；原文见收件箱 `signal-inbox.jsonl`

## skill-output: tdd skill 在单文件生成任务中附带测试文件导致重复声明

- 建议: 在 tdd skill 现有 Test Design Rules / 语言段补充：题面要求“只输出 TypeScript 代码/单个实现文件”时，只输出一个自包含实现模块，不要附加测试文件、vitest/bun:test import、文件路径注释或 import ../src/...；把题面契约逐条当作验收清单（不可变性/深拷贝、边界、错误类型与错误消息），不要以“最小实现”跳过显式契约。保持现有标题结构，只在既有章节追加规则条目。
- 组件: experiential
- 严重度: warning
- 独立事故 (distinctTasks): 2
- 生成时间: 2026-12-25T06:17:35.017Z
- 来源: CRSI inbox (auto-collected)

### 证据

- P4 基线 /crsi bench --capture --skill tdd --k 1：off 100.0 / on 85.0（13 题中 2 题失败）
- 另有 4 条原始证据含内容闸敏感片段（基准标识 / 判题私有窗口等），不内嵌提示文本；原文见收件箱 `signal-inbox.jsonl`

## failure-attribution: 根因归纳必须有逐项错误签名，不得凭共同症状断言「同一原因」

- 建议: 断言「全部 N 个失败来自同一根因」之前，必须先取得逐项错误签名（状态码、错误类型、消息模式、栈顶帧）并按签名分组；组计数必须来自一条可复现命令的输出。共同症状（如同一句 API key 无效）不是共同根因的证据，没有签名分组时只能写「疑似/待验证」。
- 严重度: warning
- 生成时间: 2026-12-27
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- MegaSystem 分析报告声称 14 个失败「全部来自一个根因：无 Engine 网关 → 直连 DeepSeek 兜底 → 无效 API key（401/550）」；实测不是单一错误签名：真实根因是 13 个测试缺 `@pytest.mark.live_llm`（forge 另 1 个）且默认 `pytest` 未 deselect live_llm 的非封闭测试，离线跑时按仓库分组成 `RuntimeError` 等不同签名
- 报告未给出逐项错误签名与可复现的分组计数；实际修复（补标记 + `addopts = -m 'not live_llm'`）后 8 个子系统默认离线全绿

## absence-claims: 不能凭单个缩写 grep 断言「没有 RBAC / 租户」

- 建议: 声称「系统不存在某机制」前，按机制本身与同义词搜索（auth / policy / scope / tenant / role / permission / access control / marking），完整读中央模块，并在报告里列出已查文件与检索词。只做过单一缩写搜索时，只能写「未在已搜索的文件中发现」，不能写「系统没有」。
- 严重度: warning
- 生成时间: 2026-12-27
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- 报告写「无 RBAC / ABAC，只有单一服务 API key，无租户」；但 `megasystem/shared/shared/auth.py` 已有 `KeyManager`（tenant + scopes + `require_scopes`，且有测试），只是未接线到各服务；真正空白的是对象级权限/marking
- 该错误来自只按少数缩写检索而漏读中央鉴权模块；按机制同义词搜索后立即可见既有实现与真实缺口

## remediation-coverage: 报告里的每个发现都必须映射到修复，选项按成本从低到高排序

- 建议: 审计/评估报告把每个发现都映射到具体修复；没有修复方案的发现单列「缺口」，不混进可选方案。给选项时先列最便宜的根因修复（例如非封闭测试补标记/deselect、改文档漂移），再列大改（RBAC、eval 扩样），按成本对收益/风险排序，并确保每个发现都有对应项。
- 严重度: warning
- 生成时间: 2026-12-27
- 来源: 会话复盘（human + Claude Code，手动沉淀）

### 证据

- MegaSystem 报告把「14 失败同根因」与「文档漂移（Ontology 887 vs 938；shared 159 vs 205）」只当发现列出，未纳入选项 A/B/C
- 选项 A（RBAC 设计）/ B（eval 扩到 n≥200）/ C（补跑剩余套件）方向部分正确，但漏掉最便宜的根因修复（测试封闭性 + 文档同步），且优先级倒置（先做最贵的 RBAC 设计）；实际补标记 + `addopts` 后默认套件全绿
