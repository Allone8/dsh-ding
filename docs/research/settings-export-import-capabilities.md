# 设置导入导出的浏览器能力边界（DSH 0.3.0-rc.3 实装）

- 票：#10《设置导入导出的格式与合并规则》
- 调研日期：2026-12-18
- 事实来源：本机 DSH 安装包 `C:/Users/94932/AppData/Local/Programs/DeepSeek Harness/resources/app.asar`（根 `package.json:5`、`dsh/package.json:6` 的 version 均为 `0.3.0-rc.3`；app.asar mtime 2026-12-16 16:00）、仓库 `lib/client.js`、2026-12-18 对 http://127.0.0.1:9833/ 的 HEAD 实测（401）。**注意：既有 12-15 笔记写的 0.3.0-rc.2 已不是本机现装版本，本文行号全按 rc.3 的 app.asar。**
- 引用约定：`lib/main.js:行`、`lib/preload-app.cjs:行` = app.asar 根层文件；`dsh/node_modules/...:行` = app.asar 包内路径行号；简写 `dsh-xxx` = `dsh/node_modules/@deepseek-ai/dsh-xxx`；`lib/client.js:行` = 仓库文件行号。除注明外为静态源码证据，未做运行时实验。

## 一句话速览

- **主窗口里 `URL.createObjectURL(new Blob(...))` + 临时 `<a download>` 不被 DSH 拦截**：主窗口用 `session.defaultSession`，其 `will-download` 只理会 URL hash 以 `#dsh-download=` 开头的内部下载（`lib/main.js:1547-1553`）；普通 blob URL 没有这个 hash，直接 return 放行 → Electron 原生保存流程（通常弹「另存为」）。
- **别把 `browserSession` 当主窗口**：侧栏内嵌浏览器的 `DesktopBrowserGuests.configureSession(browserSession)` 与 `DesktopPolicyTestAuth` 的 `browserSession` 都 `will-download → event.preventDefault()`，一律取消（`lib/main.js:24515-24517`、`23950-23952`）。主窗口 `createWindow` 的 `webPreferences` 没传 session/partition（`lib/main.js:25947-25955`）→ 默认 session。
- **Web GUI（127.0.0.1:9833）是普通浏览器语义**：DSH 的 `BrowserFileActions` 非 Desktop 分支本身就是 `URL.createObjectURL(blob)` + `<a download>` 点击（`dsh-client-ui-file-actions/src/client/files.ts:54-65`）。
- **DSH 自己已用同款**：时间线导出 `TreeTransfer.tsx:22-33` 是 createObjectURL(new Blob)+anchor.click；导入用 `<input type=file>` + `await selected.text()`（`:71-89,175-186`）。
- **webServer.register 不读 body**：无内置 JSON parser、无内置 body 上限；照 `dsh-host-open-in-app` 的 `MAX_BODY_BYTES=64*1024` + `readBoundedBody` + `sendJson` 模板。主窗口页面**无 CSP**（index.html 无 meta、serve 只加 content-type）；401 认证页的 CSP 只属未认证页。
- **dsh-ding lib/client.js 没有下载 / 文件选择 / 剪贴板先例**（全 lib grep 0 命中），从零写。

## 1. 桌面端主窗口的 will-download：只拦带 #dsh-download= 的 URL

- 主窗口：`createMainWindow → createWindow(appPreload,false,true)`（`lib/main.js:27216-27218`）；`createWindow` 的 `webPreferences`（`lib/main.js:25947-25955`）只有 preload/sandbox/contextIsolation 等，没有 session/partition → 用 Electron 默认 session（WebPreferences 文档：session 可选，缺省 default session）。
- `installFileActions(assertMainApplication, ...)` 在 `lib/main.js:26577` 给 `session.defaultSession` 装唯一一条 `will-download`（`lib/main.js:1547`）：
  - `const url = item.getURLChain()[0]; if (url === void 0 || !new URL(url).hash.startsWith("#dsh-download=")) return;`（`lib/main.js:1548-1549`）→ 不是 `#dsh-download=` 的下载直接 return，不 preventDefault、不 cancel。
  - 只有 hash 命中但 `pending` 无记录或 owner 不匹配才 `item.cancel()`（`lib/main.js:1550-1553`）。
  - 命中路径：`app.getPath('downloads')` + name（`:1564`）；`mode:'download'` 用 `openSync(...,'wx')` 避开重名并 `item.setSavePath(destination)`（`:1572-1583`）；`mode:'saveAs'` 用 `setSaveDialogOptions`（`:1565-1568`）；完成返回 `{status:'saved', path:item.getSavePath()}`（`:1594-1597`）。
- **普通 Blob URL + `<a download>` 的结果**：`new URL('blob:...').hash` 为空 → 1549 的 return 生效 → 未取消 → Electron 原生下载。Electron 官方 `DownloadItem.setSavePath` 文档：没通过该 API 设保存路径时「Electron 将使用默认方式决定保存路径；通常弹出保存对话框」。DSH 只为 `#dsh-download=` 的条目 setSavePath → **落点=系统保存对话框里用户选的位置**，不是 `app.getPath('downloads')`。
- DSH 自己的同款写法：`dsh-timeline/src/client/TreeTransfer.tsx:22-33` 的 `exportTree` 就是 `URL.createObjectURL(new Blob([text],{type:'application/json'}))` → `document.createElement('a')` → `anchor.download=...` → `anchor.click()` → finally `URL.revokeObjectURL(url)`。
- **正规桌面保存路**：`dshDesktop.fileActions.save(request)`（contextBridge，`lib/preload-app.cjs:2152-2155`、`:2268`）→ `ipcRenderer.invoke(DESKTOP_IPC.fileSave)`（`:2153`）→ `ipcMain.handle(DESKTOP_IPC.fileSave)`（`lib/main.js:1614-1658`）：给 request.url 加 `#dsh-download=<uuid>`（`:1617-1618`）再 `contents.downloadURL(url)`（`:1654`）。`dsh-client-ui-file-actions/src/client/files.ts:41-53` 的 Desktop 分支即此路；非 Desktop 分支才是 :59-65 的 anchor Blob 下载。
- **同名 browserSession 不是主窗口**：`DesktopBrowserGuests.configureSession(browserSession)`（`lib/main.js:24506-24517`）对 `browserSession.on('will-download', event => event.preventDefault())`；该 session 是 `session.fromPartition(...)` 建的（`this.configureSession(session.fromPartition(partition))`）。`DesktopPolicyTestAuth.browserSession = session.fromPartition('dsh-policy-auth-<uuid>')`（`:23922`）也在 `:23950-23952` preventDefault。两者都不是 defaultSession。

## 2. DSH Web GUI（浏览器访问 127.0.0.1:9833）

- 普通浏览器语义：Blob URL + `<a download>` 可用（MDN HTMLAnchorElement.download：同源 URL 或 blob:/data: 可下）。DSH 的 `BrowserFileActions.save` 在无 Desktop 的 Web GUI 分支就是 `URL.createObjectURL(blob)` → `anchor.href=url; anchor.download=name` → `document.body.append(anchor); anchor.click(); anchor.remove()` → `{status:'requested'}`（`dsh-client-ui-file-actions/src/client/files.ts:54-65`）——DSH 自己就依赖它生效。
- Web GUI 没有 Electron 的 `will-download` 钩子；下载由浏览器自己的下载管理器 / 默认下载目录处理，是否询问取决于浏览器设置。桌面端 defaultSession 的结论不能套过来。
- 主机侧下载路由先例：`dsh-session-log-export` 的 `/api/session.export`（GET/HEAD，`content-type: application/zip`、`content-disposition: attachment; filename="..."`，`dsh-session-log-export/src/index.ts:90-115,218-233`、`src/routes.ts:10`）。它走 `connection.fetch.register`，不是 `webServer.register`。

## 3. `<input type=file>`、File.text()/FileReader 与先例

- 已在用的先例（客户端源码）：`dsh-timeline/src/client/TreeTransfer.tsx:175-186` 的 `<input ref={input} type="file" accept=".json,application/json" hidden>` + 按钮 `input.current?.click()`（`:134`）；`read(selected: File)` 先 `if (selected.size > CHECKPOINT_BYTES) throw ... 'Timeline checkpoint exceeds 2 MiB'`（`:77`）→ `await selected.text()`（`:78`）→ `Checkpoint.fromString(content)`。
- 另两处：`dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx:526-534` 隐藏 `<input type="file" multiple accept=图片类型 hidden onChange={onPickFiles}>`；`dsh-deepseek-chat-import/src/client/ImportSessions.tsx:426-438` 的 `<input type="file" accept=".zip,application/zip">`。
- `File.text()`：TreeTransfer:78 直接 await。`FileReader`：`dsh-client-ui-conversation/src/client/service.ts:126-129` 用 `new FileReader()` 读图片（注释叫 FileReader data-URL encode）。
- 没找到 DSH 对 file input 的额外禁用：主窗口 webPreferences 只有 sandbox:true / contextIsolation:true / webSecurity:true 等（`lib/main.js:25947-25955`）。已知限制：浏览器通常要用户手势才让 `input.click()` 生效（上例的按钮 onClick 路径）；选中的 File 只可读、无绝对路径（`webUtils.getPathForFile` 另有 `__DSH_HOST_PATHS__.pathFor`，`lib/preload-app.cjs:2254`）。

## 4. webServer.register 路由：body 上限与 JSON

- `dsh-host-webserver` 的 `WebRoute.handler: (req: IncomingMessage, res: ServerResponse, peer?) => void|Promise<void>`（`dsh-host-webserver/src/index.ts:118-126`），`WebRoute` 只有 kind/path/handler/auth。**不读 body、不解析 JSON、不设 body 上限**（全包 src 搜不到通用读取/413；`:811` 只注释 resource 不收 body）。要自己 `for await (const chunk of req)` 读、自己 JSON.parse、自己订上限。
- 现成模板 `dsh-host-open-in-app/src/index.ts`：`const MAX_BODY_BYTES = 64 * 1024`（:77）；`readBoundedBody(req)`（:95-109）逐块累计、超限 `req.resume()` 返回 null → handler 发 413 `payload-too-large`（:256-258）；先前先验 content-type essence 必须 `application/json`，否则 415（:243-247）；`sendJson` = `res.statusCode=...; res.setHeader('content-type','application/json; charset=utf-8'); res.setHeader('cache-control','no-store'); res.end(JSON.stringify(payload))`（:80-85）；路由 `ctx.webServer.register({ kind:'exact', auth:'required', path, handler: async(req,res,peer)=>{ if(peer?.principal.kind!=='owner') sendJson(res,403,...); ...}})`（:228-236）。**响应可直接设 content-type、直接返回 JSON**。
- 文件下载先例（webServer.register）：`dsh-host-open-in-app` 的 icon 路由 `res.statusCode=200; setHeader('content-type', icon.contentType); res.end(icon.bytes)`（:221-225）是二进制响应；没找到 webServer.register 上的 multipart / 文件上传路由先例（未找到）。

## 5. 渲染器 CSP 与 API 可用性

- 主窗口 index：`dsh-web-frontend/dist/index.html:1-19` 全文无 Content-Security-Policy meta。`dsh-app://app/` 的 index 由 `serveWebDocument` 返回（`lib/main.js:26512`），该函数只给 `content-type`（`lib/main.js:21577`）、无 CSP；协议注册 `standard:true, secure:true, supportFetchAPI:true, corsEnabled:true, stream:true, codeCache:true`（`lib/main.js:25863-25873`）→ secure context。**主窗口渲染器没有 CSP 限制**。
- Web GUI：未登录 `HEAD http://127.0.0.1:9833/` 实测 401，`content-security-policy: default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'`——这是 `dsh-client-remote-connection/src/index.ts:210` 的认证失败页，不是已认证主页；已认证 index 由 `dsh-host-frontend-static/src/index.ts:104-124` 只设 `content-type: text/html; charset=utf-8`、无 CSP（`dsh-client-remote-connection/src/host-route.ts:19` 的 CSP 只用于登录交换）。
- 据此：`Blob`、`URL.createObjectURL`、`File.text()`、`FileReader` 均可用（DSH 源码自己在用，见 §1/§3）。`showSaveFilePicker` 是 Chromium File System Access API（MDN：limited availability、需安全上下文+用户手势）；`dsh-app` 的 secure:true 与 127.0.0.1 的安全上下文成立，**理论可用**；DSH 产品源码无调用先例（仅 experimental-inspector 的 devtools 内置 chunks 有），未实测。`showOpenFilePicker` 同。

## 6. dsh-ding 现有 lib/client.js 的先例

- `lib/client.js` 全文件 grep `createObjectURL|download|FileReader|clipboard|Clipboard|showSaveFilePicker|showOpenFilePicker|type="file"` 无命中；`input` 唯一命中是 `lib/client.js:154` 的 askMsg 字符串。全 `lib/` 同类 grep 亦 0 命中。**没有下载 / 文件选择 / 剪贴板先例，相关代码要从零写。**

## 7. 未核实 / 未找到

- 未做真机点击下载试验：「不拦截」是从 rc.3 主进程源码（defaultSession will-download 分支）+ DSH 自己的 TreeTransfer 导出写法推的。
- 未找到 webServer.register 的 multipart/文件上传路由先例；未穷尽所有包（只按 content-disposition 搜过）。
- dsh-host-webserver 无通用 body 上限是读源码的结论；真实上限取决于你自己读 body 的写法 / Node http。
- 版本提醒：本机现装 app.asar 是 **0.3.0-rc.3**（`package.json:5`、`dsh/package.json:6`；mtime 12-16 16:00），不是既有 12-15 笔记写的 0.3.0-rc.2。`.local/asar-header.json`（12-15）的 offset 已与新 asar 不符，不能再用它读数（要直接读 asar 16 字节头里 json 长度）。
