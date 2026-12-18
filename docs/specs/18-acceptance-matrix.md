# #18《长任务运行中提醒》验收矩阵

- 日期：2026-12-18
- 实现提交：ticket/18-longtask 本片提交（提交消息含 (#18)）
- 基线：原 123 条测试全绿；本片新增 21 条自动测试（client 19 + host 2）；`npm test` 144/144（0 fail / 0 skipped）。
- 说明：`总测试 ≥136` 是 #14 的六片合计目标（本片到第三段，144 条）；本片按切片下限「新增 ≥10」已达到。

| 已拍板决策 | 自动测试（node:test 用例全名） | 手测 |
|---|---|---|
| #7-Q1 只提醒一次：按连续 running 一段算，false 清零、下次重计 | a continuous running segment reminds once at the long task threshold | H3 |
| #7-Q2 pendingInteraction 期间暂停计时、冻结不重置、不判到点 | a pending interaction freezes the long task timer and resumes without resetting；a pending interaction at the threshold defers the long task reminder until it clears | H3 |
| #7-Q3 页面刷新从头算，不存 sessionStorage | a fresh page load restarts the long task timer and never uses sessionStorage | 自动 |
| #7-Q4 多会话每会话各算各的 | every session keeps its own long task timer；a session first seen mid-run starts its long task timer from the first snapshot | 自动 |
| #7-Q5 页面可见且正在看该会话照常 announce（native 仅 !pageActive） | a visible page still gets the long task toast and chime while the native notification waits for an inactive page | 自动 |
| #7-Q6 默认文案：长任务运行中 / 这轮任务已运行 {duration}，还在继续 + 英文 | the long task reminder uses the default Chinese longtask copy and its elapsed duration；the long task reminder has the default English longtask copy | H3 |
| #7-Q7 提示音复用 done 双音 | the long task reminder reuses the done double chime | 自动 |
| #7-Q8 独立事件开关 longtask，boolean 默认 true | the longtask event switch is a boolean setting that defaults to true；turning off the longtask event switch stops the whole long task announcement | H3 |
| #7-Q9 阈值：分钟 1–120 默认 10 步长 1，存 longtaskThresholdMs 60000–7200000 | longtaskThresholdMs defaults to 600000 and accepts only integers from 60000 to 7200000；the settings events screen adds the long task row with its switch and minute threshold input；the minutes input converts to longtaskThresholdMs and rejects out-of-range minutes；the settings defaults include the longtask switch and the 600000 threshold；normalizeSettings accepts longtaskThresholdMs only within the 60000-7200000 range | H3 |
| #7-Q10 改阈值下一次快照 / 设置变更立即按当前累计重判：改大不收回、改小不重置 | lowering the long task threshold immediately re-judges the running sessions；raising the long task threshold neither withdraws a sent reminder nor resets the accumulated time | H3 |
| #7 实现约定：Date.now() 绝对时间差、每次 reconcile 快照顺手判、undefined 是未知不是 false | a continuous running segment reminds once at the long task threshold；an undefined running value is unknown, not false, for the long task timer；the toast and sound channel switches still gate long task reminders | 自动 |
| #14-Q3 设置页「事件开关」屏补长任务运行中行（开关 + 阈值 [10] 分钟（1–120），不增删移其它控件） | the settings events screen adds the long task row with its switch and minute threshold input；the settings events screen offers the three event switches, all on, and no long-task row；the settings overview counts the three real event switches as 3 / 3 | H6 |
| #14-Q4 最低测试条数：本片新增 ≥10 | 本片新增 21 条（≥10），原 123 条全绿：144/144 pass, 0 fail, 0 skipped | — |
| #14-Q8 回归红线：原 123 条不删不 skip，0 fail | npm test 144/144，0 fail / 0 skipped；原 123 条测试名全在 | — |
| #14-Q9 切片 DoD 五条硬门 | 见本表、提交记录；README / INSTALL 同 PR 更新；无新依赖、零构建纯 JS | — |
| #14-Q10 README / INSTALL 同 PR 回写 | README 行为/设置/测试「共 144 项测试」；INSTALL「pass 144」已改；未留「pass 123」「共 123 项」旧话 | — |

## 旧断言 → 新断言 → 对应决策

| 旧测试（同名保留） | 旧断言 → 新断言 | 对应决策 |
|---|---|---|
| the settings events screen offers the three event switches, all on, and no long-task row（#17 用例，名沿用） | 3 个 switch、无长任务 → 4 个 switch（含 长任务运行中）+ 阈值数字输入（min 1 / max 120 / step 1 / value 10） | #7-Q8/Q9、#14-Q3 设置页随切片补长任务行 |
| the settings overview counts the three real event switches as 3 / 3（#17 用例，名沿用） | 3 / 3 → 4 / 4（longtask 默认 true 进入真实事件开关计数） | #7-Q8、#14-Q3 |
| 共享夹具 SETTINGS_DEFAULTS（test/client.test.mjs） | 追加 longtask: true, longtaskThresholdMs: 600000 两键（所有以它为底的设置对象期望随之含新默认） | #7-Q8/Q9 |

## 手测（H3）

未在本环境启动真实 DSH GUI 做真机手测；等价的自动覆盖见上表。H3（阈值设 1 分钟跑长任务：到点只提醒一次；中途提问暂停、回答后接着算）由本人按 #14-Q7 复核。
