# 待处理交互信号：种类、字段与生命周期

- 票：#8《待处理交互信号的种类与字段》（wayfinder:research）
- 调研日期：2026-12-15
- 事实来源：本机 DSH 0.3.0-rc.2 的安装包（`dsh/package.json:5` 的 `version` 为 `0.3.0-rc.2`）
- 引用约定：下文 `dsh/node_modules/...:行` 是 app.asar 的包内路径行号，app.asar = `C:\Users\94932\AppData\Local\Programs\DeepSeek Harness\resources\app.asar`；与 `.local/dsh-src` 的抽取副本一致。`dsh-client-ui-...` 开头的简写路径省略了 `dsh/node_modules/@deepseek-ai/` 前缀，`.../` 开头表示沿用上文的包前缀。全部为源码静态证据，未做 UI 运行验证。

## 一句话速览

`uiSession.sessionStatus` 的 `pendingInteraction` 不是布尔：它是该 Session 当前**最高优先级的那一个**领域请求对象（`SessionPendingInteraction | undefined`）。本安装可出现的 `kind` 恰有 3 个：`approval`（`@deepseek-ai/dsh-client-ui-approval` 的 `PendingApproval`）、`question` 与 `plan-review`（同属 `@deepseek-ai/dsh-client-ui-user-questions` 的 `PendingQuestion`）。优先级 plan-review(2) > question(1) > approval(0)，同分时后发布者胜。字段随类不同：审批有 `toolName` / `callId` / `reason` / `displayReason`，提问有 `questions` / `callId` / `review` / `dismissal`，两者都有 `key` / `kind` / `sessionId`。

## 1. 信号入口：uiSession.sessionStatus.pendingInteraction

`UiSessionStatus` 以 `uiSession.sessionStatus` 提供 `SessionStatusSnapshot = ReadonlyMap<SessionId, SessionStatus>`（`dsh/node_modules/@deepseek-ai/dsh-client-ui-session-status/src/client/status.ts:16-34`）。`SessionStatus` 的四个字段是 `running`、`pendingInteraction`、`completionUnread`、`completionFailed`（同文件 :17-29），其中：

- `pendingInteraction` 的文档是「Highest-precedence domain request currently awaiting user interaction.」（`.../dsh-client-ui-session-status/src/client/status.ts:20-21`）。
- 它的值就是 `ctx.uiSession.pendingInteractions.getSnapshot().get(id)` 的**同一个对象**：`publishStatus` 里写 `pendingInteraction: pending.get(id)`（同文件 :174-196，:193），`pendingInteractions` 是 ui-session 的 `HostObservable<ReadonlyMap<SessionId, SessionPendingInteraction>>`，文档说「every Session's highest-precedence pending interaction」（`.../dsh-client-ui-session/src/client/index.ts:285-295`）。`dsh/node_modules/@deepseek-ai/dsh-client-ui-session-status/README.md:46` 也写明是同一个对象。
- `SessionStatusSnapshot` 里没有每条 pending 的列表，也没有 queue 可读：**每个 Session 只有这一个槽位**，其余同 Session 的 pending 只存在于各自 domain 的内部 Map 里，外部看不见（`.../dsh-client-ui-session/src/client/index.ts:469-489` 的 `next` 是对每个 session 只 set 一个值）。
- 现状对照：`dsh-ding` 的 `lib/client.js:461-467` 的 `statusRow` 里 `pending: !!(status && status.pendingInteraction)` 把对象压成了一个布尔（`lib/client.js:464`）。要分类，直接读 `status.pendingInteraction?.kind`。

## 2. 全部 kind 与发布/注册包

`SessionPendingInteractionBase.kind` 的静态类型只是 `string`（`.../dsh-client-ui-session/src/client/index.ts:43-44`），全集由 declaration merging 的 `SessionPendingInteractionMap` 决定（同文件 :49-56）。全包检索 `SessionPendingInteractionMap` 的模块扩充只有两处，`ctx.uiSession.registerPendingInteraction(...)` 的调用也只有两处，因此本安装的完整取值集合就是下面 3 个：

| kind | 对象类 | 发布的包（注册调用） | precedence |
|---|---|---|---|
| `approval` | `PendingApproval` | `@deepseek-ai/dsh-client-ui-approval`：`src/client/index.ts:91-93` 调 `ctx.uiSession.registerPendingInteraction<PendingApproval>(() => 0)`；类型扩充在 `src/client/contract/slots.ts:23-28` | 0 |
| `question` | `PendingQuestion` | `@deepseek-ai/dsh-client-ui-user-questions`：`src/client/index.ts:374-376` 的 `pending => pending.kind === 'plan-review' ? 2 : 1`；类型扩充在 `src/client/contract/slots.ts:12-17` | 1 |
| `plan-review` | `PendingQuestion`（同一个类） | 同上 | 2 |

依据：

- `PendingApproval` 的 `readonly kind: 'approval'` 是字面量类型（`.../dsh-client-ui-approval/src/client/contract/slots.ts:81-88`），构造器里 `this.kind = 'approval'`（同文件 :112-115）。
- `PendingQuestion` 的 `readonly kind: 'question' | 'plan-review'`（`.../dsh-client-ui-user-questions/src/client/contract/slots.ts:232-234`），构造器里 `this.kind = planReviewOf(questions) === undefined ? 'question' : 'plan-review'`（同文件 :292）。**`plan-review` 不是 Host 给的字段，是客户端按 questions 的形状推出来的**：`planReviewOf(questions)` 要求恰好 1 条 question、`intent?.kind === 'plan-review'`、有 `detail`、非多选、选项至多 2 个且能找到 `intent.approve` 的同名 option，不满足就退回 `question`（同文件 :82-102）。
- **不要把 `AskUserQuestionIntent.kind === 'approval'` 当作 `pendingInteraction.kind === 'approval'`**：intent 的 `approval` 是另一种呈现意图（`dsh/node_modules/@deepseek-ai/dsh-user-questions/src/types.ts:36-53`），它仍是 `PendingQuestion`，`pendingInteraction.kind` 是 `question`（`planReviewOf` 只认 plan-review）；`dsh-cua` 的 `ApplicationApproval.tsx:13-16` 正是在 `pending?.kind === 'question'` 里再看 `item.intent?.kind === 'approval'`。因此按 kind 分「工具审批提醒」时，真正对应的是 `PendingApproval` 的 `approval`，不是那种 question。
- 全安装没有第三处 domain 注册：除上述两处 `registerPendingInteraction` 调用，以及上述两处 `SessionPendingInteractionMap` 扩充，没有别的包（`C:\Users\94932\.dsh\profiles\desktop\node_modules` 的其它插件也查不到引用）。

## 3. 多个 pending 同时存在时，留下哪一个（优先级）

`UiSession.publishPendingInteractions()`（`.../dsh-client-ui-session/src/client/index.ts:469-489`）决定有效请求，逻辑逐行是：

```ts
for (const domain of this.pendingDomains) {
  for (const interaction of domain.valuesSnapshot()) {
    const precedence = domain.precedence(interaction)
    const previous = next.get(interaction.sessionId)
    if (previous === undefined || precedence >= previous.precedence) {
      next.set(interaction.sessionId, { interaction, precedence })
    }
  }
}
```

- `precedence` 是 `registerPendingInteraction(precedence)` 传入的回调返回的 number，JSDoc 写明「deterministic cross-domain precedence; larger values win」（同文件 :392-398）。
- 本安装的两个回调把数值定死：`PendingApproval` 恒为 **0**（`.../dsh-client-ui-approval/src/client/index.ts:91-93`）；`PendingQuestion` 为 **plan-review 2、普通 question 1**（`.../dsh-client-ui-user-questions/src/client/index.ts:374-376`）。所以同一 Session 的优先级是：**plan-review > question > approval**。有 plan-review 时它压过其它；普通提问压过权限审批；`intent.kind === 'approval'` 的提问是 question，仍排 1。举例：同一 Session 同时有一次权限审批（0）和一次普通提问（1）→ 留下普通提问；同时有 question 和 plan-review → 留下 plan-review；两张普通题卡同分 → 后发布/后 reveal 的那张。
- **同分时的胜者是后遍历到的那个**：比较用了 `>=`，不是 `>`，所以同 precedence 后一个覆盖前一个（同文件 :478）。`pendingDomains` 的数组顺序是插件 `ctx.effect` 注册时 `push` 的顺序（:406-408），`valuesSnapshot()` 是 `[...this.values.values()]` 的 Map 插入序（:109-111）；`publish()` 对重复 key 直接抛 `ui-session: duplicate pending interaction key`（:114-116），新 key 的 `Map.set` 排到末尾。也就是同域同分时「后发布的赢」。`dsh-client-ui-user-questions` 的 `reveal()` 正是先 `unpublish?.()` 再 `this.publish(...)` 重新排到末尾来抢位，注释也写「the registry keeps the last entry of equal precedence」（`.../dsh-client-ui-user-questions/src/client/index.ts:125-137`）。
- 某个 domain 的值被 `remove()`/`release()` 后 `publishPendingInteractions()` 会重算：下一次最高分者自动补上（:469-489 的同一逻辑；domain 变更回调见 :402-404、:413）。

## 4. 对象上可用的字段

共同基类 `SessionPendingInteractionBase`（`.../dsh-client-ui-session/src/client/index.ts:39-47`）：`key: string`（opaque request identity；替换请求必须用新 key，:41-42）、`kind: string`（domain 的呈现判别符，:43-44）、`sessionId: SessionId`（:45-46）。

### 4.1 PendingApproval（kind = 'approval'）

类定义见 `.../dsh-client-ui-approval/src/client/contract/slots.ts:85-187`。除 `kind` / `key` / `sessionId` 外，可读字段：

| 字段 | 类型 | 含义 / 证据 |
|---|---|---|
| `toolName` | `string` | 请求决定的工具名（:91；构造 :116） |
| `callId` | `ToolCallId \| undefined` | 关联的 tool call，有就带上（:93；构造 :117） |
| `reason` | `string \| undefined` | 请求方给的人读理由（:95；:118） |
| `displayReason` | `{ readonly en: string; readonly [locale: string]: string } \| undefined` | 本地化呈现文案；不是审计理由（:96-97；:119） |
| `result` | `Promise<ApprovalDecision>`（`'allowed-once' \| 'rejected'`，:77） | `answer()` 的落点（:99；:149-153） |
| `answerable` | `boolean`（getter） | `!#settled`，「是否还能接受决定」（:141-143） |

方法还有 `answer(outcome)`（:149-153）、`delegate()`（:155-159）、`isDelegation(reason)`（:166-168）、`abort(reason)`（:174-177）。`ApprovalPresentationRequest` 的输入字段是 `toolName`、`callId?`、`reason?`、`displayReason?`、`signal?`（:63-74）；其中 `signal` 只在构造时消费（`#signal` 私有，:103-104; :124-134），**对象上没有公开的 `signal` 属性**，也没有 `agent`。`displayReason` 的注释明确「Localized presentation copy; the audit reason remains unchanged」（:70-71）。

### 4.2 PendingQuestion（kind = 'question' 或 'plan-review'）

类定义见 `.../dsh-client-ui-user-questions/src/client/contract/slots.ts:232-588`。可读字段（:234-256）：

| 字段 | 类型 | 含义 / 证据 |
|---|---|---|
| `kind` | `'question' \| 'plan-review'` | 构造时由 `planReviewOf(questions)` 推出（:234、:292） |
| `key` | `string` | 有 callId 时是 `question:<sessionId>:<callId>`（:312-314），无 callId 时 `question:<16字节随机hex>:<n>`（:296-300） |
| `sessionId` | `SessionId` | :238 |
| `questions` | `readonly AskUserQuestionItem[]` | 请求的整批问题（:240）。每项字段：`id`、`question`、`detail?`、`header?`、`options?: {label, description?}[]`、`multiSelect?`、`intent?`（`dsh/node_modules/@deepseek-ai/dsh-user-questions/src/types.ts:56-71`、:11-16） |
| `callId` | `ToolCallId \| undefined` | 工具调用关联；无 `wait` 的阻塞请求为 undefined（:242） |
| `review` | `readonly AskUserQuestionAnswerItem[] \| undefined` | 只读回看卡（已结算记录）的已记录答案；只有它是让 `card.review()` 建的只读卡才有（:243-249、`questions-index.ts:183-193`） |
| `dismissal` | `'hide' \| 'cancel'` | `callId === undefined ? 'cancel' : 'hide'`（:256、:295） |

另有 `snapshot(): QuestionCardSnapshot`（`:204-225`）：`state: 'open' | 'continued'`、`waitState: 'counting' | 'focused' | 'editing' | 'waiting' | 'continued'`、`countdown?: { remainingMs: number; running: boolean }`、`channel: 'waterfall' | 'rpc' | 'none'`、`closed: boolean`。方法：`answer(answer)`（:560-572）、`dismiss()`（:580-587）、`withdrawn()`（:434-442）、`hasWaterfall()`（:430-432）、`timeout()`（:531-541）等。**`PendingQuestion` 没有 `toolName` / `reason` / `displayReason`**（那是 `PendingApproval` 专有）；`callId` 两者都有。

## 5. 生命周期（回答后 / 取消后 / turn 结束时）

总原则：`pendingInteractions` 没有独立的 `turn/end` 监听也没有轮询；它只由各 domain 的 `publish` 返回的 disposer 触发（`.../dsh-client-ui-session/src/client/index.ts:469-489` 只被 :402-404、:413 的 changed 回调调用）。对象消失＝该 domain 调了 `remove()` 或 domain 卸载。

### 5.1 PendingApproval

1. **诞生**：`ctx.remote.$on('approval/request', ...)` 的回调 `answerApproval` 里 `new PendingApproval(sessionId, {toolName, callId?, reason?, displayReason?, signal?})`（`.../dsh-client-ui-approval/src/client/index.ts:39-73`，字段拷贝 :48-56；订阅 :108-110）。它把 `registerPendingInteraction(pending, async () => { pending.delegate(); await completed.promise })` 的 `remove` 暂存（:58-61），并在 `finally` 里总是 `remove()`（:69-72）。只要有结果、抛错或 delegate，这次 await 一结束就移除。
2. **回答后**：`pending.answer('allowed-once' | 'rejected')` → `finish` 置 `#settled` 并 resolve `result`（`.../dsh-client-ui-approval/src/client/contract/slots.ts:149-153`、:179-186）；`answerApproval` 的 await 返回 → `finally remove()` → 快照删掉该 key → `sessionStatus.pendingInteraction` 变成 undefined（或换下一优先级）。`answerable` 随 `#settled` 变 false（:141-143）。
3. **取消/撤回**：请求的 `signal` 在构造器里 `addEventListener('abort', onAbort, { once: true })`，已 aborted 立即触发（同文件 :124-134）→ `abort(reason)` → 拒绝 `result`（:174-177）。`answerApproval` catch 里 `isDelegation(error)` 才 `next()`，否则 rethrow（`.../index.ts:65-68`），`finally` 照样 remove（:69-72）。`delegate()` 则是把请求交给下一个 waterfall listener（:155-159）。
4. **domain 卸载**：`registerPendingInteraction` 的 effect cleanup 先 `domain.release()` 清空 visible values 并 `publishPendingInteractions()`，再对每个 delegate `await`（`.../dsh-client-ui-session/src/client/index.ts:409-415`；`release()` 的语义 :128-133）→ 每个 `PendingApproval.delegate()` → 走 `next()`。

### 5.2 PendingQuestion

1. **诞生**：`ctx.remote.$on('user-questions/request', ...)` → `answerQuestion`（`.../dsh-client-ui-user-questions/src/client/index.ts:209-283`、:411-412）→ `cards.ensure(sessionId, questions, callId)` → `#create` → `this.publish(pending, delegate)`（:118-157、:127 的 `let unpublish = this.publish(pending, delegate)`）——一创建就进 registry。`answerQuestion` 的 finally（:270-282）只在 `callId === undefined` 时 `card.remove()`（:278-280）；有 callId 的卡留给 projection 对账。
2. **回答后**：`PendingQuestion.answer(answer)` 走 `waterfall.resolve(answer)` 或 continued 的 `rpc.answer`（同文件 `.../contract/slots.ts:560-572`）；waterfall 返回后 `answerQuestion` 结束，但**卡不会当场消失**（`finally` 无 callId 分支才 remove）。`publishContinuedQuestions.reconcile`（`.../questions-index.ts:289-362`）盯 `userQuestions` 投影的 `active` 行，行不再在 active 里（被 answer 记为 settled）就 `card.remove()`（:344-352）；`card.remove()` 调 `pending.close()` 并 `unpublish?.()`（:138-145）→ registry 删 key → `pendingInteraction` 消失。**这是异步于 projection 的，不是 answer 一返回就立刻没。**
3. **超时/continued**：`PendingQuestion.timeout()`（`:531-541`）以 `ASK_TIMED_OUT` 拒绝 waterfall 但**保留卡**；`publishContinuedQuestions` 会把 projection 里 state 为 `continued` 的 call `ensure` 成同一张卡并 `setState('continued')` / `attachRpc`（`questions-index.ts:335-343`）→ 卡仍是 `pendingInteraction`（kind 仍是 question），只是 `snapshot().state === 'continued'`，仍可回答（走 RPC）。文档见 `dsh-user-questions` README 的 timed 段。
4. **关闭面板／取消**：`dismiss()`（`:580-587`）对 `dismissal === 'hide'` 的卡（有 callId）只 `seat?.hide()` → `card.hide()` 只是 `unpublish?.()` 从 registry 拔出（`questions-index.ts:130-133`），请求和倒计时继续，工具调用行还能 `reveal()` 重新 publish（:134-137）——**这不是取消**。只有 `dismissal === 'cancel'` 的无 callId 卡才 `waterfall.reject('ASK_CANCELLED')`（:584-586）。
5. **Host 撤回（含停止的 turn）**：`createWaterfallRequest` 的 `signal` abort 走 `onAbort` → `completion.reject(questionError('ASK_ABORTED'))` 并 `onSettle(channel, true)`（同文件 :186-200），`detachWaterfall(channel, true)` 置 `withdrawn()`。`withdrawn()` 的 JSDoc 原话：「the Host withdrew it, as a `run_code` deadline or a stopped turn does, another Client answered it, or its delivery was lost」（:434-442）。请求的 `signal` 是 `AskUserQuestionRequestEvent.signal`「Cancellation lifetime of the pending request」（`.../dsh-user-questions/src/types.ts:152-153`），事件对象上的字段见同文件 :146-164。
6. **domain 卸载**：`cards.dispose()` 对每张卡 `pending.delegate(); card.remove()`（`questions-index.ts:200-205`）；与 registry 的 `domain.release()`（只清 current 可见值）不同，隐藏的卡不在 registry 它也会处理（代码注释 :195-199）。
7. **只读回看卡**：`userQuestionPanels.review(sessionId, callId, record)` → `cards.review()`（:183-193）也会 `#create` 一张 `new PendingQuestion(..., review = record.answers)` 并 publish——它 `review !== undefined`，没有 answer channel/countdown（`.../contract/slots.ts:243-249`）。所以**`pendingInteraction` 非空不一定等于「真的在等用户回答」**，要再看 `review === undefined`，或 `snapshot().channel !== 'none'`。

### 5.3 turn 结束时

- ui-session 里找不到对 `turn/end` 的订阅（`pendingInteractions` 的所有写入口就是 domain 的 `changed` 回调，`.../ui-session/src/client/index.ts:402-404、:413`）。清理路径只有上面这些 `remove()`。
- 实际「停止 turn」的撤回是走请求的 `signal`：`dsh-tools` 的 `serviceAsk` 把 `signal: exec.signal` 传给 `approval.request(...)`（`dsh/node_modules/@deepseek-ai/dsh-tools/src/pipeline.ts:586-592`，`:592`），`ToolExecutionInput.signal` 的注释是「Required caller-owned cancellation for this invocation」（`dsh/node_modules/@deepseek-ai/dsh-tools/src/contracts.ts:279-280`）。signal abort → 上面的 `PendingApproval.abort` / `createWaterfallRequest.onAbort` 路径 → `finally remove()`。`PendingQuestion.withdrawn()` 的 JSDoc 明确把 **stopped turn** 列为一种 Host 撤回（`.../dsh-client-ui-user-questions/src/client/contract/slots.ts:436-438`）。
- 因此：**没有 `turn/end` 的专门清场**；能被观察到的清除时点取决于对应 waterfall 的 signal 是否被宿主 abort（停止的 turn / `run_code` 超时会）以及 projection 对账是否把卡移出 active。若宿主不 abort signal，代码里没有别的东西替它清。

## 6. 除了这三类，还有没有别的 domain kind 被 visiblePendingKind 滤掉

- **本安装没有。** `SessionPendingInteractionMap` 的扩充只有 `approval` 和 `question` 两处（`.../dsh-client-ui-approval/src/client/contract/slots.ts:23-28`；`.../dsh-client-ui-user-questions/src/client/contract/slots.ts:12-17`），`registerPendingInteraction` 的调用也只有这两家（`.../dsh-client-ui-approval/src/client/index.ts:91`、`.../dsh-client-ui-user-questions/src/client/index.ts:374`）。全 asar 检索 `pendingInteraction` 也没有第三家注册。
- `visiblePendingKind` 是 ui-workspace 的**私有硬编码白名单**：`kind: string | undefined` → `switch (kind) { case 'approval': case 'plan-review': case 'question': return kind; default: return undefined }`（`dsh/node_modules/@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts:390-400`）。它只在两处被用到：`sessionNode()` 的 `pendingInteraction = visiblePendingKind(status?.pendingInteraction?.kind)`（:417）和搜索结果的同名字段（:640）。它是 `SessionPendingInteractionStatus`（`'approval' | 'plan-review' | 'question'`，:37-38）的封闭联合，`Rows.tsx:321-345` 还对该联合 `assertNever`。
- 它**只影响 ui-workspace 的 `SessionNode.pendingInteraction` / `SearchResultNode.pendingInteraction`**；`uiSession.sessionStatus.pendingInteraction` 的原始对象和 `uiSession.pendingInteractions` 不做这层过滤。若将来有第 4 个 domain kind：状态表能拿到原始 `kind`，但 workspace 树会静默把它变成 `undefined`（default 分支），不显示专用状态（推断）。这是一个筛选点，不是「只存三类」的全局约束。
- 别和 Host 的 `SessionState.pendingInput` 混淆：那是另一个字段，由 `typertGateway.getPendingRemoteEvents()` 的所有未结 event name 折出来，非两类事件归 `'other'`（`.../dsh-api-session-controller/src/state/controller.ts:164-173`），和 `uiSession.sessionStatus.pendingInteraction` 的 domain registry 不是一回事。

## 7. running 字段的语义（含子代理吗、和 runningSubagentCount 的关系）

`SessionStatus.running` 的声明是 `readonly running: boolean | undefined`，注释「Latest known running state; absent until a baseline or event establishes it.」（`.../dsh-client-ui-session-status/src/client/status.ts:17-19`）——**undefined = 还不知道，不要当 false**。

它的值只来自两条路，都是「该 Session 自己那个 Agent 的 status」：

- **列表基线**：`reconcileStatus()` 遍历的是 `for (const id of list.ids)`（`.../dsh-client-ui-session-status/src/client/status.ts:137-155`，循环 :141-146），用 `SessionSummary.running` 做初值；同文件 :140 的注释直说「Subagent catalog rows and retained subagent fallback rows do not establish Host running state.」。`SessionListState.ids` 只表达 Host 列表成员，`byId` 才同时装 catalog 行与保留的子代理 fallback 行（`.../dsh-api-session-controller/src/client/sessions/service.ts:63-72`，:66 的注释）。`SessionSummary.running` 的注释也是「Host running state for `ids` members; a display fallback for other rows」（同文件 :41-42）。
- **实时事件**：`ctx.remote.$on('api-session/status', (sessionId, running) => this.observeRunning(sessionId, running))`（`.../dsh-client-ui-session-status/src/client/status.ts:88-90`、:132-135）；Host 端的发射是 `ctx.on('agent/status', ({ agent, status }) => ctx.emit('api-session/status', agent.id, status === 'running'))`（`dsh/node_modules/@deepseek-ai/dsh-api-session-controller/src/index.ts:170-172`）。`AgentStatus = 'idle' | 'running'`（`.../dsh-agent/src/runtime-types.ts:137`）；Host 列表的 `SessionSummary.running` 同样是 `this.ctx.agents.get(session.id)?.status === 'running'`（`.../dsh-api-session-controller/src/list.ts:91-104`，:99）。

**是否含子代理**：`SessionStatus.running` 只是这个 Session 自己的 Agent 的 `running`，**不聚合子代理**：没有任何把子代理项合并进它的代码路径，且列表基线只从 `list.ids`（非子代理目录）取值。子代理的活跃另有一个字段 `runningSubagentCount`——它不在 `SessionStatus` 里，是 `dsh-client-ui-workspace` 的 `SessionNode` / `SearchResultNode` 的派生字段（`.../dsh-client-ui-workspace/src/client/tree.ts:69-70`、:112-115）：`runningChildCount(list, id, statuses)` = 遍历 `list.projectionsBySession[parentId]?.values.subagentCatalog` 的**直接子级**条目，数 `(statuses.get(child.id)?.running ?? list.byId[child.id]?.running) === true` 的个数（同文件 :402-407），赋给 `runningSubagentCount: runningChildCount(list, s.id, statuses)`（:425、:646）。它只在 loaded（已加载）的 `subagentCatalog` 里数、只数直接子级，并用子级自己的 `SessionStatus.running`，没有就退回子级 `SessionSummary.running`。

**关系**：两个字段独立、不是包含关系——`running` 说的只是这个 Session 自己的 Agent；要判断「这个 Session 还有活动」时 workspace 自己也是取两者的 OR：`session.running || session.runningSubagentCount > 0 || session.pendingInteraction !== undefined`（`.../dsh-client-ui-workspace/src/client/rows/WorkspaceBrowser.tsx:91`）。`Rows.tsx:309-318` 还根据 `runningSubagentCount === 0` 决定是否显示 subagent 的 ongoing 状态文案。`SessionNode.running` 本身是 `status?.running ?? s.running`（tree.ts:424，搜索结果 :645 同），所以当 `SessionStatus` 尚未建立时用 `SessionSummary.running` 兜底；`runningSubagentCount` 的子级也一样 `statuses.get(child.id)?.running ?? list.byId[child.id]?.running`。

---

### 附：本次引用的主要包内源文件（省略前缀均同）

- `dsh/node_modules/@deepseek-ai/dsh-client-ui-session/src/client/index.ts`
- `dsh/node_modules/@deepseek-ai/dsh-client-ui-session-status/src/client/status.ts`
- `dsh/node_modules/@deepseek-ai/dsh-client-ui-approval/src/client/index.ts` / `src/client/contract/slots.ts`
- `dsh/node_modules/@deepseek-ai/dsh-client-ui-user-questions/src/client/index.ts` / `src/client/contract/slots.ts`
- `dsh/node_modules/@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts` / `src/client/rows/Rows.tsx` / `src/client/rows/WorkspaceBrowser.tsx`
- `dsh/node_modules/@deepseek-ai/dsh-api-session-controller/src/index.ts` / `src/list.ts` / `src/client/sessions/service.ts` / `src/state/controller.ts`
- `dsh/node_modules/@deepseek-ai/dsh-tools/src/pipeline.ts` / `src/contracts.ts`
- `dsh/node_modules/@deepseek-ai/dsh-user-questions/src/types.ts`

（除标注「推断」的句子外，本笔记均为源码静态事实与出处。）