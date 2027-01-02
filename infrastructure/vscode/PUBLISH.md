# Publishing Mipham Code to the VS Code Marketplace

> 维护人操作文档。推荐用**网页上传**（免 PAT / 免 Azure subscription）。

## 前置条件（一次性）

1. **Publisher 必须真实存在**：`package.json` 里的 `publisher: "miphamai"` 必须是
   [VS Code Marketplace](https://marketplace.visualstudio.com/manage) 上真实创建的 publisher。
   - 在 https://marketplace.visualstudio.com/manage → Create publisher，**ID** 填 `miphamai`
     （ID 不可改，Name 随便）。已创建（2026-08-18），勿重复创建。

## 发布步骤（推荐：网页上传，免 PAT）

> ⚠️ `vsce publish` 需要 Azure DevOps PAT，而新建 Azure DevOps 组织现在要求关联
> Azure subscription —— 个人开发者容易被卡。**优先用网页上传，完全绕开 PAT。**

1. **先回填本目录的 `CHANGELOG.md`** —— 它**打进 VSIX**、直接显示在 Marketplace 的
   Changelog 页签。漏掉它就会出现「最新一版的版本说明，内容是上一版的」（2026-09-18 实际发生：
   `package.json` 已 bump 到 0.81.8 而它停在 0.81.7）。
2. bump `package.json` 的 `version`（对齐 CLI 版本）
3. 打包 VSIX：
   ```bash
   cd infrastructure/vscode
   npx vsce package
   ```
4. **验证包内版本**（防打错版本 —— Marketplace 拒重复版本，传错会白跑一趟审核）：
   ```bash
   unzip -p mipham-code-<版本>.vsix extension/package.json | grep -m1 '"version"'
   ```
5. 打开 https://marketplace.visualstudio.com/manage/publishers/miphamai
6. **首次上架**点 **+ New extension** → 选 **Visual Studio Code**（勿选 `vs` / `azure devops`）；
   **后续每个版本**点该扩展行的 **`···` → Update** —— 点 `+ New extension` 会报
   「already exists, use a different name」。两者都上传刚生成的 `.vsix`。

> ⚠️ **上传入口打不开时先分清两种情形**（都以「页面不存在」的样子出现）：
> ① **未登录 / 会话过期** —— 上述 URL 在未登录时一律 302 到
> `app.vssps.visualstudio.com/_signin?reply_to=…`；
> ② 在**没有登录态的浏览器配置档**里打开（如 chrome-devtools MCP 启动的临时 Chrome，
> 它带 `--disable-sync`、无书签无 cookie）—— 会永远被弹回登录页。
> **换真 Chrome 打开再判断「页面在不在」。**

### 上架核验：三个形态（都不需要登录态）

> ⚠️ **上传后立刻查公开 API 很可能仍报旧版本 —— 那是校验窗口，不是失败。**
> 2026-09-19 实测：0.81.9 上传后公开 API 仍报 0.81.8（前一天的版本）。
> **别把「读到旧版本」读成「没传上去」。**

判据是**两个字段一起读**，只看版本号会把「校验中」误读成「没传上去」：

| 形态     | 公开页 `"Version"` | 公开页 `LastUpdatedDateString` | 含义                                  |
| -------- | ------------------ | ------------------------------ | ------------------------------------- |
| ① 未上传 | 旧版本             | **旧时刻**                     | 这一版没到 Marketplace                |
| ② 校验中 | 旧版本             | **新时刻**                     | 上传已收到，正在校验（实测 3–8 分钟） |
| ③ 已发布 | **新版本**         | 新时刻                         | 可安装                                |

0.85.31 实测（2026-11-10）：01:37:59Z 上传 ⇒ 形态②（`Version` 仍 0.85.30、`Last updated`
已是 01:37:59）；01:42:43Z 转形态③（`Version` 0.85.31、`Last updated` 01:42:43），
同时 API 侧 `versions[]` 82 → **83 条**、`flags` = `validated`、`lastUpdated` =
`2026-11-10T01:42:43.173Z` —— 两个探针读的是同一个时刻。

0.85.32 实测（2026-11-10）：13:17:21Z 上传 ⇒ 形态②（`Version` 仍 0.85.31、`Last updated`
已是 13:17:21）；**7.3 分钟时（13:24:39Z）仍是形态②**，用一条全新请求独立复核同样如此
（排除「轮询连接钉在旧 CDN 节点」这一种假象）；13:24:44Z 转形态③（`Version` 0.85.32、
`Last updated` 13:24:44），同时 API 侧 `versions[]` 83 → **84 条**、`flags` = `validated`、
`lastUpdated` = `2026-11-10T13:24:44.597Z` —— 两个探针读的是同一个时刻。**校验窗口 ≈7.4 分钟**
（落到上表 3–8 的上界）。⚠️ 形态② 期间**只有公开页**的 `LastUpdatedDateString` 会跳到上传时刻，
API 的 `versions[0].lastUpdated` 仍指上一版 —— **别拿 API 那个字段判形态②**，两个字段名像、含义不同。

0.85.33 实测（2026-11-13）：13:50:05Z 上传 ⇒ 形态②（`Version` 仍 0.85.32、`Last updated`
已是 13:50:05；此形态在 13:55–13:56 复核三次，API 侧 `versions[]` 始终停在 84 条、`lastUpdated`
仍指 0.85.32 的 `2026-11-10T13:24:44.597Z` —— 再次印证「形态② 别看 API 那个字段」）；13:56:53Z 转形态③
（`Version` 0.85.33、`Last updated` 13:56:53），同时 API 侧 `versions[]` 84 → **85 条**、`flags` = `validated`、
`lastUpdated` = `2026-11-13T13:56:53.757Z` —— 两个探针读的是同一个时刻。**校验窗口 ≈6.8 分钟**（3–8 的中段）。

0.85.36 实测（2026-11-17）：11:58:08Z 上传 ⇒ 形态②（`Version` 仍 0.85.35、`Last updated`
已是 11:58:08；API 侧 `versions[]` 停在 87 条、`versions[0].lastUpdated` 仍指 0.85.35 的
`2026-11-16T11:44:52.523Z`）；12:03:56Z 转形态③（`Version` 0.85.36、`Last updated` 12:03:56、
`PublisherName` = `miphamai`），同时 API 侧 `versions[]` 87 → **88 条**、`flags` = `validated`、
`lastUpdated` = `2026-11-17T12:03:56.073Z` —— 两个探针读的是同一时刻。**校验窗口 ≈5.8 分钟**（3–8 的中段）。

0.85.37 实测（2026-11-19）：01:22:05Z 上传 ⇒ 形态②（`Version` 仍 0.85.36、`Last updated`
已是 01:22:05；API 侧 `versions[]` 停在 88 条、`versions[0].lastUpdated` 仍指 0.85.36 的
`2026-11-17T12:03:56.073Z`）；01:25:43Z 转形态③（`Version` 0.85.37、`Last updated` 01:25:43、
`PublisherName` = `miphamai`），同时 API 侧 `versions[]` 88 → **89 条**、`flags` = `validated`、
`lastUpdated` = `2026-11-19T01:25:43.003Z` —— 两个探针读的是同一时刻。**校验窗口 ≈3.6 分钟**（3–8 的下段）。

0.85.38 实测（2026-11-19）：04:39:16Z 上传 ⇒ 形态②（`Version` 仍 0.85.37、`Last updated`
已是 04:39:16；API 侧 `versions[]` 停在 89 条、`versions[0].lastUpdated` 仍指 0.85.37 的
`2026-11-19T01:25:43.003Z`）；04:47:34Z 转形态③（`Version` 0.85.38、`Last updated` 04:47:34、
`PublisherName` = `miphamai`），同时 API 侧 `versions[]` 89 → **90 条**、`flags` = `validated`、
`lastUpdated` = `2026-11-19T04:47:34.603Z` —— 两个探针读的是同一时刻。**校验窗口 ≈8.3 分钟**（略高于 3–8 的上界）。

0.85.39 实测（2026-11-19）：本次**未观察到形态②** —— 首次探针即形态③（公开页 `Version` 0.85.39、
`Last updated` 10:27:25；API 侧 `versions[]` 90 → **91 条**、`versions[0].flags` = `validated`、
`lastUpdated` = `2026-11-19T10:27:25.93Z`、`PublisherName` = `miphamai`），两个探针读的是同一时刻。
上传时刻未被本方探针捕获 ⇒ **本次不记校验窗口**（形态② 是概率不是必然 —— 上传后首读即 `validated`
的先例已有，别把「没等到翻页」读成「上传失败」）。

0.85.40 实测（2026-11-20）：本次同样**未观察到形态②** —— 首次探针即形态③（公开页 `Version` 0.85.40；
API 侧 `versions[]` 91 → **92 条**、`versions[0].flags` = `validated`、
`lastUpdated` = `2026-11-20T04:37:03.1Z`、`PublisherName` = `miphamai`），两个探针读的是同一时刻。
公开页的 `Last updated` 本次读在另一个节点上（纯文本为空），时刻以 API 的 `lastUpdated` 为准。

0.85.41 实测（2026-11-20）：上传后首次探针（20:33:27 +0800）仍是形态① —— API `versions[]` 92 条、首位停在上一版、`lastUpdated` 仍指上一版的 `2026-11-20T04:37:03.1Z`；20:36:39 读到形态③（`versions[]` 92 → **93 条**、`versions[0].flags` = `validated`、`lastUpdated` = `2026-11-20T12:36:12.12Z`、`PublisherName` = `miphamai`；公开页 `Version` 0.85.41、`LastUpdatedDateString` = `Fri, 20 Nov 2026 12:36:12 GMT` —— 两个探针读的是同一时刻）。**本次未观察到形态②**：校验窗口内只轮询了 API、没有同时打公开页 ⇒「公开页先翻、API 后翻」这一段**未被验证**，别把「没看到」写成「不存在」；上传时刻未被本方探针捕获。

0.85.42 实测（2026-11-22）：上传后**首读即形态③**，本次未观察到形态①/② —— API 侧 `versions[]` 93 → **94 条**、`versions[0].version` = `0.85.42`、`versions[0].flags` = `validated`、`lastUpdated` = `2026-11-22T06:52:10.107Z`、`PublisherName` = `miphamai`、`publisher.flags` = `verified`；`.vsix` **82,439 B** / sha256 `7c829416…` / 包内 version 0.85.42。**不记校验窗口**（窗口是概率不是必然）。

0.85.43 实测（2026-11-22）：`10:37Z` 上传；首读仍是 0.85.42（校验窗口），复读 `versions[]` 94 → **95 条**、`versions[0].version` = `0.85.43`、`flags` = `validated`、`lastUpdated` = `2026-11-22T10:42:49.34Z`；`.vsix` **83,586 B** / sha256 `18cf5064…` / 包内 0.85.43。

0.85.44 实测（2026-11-22）：`.vsix` **84,548 B** / sha256 `a1c5ec4b…` / 9 文件 / 包内 `0.85.44`（20:20 +0800 打包，用户随后网页上传，上传时刻未被探针捕获）。`12:36:27Z` 首读：API `versions[]` **95 条**、首位仍是 `0.85.43`（`lastUpdated 10:42:49.34Z`）、`0.85.44` 未出现 —— **API 侧形态②**（公开页未读，故「公开页先翻」仍未验证）。`12:38:17Z` 转形态③：`versions[]` 95 → **96 条**、`versions[0].version` = `0.85.44`、`flags` = `validated`、`lastUpdated` = `2026-11-22T12:38:17.073Z`、`PublisherName` = `miphamai`。上传时刻未知 ⇒ **不记窗口时长**。

0.85.45 实测（2026-11-24）：`.vsix` **85,188 B** / sha256 `53736df6…` / 9 文件 / 包内 `0.85.45`（用户网页上传）。`07:29:52Z` 首次探到公开页 `LastUpdatedDateString` 已翻到 `Tue, 24 Nov 2026 07:29:52 GMT`，而 `Version` 仍是 `0.85.44`、API `versions[]` 仍 **96 条**、首位 `0.85.44`（`lastUpdated 2026-11-22T12:38:17.073Z`）—— **形态②：上传已登记、校验未完成**。`07:36:50Z` 转形态③：API `versions[]` 96 → **97 条**、`versions[0].version` = `0.85.45`、`flags` = `validated`、`lastUpdated` = `2026-11-24T07:36:39.953Z`；同一时刻公开页 `Version` = `0.85.45`、`LastUpdatedDateString` = `Tue, 24 Nov 2026 07:36:39 GMT`、`PublisherName` = `miphamai`（两个探针读的是同一时刻）。上传时刻未被探针捕获 ⇒ 校验窗口 **≤6 分 47 秒**（`07:29:52Z` 起的上限，不是实测时长）。

0.85.46 实测（2026-11-24）：`.vsix` **86,400 B** / sha256 `5ee37694…` / 9 文件 / 包内 `0.85.46`（用户网页上传）。用户上传后首次探针即**形态③**（本次未观察到形态①/②；上传时刻未被本方探针捕获 ⇒ **不记校验窗口**）：公开页 `Version` = `0.85.46`、`LastUpdatedDateString` = `Tue, 24 Nov 2026 08:49:05 GMT`、`PublisherName` = `miphamai`；API 侧 `versions[]` 97 → **98 条**、`versions[0].version` = `0.85.46`、`flags` = `validated`、`lastUpdated` = `2026-11-24T08:49:05.49Z` —— 两个探针读的是同一时刻。

0.85.48 实测（2026-11-25）：`.vsix` **87,185 B** / sha256 `d86fd4c2…` / 9 文件 / 包内 `0.85.48`（用户网页上传，上传时刻未被探针捕获）。`07:48:46Z` 首读仍是形态①（API `versions[]` **99 条**、首位 `0.85.47`；公开页 `0.85.48` 命中 0）；`07:55:50Z` 复读转形态③：API `versions[]` 99 → **100 条**、`versions[0].version` = `0.85.48`、`flags` = `validated`、`lastUpdated` = `2026-11-25T07:55:02.857Z`；同一时刻公开页（cache-bust）`0.85.48` 命中 **6** 次、内嵌 `"version":"0.85.48"` ⇒ 首个探针到生效 **≤ ≈7 分钟**（上传时刻未捕获，是上限不是实测时长）。
0.85.49 实测（2026-11-26）：`.vsix` **87,919 B** / sha256 `f358b588…` / 9 文件 / 包内 `0.85.49`（用户网页上传，上传时刻未被探针捕获）。`03:16:46Z` 首读即**形态②：上传已登记、校验未完成** —— 公开页 `LastUpdatedDateString` 已翻到 `Thu, 26 Nov 2026 03:15:55 GMT`，而 `Version` 仍 `0.85.48`（`0.85.49` 命中 0）、API `versions[]` 仍 **100 条**、首位 `0.85.48`（`lastUpdated 2026-11-25T07:55:02.857Z`）。按 25–30 秒轮询 API：`03:21:35Z` 仍 100 条；`03:22:03Z` 转**形态③**：`versions[]` 100 → **101 条**、`versions[0].version` = `0.85.49`、`flags` = `validated`、`lastUpdated` = `2026-11-26T03:21:36.037Z`；同一时刻公开页（cache-bust）`Version` = `0.85.49`、`LastUpdatedDateString` = `Thu, 26 Nov 2026 03:21:36 GMT`、`0.85.49` 命中 **6** 次、内嵌 `"version":"0.85.49"`、`PublisherName` = `miphamai`（两个探针读的是同一时刻）。上传时刻未捕获 ⇒ 校验窗口 **≤5 分 41 秒**（`03:15:55Z` 起的上限，不是实测时长）。
0.85.50 实测（2026-11-26）：`.vsix` **88,535 B** / sha256 `fa18c3ec…` / 9 文件 / 包内 `0.85.50`（20:56 +0800 本地 `npx @vscode/vsce package` 打包，9 文件 198,190 B 解包清单；用户网页上传，上传时刻未被探针捕获）。`13:04:07Z` **首个探针即形态③（两读同刻一致）**：公开页（cache-bust）`Version` = `0.85.50`、`LastUpdatedDateString` = `Thu, 26 Nov 2026 13:00:53 GMT`、`0.85.50` 命中 **6** 次、内嵌 `"version":"0.85.50"`、`PublisherName` = `miphamai`（`verified`）；同刻 API `versions[]` 101 → **102 条**、`versions[0].version` = `0.85.50`、`flags` = `validated`、`lastUpdated` = `2026-11-26T13:00:53.197Z`。上传时刻未捕获 ⇒ **不记校验窗口**（首个探针到生效的时长不可测，不写成上限冒充实测）。
0.85.51 实测（2026-11-28）：`.vsix` **88,989 B** / sha256 `ef82e78b…` / 9 文件 / 包内 `0.85.51`（本地 `npx --no-install @vscode/vsce package` 打包，9 文件解包清单 199,745 B；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。`05:32Z` 探针仍**形态①**（API `versions[]` **102 条**、首位 `0.85.50`）；用户网页上传后 `05:43:33Z` 双探针**形态③（同刻一致）**：API `versions[]` 102 → **103 条**、`versions[0].version` = `0.85.51`、`flags` = `validated`、`lastUpdated` = `2026-11-28T05:36:01.653Z`、`publisher` = `miphamai`（`verified`）；公开页（cache-bust）`Version` = `0.85.51`、`LastUpdatedDateString` = `Sat, 28 Nov 2026 05:36:01 GMT`、`0.85.51` 命中 **6** 次、内嵌 `"version":"0.85.51"`。上传时刻未被探针捕获 ⇒ **不记校验窗口**；`05:32Z` → 翻页 **≤ ≈4 分钟**（`05:36:01Z` 起算的上限，不是实测时长）。

0.85.52 实测（2026-11-28）：`.vsix` **89,317 B** / sha256 `994659ff…` / 9 文件 / 包内 `0.85.52`（本地 `npx --no-install @vscode/vsce package` 打包，9 文件解包清单 200,073 B）。本轮为**DeepSeek 正式模型名对齐**（`deepseek-flash` 成为正式 id 与默认模型），扩展本体是薄启动器、包内只随版本号变化。`06:22:19Z` 首读为**形态②：上传已登记、校验未完成** —— 公开页（cache-bust）`LastUpdatedDateString` 已跳到 `Sat, 28 Nov 2026 06:21:52 GMT`（= 上传登记时刻），而 `Version` 仍 `0.85.51`（`0.85.52` 命中 0）、API `versions[]` 仍 **103 条**、首位 `0.85.51`。按 30 秒轮询 API：`06:25:55Z` 转**形态③** —— `versions[]` 103 → **104 条**、`versions[0].version` = `0.85.52`、`flags` = `validated`、`lastUpdated` = `2026-11-28T06:25:29.7Z`；同一时刻公开页（cache-bust）`Version` = `0.85.52`、`LastUpdatedDateString` = `Sat, 28 Nov 2026 06:25:29 GMT`、`0.85.52` 命中 **6** 次、内嵌 `"version":"0.85.52"`、`PublisherName` = `miphamai`（两个探针读的是同一时刻）。**校验窗口 ≈3 分 38 秒**（起点是公开页登记的 `06:21:52Z`，不是点击上传的时刻）。

0.85.53 实测（2026-11-28）：`.vsix` **90,006 B** / sha256 `002016e0…` / 9 文件 / 包内 `0.85.53`（本地 `npx --no-install @vscode/vsce package` 打包，9 文件解包清单 203,321 B；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 **CC slash command 能力级对齐**（6 个能力命令 + 3 个兼容别名，141 → 150），扩展本体是薄启动器、包内只随版本号变化。用户网页上传后，`07:39:08Z` 首读为**形态②：上传已登记、校验未完成** —— 公开页（cache-bust）`LastUpdatedDateString` 已跳到 `Sat, 28 Nov 2026 07:39:08 GMT`，而 `Version` 仍 `0.85.52`（`0.85.53` 命中 0）、API `versions[]` 仍 **104 条**、首位 `0.85.52`（`lastUpdated` = `2026-11-28T06:25:29.7Z`）。按 30 秒轮询 API：`07:45:56Z` 转**形态③（两读同刻一致）** —— `versions[]` 104 → **105 条**、`versions[0].version` = `0.85.53`、`flags` = `validated`、`lastUpdated` = `2026-11-28T07:45:56.153Z`、`publisher` = `miphamai`；公开页（cache-bust）`Version` = `0.85.53`、`LastUpdatedDateString` = `Sat, 28 Nov 2026 07:45:56 GMT`、`0.85.53` 命中 **6** 次、内嵌 `"version":"0.85.53"`。**校验窗口 ≈6 分 48 秒**（起点是公开页登记的 `07:39:08Z`，不是点击上传的时刻）。

0.85.54 实测（2026-12-03）：`.vsix` **90,787 B** / sha256 `985dc35d…` / 9 文件 / 包内 `0.85.54`（本地 `npx --yes @vscode/vsce package` 打包，9 文件解包清单 206,046 B；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 **CC 2.1.333–335 考古两批共 26 项**，扩展本体是薄启动器、包内只随版本号变化。用户网页上传后，`04:34:57Z` 首读为**形态②：上传已登记、校验未完成** —— 公开页（cache-bust）`LastUpdatedDateString` 已跳到 `Thu, 03 Dec 2026 04:34:57 GMT`，而 `Version` 仍 `0.85.53`（`0.85.54` 命中 0）、API `versions[]` 仍 **105 条**、首位 `0.85.53`（`lastUpdated` = `2026-11-28T07:45:56.153Z`）；`04:36:52Z`–`04:39:01Z` 轮询五次仍为形态②。`04:39:33Z` 转**形态③（两读同刻一致）** —— `versions[]` 105 → **106 条**、`versions[0].version` = `0.85.54`、`flags` = `validated`、`lastUpdated` = `2026-12-03T04:39:06.677Z`；公开页（cache-bust）`Version` = `0.85.54`、`LastUpdatedDateString` = `Thu, 03 Dec 2026 04:39:06 GMT`、`0.85.54` 命中 **6** 次、内嵌 `"version":"0.85.54"`、`PublisherName` = `miphamai`。**校验窗口 ≈4 分 9 秒**（起点是公开页登记的 `04:34:57Z`，不是点击上传的时刻）。

0.85.55 实测（2026-12-03）：`.vsix` **91,255 B** / sha256 `ae0262fc…` / 9 文件 / 包内 `0.85.55`（本地 `npx --yes @vscode/vsce package` 打包，9 文件解包清单 208,126 B；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为收尾评审闸门 + 观察式验证基线 + auto 自检可见，扩展本体是薄启动器、包内只随版本号变化。用户网页上传后，`12:43:02Z` 首读为**形态②：上传已登记、校验未完成** —— 公开页（cache-bust）`LastUpdatedDateString` 已跳到 `Thu, 03 Dec 2026 12:43:02 GMT`，而 `Version` 仍 `0.85.54`（`0.85.55` 命中 0）、API `versions[]` 仍 **106 条**、首位 `0.85.54`（`lastUpdated` = `2026-12-03T04:39:06.677Z`）。按 30 秒轮询，`12:49:53Z` 转**形态③（两读同刻一致）** —— `versions[]` 106 → **107 条**、`versions[0].version` = `0.85.55`、`flags` = `validated`、`lastUpdated` = `2026-12-03T12:49:53.503Z`；公开页（cache-bust）`Version` = `0.85.55`、`LastUpdatedDateString` = `Thu, 03 Dec 2026 12:49:53 GMT`、`0.85.55` 命中 **6** 次。**校验窗口 ≈6 分 51 秒**（起点是公开页登记的 `12:43:02Z`，不是点击上传的时刻）。
0.85.56 实测（2026-12-03）：`.vsix` **91,613 B** / sha256 `580e0b28…` / 9 文件 / 包内 `0.85.56`（本地 `npx --yes @vscode/vsce package` 打包，9 文件解包清单 209,924 B；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为交互式权限审批 + transcript 感知 auto 分类器，扩展本体是薄启动器、包内只随版本号变化。用户网页上传后，`13:57:42Z` 首次读到**形态②：上传已登记、校验未完成** —— 公开页（cache-bust）`LastUpdatedDateString` 已跳到 `Thu, 03 Dec 2026 13:57:42 GMT`，而 `Version` 仍 `0.85.55`（`0.85.56` 命中 0）、API `versions[]` 仍 **107 条**、首位 `0.85.55`（`lastUpdated` = `2026-12-03T12:49:53.503Z`）。按 30 秒轮询，`14:05:23Z` 转**形态③（两读同刻一致；`14:05:33Z` 复读仍一致）** —— `versions[]` 107 → **108 条**、`versions[0].version` = `0.85.56`、`flags` = `validated`、`lastUpdated` = `2026-12-03T14:05:04.823Z`；公开页（cache-bust）`Version` = `0.85.56`、`LastUpdatedDateString` = `Thu, 03 Dec 2026 14:05:04 GMT`、`0.85.56` 命中 **6** 次、内嵌 `"version":"0.85.56"`。**校验窗口 ≈7 分 22 秒**（起点是公开页登记的 `13:57:42Z`，不是点击上传的时刻）。
0.85.57 实测（2026-12-04）：`.vsix` **91,954 B** / sha256 `53b3d7b0…` / 9 文件 / 包内 `0.85.57`（本地 `npx --yes @vscode/vsce package` 打包，9 文件解包清单 211,630 B；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 MCP 启动进度 + 可操作超时提示，扩展本体是薄启动器、包内只随版本号变化。用户网页上传后，`03:05:06Z` 首读为**形态②：上传已登记、校验未完成** —— 公开页（cache-bust）`LastUpdatedDateString` 已跳到 `Fri, 04 Dec 2026 03:05:06 GMT`，而 `Version` 仍 `0.85.56`（`0.85.57` 命中 0）、API `versions[]` 仍 **108 条**、首位 `0.85.56`（`lastUpdated` = `2026-12-03T14:05:04.823Z`）。按 30 秒轮询，`03:11:55Z` 转**形态③** —— `versions[]` 108 → **109 条**、`versions[0].version` = `0.85.57`、`flags` = `validated`、`lastUpdated` = `2026-12-04T03:11:20.72Z`；公开页 `Version` = `0.85.57`、`LastUpdatedDateString` = `Fri, 04 Dec 2026 03:11:20 GMT`、`0.85.57` 命中 **6** 次、内嵌 `"version":"0.85.57"`。**校验窗口 ≈6 分 14 秒**（起点是公开页登记的 `03:05:06Z`）。
0.85.58 实测（2026-12-04）：`.vsix` **92,228 B** / sha256 `e183f942…` / 9 文件 / 包内 `0.85.58`（本地 `npx --yes @vscode/vsce package` 打包，9 文件解包清单 213,185 B；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 npx 启动复用缓存 + 失败后台预热，扩展本体是薄启动器、包内只随版本号变化。用户网页上传后，`03:39:29Z` 首读为**形态②：上传已登记、校验未完成** —— 公开页（cache-bust）`LastUpdatedDateString` 已跳到 `Fri, 04 Dec 2026 03:30:55 GMT`，而 `Version` 仍 `0.85.57`（`0.85.58` 命中 0）、API `versions[]` 仍 **109 条**、首位 `0.85.57`（`lastUpdated` = `2026-12-04T03:11:20.72Z`）。按 30 秒轮询，`03:40:30Z` 转**形态③** —— `versions[]` 109 → **110 条**、`versions[0].version` = `0.85.58`、`flags` = `validated`、`lastUpdated` = `2026-12-04T03:40:22.14Z`；`03:40:41Z` 公开页复读 `Version` = `0.85.58`、`LastUpdatedDateString` = `Fri, 04 Dec 2026 03:40:22 GMT`、`0.85.58` 命中 **6** 次、内嵌 `"version":"0.85.58"`、`PublisherName` = `miphamai`。**校验窗口 ≈9 分 27 秒**（起点是公开页登记的 `03:30:55Z`，不是点击上传的时刻）。

0.85.59 实测（2026-12-04）：`.vsix` **92,475 B** / sha256 `fa09e880…` / 9 文件 / 包内 `0.85.59`（本地 `npx --yes @vscode/vsce package` 打包，9 文件解包清单 214,665 B；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 npx 缓存命中提示去掉重复版本号，扩展本体是薄启动器、包内只随版本号变化。用户网页上传后，`04:29:03Z` 首读为**形态②：上传已登记、校验未完成** —— 公开页（cache-bust）`LastUpdatedDateString` 已跳到 `Fri, 04 Dec 2026 04:23:56 GMT`，而 `Version` 仍 `0.85.58`（`0.85.59` 命中 0）、API `versions[]` 仍 **110 条**、首位 `0.85.58`（`lastUpdated` = `2026-12-04T03:40:22.14Z`）。按 30 秒轮询，`04:29:47Z` 转**形态③** —— `versions[]` 110 → **111 条**、`versions[0].version` = `0.85.59`、`flags` = `validated`、`lastUpdated` = `2026-12-04T04:29:14.307Z`；`04:29:57Z` 公开页复读 `Version` = `0.85.59`、`LastUpdatedDateString` = `Fri, 04 Dec 2026 04:29:14 GMT`、`0.85.59` 命中 **6** 次、内嵌 `"version":"0.85.59"`、`PublisherName` = `miphamai`。**校验窗口 ≈5 分 18 秒**（起点是公开页登记的 `04:23:56Z`，不是点击上传的时刻）。

0.85.60 实测（2026-12-04）：`.vsix` **92,857 B** / sha256 `3a398210…` / 9 文件 / 包内 `0.85.60`（本地 `npx --yes @vscode/vsce package` 打包，9 文件解包清单 216,553 B；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 CC 2.1.336 第 44 档的 6 个修复单元（插件 JSON BOM / `plugin validate` / 压缩放弃告警 / worktree git 超时 / ANSI 剥整条 / Glob 前缀剪枝），扩展本体是薄启动器、包内只随版本号变化。用户网页上传后，`14:23:26Z` 首读为**形态②：上传已登记、校验未完成** —— 公开页（cache-bust）`LastUpdatedDateString` 已跳到 `Fri, 04 Dec 2026 14:21:53 GMT`，而 `Version` 仍 `0.85.59`（`0.85.60` 命中 0）、API `versions[]` 仍 **111 条**、首位 `0.85.59`（`lastUpdated` = `2026-12-04T04:29:14.307Z`）。按 30 秒轮询，`14:27:54Z` 转**形态③** —— `versions[]` 111 → **112 条**、`versions[0].version` = `0.85.60`、`flags` = `validated`、`lastUpdated` = `2026-12-04T14:27:18.27Z`；`14:28:02Z` 公开页复读 `Version` = `0.85.60`、`LastUpdatedDateString` = `Fri, 04 Dec 2026 14:27:18 GMT`、`0.85.60` 命中 **6** 次、内嵌 `"version":"0.85.60"`、`PublisherName` = `miphamai`。**校验窗口 ≈5 分 25 秒**（起点是公开页登记的 `14:21:53Z`，不是点击上传的时刻）。
0.85.61 实测（2026-12-05）：`.vsix` **97,458 B** / sha256 `a11216b7…` / 10 文件 / 包内 `0.85.61`（本地 `npx --yes @vscode/vsce package` 打包，10 文件解包清单 229,852 B；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 daemon 可观测性与调度收口 + 会话审计，扩展新增 `editor-context.js`（编辑器选中区与诊断共享）⇒ 包内文件 9 → **10**。用户网页上传后，`12:48:19Z` 首次探针即**形态③（两读同刻一致）** —— 公开页（cache-bust）`Version` = `0.85.61`、`LastUpdatedDateString` = `Sat, 05 Dec 2026 12:47:10 GMT`、`0.85.61` 命中 **6** 次、内嵌 `"version":"0.85.61"`、`PublisherName` = `miphamai`（`verified`）；同刻 API `versions[]` 112 → **113 条**、`versions[0].version` = `0.85.61`、`flags` = `validated`、`lastUpdated` = `2026-12-05T12:47:10.733Z`。**未捕获上传时刻与校验中段**：公开页登记 `12:47:10Z`，首个探针 `12:48:19Z` 已是 ③ ⇒ 校验窗口 **≤1 分 9 秒**（`12:47:10Z` 起的上限，不是实测时长）。
0.85.62 实测（2026-12-06）：`.vsix` **97,984 B** / sha256 `f8b218b6…` / 10 文件 / 包内 `0.85.62`（本地 `npx --no-install @vscode/vsce package` 打包，10 文件解包清单 231,627 B；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 CC 2.1.337 第 45 档的 3 个修复单元（OpenAI 兼容断流识别 / `-p` 未检查动作 exit 1 / 分类器看紧邻提问），扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：`05:09:45Z` 首读形态②（公开页 `LastUpdatedDateString` = `Sun, 06 Dec 2026 05:03:28 GMT`、`Version` 仍 `0.85.61`、API `versions[]` 113 条）；`05:09:54Z` 首探即形态③ —— API `versions[]` 113 → **114 条**、`versions[0].version` = `0.85.62`、`flags` = `validated`、`lastUpdated` = `2026-12-06T05:09:42.017Z`；公开页 `Version` = `0.85.62`、`LastUpdatedDateString` = `Sun, 06 Dec 2026 05:09:42 GMT`、命中 **6** 次、内嵌 `"version":"0.85.62"`；**校验窗口 ≈6 分 14 秒**（起点是公开页登记的 `05:03:28Z`。

0.85.63 实测（2026-12-06）：`.vsix` **98,368 B** / sha256 `bacf62fd…` / 10 文件 / 包内 `0.85.63`（本地 `npx --no-install @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为评审闸门误报修复 + 收尾评审可见，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：`09:46:03Z` 首个探针即**形态③（两读同刻一致）** —— 公开页（cache-bust）`Version` = `0.85.63`、`LastUpdatedDateString` = `Sun, 06 Dec 2026 09:39:53 GMT`、`0.85.63` 命中 **6** 次、内嵌 `"version":"0.85.63"`、`PublisherName` = `miphamai`；同刻 API `versions[]` 114 → **115 条**（计数用 flags 63；flags 914 带 `0x200` 只回 1 条，本轮再次复现）、`versions[0].version` = `0.85.63`、`flags` = `validated`、`lastUpdated` = `2026-12-06T09:39:53.127Z`。上传时刻与形态②未被探针捕获 ⇒ 不记实测窗口；公开页登记 `09:39:53Z` 到首个探针 `09:46:03Z` 已是 ③ ⇒ **窗口 ≤6 分 10 秒**（上限，不是实测时长）。

0.85.64 实测（2026-12-07）：`.vsix` **98,830 B** / sha256 `9a0b4ab9…` / 10 文件 / 包内 `0.85.64`（本地 `npx --no-install @vscode/vsce package` 打包，10 文件解包清单 234,960 B；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为权限提示与审批行为对齐 + 先跑代码再报结果，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：`12:47:45Z` 首探为**形态②**（公开页 `LastUpdatedDateString` 已跳到 `Mon, 07 Dec 2026 12:47:03 GMT`、`Version` 仍为上一版、`0.85.64` 命中 0、API `versions[]` 115 条）；`12:54:14Z` 转**形态③（两读同刻一致）** —— 公开页（cache-bust）`Version` = `0.85.64`、`LastUpdatedDateString` = `Mon, 07 Dec 2026 12:53:50 GMT`、`0.85.64` 命中 **6** 次、内嵌 `"version":"0.85.64"`、`PublisherName` = `miphamai`；同刻 API `versions[]` 115 → **116 条**、`versions[0].version` = `0.85.64`、`flags` = `validated`、`lastUpdated` = `2026-12-07T12:53:50.86Z`。**校验窗口 ≈6 分 47 秒**（起点是公开页登记的 `12:47:03Z`，不是点击上传的时刻）。

0.85.65 实测（2026-12-10）：`.vsix` **99,190 B** / sha256 `48a79fc0…` / 10 文件 / 包内 `0.85.65`（本地 `npx --no-install @vscode/vsce package` 打包，10 文件解包清单 236,512 B；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为斜杠命令参数引号感知，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：`02:01Z` 首探为**形态②**（公开页 `LastUpdatedDateString` 已跳到 `Thu, 10 Dec 2026 01:54:41 GMT`、`Version` 仍 `0.85.64`、`0.85.65` 命中 0、API `versions[]` 116 条）；`02:08Z` 转**形态③（两读同刻一致）** —— 公开页（cache-bust）`Version` = `0.85.65`、`LastUpdatedDateString` = `Thu, 10 Dec 2026 02:03:33 GMT`、`0.85.65` 命中 **6** 次、内嵌 `"version":"0.85.65"`、`PublisherName` = `miphamai`；同刻 API `versions[]` 116 → **117 条**、`versions[0].version` = `0.85.65`、`flags` = `validated`、`lastUpdated` = `2026-12-10T02:03:33.06Z`。**校验窗口 ≈8 分 52 秒**（起点是公开页登记的 `01:54:41Z`，不是点击上传的时刻）。

0.85.66 实测（2026-12-10）：`.vsix` **99,623 B** / sha256 `ab8a87cc…` / 10 文件 / 包内 `0.85.66`（本地 `npx --no-install @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 `/crsi handoff` 点火量具，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：API（flags 63）`versions[]` 117 → **118 条**、`versions[0].version` = `0.85.66`、`flags` = `validated`、`lastUpdated` = `2026-12-10T14:48:17.27Z`；公开页 `LastUpdatedDateString` = `Thu, 10 Dec 2026 14:48:17 GMT`（与 API 同值）。上传时刻与形态②未被探针捕获 ⇒ 不记校验窗口。

0.85.67 实测（2026-12-11）：`.vsix` **99,707 B** / sha256 `0e630087…` / **10** 文件 / 包内 `0.85.67`（本地 `npx --no-install @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为指令载荷上限移到 `prompt-exclude` 之后，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：`08:22:46Z` 探针为**形态③（两读同刻一致）** —— 公开页（cache-bust）`Version` = `0.85.67`、`LastUpdatedDateString` = `Fri, 11 Dec 2026 08:22:46 GMT`、`0.85.67` 命中 **6** 次、内嵌 `"version":"0.85.67"`、`PublisherName` = `miphamai`；同刻 API（flags 63）`versions[]` 118 → **119 条**、`versions[0].version` = `0.85.67`、`flags` = `validated`、`lastUpdated` = `2026-12-11T08:22:46.187Z`。上传时刻与形态②未被探针捕获 ⇒ 不记校验窗口。

0.85.68 实测（2026-12-11）：`.vsix` **100,324 B** / sha256 `e84f7dde…` / **10** 文件 / 包内 `0.85.68`（本地 `npx --no-install @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 CRSI 尝试记忆与失败构成，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：`12:04:15Z` 首探为**形态②**（公开页 `LastUpdatedDateString` 已跳到 `Fri, 11 Dec 2026 12:02:16 GMT`、`Version` 仍 `0.85.67`、`0.85.68` 命中 0、API `versions[]` 仍 **119 条**）；`12:08:57Z` 探针为**形态③（两读同刻一致）** —— 公开页（cache-bust）`Version` = `0.85.68`、`LastUpdatedDateString` = `Fri, 11 Dec 2026 12:08:30 GMT`、`0.85.68` 命中 **6** 次、内嵌 `"version":"0.85.68"`、`PublisherName` = `miphamai`；同刻 API（flags 63）`versions[]` 119 → **120 条**、`versions[0].version` = `0.85.68`、`flags` = `validated`、`lastUpdated` = `2026-12-11T12:08:30.853Z`。**校验窗口 ≈6 分 14 秒**（起点是公开页登记的 `12:02:16Z`，不是点击上传的时刻）。

0.85.69 实测（2026-12-12）：`.vsix` **101,048 B** / sha256 `8775bead…` / **10** 文件 / 包内 `0.85.69`（本地 `npx --no-install @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。网页上传经 CDP（用户 Chrome）于 `04:10:19Z`；初读形态②（`Version` 仍 `0.85.68`、`LastUpdatedDateString` = `Sat, 12 Dec 2026 04:10:06 GMT`）；`04:16:53Z` 转**形态③** —— 公开页 `Version` = `0.85.69`、命中 `0.85.69` **6** 次、内嵌 `"version":"0.85.69"`、`PublisherName` = `miphamai`；同刻 API `versions[]` 120 → **121 条**、`versions[0].version` = `0.85.69`、`flags` = `validated`、`lastUpdated` = `2026-12-12T04:16:53.827Z`。校验窗口 ≈6 分 34 秒。

0.85.85 实测（2026-12-20）：`.vsix` **106,400 B** / sha256 `aa1ecb3a…` / **10** 文件 / 包内 `0.85.85`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 MCP `envPassthrough`（按名透传 `TUSHARE_TOKEN` 等敏感父进程环境变量到受信任 stdio MCP server），扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：`06:58:25Z` 首个探针即**形态③（两读同刻一致）** —— 公开页（cache-bust）`Version` = `0.85.85`、`LastUpdatedDateString` = `Sun, 20 Dec 2026 06:58:25 GMT`、`0.85.85` 命中 **6** 次、内嵌 `"version":"0.85.85"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 136 → **137 条**、`versions[0].version` = `0.85.85`、`flags` = `validated`、`lastUpdated` = `2026-12-20T06:58:25.637Z`。上传时刻与形态②未被探针捕获 ⇒ 不记校验窗口。

0.85.86 实测（2026-12-20）：`.vsix` **106,847 B** / sha256 `2de85baf…` / **10** 文件 / 包内 `0.85.86`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 Claude 插件命令映射、子代理白名单、MCP 会话重连、Anthropic 网关认证与文件安全加固，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：`09:29:44Z` 探针为**形态③（两读同刻一致）** —— 公开页（cache-bust）`Version` = `0.85.86`、`LastUpdatedDateString` = `Sun, 20 Dec 2026 09:29:44 GMT`、`0.85.86` 命中 **6** 次、内嵌 `"version":"0.85.86"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 137 → **138 条**、`versions[0].version` = `0.85.86`、`flags` = `validated`、`lastUpdated` = `2026-12-20T09:29:44.813Z`。上传登记于 `09:23:30Z`（公开页 `LastUpdatedDateString` 首次翻到 `Sun, 20 Dec 2026 09:23:30 GMT`、`Version` 仍 `0.85.85`、API 仍 137 条）→ 校验窗口 ≈ **6 分 14 秒**。
0.85.87 实测（2026-12-21）：`.vsix` **107,306 B** / sha256 `a949f0b0…` / **10** 文件 / 包内 `0.85.87`（本地 `npx vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 CRSI 任务电池 / 只读诊断、试用期与处方审计读数、`judge/3` 空输出重试、流式心跳停滞与 handoff 信号过滤，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：`16:37:13Z` 探针为**形态③（两读同刻一致）** —— 公开页（cache-bust）`Version` = `0.85.87`、`LastUpdatedDateString` = `Mon, 21 Dec 2026 16:37:13 GMT`、`0.85.87` 命中 **6** 次、内嵌 `"version":"0.85.87"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 138 → **139 条**、`versions[0].version` = `0.85.87`、`flags` = `validated`、`lastUpdated` = `2026-12-21T16:37:13.797Z`。`16:31:21Z` 首探仍为 0.85.86；首个探针到生效 **≤6 分 9 秒**（上传时刻未捕获 ⇒ 不记实测窗口）。
0.85.88 实测（2026-12-22）：`.vsix` **107,843 B** / sha256 `6a656496…` / **10** 文件 / 包内 `0.85.88`（本地 `npx vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 CRSI 多文件配对任务与迁移读数、双轨整合 / rubric 持久化、只读诊断矩阵、载体承诺–适应与单条款消融、真实会话失败信号与 Bash/Git 安全加固，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：用户上传后首个探针即**形态③（两读同刻一致）** —— 公开页（cache-bust）`Version` = `0.85.88`、`LastUpdatedDateString` = `Tue, 22 Dec 2026 13:26:22 GMT`、`0.85.88` 命中 **6** 次、内嵌 `"version":"0.85.88"`、`PublisherName` = `miphamai`；同刻 API（flags 1431）`versions[]` 139 → **140 条**、`versions[0].version` = `0.85.88`、`flags` = `validated`、`lastUpdated` = `2026-12-22T13:26:22.633Z`。上传时刻与形态②未被探针捕获 ⇒ 不记校验窗口。

0.85.89 实测（2026-12-23）：`.vsix` **108,309 B** / sha256 `e63d1e69…` / **10** 文件 / 包内 `0.85.89`（本地 `npx vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 Tier 2 四臂实验台账读数与安全依赖 override，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.89`、`LastUpdatedDateString` = `Wed, 23 Dec 2026 03:26:34 GMT`、`0.85.89` 命中 **6** 次、内嵌 `"version":"0.85.89"`、`PublisherName` = `miphamai`；同刻 API（flags 63）`versions[]` 140 → **141 条**、`versions[0].version` = `0.85.89`、`flags` = `validated`、`lastUpdated` = `2026-12-23T03:26:34.403Z`。上传时刻未被探针捕获 ⇒ 不记校验窗口。

0.85.90 实测（2026-12-23）：`.vsix` **108,652 B** / sha256 `c2a1c9d5…` / **10** 文件 / 包内 `0.85.90`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为实时回合状态 / 轮播提示、CC 2.1.354–357 对齐项与 CRSI 任务电池 79 题，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.90`、`LastUpdatedDateString` = `Wed, 23 Dec 2026 14:57:32 GMT`、`0.85.90` 命中 **6** 次、内嵌 `"version":"0.85.90"`、`PublisherName` = `miphamai`；同刻 API（flags 63）`versions[]` 141 → **142 条**、`versions[0].version` = `0.85.90`、`flags` = `validated`、`lastUpdated` = `2026-12-23T14:57:32.383Z`。上传登记 `14:50:31Z`（形态②：公开页 `LastUpdatedDateString` = `14:50:31 GMT`、`Version` 仍 `0.85.89`、`0.85.90` 命中 0）→ 校验窗口 ≈ **7 分 1 秒**。

0.85.91 实测（2026-12-24）：`.vsix` **109,023 B** / sha256 `c22c48e4…` / **10** 文件 / 包内 `0.85.91`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为实验尝试 12 分钟超时 `runTaskPerformanceAttempt`、provider error chunk 处理、R1 稳定失败 cluster-split 配对题与 release workflow darwin Linux 交叉编译，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.91`、`LastUpdatedDateString` = `Thu, 24 Dec 2026 12:52:35 GMT`、`0.85.91` 命中 **6** 次、内嵌 `"version":"0.85.91"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 142 → **143 条**、`versions[0].version` = `0.85.91`、`flags` = `validated`、`lastUpdated` = `2026-12-24T12:52:35.367Z`。上传时刻与形态②未被探针捕获 ⇒ 不记校验窗口。

0.85.92 实测（2026-12-25）：`.vsix` **109,397 B** / sha256 `42183f25…` / **10** 文件 / 包内 `0.85.92`（本地 `npx --no-install @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 RSI-Kernel 只读读数（ABBA 臂序 / 平台期逃脱 / 政策摊销）与 Windows 原生递归删除守卫，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.92`、`LastUpdatedDateString` = `Fri, 25 Dec 2026 04:51:41 GMT`、`0.85.92` 命中 **6** 次、内嵌 `"version":"0.85.92"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 143 → **144 条**、`versions[0].version` = `0.85.92`、`flags` = `validated`、`lastUpdated` = `2026-12-25T04:51:41.987Z`。上传登记 `04:45:26Z`（形态②：公开页 `LastUpdatedDateString` = `04:45:26 GMT`，`Version` 仍上一版；API 143 条）→ 校验窗口 ≈ **6 分 16 秒**（`04:45:26` → `04:51:41.987`；上传时刻取自公开页形态②读数）。

0.85.93 实测（2026-12-25）：`.vsix` **109,788 B** / sha256 `2a8bc985…` / **10** 文件 / 包内 `0.85.93`（本地 `npx --no-install @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 CRSI 内容闸自洽 / prose 提示词基准隔离 / review gate 末轮保留 / Tier 2 分辨率读数，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.93`、`LastUpdatedDateString` = `Fri, 25 Dec 2026 14:48:23 GMT`、`0.85.93` 命中 **6** 次、内嵌 `"version":"0.85.93"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 144 → **145 条**、`versions[0].version` = `0.85.93`、`flags` = `validated`、`lastUpdated` = `2026-12-25T14:48:23.627Z`。上传时刻与形态②未被探针捕获 ⇒ 不记校验窗口。

0.85.94 实测（2026-12-26）：`.vsix` **110,059 B** / sha256 `bf04d365…` / **10** 文件 / 包内 `0.85.94`（本地 `npx --no-install @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 prose 信号选择幂等跳过与任务电池新增 6 道 tdd gate 题（v13 / 87 题），扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.94`、`LastUpdatedDateString` = `Sat, 26 Dec 2026 04:37:51 GMT`、`0.85.94` 命中 **6** 次、内嵌 `"version":"0.85.94"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 145 → **146 条**、`versions[0].version` = `0.85.94`、`flags` = `validated`、`lastUpdated` = `2026-12-26T04:37:51.943Z`。上传登记 `04:33:40Z`（形态②：公开页 `LastUpdatedDateString` = `04:33:40 GMT`，`Version` 仍上一版；API 145 条）→ 校验窗口 ≈ **4 分 12 秒**（`04:33:40` → `04:37:51.943`；上传时刻取自公开页形态②读数）。

0.85.95 实测（2026-12-27）：`.vsix` **110,420 B** / sha256 `2ac1c7d6…` / **10** 文件 / 包内 `0.85.95`（本地 `npx --no-install @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 CRSI 依赖新鲜度提醒、外部 skill 安装内容闸与可复现报告包，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.95`、`LastUpdatedDateString` = `Sun, 27 Dec 2026 02:22:31 GMT`、`0.85.95` 命中 **6** 次、内嵌 `"version":"0.85.95"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 146 → **147 条**、`versions[0].version` = `0.85.95`、`flags` = `validated`、`lastUpdated` = `2026-12-27T02:22:31.64Z`。上传登记 `02:14:34Z`（形态②：公开页 `LastUpdatedDateString` = `02:14:34 GMT`，`Version` 仍上一版；API 146 条）→ 校验窗口 ≈ **7 分 58 秒**（`02:14:34` → `02:22:31.64`；上传时刻取自公开页形态②读数）。

0.85.96 实测（2026-12-27）：`.vsix` **110,732 B** / sha256 `9931dbca…` / **10** 文件 / 包内 `0.85.96`（本地 `npx vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 CRSI 运行时闭环（规则持久化 / 全端 `/crsi` 可达 / 用户级 lessons / 引擎循环评估 / 批准生效语义 / Vajra 保护域）与 ErrorBook-RSI 两项台账，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.96`、`LastUpdatedDateString` = `Sun, 27 Dec 2026 05:27:21 GMT`、`0.85.96` 命中 **6** 次、内嵌 `"version":"0.85.96"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 147 → **148 条**、`versions[0].version` = `0.85.96`、`flags` = `validated`、`lastUpdated` = `2026-12-27T05:27:21.757Z`。上传登记 `05:21:07Z`（形态②：公开页 `LastUpdatedDateString` = `05:21:07 GMT`，`Version` 仍上一版；API 147 条）→ 校验窗口 ≈ **6 分 14 秒**（`05:21:07` → `05:27:21.757`；上传时刻取自公开页形态②读数）。

0.85.97 实测（2026-12-27）：`.vsix` **111,142 B** / sha256 `49036468…` / **10** 文件 / 包内 `0.85.97`（本地 `npx --no-install @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 `/crsi inbox` ignore/clear 与启动静音、只读 Gap Board / zero-effect 统计和 MCP npx 提示静音，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.97`、`LastUpdatedDateString` = `Sun, 27 Dec 2026 07:38:51 GMT`、`0.85.97` 命中 **6** 次、内嵌 `"version":"0.85.97"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 148 → **149 条**、`versions[0].version` = `0.85.97`、`flags` = `validated`、`lastUpdated` = `2026-12-27T07:38:51.773Z`。上传登记 `07:32:36Z`（形态②：公开页 `LastUpdatedDateString` = `07:32:36 GMT`，`Version` 仍上一版；API 148 条）→ 校验窗口 ≈ **6 分 16 秒**（`07:32:36` → `07:38:51.773`；上传时刻取自公开页形态②读数）。

0.85.98 实测（2026-12-27）：`.vsix` **111,443 B** / sha256 `acd714dc…` / **10** 文件 / 包内 `0.85.98`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为系统提示常驻 Analysis Integrity Rules（full/compact 双密度）+ 3 条 warning CRSI 教训，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.98`、`LastUpdatedDateString` = `Sun, 27 Dec 2026 11:24:39 GMT`、`0.85.98` 命中 **6** 次、内嵌 `"version":"0.85.98"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 149 → **150 条**、`versions[0].version` = `0.85.98`、`flags` = `validated`、`lastUpdated` = `2026-12-27T11:24:39.11Z`。上传登记 `11:24:39Z`（首次探针即形态③，未观察到形态② ⇒ 校验窗口不记；上传时刻取自公开页 `LastUpdatedDateString`）。

0.85.99 实测（2026-12-27）：`.vsix` **111,795 B** / sha256 `c656a4a4…` / **10** 文件 / 包内 `0.85.99`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为模型目录刷新、wired footer Tips / `/code-review <effort>` 与 `/crsi stats` 领域 RSI 只读段，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.99`、`LastUpdatedDateString` = `Sun, 27 Dec 2026 13:17:05 GMT`、`0.85.99` 命中 **6** 次、内嵌 `"version":"0.85.99"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 150 → **151 条**、`versions[0].version` = `0.85.99`、`flags` = `validated`、`lastUpdated` = `2026-12-27T13:17:05.797Z`。上传登记 `13:12:55Z`（形态②：公开页 `LastUpdatedDateString` = `13:12:55 GMT`，`Version` 仍上一版；API 150 条）→ 校验窗口 ≈ **4 分 10.8 秒**（`13:12:55` → `13:17:05.797`；上传时刻取自公开页形态②读数）。

0.85.100 实测（2026-12-29）：`.vsix` **112,091 B** / sha256 `7ff5eb59…` / **10** 文件 / 包内 `0.85.100`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为两条 footer Tips、CoEvo-RSI / 因果继承只读段与 `/window` 终端窗口 + 顶部会话长条，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.100`、`LastUpdatedDateString` = `Tue, 29 Dec 2026 09:18:36 GMT`、`0.85.100` 命中 **6** 次、内嵌 `"version":"0.85.100"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 151 → **152 条**、`versions[0].version` = `0.85.100`、`flags` = `validated`、`lastUpdated` = `2026-12-29T09:18:36.023Z`。上传登记 `09:11:48Z`（形态②：公开页 `LastUpdatedDateString` = `09:11:48 GMT`，`Version` 仍上一版）→ 校验窗口 ≈ **6 分 48 秒**（`09:11:48` → `09:18:36`；上传时刻取自公开页形态②读数）。

0.85.101 实测（2026-12-29）：`.vsix` **112,367 B** / sha256 `f3bf6d80…` / **10** 文件 / 包内 `0.85.101`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为统一出站消息 API 与 Slack Socket Mode 渠道，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.101`、`LastUpdatedDateString` = `Tue, 29 Dec 2026 10:21:26 GMT`、`0.85.101` 命中 **6** 次、内嵌 `"version":"0.85.101"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 152 → **153 条**、`versions[0].version` = `0.85.101`、`flags` = `validated`、`lastUpdated` = `2026-12-29T10:21:26.823Z`。上传登记 `10:14:04Z`（形态②：公开页 `LastUpdatedDateString` = `10:14:04 GMT`，`Version` 仍上一版）→ 校验窗口 ≈ **7 分 22 秒**（`10:14:04` → `10:21:26`；上传时刻取自公开页形态②读数）。

0.85.102 实测（2026-12-29）：`.vsix` **112,624 B** / sha256 `a7255bd2…` / **10** 文件 / 包内 `0.85.102`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为统一出站接入心跳通知与渠道审批卡片，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.102`、`LastUpdatedDateString` = `Tue, 29 Dec 2026 10:58:51 GMT`、`0.85.102` 命中 **6** 次、内嵌 `"version":"0.85.102"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 153 → **154 条**、`versions[0].version` = `0.85.102`、`flags` = `validated`、`lastUpdated` = `2026-12-29T10:58:51.763Z`。上传登记 `10:52:04Z`（形态②：公开页 `LastUpdatedDateString` = `10:52:04 GMT`，`Version` 仍上一版）→ 校验窗口 ≈ **6 分 47 秒**（`10:52:04` → `10:58:51`；上传时刻取自公开页形态②读数）。

0.85.103 实测（2026-12-29）：`.vsix` **113,004 B** / sha256 `c909bd7f…` / **10** 文件 / 包内 `0.85.103`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为终端对标系列更新（会话搜索、辅助模型、多目录工作区、ApplyPatch、会话导入、P2 六项），扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.103`、`LastUpdatedDateString` = `Tue, 29 Dec 2026 14:07:26 GMT`、`0.85.103` 命中 **6** 次、内嵌 `"version":"0.85.103"`、`PublisherName` = `miphamai`（`verified`）；同刻 API（flags 63）`versions[]` 154 → **155 条**、`versions[0].version` = `0.85.103`、`flags` = `validated`、`lastUpdated` = `2026-12-29T14:07:26.873Z`。首个探针即形态③（上传时刻未捕获 ⇒ 不记校验窗口）。

0.85.104 实测（2026-12-30）：`.vsix` **113,573 B** / sha256 `fcfa2df5…` / **10** 文件 / 包内 `0.85.104`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 Mipham Code 桌面端（`apps/desktop`）、终端对标批次与 CRSI 基线与范围符号只读诊断，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.104`、`LastUpdatedDateString` = `Wed, 30 Dec 2026 15:26:52 GMT`、`0.85.104` 命中 **6** 次、内嵌 `"version":"0.85.104"`、`PublisherName` = `miphamai`；同刻 API（flags 63）`versions[]` 155 → **156 条**、`versions[0].version` = `0.85.104`、`flags` = `validated`、`lastUpdated` = `2026-12-30T15:26:52.47Z`。上传登记 `15:19:31Z`（形态②：公开页 `LastUpdatedDateString` = `15:19:31 GMT`，`Version` 仍上一版；API 155 条）→ 校验窗口 ≈ **7 分 21 秒**（`15:19:31` → `15:26:52`；上传时刻取自公开页形态②读数）。

0.85.105 实测（2026-12-31）：`.vsix` **113,990 B** / sha256 `23395151…` / **10** 文件 / 包内 `0.85.105`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 RSI 九篇参考来源两批只读诊断 + `/crsi briefing`，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.105`、`LastUpdatedDateString` = `Thu, 31 Dec 2026 06:51:53 GMT`、`0.85.105` 命中 **6** 次、内嵌 `"version":"0.85.105"`、`PublisherName` = `miphamai`；同刻 API（flags 63）`versions[]` 156 → **157 条**、`versions[0].version` = `0.85.105`、`flags` = `validated`、`lastUpdated` = `2026-12-31T06:51:53.87Z`。上传登记 `06:45:40Z`（形态②：公开页 `LastUpdatedDateString` = `06:45:40 GMT`，`Version` 仍上一版；API 156 条）→ 校验窗口 ≈ **6 分 13 秒**（`06:45:40` → `06:51:53`）。

0.85.106 实测（2026-12-31）：`.vsix` **114,250 B** / sha256 `1d6e5e85…` / **10** 文件 / 包内 `0.85.106`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 RSI 九篇参考来源只读诊断第三、四批，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.106`、`LastUpdatedDateString` = `Thu, 31 Dec 2026 08:08:31 GMT`、`0.85.106` 命中 **6** 次、内嵌 `"version":"0.85.106"`、`PublisherName` = `miphamai`；同刻 API（flags 63）`versions[]` 157 → **158 条**、`versions[0].version` = `0.85.106`、`flags` = `validated`、`lastUpdated` = `2026-12-31T08:08:31.48Z`。上传登记 `08:01:42Z`（形态②：公开页 `LastUpdatedDateString` = `08:01:42 GMT`，`Version` 仍上一版；API 157 条）→ 校验窗口 ≈ **6 分 49 秒**（`08:01:42` → `08:08:31`）。

0.85.107 实测（2026-12-31）：`.vsix` **114,661 B** / sha256 `a2c3bc93…` / **10** 文件 / 包内 `0.85.107`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 review gate / auto 模式 / `--dump-config` / 凭据告警 / 转录降噪修复 + CLAUDE.md 文档搬迁，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.107`、`LastUpdatedDateString` = `Thu, 31 Dec 2026 10:29:22 GMT`、`0.85.107` 命中 **6** 次、内嵌 `"version":"0.85.107"`、`PublisherName` = `miphamai`；同刻 API（flags 63）`versions[]` 158 → **159 条**、`versions[0].version` = `0.85.107`、`flags` = `validated`、`lastUpdated` = `2026-12-31T10:29:22.857Z`。上传登记 `10:22:33Z`（形态②：公开页 `LastUpdatedDateString` = `10:22:33 GMT`，`Version` 仍上一版；API 158 条）→ 校验窗口 ≈ **6 分 49 秒**（`10:22:33` → `10:29:22`）。

0.85.108 实测（2027-01-01）：`.vsix` **115,009 B** / sha256 `0542a94a…` / **10** 文件 / 包内 `0.85.108`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 CRSI 只读诊断（层级演化空间 / 多维选择护栏回放）+ 会话删除级联清理，扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.108`、`LastUpdatedDateString` = `Fri, 01 Jan 2027 15:40:52 GMT`、`0.85.108` 命中 **6** 次、内嵌 `"version":"0.85.108"`、`PublisherName` = `miphamai`；同刻 API（flags 63）`versions[]` 159 → **160 条**、`versions[0].version` = `0.85.108`、`flags` = `validated`、`lastUpdated` = `2027-01-01T15:40:52.713Z`。上传登记 `15:35:34Z`（形态②：公开页 `LastUpdatedDateString` = `15:35:34 GMT`，`Version` 仍上一版；API 159 条）→ 校验窗口 ≈ **5 分 18 秒**（`15:35:34` → `15:40:52`）。

0.85.109 实测（2027-01-02）：`.vsix` **115,409 B** / sha256 `19611dad…` / **10** 文件 / 包内 `0.85.109`（本地 `npx --yes @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 Vajra 工具/事件服务接线、agent-system-audit 验收工具、CRSI 闭环 P0/P1、Anthropic 1M context beta 头、全内置 skill 闸门题绑定、变异测试关键文件棘轮与 runTests/approvePending 分支测试；扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.109`、`LastUpdatedDateString` = `Sat, 02 Jan 2027 06:12:11 GMT`、`0.85.109` 命中 **6** 次、内嵌 `"version":"0.85.109"`、`PublisherName` = `miphamai`；同刻 API（flags 63）`versions[]` 160 → **161 条**、`versions[0].version` = `0.85.109`、`flags` = `validated`、`lastUpdated` = `2027-01-02T06:12:11.393Z`。上传登记 `06:06:32Z`（形态②：公开页 `LastUpdatedDateString` = `06:06:32 GMT`，`Version` 仍上一版；API 160 条）→ 校验窗口 ≈ **5 分 39 秒**（`06:06:32` → `06:12:11`）。

0.85.110 实测（2027-01-02）：`.vsix` **115,873 B** / sha256 `f42f5e92…` / **10** 文件 / 包内 `0.85.110`（本地 `npx --no-install @vscode/vsce package` 打包；内层 `changelog.md` 与 `infrastructure/vscode/CHANGELOG.md` 逐字节相同）。本轮为 Vajra 对齐缝安全加固（宪法安全底线 / `Context.provide` 所有权与 seam 保护 / `tool:` 键只能经 `toolService` / 注册键与 `tool.name` 一致性 / 子 scope 递归释放）与 CRSI 启动提示去噪；扩展本体不变 ⇒ 包内仍 10 文件。**已上架 Marketplace**：公开页（cache-bust）`Version` = `0.85.110`、`LastUpdatedDateString` = `Sat, 02 Jan 2027 07:44:47 GMT`、`0.85.110` 命中 **6** 次、内嵌 `"version":"0.85.110"`、`PublisherName` = `miphamai`；同刻 API（flags 63）`versions[]` 161 → **162 条**、`versions[0].version` = `0.85.110`、`flags` = `validated`、`lastUpdated` = `2027-01-02T07:44:47.627Z`。用户已上传；上传时刻未捕获（首探仍为上一版）⇒ 不记校验窗口。

```bash
# A. 公开页（必须 cache-bust，CDN 会给旧读数）
curl -4 -sS -H 'Cache-Control: no-cache' \
  "https://marketplace.visualstudio.com/items?itemName=miphamai.mipham-code&cb=$(date +%s%N)" \
  | grep -o '"Version":"[^"]*"\|LastUpdatedDateString":"[^"]*"' | head -2

# B. 页内同源 extensionquery —— flags 必须带 63（含 0x200）
#    flags 含 0x200 时 versions[] 只回「已通过校验」的版本 ⇒ 校验期间它停在旧版是正常的，
#    别据此判定上传失败；上传成功的旁证是 versions[] 的条数在转 ③ 时恰好 +1。
curl -4 -sS -X POST \
  "https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery?cb=$(date +%s)" \
  -H 'Content-Type: application/json' -H 'Accept: application/json;api-version=7.2-preview.1' \
  -d '{"filters":[{"criteria":[{"filterType":7,"value":"miphamai.mipham-code"}],"pageNumber":1,"pageSize":1,"sortBy":0,"sortOrder":0}],"assetTypes":[],"flags":63}'
```

> ⚠️ **通道会变**：曾出现 `curl` 走 IPv6 被 reset（HTTP 000）而页面本身 200 —— 加 `-4` 即通；
> 也有过直连被墙、只能走浏览器 CDP 的时段。**先用无关站点验通道，再判目标**。
> 登录态 publisher 页上的版本徽章能看到「验证中 / 已通过」字样，仍是最权威的读数，
> 但**它不再是唯一判据**。

## 发布步骤（备选：命令行 vsce，需要 PAT）

```bash
cd infrastructure/vscode
npx vsce login miphamai        # 交互式粘贴 Azure DevOps PAT
npx vsce publish --packagePath mipham-code-<版本>.vsix
```

PAT 生成：https://dev.azure.com/ → 头像 → Personal Access Tokens → scope 勾
**Marketplace → Manage**。（若新建组织要求 Azure subscription，改用上面的网页上传。）

## 关键约束

- **版本必须递增**：Marketplace 不接受与已发布版本重复的 version。每次发布前先在
  `package.json` 里 bump `version`（对齐 CLI 版本）。
- **`.vsix` 是构建产物**，不要提交到 git（已加入 `.gitignore`）。
- **图标必须是真 PNG**：`icon.png` 需为 128×128 真 PNG（Marketplace 拒绝 JPEG 改名；
  2026-08-18 已用 `sips -s format png` 修复）。
- **验证打包**：发布前先 `npx vsce package` 确认构建通过，再 `npx vsce ls` 检查
  内容包含 `LICENSE`、`extension.js`、`package.json`、`README.md`。
- **打进包内的文档会漏出同步清单**：改版本号时问「**哪些文件会进这个包**」（`npx vsce ls`）。
  实测 0.81.9 包内含 9 项，其中 `extension/changelog.md` 与 `extension/PUBLISH.md`
  **都在**（`.vscodeignore` 不排除它们）—— 前者显示在 Marketplace 页签上，
  后者是这份内部手册本身。`bump-version.sh` 的版本一致性清单**不包括**产物内文档。

## 上架后

- 更新 `README.md` 的 Marketplace 段为正式链接
  `https://marketplace.visualstudio.com/items?itemName=miphamai.mipham-code`。
