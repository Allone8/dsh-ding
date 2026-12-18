# #17《审批提醒：三类事件开关与「等你审批」》验收矩阵

- 日期：2026-12-18
- 实现提交：ticket/17-approval 本片提交（提交消息含 (#17)）
- 基线：原 99 条测试全绿；本片新增 24 条自动测试（client 22 + host 2）；`npm test` 123/123（0 fail / 0 skipped）。
- 说明：`总测试 ≥136` 是 #14 的六片合计目标（本片只到第二段，123 条）；本片按切片下限「新增 ≥8」已达到。

| 已拍板决策 | 自动测试（node:test 用例全名） | 手测 |
|---|---|---|
| #9-Q1 触发判据：只认 pendingInteraction.kind === 'approval' | an approval pending interaction pops an approval toast with the default copy；an AskUserQuestionIntent kind approval question is not an approval reminder；plan-review and question pending slots never produce an approval reminder；a higher-priority question replaces the approval toast and does not bring it back | H2 |
| #9-Q2 默认文案与事件显示名 | an approval pending interaction pops an approval toast with the default copy；eventDisplayName returns the approval event display name 审批提醒；the approval native notification uses the same badge and {toolName} message | H2 |
| #9-Q3 字段显示：toolName + displayReason / reason / 200 码点 | approval message includes toolName and prefers the localized displayReason over reason；approval displayReason follows the UI locale and falls back to en；approval message falls back from displayReason to reason and then to the bare toolName；approval message is single-lined plain text capped at 200 code points；an approval toast renders its detail from pendingInteraction fields | H2 |
| #9-Q4 视觉沿用 ask 琥珀色 / 圆点 / role=alert，data-kind=approval | an approval toast carries alert role, its own data-kind and the ask amber styling | H2 |
| #9-Q5 时长沿用 ask：toast 10 分钟，原生通知 durationMs | the approval toast lingers ten minutes while its native notification follows durationMs | H2 |
| #9-Q6 收回：pending 消失立即收回 | a vanished approval pending interaction retracts its toast at once | H2 |
| #9-Q7 状态签名 kind + key 切换 | a new approval key is a new reminder that replaces the older approval toast；a higher-priority question replaces the approval toast and does not bring it back；a vanished approval pending interaction retracts its toast at once | H2 |
| #9-Q8 三个事件开关 boolean 默认全 true | the three event switches are boolean settings that default to true；the settings defaults include the three event switches at true；normalizeSettings accepts the three event switches and rejects non-boolean values | H2 |
| #9-Q9 事件级开关是总闸，通道开关照旧 | turning off the approval event switch stops the whole approval announcement；turning off the plan-review event switch stops plan-review reminders only；turning off the question event switch stops question reminders only；channel switches still gate approval reminders on top of the event switch | H2 |
| #9-Q10 多条审批：每条新 key 各自提醒，同 (session, kind) 只留最新 | a new approval key is a new reminder that replaces the older approval toast | H2 |
| #14-Q3 设置页随切片补「事件开关」屏（三行，长任务留给下一片） | the settings events screen offers the three event switches, all on, and no long-task row；the settings overview counts the three real event switches as 3 / 3 | H6 |
| #14-Q4 最低测试条数：本片新增 ≥8 | 本片新增 24 条（≥8），原 99 条全绿：123/123 pass, 0 fail, 0 skipped | — |
| #14-Q8 回归红线：原 99 条不删不 skip，0 fail | npm test 123/123，0 fail / 0 skipped；原 99 条测试名全在 | — |
| #14-Q9 切片 DoD 五条硬门 | 见本表、提交记录；README / INSTALL 同 PR 更新；无新依赖、零构建纯 JS | — |
| #14-Q10 README / INSTALL 同 PR 回写 | README 行为/设置/测试、「共 123 项测试」；INSTALL「pass 123」已改；未留「pass 99」旧话 | — |

## 旧断言 → 新断言 → 对应决策

| 旧测试/夹具（同名保留） | 旧断言 → 新断言 | 对应决策 |
|---|---|---|
| SETTINGS_DEFAULTS 共享常量（test/client.test.mjs） | 6 键默认值 → 追加 approval: true, 'plan-review': true, question: true 三键（所有以它为底的设置对象期望随之含新默认） | #9-Q8 三个事件开关默认全 true |

## 手测（H2）

未在本环境启动真实 DSH GUI 做真机手测；等价的自动覆盖见上表。H2（Windows 真机真实工具审批：「等你审批」+ {toolName}，回答 / 取消后收回；三类开关各关一次）由本人按 #14-Q7 复核。