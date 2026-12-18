# #19《通知模板：按事件可配的标题与正文》验收矩阵

- 日期：2026-12-18
- 实现提交：ticket/19-templates 本片提交（提交消息含 (#19)）
- 基线：原 144 条测试全绿；本片新增 26 条自动测试（client 22 + host 4）；`npm test` 170/170（0 fail / 0 skipped）。
- 说明：`总测试 ≥136` 是 #14 的六片合计目标（本片到第四段，170 条）；本片按切片下限「新增 ≥10」已达到。

| 已拍板决策 | 自动测试（node:test 用例全名） | 手测 |
|---|---|---|
| #3-Q1 覆盖范围：一份 title + body 模板同时管应用内弹窗与系统通知；`DSH · ` 前缀等固定装饰不进模板；未自定义走现有 zh/en COPY | a custom template drives the in-app toast and the Web Notification with the same title and body；a custom template reaches the host notification payload with the same title and body | H5 |
| #3-Q2 粒度：done / approval / plan-review / question / longtask 五类各一份 title/body；留空用该类默认；无全局兜底、无继承 | template selection is per event with no global fallback or inheritance | 自动 |
| #3-Q3 变量白名单 7 个、大小写敏感、取不到渲染空串：{sessionTitle}、{event}、{time}、{projectName}、{toolName}（仅 approval）、{duration}（仅 longtask）、{sessionId} | a custom done template renders all seven whitelist variables；toolName is only provided to approval templates and duration only to longtask templates；projectName falls back to the cwd basename when no workspace title matches | 自动 |
| #3-Q4 语法：单花括号 {name}，只做查表→字符串替换；不支持表达式/条件/格式化/嵌套；文字原样、换行照留、字面花括号无需转义 | template variable names are case sensitive and non-whitelist placeholders stay literal at render；template text keeps newlines and literal braces, and does not HTML-escape text | 自动 |
| #3-Q5 未知变量：保存时拒绝并标红「未知变量 {name}」；孤立/不闭合的 { 当普通文字；渲染只替换白名单 | setSetting accepts a templates object and rejects one with an unknown variable；the settings templates screen refuses an unknown variable edit and shows the red message；an orphan or unclosed brace is ordinary text, not an unknown variable | H5 |
| #3-Q6 空模板：留空或纯空白回退该事件默认；变量无值渲染空串；渲染后空白回退默认（title 不能空） | blank and whitespace-only templates fall back to the event default copy；a template that renders to whitespace falls back to the event default | 自动 |
| #3-Q7 超长：标题 80 / 正文 200 Unicode 码点，保存时限制并显字数；渲染超长截到上限并补「…」，按码点不按字节 | rendered template titles stop at 80 code points and bodies at 200 with an ellipsis；normalizeTemplateSettings accepts all five slots and rejects malformed or unknown template data；the settings templates screen shows the active event template and its character counters | 自动 |
| #3-Q8 全在客户端 announce 渲染：同一组 title/body 交 pushToast/hostNotify/pageNotify；宿主不新增模板解析、不改 /dsh-ding/notify 字段；不 HTML 转义、不 innerHTML、无 eval | a custom template drives the in-app toast and the Web Notification with the same title and body；a custom template reaches the host notification payload with the same title and body；template text keeps newlines and literal braces, and does not HTML-escape text | 自动 |
| #3-Q9 存储：dsh_ding_settings 顶层模板键 templates，五类各 {title:'',body:''}，只存模板原文；走 GET/POST /dsh-ding/settings 整份读写，客户端保存前校验 | the settings defaults include a templates key with five blank event slots；setSetting accepts a templates object and rejects one with an unknown variable；normalizeTemplateSettings accepts all five slots and rejects malformed or unknown template data；the settings defaults include templates for the five events, all blank；normalizeSettings accepts a templates object and fills missing template slots with blanks；normalizeSettings rejects malformed templates and unknown template keys；POST settings round-trips a templates document through the settings route | 自动 |
| #3-Q10 语言：不分语言，一份通用；留空回退才跟 copy() locale 的 zh/en COPY | template text is one shared string across locales while a blank fallback follows the locale copy | 自动 |
| #12 定版·通知模板屏：五类 tab 任务结束 / 审批提醒 / 计划评审 / 提问 / 长任务运行中；每类 标题模板（0 / 80）+ 正文模板（0 / 200）；7 变量白名单；未知变量提示；恢复默认文案 | the settings templates screen has five event tabs, both fields, counters and the variable whitelist；the settings templates screen shows the active event template and its character counters；the settings templates screen saves an edited template through setSetting；the settings templates screen refuses an unknown variable edit and shows the red message；the settings templates screen restores the active event template to the default copy；the settings overview counts how many event templates are still at the default copy | H6 |
| #14-Q3 设置页随切片补「通知模板」屏（五 tab 就位） | the settings templates screen has five event tabs, both fields, counters and the variable whitelist；the settings templates screen shows the active event template and its character counters；the settings templates screen saves an edited template through setSetting；the settings templates screen refuses an unknown variable edit and shows the red message；the settings templates screen restores the active event template to the default copy | H6 |
| #14-Q4 最低测试条数：本片新增 ≥10 | 本片新增 26 条（≥10），原 144 条全绿：170/170 pass, 0 fail, 0 skipped | — |
| #14-Q8 回归红线：原 144 条不删不 skip，0 fail | npm test 170/170，0 fail / 0 skipped；原 144 条测试名全在 | — |
| #14-Q9 切片 DoD 五条硬门 | 见本表、提交记录；README / INSTALL 同 PR 更新；无新依赖、零构建纯 JS | — |
| #14-Q10 README / INSTALL 同 PR 回写 | README 行为/设置/测试「共 170 项测试」；INSTALL「pass 170」已改；未留「pass 144」「共 144 项」旧话 | — |

## 旧断言 → 新断言 → 对应决策

| 旧测试/夹具（同名保留） | 旧断言 → 新断言 | 对应决策 |
|---|---|---|
| 共享夹具 SETTINGS_DEFAULTS（test/client.test.mjs） | 追加 templates: 五类空白模板（所有以它为底的设置对象期望随之含新默认） | #3-Q9 |

## 手测（H5 模板部分）

未在本环境启动真实 DSH GUI 做真机手测；等价的自动覆盖见上表。H5 的模板改文案（应用内与系统通知同文、未知变量被拒）由本人按 #14-Q7 复核。
