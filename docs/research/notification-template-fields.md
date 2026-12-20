# 通知文案链路与可模板化的字段

- 票：#11《通知文案链路与可模板化的字段》（label: wayfinder:research）
- 调研日期：2026-12-15
- 事实来源：本机 DSH 0.3.0-rc.2 的安装包 C:\Users\94932\AppData\Local\Programs\DeepSeek Harness\resources\app.asar；仓内 lib/client.js、lib/index.js、test/*.mjs；Microsoft Learn / W3C / MDN / WHATWG 的公开文档（均 2026-12-15 抓取）。
- 引用约定：`lib/...:行` 是仓库根相对路径行号；`dsh/node_modules/...:行` 是 app.asar 的包内路径行号（与 `.local/dsh-src/` 的抽取副本一致）；`dsh-client-ui-...` 简写省略 `dsh/node_modules/@deepseek-ai/` 前缀。除注明外都是源码静态证据，未做 UI 运行验证。
- 相关笔记：`docs/research/pending-interaction-signals.md`（pendingInteraction 的完整 kind 与生命周期，本文只引用结论）。

## 结论摘要

1. **三条出口的文案源头都在客户端 `lib/client.js`，没有第二处。** 应用内 toast 的标题 = `toast.title`（`titleOf(sessionId)`，来自 `sessions.list` 的 `SessionSummary.displayTitle || title`），徽标/正文来自 `COPY` 词表；系统通知（Windows 宿主 WinRT 与 Web Notification 回退）的 title = `"DSH · " + 同一个 title`，body = `"<badge> — <msg>"`（同一对 COPY 词）。`lib/client.js:578-588` 一次 `announce` 把同一组值分发给所有出口。
2. **当前没有任何「自定义文案」的配置入口。** 所有文案都是 `COPY` 常量或内联字符串字面量；设置里只有开关与 `durationMs` 等 6 个键（`lib/client.js:250-257`，读设置只认这些键 `:262-279`），全仓库 `lib/` 搜不到 template/模板。要改只能改源码。
3. **宿主 `/dsh-ding/notify` 只认下面这些请求字段（7 个）**：`title`（必填非空 string）、`body`（必填 string，可为空串）、`action`（可选，缺省 `"打开会话"`）、`sessionId`（必填但只校验不显示）、`kind`（客户端发了、宿主完全没读）、`tag`（可选，≤64 且 `^[A-Za-z0-9:_-]+$`）、`lifetimeMs`（可选，0..86400000）。另有整包 4096 字节上限。见 §1.3。
4. **Windows WinRT 官方只限行数，不限字符数**：每条通知最多 3 个 text 元素；第一个（标题）默认且最多 2 行，后两个描述文本合计最多 4 行。文档没有给出字符上限（不能造一个「最多 N 字」）。`hint-maxLines`/`HintMaxLines` 可调，顶层文本始终自动换行。**当前 XML 没有设 hint-maxLines，走默认值**。`ToastNotification.Tag` 另有 16→64 字符的限制（Creators Update 后 64），别和正文长度混淆。见 §2.1。
5. **WinRT 的文字必须做 XML 转义**：`buildWindowsToastXml` 对 `title`/`body`/`action` 调 `escapeXml`（`& < > ' "` 五个字符），未转义的 `&`/`<` 会让 `XmlDocument.LoadXml` 失败（W3C XML 1.0 §2.4 要求）。Web Notification 走 `new Notification(title, {body})`，title/body 是 DOMString 纯文本、不是 HTML，**不要也不需 HTML 转义**；规范没有字数上限，换行 U+000A 受 Unicode 语义支持。见 §2.2。
6. **变量候选**：会话标题（已用，`titleOf`）、事件类型（现只有 `done`/`ask` 两值，更细的 `pendingInteraction.kind` = `approval`/`question`/`plan-review`、`completionFailed` 可读但 `statusRow` 现在丢了）、时间（`toast.at=Date.now()` 已有）、项目名（`SessionSummary.cwd` 的 basename 或 `workspaces.list` 的 `title`）都拿得到；**工具名只有 `PendingApproval.toolName` 可直接读**（question 需回查 `tool/call` 事件），**持续时长没有现成字段**，要 dsh-ding 自己在状态迁移上记 `Date.now()` 或读 `SessionEvent.time`。见 §3。

---

## 1. 现有链路：文案从哪来、传什么、可不可改

### 1.1 总图（一条源，三个出口）

```
uiSession.sessionStatus 状态迁移
  → reconcile(statusMap)                         lib/client.js:469-514
      → announce(kind, sessionId, force)          lib/client.js:578-588
          ├─ pushToast(kind, sessionId, title)   :583  → ToastCard :1535-1578（应用内）
          └─ nativeNotify(kind, title, sessionId, c) :587
               ├─ hostNotify() :856-898 → POST /dsh-ding/notify → handleNotify :1389-1438 → buildWindowsToastXml :1075-1091
               └─ pageNotify() :910-... → new Notification("DSH · " + title, {body}) :934-940（Web Notification 回退）
```

`announce` 的三个入参就是现在全部的动态输入（`lib/client.js:578`）：`kind`（只有 `"done"` / `"ask"`，由 `reconcile` 的 488-496 行决定）、`sessionId`、`force`。`var c = copy(); var title = titleOf(sessionId);`（581-582）之后，`pushToast` 与 `nativeNotify` 共用同一个 `title`。

`copy()` 选文案：先读 `ctx.get("locale")` 的 `getLocale()`（可能返回 `{active,locales,revision}` 对象）或 `getSnapshot().active`，否则 `navigator.language`；`/^zh/i` 取 `COPY.zh`，其余 `COPY.en`（`lib/client.js:204-246`）。不是用户设置，也没有 per-kind 覆盖。

`titleOf(sessionId)`（`lib/client.js:540-554`）逐字是：`row.displayTitle || row.title`（547），都拿不到就退回 `String(sessionId)`，超 14 个字符时只留 `"…" + slice(-8)`（541-542）。`sessionRows()` = `optionalService("sessions").list.getSnapshot()`（530-538）。

### 1.2 应用内 toast（`shell.overlay` 的 ToastCard）

| 显示项 | 代码 | 取自 |
|---|---|---|
| 徽标（左上） | `lib/client.js:1557` `toast.kind === "ask" ? c.askBadge : c.doneBadge` | `COPY` 常量 `:97` `:101`（en `:149` `:153`） |
| 标题 | `:1560` `React.createElement("div", {className:"ding-title"}, toast.title)` | `toast.title` ← `announce` 的 `titleOf(sessionId)`（`:582-583`）→ `sessions.list` 的 `displayTitle\|\|title`（`:547`） |
| 正文（第二行） | `:1561` `toast.kind === "ask" ? c.askMsg : c.doneMsg` | `COPY` 常量 `:98` `:102`（en `:150` `:154`） |
| 时间（右上角） | `:1558` `formatTime(toast.at)` → `:1524-1533` 返回本地时区 `HH:MM`（补零） | `toast.at = Date.now()`（`:380`） |
| 根节点悬停 `title` 属性 | `:1544` `c.goTitle` | `COPY` `:103` / `:155` |
| 关闭按钮的 `title` / `aria-label` | `:1568-1569` `c.close`；按钮文字 `"×"`（`:1575` 内联字面量） | `COPY` `:99` / `:151` |
| 整栈的 `aria-label` | `:1589` `c.pluginName` | `COPY` `:96` / `:148` |

对象形状在 `pushToast`（`:372-403`）：`{ key, kind, sessionId, title, at: Date.now(), leaving:false }`（`:375-382`）。`kind==="ask"` 的停留期是 `ASK_LINGER_MS=10min`，其余照 `settingsState.durationMs`（`:400-401`，`:84`）。

**显示上的长度约束（CSS，不是协议）**：`.ding-title` 是 `white-space:nowrap; overflow:hidden; text-overflow:ellipsis`（`:1424-1425`）——超宽单行省略；`.ding-msg` 没有行数钳制（`:1426`）。卡片 `width:min(360px,calc(100vw - 28px))`（`:1406`）。`title` 走 React 文本子节点，React 自动转义，没有 `dangerouslySetInnerHTML`。

**可不可改**：`ToastCard` 除了 `toast.title` 全是从 `COPY` 取字面量；无设置项。见 §1.5。

### 1.3 系统通知（两个实现，标题/正文同一拼法）

`nativeNotify(kind, title, sessionId, c)`（`lib/client.js:900-908`）：`canUseHostToast()` 为真走 `hostNotify`，否则（或宿主失败）走 `pageNotify`。`canUseHostToast` 要求页面是本地来源（`dsh-app:` 或 `127.0.0.1`/`localhost`/`::1`，`canUseHostSound` :1235-1245）且 UA 含 windows（:756-765）。

- **宿主 WinRT 路**：`hostNotify`（`:856-898`）把 `{ title: "DSH · " + title, body: kind==="ask" ? c.askBadge + " — " + c.askMsg : c.doneBadge + " — " + c.doneMsg, action: c.nativeOpen, sessionId: String(sessionId), kind, tag, lifetimeMs }` 原样 `JSON.stringify` POST 到 `NOTIFY_PATH`（`:61` 常量 `/dsh-ding/notify`；`postHostJson` :1288-1331）。字段逐行：`:868` title、`:869` body、`:870` action、`:871` sessionId、`:872` kind、`:873` tag、`:874` lifetimeMs。**`"DSH · "` 前缀和 `" — "` 分隔符是内联字面量**，不在 COPY 里。
- **Web Notification 回退路**：`pageNotify`（`:910-...`）`new Notification("DSH · " + title, { body: <同一句三元表达式>, tag: tag, requireInteraction: true, silent: true })`（`:934-940`）；没有 `action` 参数（Web Notification 的 actions 只在 service worker 的 `showNotification` 支持，MDN 的 `Notification()` 构造器条目写明 actions 必须是空数组）。`silent:true`：提示音另由 chime 放（`:938-939` 注释）。到 `lifetimeMs` 到点 `notification.close()`（`:954-964`）。

两条路的 `title` 都是 `announce` 传来的 `titleOf(sessionId)`（`:582`）——与在应用内 toast 的标题**同值**，只是前面多拼了 `"DSH · "`。body 都是 badge+空格+破折号+空格+msg 的固定拼法（`:869` 与 `:935` 一字不差）。

### 1.4 宿主 `/dsh-ding/notify` 的请求字段、校验与落点

`lib/index.js:1389-1438` 的 `handleNotify` 是唯一消费者。字段以客户端 `hostNotify` 发出的 JSON 为准（`lib/client.js:865-876`）：

| 字段 | 客户端发的值 | 宿主校验 / 缺省 | 最终落点 |
|---|---|---|---|
| `title` | `"DSH · " + title`（client:868） | **必填**：`typeof === "string" && truthy`，否则 400 `invalid-notification`（index:1404-1413） | `escapeXml` 后第 1 个 `<text>`（index:1082） |
| `body` | `kind==="ask" ? c.askBadge+" — "+c.askMsg : c.doneBadge+" — "+c.doneMsg`（client:869） | **必填**，只查 `typeof === "string"`，**空串可以**（index:1407） | `escapeXml` 后第 2 个 `<text>`（index:1083） |
| `action` | `c.nativeOpen`（client:870） | 可选；`typeof === "string" && action` 才用，否则默认 `"打开会话"`（index:1425）；`buildWindowsToastXml` 里还有一层 `payload.action \|\| "打开会话"`（index:1078） | `escapeXml` 后 `<action content="…" activationType="protocol" arguments="dsh://open"/>`（index:1087） |
| `sessionId` | `String(sessionId)`（client:871） | **必填**非空 string（index:1408-1409） | 传给 `showWindowsToast(payload)`（index:1309-1334）但**不进 XML、不起作用**——仅作携带字段 |
| `kind` | `kind`（client:872） | **`handleNotify` 完全没读 `body.data.kind`**（index:1396-1429 全程没有） | 不落渲染；仅客户端 debug 用 |
| `tag` | `notificationInstanceTag(sessionId, ++seq)` → `dsh-ding:<djb2-base36>-<seq-base36>`（client:612-619、718-720） | 可选：`undefined` → `mintToastTag()`（index:1402、1165-1168）；给了必须 `1..64` 字符且 `/^[A-Za-z0-9:_-]+$/`，否则 400 `invalid-tag`（`normalizeToastTag` index:1147-1152，`WINDOWS_TOAST_TAG_LIMIT=64` index:91） | `$toast.Tag`（index:1117）、`History.Remove`（index:1137） |
| `lifetimeMs` | `nativeLifetimeMs(kind)` → `settingsState.durationMs > 0 ? 同值 : 0`（client:844-854） | 可选 number（index:1418-1421）；`<=0`→0（等客户端摘），正数 clamp 到 `1000..86400000`，缺省 8000（`normalizeToastLifetime` index:1374-1377，常量 79-89） | 宿主自己 `setTimeout` 到点摘卡（index:1344-1366） |

- **整包上限**：`handleNotify` 调 `readJsonBody(request)`（index:1391）用的是默认 `maxBytes = MAX_SOUND_BODY_BYTES = 4096`（index:147、987），`size > maxBytes` 直接 `{ok:false, reason:"body-too-large"}` → 400（index:999-1001）。JSON 是 UTF-8 字节数。要放长模板，4096 是整个请求（字段名、JSON 引号都算）的硬顶。
- **宿主拼 XML**：`buildWindowsToastXml(payload)` index:1075-1091：`<toast scenario="reminder" activationType="protocol" launch="dsh://open">` + `<binding template="ToastGeneric">` + 两个 `<text>`（title/body）+ 一个 `<action content=…>` + `<audio silent="true"/>`。**没有 `hint-maxLines` 属性**（1082-1083 纯 `<text>`）——走 Windows 默认行数。`escapeXml` 对 title/body/action 都调（1076-1078，函数 1048-1063）。
- **宿主回包**（`sendJson` 200）：`{ ok: Boolean(outcome.shown), ...outcome, tag, lifetimeMs }`（index:1432-1437）；`shown:false` 时客户端 `nativeNotify` 会回退 `pageNotify`（client:902-906）。
- **不可变部分**：`action` 的 `activationType="protocol"` 和 `arguments="dsh://open"`、`scenario="reminder"`、`launch="dsh://open"` 是固定字面量（index:1079、1087）。

**可不可改**：宿主端所有字段都是传进来的参数，宿主没有硬编码 title/body 文案（除了 `action` 的兜底 `"打开会话"`，index:1425/1078）。要做模板，只需在客户端 `hostNotify` 的 868-870 三个表达式与 `pageNotify` 的 934-935 两个表达式拿到处换；宿主代码不用动（除非要新增字段/放宽 4096）。

### 1.5 现在有没有配置口？——没有

- 设置模型是 `DEFAULT_SETTINGS = { toast, native, sound, durationMs, debug, retentionDays }`（`lib/client.js:250-257`）。`loadSettings()` 只把 `DEFAULT_SETTINGS` 里同类型键读回来（`:262-279`），`setSetting()` 也 `if (!(name in DEFAULT_SETTINGS)) return`（`:315-317`）。没有文案/模板/语言字段。存储是 localStorage 的 `STORAGE_KEY` 常量（`:52`）。
- 文案只在 `COPY`（`:94-199`）与少数内联字面量（§4）。`copy()` 只按系统 locale 分 zh/en（`:216-246`），无法让用户自订。`lib/` 全目录搜 `template|模板` 0 命中（唯一命中是 XML 的 `binding template="ToastGeneric"`，`lib/index.js:1081`）。
- 现有 UI 的设置页 `SettingsSection` 只挂 `ToggleRow`/下拉/预览按钮（`:1707-...`），没有文本框。
- 结论：**现状「不可配」**。可改的只有源码；如果要做「自定义通知模板」，得新开设置字段和渲染点，现有链路没有留接口。

---

## 2. 长度与格式限制（官方文档 + 现状实现）

### 2.1 Windows WinRT Toast（ToastGeneric）

**官方原话（App notification content - Windows apps，`#text-elements` 节）**：

> Each app notification must have at least one text element, and can contain two additional text elements, all of type **AdaptiveText**.
>
> You can control how many lines of text are displayed by using the **AppNotificationTextProperties.SetMaxLines** method. The default (and maximum) is up to 2 lines of text for the title, and up to 4 lines (combined) for the two additional description elements (the second and third **AdaptiveText**).

（[App notification content - Windows apps](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-content#text-elements)，2026-12-15 抓取；中文意思：每条通知至少 1 个 text 元素、最多 3 个 text 元素，全部是 AdaptiveText；首个 text 是标题，默认且最多 2 行，后两个描述元素合计最多 4 行。）

配套的 API 文档：

- [AppNotificationBuilder.AddText Method](https://learn.microsoft.com/en-us/windows/windows-app-sdk/api/winrt/microsoft.windows.appnotifications.builder.appnotificationbuilder.addtext?view=windows-app-sdk-2.0)：*"A maximum of three text elements can be added to an app notification. Exceeding this limit will throw an error."*
- [App notification content schema - AdaptiveText](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-schema#adaptivetext)：`HintMaxLines` = *"The maximum number of lines the text element is allowed to display."*；`HintWrap` = *"Top-level text elements ignore this property and always wrap (you can use HintMaxLines = 1 to disable wrapping for top-level text elements)."*
- [ToastNotification.Tag Property](https://learn.microsoft.com/en-us/uwp/api/windows.ui.notifications.toastnotification.tag?view=winrt-26100)：*"The tag can be maximum 16 characters long. However, the Creators Update (15063) extends this limit to 64 characters."* → 本插件 `WINDOWS_TOAST_TAG_LIMIT=64`（index:91）按 64 校验。**这不是正文限制**。

**有没有「字符数上限」**：本轮查到的 Microsoft Learn 页面（上面 4 个）只给「text 元素数 → 行数」的约束，**没有给标题/正文的字符数上限**（没有 "最多 N 个字符" 的条款）。因此规划模板时不要假定一个官方字数：实际能显示多少字由行数 × 窗口宽度/缩放/字体决定；可靠的做法是**自己主动截断**到保守长度。文档的 `HintMaxLines` 是「allowed to display」，超出行数就是显示不全（按文档语义裁掉）；没实测。

**换行**：
- Microsoft 文档没有专门写 `<text>` 里 `\n` 的渲染行为；只说顶层 text 元素「always wrap」并且 `HintMaxLines` 控行数（schema 的 AdaptiveText 条）。
- XML 层：XML 1.0 §2.11 规定解析器要把文档里的 #xD/#xD#xA 规范成 #xA（行尾规范化），换行符本身合法地留在文本节点里（[XML 1.0 §2.11](https://www.w3.org/TR/xml/#sec-line-ends)）。可以写 `&#10;` 显式放一个 LF。
- 本插件 `buildWindowsToastXml` 的模板没有 trim/替换正文换行（`lib/index.js:1079-1090` 原样代入 body 文本），`escapeXml` 不动换行（`1048-1063`）；所以模板里的 `\n` 会原样进 XML 文本节点。

**转义（必做）**：
- W3C XML 1.0 §2.4：`&` 和 `<` **MUST NOT** 以字面形式出现，必须写成字符引用（`&amp;`、`&lt;`）；`>` 在 `]]>` 外可字面、`]]>` 里必须转（[XML 1.0 §2.4](https://www.w3.org/TR/xml/#syntax)）。
- 本仓库已做：`escapeXml(value)`（index:1048-1063）把 `& < > ' "` 五个都换成实体，并在 `buildWindowsToastXml` 对 `payload.title`、`payload.body`、`payload.action` 都调用（1076-1078）——**宿主传入的 title/body/action 是 untrusted 文本，必须走这里；不转义会让 `XmlDocument.LoadXml` 解析失败**（index:1115 `$doc.LoadXml($xml)`）。
- 附带：XML 嵌入 PowerShell 的单引号 here-string `@' ... '@`（index:1111-1113），PowerShell 不再对它做 `$` 插值；整份脚本写文件时带 UTF-8 BOM，防 Windows PowerShell 5 把中文当 ANSI 读坏（index:1094-1098、1183-1184）。`escapeXml` 没有处理 XML 非法控制字符（如 0x00-0x08），但 DSH 的标题已被 `cleanTitleText` 清掉控制符（dsh-session-title/src/normalize.ts:23-32）——若模板允许用户任意输入，要自己滤。
- 还有一个坑：XML 文本必须经 escape；但 `payload.action` 是属性内容也要 escape（已做）。如果模板变量里含未配对的控制符/非法 XML 字符，`LoadXml` 一样会抛。

**本插件自设的硬顶（不是 Windows 的）**：整个 `/dsh-ding/notify` JSON 请求 4096 字节（§1.3）；标题/正文不允许空 `title`（空就 400）；`tag≤64`；`lifetimeMs` clamp 1000..86400000。应用内 toast 的 `.ding-title` CSS 单行省略（`:1424-1425`），`.ding-msg` 不截。

### 2.2 Web Notification（`pageNotify` 回退路）

- 调用：`new Notification("DSH · " + title, { body, tag, requireInteraction: true, silent: true })`（client:934-940）。MDN [Notification() constructor](https://developer.mozilla.org/en-US/docs/Web/API/Notification/Notification)：“`title` Defines a title for the notification, which is shown at the top of the notification window.”；“`body` A string representing the body text of the notification, which is displayed below the title. The default is the empty string.”
- **限制**：WHATWG [Notifications API Standard](https://notifications.spec.whatwg.org/) 对 `Notification.title` / `NotificationOptions.body` 只声明为 string（DOMString），**没有规定最大长度，也没有规定截断**；截断与否是每个 UA／平台的自由。规范明确 “user agents are expected to honor the Unicode semantics of the text of a notification's title, body … supporting the paragraph-breaking behavior of U+000A LINE FEED (LF) characters.” → **换行 U+000A 合法，规范要求予以支持**。
- **使用门槛（本插件已处理）**：MDN 标 “Secure context: This feature is available only in secure contexts”；浏览器要 `Notification.permission === "granted"`——`pageNotify` 在 permission 不是 granted 时直接放弃并 debugLog（client:916-923）。`requireInteraction: true` 让通知留到用户操作（client:929-940 注释）；到 `lifetimeMs` 自己 `close()`（954-964）。`new Notification` 在绝大多数移动浏览器直接抛 TypeError（MDN 警告）——本插件桌面用，不涉及。
- **转义**：`new Notification(title, options)` 的 title/body 是 DOMString 纯文本，不是 HTML、不走 HTML 解析——**不要做 HTML 转义**，也没有 XML 转义问题。原样传。`tag` 是纯字符串，规范无长度上限（实现可能各有内部限制）。
- 它在 DSH 里的实际角色：只在 `canUseHostToast()` 为 false（非 Windows 或非本地来源）或宿主路径失败时用（client:900-908），另 `settings.native` 为 true 且 `!pageActive()` 才进入 `nativeNotify`（client:587）。

---

## 3. 模板变量候选：来源、能否拿到、证据

先看 `announce(kind, sessionId, force)` 现在拿到了什么：只有 `kind`（`done`/`ask`）与 `sessionId`（client:578）。`title` 是临时 `titleOf(sessionId)` 算的（582）。下表把可做模板变量的候选都过一遍。

| 候选变量 | 现在有没有 / 值 | 来源与证据 | 客户端拿得到吗 |
|---|---|---|---|
| 会话标题 | 有，已用于所有出口的 `title` | `titleOf(sessionId)`：`sessions.list.getSnapshot().byId[id].displayTitle \|\| .title`（`lib/client.js:540-554`，尤其 547）；DSH `SessionSummary.title?: string`（service.ts:32）、`displayTitle: string`（:34，注释「durable title, project basename, then session id」）、`displayTitleOf` 的兜底（:125-132）、`cwd?: string`（:35）。标题已被清控制符/折成一行并限长：默认 `maxTitleBytes: 80`、`fallbackMaxBytes: 40`、`fallbackMaxWords: 5`（dsh-base/cordis.patch.yml:61-66；normalize.ts:60-62）。无标题时 `displayTitle` 是 cwd basename 或 id。 | **是，已有**（`announce` 的局部 `title`，582-583） |
| 事件类型 | 现只有 `done` / `ask` 两个本地枚举 | dsh-ding 自己判的：`!was.pending && row.pending` → `announce("ask")`；`was.running && !row.running && !row.pending` → `announce("done")`（client:488-496）。更细：`status.pendingInteraction?.kind` 有 `'approval'`（ui-approval contract/slots.ts:82-87）与 `'question' \| 'plan-review'`（ui-questions contract/slots.ts:234）三值，基类的 `kind: string` 见 ui-session client/index.ts:40-47；`status.completionFailed` 是 boolean（client__status.ts:28、195 赋值 `unread && record.failed`）。`turn/end.data.reason` 的 `completed \| aborted \| blocked \| error \| max-tokens…` 在 session-types.ts:199-220，需读事件流。 | **状态快照里都读得到**（`uiSession.sessionStatus` 的 `SessionStatus` 有这 4 个字段，client__status.ts:17-29）；但 dsh-ding 的 `statusRow` 只剩 3 个布尔（client:461-467），要改才能用。 |
| 工具名 | 无，现文案没提 | `PendingApproval.toolName: string` 直接可读（ui-approval contract/slots.ts:91，构造 :116）；`PendingQuestion` **没有** `toolName`（只有 `questions` :240、`callId` :242）→ 用 `callId` 去查 `tool/call` 事件 `data.name`（session-types.ts:362）。事件窗口：`SessionBinding.eventSource: SessionEventSource`（session-controller-service.ts:107-114，:112）；`sessions.binding(id)` 只给已 retained 的（contract-sessions.ts:190），要自己 `sessions.retain(target, options)` 拿 `SessionReference.binding`（:77、:24-33）。 | **部分**：仅在 `pendingInteraction.kind==='approval'` 时可直接读它的 `toolName`；普通 question 得回查事件流（未 retain 拿不到，需新增）。dsh-ding 现在完全不读。 |
| 持续时长 | **没有现成字段** | `SessionStatus` 只有 `running/pendingInteraction/completionUnread/completionFailed`（client__status.ts:17-29），无时间戳；dsh-ding 的 prevStatus 只存 `{running,pending,unread}` 三个布尔（client:461-467、474、501）→ 没有开始时刻可减。可行 (a) 在 `reconcile` 把 `was.running===false → row.running===true` 的 `Date.now()` 记进 Map（自记，现有无）；(b) 读事件窗：`SessionEvent.time` 是 Unix epoch ms（session-types.ts:499-505），`turn/start`/`turn/end` 的 data 只有 `{turn}`/`{turn,reason}`（:290-299），用 `turn/start.time → turn/end.time` 算；需 retain 如上行。(c) `SessionSummary.updatedAt`（service.ts:53）与 `Date.now()` 相减只是粗值，语义非开始时刻，别当准。(d) `SessionStatsProjection.llmMs/toolMs` 是全日志累计且 `SessionProjectionSummaryExcluded`（session-stats-types.ts:25-52），拿不到，也不该用。 | **目前拿不到**：要么 dsh-ding 自记开始时刻，要么接事件窗。 |
| 时间 | 有（显示已用） | `toast.at = Date.now()`（client:380），`formatTime(at)` 用 `new Date(at).getHours()/getMinutes()` 补零成 `HH:MM`（:1524-1533），显示位置 `:1558`。`SessionEvent.time` 也是 epoch ms（session-types.ts:503-505）。 | **是，已有**：`toast.at`；要绝对时间用 `Date.now()`。（系统通知本身不显示这条时间） |
| 项目名 | 可算（不在现文案） | `SessionSummary.cwd?: string`（service.ts:35）→ 取最后一段就是项目名（`workspaceTitleOf(path)` 去尾斜杠后取最后一个分隔符后，dsh-util-workspace-path/src/index.ts:106-110；`displayTitleOf` 在无 title 时正是用它 :127-130）。要用户改过的 Workspace 显示名，用 `workspaces.list.getSnapshot().items` 的 `WorkspaceView { workspaceId, path, title, sessionIds }`（api-workspace-controller/src/types.ts:19-31），用 `sessionIds.includes(sessionId)` 匹配（:26）；服务名 `workspaces`（api-workspace-client-service.ts:136 `super(ctx,'workspaces')`）。 | **是**：`sessions.list` dsh-ding 已在读（:530-538）；`ctx.get('workspaces')` 同 client 可取（ui-workspace 自己就 `ctx.get('workspaces')`：ui-workspace/src/client/index.ts:166）。`SessionSummary` 没有 workspaceId，只能反查。 |
| 会话 ID | 有 | `toast.sessionId`（client:378）、`sessionId` 参数 | 是，已有 |
| 未读/失败 | `completionFailed` 可读，见事件类型行 | client__status.ts:26-29、195 | 需扩 statusRow |

**要点补充**
- 会话标题的可用长度约 80 个 UTF-8 字节（约 26 个汉字）是 DSH 的 session-title 默认配置上限；`displayTitle` 无字时退 `cwd` basename（也是「项目名」的兜底）；再退 sessionId。`titleOf` 的 fallback 还会把长 id 截成 `…`+后 8 位（client:541-542）。不能用 `displayTitle` 的纯 `title` 字段就区分「是否真实用户标题」：`title?: string` 缺省即无主标题（service.ts:31-34）。
- 如果模板是「按会话标题做变量」，直接用 `titleOf(sessionId)` 的返回值即可（它已经把三档兜底做完）。如果要给「项目名」独立变量，去 `cwd` 取 basename、或 `workspaces.list` 反查（更准，用户可改名）。
- 「工具名」读 `pendingInteraction.toolName` 只在审批那一刻在对象上：审批对象 `PendingApproval` 的定义是 `readonly toolName: string`（ui-approval contract/slots.ts:91）。等 `pendingInteraction` 为 undefined（正常结束 done 时必然可能为空）就没有。要「本轮最后用到的工具」只能从事件窗扫 `tool/call` 的 `data.name`。
- 「持续时长」若要算「从这轮开始到结束」还需考虑：`SessionStatus.running` 初值 undefined（`Latest known running state; absent until a baseline or event establishes it`，client__status.ts:17-19）。`reconcile` 用 `statusRow` 把 undefined `!!` 成 false（client:463），首帧又是 baseline 不提醒（471-477）；首次 running 变化时可能已经过了一段（从 baseline）——自记会有偏差。事件窗的 turn/start 更准。

---

## 4. 现有页面硬编码的文案（`copy()` 的 `COPY` 词表）

`COPY` 在 `lib/client.js:94-199`：`zh` 95-146、`en` 147-198，**各 49 个 key、两边完全同 key**（程序比对 49=49）。`copy()` 只在二者选一（216-246）。所有文案原样硬编码，无 `Intl`/locale 资源文件、无配置。

### 4.1 与通知直接相关的（改文案第一梯队）

| key | 中文（zh） | 英文（en） | 用在哪 |
|---|---|---|---|
| `doneBadge` | 任务结束 | Task finished | toast 徽标 1557；系统通知 body 前缀 869/935 |
| `doneMsg` | 这轮任务跑完了，回来看结果 | This run has ended — come see the results | toast 正文 1561；系统通知 body 869/935 |
| `askBadge` | 等你回答 | Awaiting your answer | 同上（ask 分支） |
| `askMsg` | 任务停在这里，等你输入 | The task is paused, waiting for your input | 同上（ask 分支） |
| `nativeOpen` | 打开会话 | Open session | 宿主通知 action 按钮文字 870（唯一用它的地方） |
| `goTitle` | 点击打开该会话 | Click to open this session | ToastCard 根节点 `title`（hover 提示）1544 |
| `close` | 关闭 | Dismiss | 关闭按钮 `title`+`aria-label` 1568-1569 |
| `pluginName` | 任务提醒 | Ding | toast 栈 aria-label 1589；设置页标题 1745；settingsNav 等 |

### 4.2 内联/其它硬编码（不在 COPY）

- `"DSH · "`：系统通知 title 前缀，`lib/client.js:868`、`:934`（两处）
- `" — "`（空格+U+2014 破折号+空格）：系统通知 body 的 badge↔msg 分隔，`:869`、`:935`（两处）
- 关闭按钮的 `"×"`：`:1575`；ToastCard 的 `role` 由 kind 决定（`ask`→alert，其余 status，`:1543`）
- `titleOf` 的 fallback `"…" + id 后 8 位`：`:542`
- 宿主 `action` 的兜底 `"打开会话"`：`lib/index.js:1425`、`:1078`（两处第二次默认）
- 时间 `HH:MM` 的格式与补零：`formatTime` `:1524-1533`
- 诊断日志/控制台的英文是日志，不是用户文案（不列）。

### 4.3 `COPY` 其余部分（设置页文案）

设置页 `SettingsSection` 使用：`pluginName`, `settingsNav`, `settingsIntro`, `toastToggle`/`toastHint`, `nativeToggle`/`nativeHint`, `soundToggle`/`soundHint`, `durationLabel`/`durationHint`, `dur4`/`dur8`/`dur15`/`dur30`/`dur0`, `permTitle`/`permHint`, `permStatusGranted`/`permStatusDenied`/`permStatusDefault`/`permStatusUnsupported`, `nativeGranted`/`nativeDenied`/`nativeDefault`/`nativeUnsupported`/`nativeEnable`, `previewTitle`/`previewHint`/`preview`/`nativePreview`, `debugToggle`/`debugHint`, `retentionLabel`/`retentionHint`, `retention3`/`retention7`/`retention14`/`retention30`/`retentionForever`, `debugOpenDir`/`debugOpenFailed`。中文全表见源码 `lib/client.js:95-146`；英文 `:147-198` 同 key 对应。

### 4.4 测试把文案拼法固化了（佐证）

- `test/client.test.mjs:478-480` 断言宿主通知：`title: 'DSH · s1'`、`body: '任务结束 — 这轮任务跑完了，回来看结果'`、`action: '打开会话'`；`:417` 断言 `calls[0].title === 'DSH · s1'`。
- `test/host.test.mjs:139-141` / `:154-156`：`title: 'DSH · [草稿][新增需求]'`、`body: '等你回答 — 任务停在这里，等你输入'`、`action: '打开会话'`；`:314`/`:320` 断言 action 内容。

---

## 5. 对「自定义通知模板」的直接含义（推断，不是源码事实）

- 需要改的输入点只有两处：`announce`/`pushToast` 给 in-app 的 `{title,badge,msg,time}`（`lib/client.js:1557-1561` 的取值）与 `hostNotify` 的 `title/body/action` 三个表达式（`:868-870`）加 `pageNotify` 的 `:934-935`。模板渲染可集中放在 `announce` 里算出一个对象；不要把模板放在宿主，宿主只有 title/body 两个字符串字段。
- 变量要按「现成可用」分三档：A 档（直接有）：`sessionId`、`titleOf` 的标题、`kind`（done/ask）、`toast.at`、时间；B 档（读状态快照可补）：`pendingInteraction.kind`、`completionFailed`、`PendingApproval.toolName`；C 档（要做新记账/读事件）：持续时长、最后使用的工具名、项目名（cwd 可算但无 workspace 标题时）。
- 长度预算：Windows 正文按「最多 4 行合计」，标题「最多 2 行」；没有字符上限——模板别信字面数字。整请求 4096 字节是硬顶；`title` 不能空；模板生成后应自己截断到合理（如按字符/字数）并 escape；应用内标题单行 ellipsis 会自动截，但系统通知不会。
- 安全：三个字段都来自本地 state（会话标题可能含用户输入），进 WinRT 前必须 `escapeXml`；模板本身允许用户写尖括号时同样要 escape 成文本。Web Notification 的 title/body 不用 escape（DOM 文本）。不要用 innerHTML。

---

## 6. 证据索引

### 仓库文件（相对 `C:\Developing\dsh-ding`）
- `lib/client.js`：COPY 94-199；copy() 216-246；DEFAULT_SETTINGS 250-257；loadSettings 262-279；pushToast 372-403；statusRow 461-467；reconcile 469-514；titleOf 540-554；announce 578-588；notificationTag 612-619；notificationInstanceTag 718-720；canUseHostToast 756-765；nativeLifetimeMs 844-854；hostNotify 856-898；nativeNotify 900-908；pageNotify 910-...（new Notification 934-940）；postHostJson 1288-1331；CSS 1424-1425；formatTime 1524-1533；ToastCard 1535 至 1578；SettingsSection 1707-...；ctx.inject uiSession 2102-2135。
- `lib/index.js`：NOTIFY_PATH 56；WINDOWS_TOAST_TAG_LIMIT 91；MAX_SOUND_BODY_BYTES 147；escapeXml 1048-1063；buildWindowsToastXml 1075-1091；buildWindowsToastScript 1107-1121；normalizeToastTag 1147-1152；mintToastTag 1165-1168；showWindowsToast 1309-1334；normalizeToastLifetime 1374-1377；handleNotify 1389-1438。
- `test/client.test.mjs:417,478-480`；`test/host.test.mjs:139-141,154-156,314,320`。

### app.asar 的包内源码（行号以 `C:\Users\94932\AppData\Local\Programs\DeepSeek Harness\resources\app.asar` 内文件为准）
- `dsh/node_modules/@deepseek-ai/dsh-client-ui-session-status/src/client/status.ts:17-29`（SessionStatus 四字段）、`:193-195`（pendingInteraction / completionFailed 赋值）、`:137-155`（running 来源）；副本 `.local/dsh-src/client__status.ts` 同。
- `dsh/node_modules/@deepseek-ai/dsh-api-session-controller/src/client/sessions/service.ts:29-60`（SessionSummary/displayTitle/cwd/updatedAt）、`:125-132`（displayTitleOf 三档兜底）、`:106-114`（SessionBinding.eventSource）。
- `dsh/node_modules/@deepseek-ai/dsh-api-session-controller/src/client/contract/sessions.ts:77,190`（retain / binding）。
- `dsh/node_modules/@deepseek-ai/dsh-client-ui-session/src/client/index.ts:40-47`（SessionPendingInteractionBase.kind: string）。
- `dsh/node_modules/@deepseek-ai/dsh-client-ui-approval/src/client/contract/slots.ts:82-87,91,116`（PendingApproval kind/toolName）；`dsh/node_modules/@deepseek-ai/dsh-client-ui-user-questions/src/client/contract/slots.ts:234,240,242`（PendingQuestion kind/questions/callId）。
- `dsh/node_modules/@deepseek-ai/dsh-session/src/types.ts:290-299,362,499-505`（turn/start, turn/end, tool/call, SessionEvent.time）。
- `dsh/node_modules/@deepseek-ai/dsh-session-title/src/normalize.ts:23-32,60-62`；`dsh/node_modules/@deepseek-ai/dsh-base/cordis.patch.yml:61-66`（maxTitleBytes 80 等默认）。
- `dsh/node_modules/@deepseek-ai/dsh-api-workspace-controller/src/types.ts:19-31`（WorkspaceView）、`src/client/service.ts:136`（super ctx 'workspaces'）、`src/client/model.ts:35-44`（WorkspaceSnapshot）；`dsh/node_modules/@deepseek-ai/dsh-client-ui-workspace/src/client/index.ts:166`（ctx.get('workspaces')）；`dsh/node_modules/@deepseek-ai/dsh-util-workspace-path/src/index.ts:106-110`（workspaceTitleOf）。
- `dsh/node_modules/@deepseek-ai/dsh-session-stats/src/types.ts:25-52`（sessionStats 全日志累计、SummaryExcluded）。

### 官方文档 URL（2026-12-15 抓取）
- [App notification content - Windows apps](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-content#text-elements)：标题 2 行 / 其余 4 行合计 / 3 个 text 元素。
- [AppNotificationBuilder.AddText Method](https://learn.microsoft.com/en-us/windows/windows-app-sdk/api/winrt/microsoft.windows.appnotifications.builder.appnotificationbuilder.addtext?view=windows-app-sdk-2.0)：最多 3 个 text 元素，超限抛错。
- [App notification content schema - Windows apps](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-schema#adaptivetext)：HintMaxLines / HintWrap。
- [ToastNotification.Tag Property](https://learn.microsoft.com/en-us/uwp/api/windows.ui.notifications.toastnotification.tag?view=winrt-26100)：16 → 64 字符。
- [XML 1.0 §2.4 Character Data and Markup](https://www.w3.org/TR/xml/#syntax)：& 与 < 必须转义。
- [XML 1.0 §2.11 End-of-Line Handling](https://www.w3.org/TR/xml/#sec-line-ends)：行尾规范化。
- [MDN: Notification() constructor](https://developer.mozilla.org/en-US/docs/Web/API/Notification/Notification)：title/body 参数定义、secure context 警告。
- [WHATWG Notifications API Standard](https://notifications.spec.whatwg.org/)：title/body 为 string，无长度上限；U+000A 换行支持。
