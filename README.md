# dsh-ding

DSH（DeepSeek Harness）跨平台任务提醒插件：每当一个会话的**任务结束**（这一轮跑完 / 停下）、**任务中断等待你回答**（工具审批、agent 提问、方案评审等）或**长任务持续运行**，在界面**右下角弹窗**提醒；支持系统通知与提示音（Windows / macOS / Linux 及远程浏览器均可用）。

## 行为

- **右下角弹窗（默认开）**：全平台可用。在 GUI 右下角叠出提示卡片；点击卡片跳到对应会话，点 × 关闭。“任务结束”弹窗默认 8 秒自动消失；“等你回答”弹窗保留到回答（或手动关闭），最长 10 分钟。配色跟随 DSH 的明暗主题：浅色主题下是浅色卡片，深色主题下是深色卡片；状态靠左侧圆点（绿=完成 / 橙=等你回答）和“等你回答”的琥珀色描边区分。
- **审批提醒**：当会话停在工具审批（`pendingInteraction.kind === 'approval'`）时，弹「等你审批」卡片，正文为「{toolName} 请求你的批准」；`displayReason` 有就按当前界面语言优先显示（无该语言用 `en`），没有就退回 `reason`，都没有就只显示工具名。正文纯文本单行化并按 200 码点截断；沿用「等你回答」的琥珀色描边与 10 分钟常驻，回答 / 取消 / 超时后立即收回。只认 `pendingInteraction.kind === 'approval'`，`AskUserQuestionIntent.kind === 'approval'` 的题仍是普通提问。
- **长任务运行中**：同一会话连续 running 达到阈值（默认 10 分钟，可在设置里按分钟整数 1–120 调整）时提醒一次：「长任务运行中」徽标，正文「这轮任务已运行 {duration}，还在继续」（英文 Long task running / This run has been going for {duration} and is still running），提示音复用 done 双音。按连续 running 一段算：段内只提醒一次，running 变 false 清零、下次重新计；pendingInteraction 期间暂停计时（冻结已累计时长，消失且仍 running 接着累计，不重置）；每会话独立；页面刷新从头算（不存 sessionStorage）；页面可见也照常弹 toast + 提示音，系统通知仍只在 !pageActive() 时发。改阈值下一次快照或设置变更立即按当前累计时长重判：改大不收回已发，改小不重置累计。
- **通知模板**：按事件类型五类（任务结束 / 审批提醒 / 计划评审 / 提问 / 长任务运行中）各一份 title + body 模板，一份模板同时管应用内弹窗与系统通知（`DSH · ` 前缀、徽标、时间、按钮、悬停提示是固定装饰，不进模板；留空回退该事件 zh/en 默认文案）。7 个变量：`{sessionTitle}`、`{event}`、`{time}`、`{projectName}`、`{toolName}`（仅审批）、`{duration}`（仅长任务）、`{sessionId}`，名字大小写敏感，取不到渲染空串；只做单花括号查表替换，其余文字原样（换行照留、字面花括号无需转义）。未知变量保存时拒绝并标红「未知变量 {name}」；空/纯空白或渲染后为空白回退默认；标题 80 / 正文 200 码点，渲染超长截断并补「…」。
- **系统通知（默认开）**：全平台可用（Windows 通知中心 / macOS 通知中心 / Linux 桌面通知 / 浏览器通知）。窗口最小化或未聚焦时通过系统级通知提醒；浏览器首次需要授权，插件会在你第一次点击页面时自动请求，也可以在设置里手动开启。Windows 由宿主通过 WinRT 显示提醒通知，底部按钮为“打开会话”（而非 Chromium 自动补的“关闭”）；其他平台保留普通 Web Notification 路径。**系统通知同样按“弹窗停留时间”自动收起**：Windows 的提醒卡片（`scenario="reminder"`）按微软文档是“一直留到被关掉”，而平台没有提供缩短显示时长的 API，所以宿主自己记时，到点用 `ToastNotificationManager.History.Remove(tag, group, appId)` 把这张卡片摘掉（实测立即消失，通知中心也不残留）。选“直到手动关闭”时卡片才常驻；提醒提前失效（你回答了问题、打开了会话、点了 × ）时，客户端会立刻请求宿主摘卡。
- **提示音（默认开）**：弹窗或系统通知出现时播一声轻提示音（done 双音 / ask 三连音）。在本地桌面端默认由宿主进程直接调用系统音频播放（Windows 走 `winmm.dll` `PlaySoundW`、macOS 走 `/usr/bin/afplay`），即使窗口最小化、藏入托盘或尚未点击过页面也能稳定发声；Linux 或远程浏览器访问时自动回退到浏览器 WebAudio。
- **自定义铃声与音量**：一套全局自定义 WAV 铃声，所有提醒都播它（不按事件分）；可「恢复默认」回内置 done 双音 / ask 三连音（不新增审批音，不做音色库）。设置页用系统文件选择器选 .wav（16-bit PCM、44.1 / 48 kHz、单 / 双声道、≤ 1 MB、≤ 10 秒；不合格当场拒绝并提示，macOS 不放宽），选中即复制到宿主数据目录 `dshPath('data','dsh-ding','sounds')` 按内容 hash 命名，设置只记副本文件名和显示名（`customSound: {name,file}`）不记原路径，换文件或清除时删旧副本。音量 0–100 整数滑块默认 100（只作用于提示音，0 = 静音，不等于关掉「提示音」开关），一个全局值对内置音与自定义铃声都生效：Windows 逐样本缩放 WAV、macOS `afplay -v`、WebAudio `GainNode`。试听按钮用当前音色当前音量走真提醒同一条播放链路（宿主→WebAudio 兜底），只放声不弹通知。Windows / macOS 桌面端完整（宿主进程发声，最小化 / 未聚焦也响）；Linux 与远程浏览器仅页面内 WebAudio（需用户手势解锁，未解锁无声）。
- **点击弹窗** → 打开对应会话；会话被查看后（系统标记已读）自动收掉对应弹窗。
- **点击系统通知正文或“打开会话”按钮** → 跳到对应会话；在 **Windows 桌面端** 还会自动将最小化、隐藏到系统托盘或被其他程序挡住的 DSH 窗口恢复并提到前台（macOS / Linux 会尝试页面聚焦并切到对应会话，暂不支持系统层强行取消最小化/置顶）。

### 平台支持一览

| 能力 | Windows 桌面端 | macOS 桌面端 | Linux / 远程浏览器 |
| --- | --- | --- | --- |
| 右下角应用内弹窗与设置页 | 支持 | 支持 | 支持 |
| 系统通知 | 支持（宿主 WinRT，失败回退 Web Notification） | 支持（Web Notification，需授权） | 支持（Web Notification，需授权） |
| 提示音（含最小化/后台） | 宿主原生（`winmm.dll`） | 宿主原生（`afplay`） | 自动回退浏览器 WebAudio |
| 自定义铃声与音量 | 完整（宿主逐样本缩放 WAV） | 完整（`afplay -v`） | 仅页面内 WebAudio（需手势解锁） |
| 点击通知切回会话 | 支持 | 支持 | 支持 |
| 点击通知还原最小化/托盘隐藏并置顶窗口 | 支持（Win32） | 仅切会话 | 仅切会话 |

### 为什么声音与提窗要由宿主半边做

页面运行在沙箱化的渲染进程里，一方面受浏览器自动播放策略与后台节流影响，另一方面外壳 `preload` 没有暴露“激活窗口”的通道，渲染进程里的 `window.focus()` 只能在页面内部移动焦点，既不能还原最小化或隐藏到系统托盘的 `BrowserWindow`，也拿不到系统前台。

因此插件在宿主进程（`lib/index.js`）额外挂载了三个可选路由：

- **`POST /dsh-ding/sound`**：本地访问（`dsh-app:` 或 `127.0.0.1` / `localhost` / `::1`）时优先请求宿主直接放音 —— Windows 下通过 `koffi` 调用 `winmm.dll!PlaySoundW` 异步播放缓存 WAV，macOS 下调用 `/usr/bin/afplay`（带 `-v` 音量）。请求体可带 `volume`（0–100）与 `customSound`（副本文件名）；宿主会按 dsh_ding_settings 的 `soundVolume` / `customSound` 播放自定义铃声。若宿主不支持（如 Linux）或当前为远程浏览器访问，客户端自动回退到 WebAudio（并在首次鼠标/键盘交互时预解锁 `AudioContext`）。
- **`POST /dsh-ding/sound/custom`**：上传候选自定义 WAV（JSON `{name, dataBase64}`）——宿主复验 16-bit PCM / 44.1 或 48 kHz / 单或双声道 / ≤1 MB / ≤10 秒后写到 `dshPath('data','dsh-ding','sounds')` 下按内容 sha256 命名的副本；`GET /dsh-ding/sound/custom?file=<副本文件名>` 返回字节供 WebAudio `decodeAudioData` 兜底。
- **`POST /dsh-ding/notify`**：由宿主通过 Windows WinRT `ToastNotificationManager` 显示系统提醒（`scenario="reminder"`），并声明“打开会话”按钮；按钮和通知正文都通过 `dsh://open` 拉起并聚焦 DSH。页面在重新获得焦点时打开对应会话。宿主不可用或 PowerShell 失败时自动回退到普通 Web Notification。请求体带 `tag`（这张卡的主键，也是之后摘卡的依据）和 `lifetimeMs`（停留时长，0 = 常驻直到被摘掉）；宿主到点自行摘卡，并在响应里回报它实际采用的 `tag` 与 `lifetimeMs`。
- **`POST /dsh-ding/dismiss`**：把已经弹出、但已经不需要的系统卡片立刻摘掉（`{ tag }`）。客户端在“问题被回答 / 会话被打开 / 点了 × / 插件卸载”时调用，避免应用内弹窗已经收掉、系统卡片却还挂在屏幕上。
- **`POST /dsh-ding/focus`**：点击系统通知时先请求宿主提窗。Windows 下按类名 `Chrome_WidgetWin_1` 且同可执行文件路径精确匹配本应用窗口（**含隐藏到系统托盘的窗口**）：最小化先 `SW_RESTORE`；**托盘隐藏不直接 `ShowWindow(SW_SHOW)`**，而是再启动一次同一可执行文件，让已运行实例经 Electron 的 `second-instance` → `window.show()` 恢复——`win.hide()` 隐藏的窗口若只做原生 `SW_SHOW`，HWND 虽可见，渲染进程却仍是 `document.visibilityState === "hidden"`，界面会停在最后一帧且无法点击（即“窗口打开了但卡死”）。恢复后再经 `AttachThreadInput` → 合成一次 Alt → `BringWindowToTop` + `SetForegroundWindow` 完成前台化；非 Windows 平台或缺少 `koffi` 时会返回原因并安全放行，客户端仍会正常切换到对应会话。

信号源是客户端 `uiSession.sessionStatus`（每个会话的 `running` / `pendingInteraction` / `completionUnread`），即 GUI 侧边栏状态点用的同一份状态；只对**状态迁移**弹窗，页面刷新或插件加载都不会补发旧提醒。

## 设置

设置 → 任务提醒 采用「分类侧栏」布局：左栏顶部是「搜索设置…」输入框和七个分类（总览 / 事件开关 / 通道与通用 / 铃声与音量 / 通知模板 / 导入 / 导出 / 诊断日志），右栏一次只显示一屏，默认「总览」。当前可用：

- **总览**：事件开关已开 / 音量 / 自定义铃声 / 模板为默认文案 四个统计块，以及按分类进入入口
- **通道与通用**：右下角弹窗 开/关、系统通知 开/关（含权限状态与手动开启按钮）、提示音 开/关、弹窗停留时间（4 秒 / 8 秒 / 15 秒 / 30 秒 / 直到手动关闭；**应用内弹窗与系统通知（含等待类提醒）共用这一项**）、系统通知权限、效果预览（“试一下弹窗”无视开关总能预览；“试一下系统通知”直接验证当前环境的系统通知与提示音是否可达）
- **诊断日志**：诊断日志 开/关 + 打开日志文件夹；日志按 UTC 日期写入 `dsh-ding-YYYY-MM-DD.log`；日志保留 3 / 7（默认）/ 14 / 30 天 / 永久保留（写入和插件启动时自动删除超出保留天数的旧日志）
- **事件开关**：审批提醒 / 计划评审 / 提问 / 长任务运行中 四个事件级总闸，默认全开；关掉 = 该事件不弹窗、不响铃、不发系统通知。长任务运行中行内有「阈值 [10] 分钟（1–120）」的分钟整数输入（默认 10、步长 1，存 longtaskThresholdMs，60000–7200000 毫秒）。toast / native / sound 三个通道开关仍照旧总管所有事件（在「通道与通用」）。任务结束没有独立开关。
- **通知模板**：五类事件 tab —— 任务结束 / 审批提醒 / 计划评审 / 提问 / 长任务运行中；每类 标题模板（0 / 80）+ 正文模板（0 / 200）；7 个变量白名单（`{sessionTitle}` `{event}` `{time}` `{projectName}` `{toolName}` `{duration}` `{sessionId}`，toolName 仅审批、duration 仅长任务）；未知变量提示与「恢复默认文案」。
- **铃声与音量**：音量 0–100 整数滑块 + 数值 + 「试听」；「选择 WAV 文件…」系统文件选择器（无路径输入框）、当前文件名或「未选择」、「恢复默认」；约束 `.wav · 16-bit PCM · 44.1/48 kHz · 单/双声道 · ≤ 1 MB · ≤ 10 秒`；平台说明「Windows / macOS 桌面端完整；Linux 与远程浏览器仅页面内 WebAudio。试听走真提醒同一条播放链路（只放声，不弹通知）」。自定义铃声全局一份（存 `customSound: {name,file}`），换文件或恢复默认会删旧副本；`soundVolume` 默认 100。
- **导入 / 导出**：设置页最底端独立区块「导入 / 导出设置」（上方分隔线，一行说明 + 并排的「导出设置」「导入设置…」按钮）与左栏「导入 / 导出」屏。导出单个 UTF-8 JSON 文件 `dsh-ding-settings-YYYYMMDD-HHmm.json`（本地时间文件名、2 空格缩进），固定封套 `{"format":"dsh-ding-settings","formatVersion":1,"exportedAt":"<ISO 8601 UTC>","settings":{...},"customSoundFile":null}`——`settings` 是 `dsh_ding_settings` 当前 global 的整份快照（全键、不筛非默认、不带 revision），有自定义铃声时 `customSoundFile.dataBase64` 内嵌原显示名；下载是纯客户端 Blob URL + `<a download>`。导入 `<input type=file accept=".json,application/json">` → JSON.parse → 严格整份校验 → 确认框（N 项中 M 项不同）→ 确认才 `POST /dsh-ding/settings/import`（`{document, baseRevision}` 乐观并发）：整份覆盖、缺已知键补默认、不合并；未知字段 / 类型 / 范围不合法整份拒绝并指出第一处字段路径与原因；只认 `format === "dsh-ding-settings"` 且 `formatVersion === 1`，>1 提示「文件来自更新版本的 dsh-ding，请升级后再导入」。失败就地 `role="alert"` 逐因文案，成功显示「已导入设置」并刷新预览；localStorage 降级态同样可导出 / 导入。宿主另有 `GET /dsh-ding/settings/export` 与 `POST /dsh-ding/settings/import`（4 MiB 上限，超了 413）。

设置以宿主 JSON 文档 `dsh_ding_settings`（`$DSH_HOME/storages/dsh_ding_settings.json`）为唯一真源，读写走 `GET/POST /dsh-ding/settings`，用 `revision` 做乐观并发（409 时刷新）。首次升级会把本浏览器 localStorage 的旧 6 键设置自动静默迁入（宿主已有值则宿主赢，迁完 localStorage 作为写穿镜像缓存保留）。宿主不可用时自动回退 localStorage，并在设置页提示「当前为本机浏览器存储，宿主不可用。恢复后以宿主为准。」，窗口重新聚焦时重试。

> 系统通知受操作系统与浏览器权限控制：如果在 Windows 通知设置/专注助手、macOS 系统通知设置、Linux 桌面通知或浏览器权限中关闭了 DSH 通知，系统弹窗会被拦截，插件无法绕过。

## 预览钩子

浏览器控制台：

```js
window["dsh-ding"].preview("done") // 预览任务结束弹窗
window["dsh-ding"].preview("ask")  // 预览等待回答弹窗
```

## 安装

本包同时提供客户端与宿主半边（见 `cordis.patch.yml`）：把包放进 profile 的 `node_modules`，并让 Loader 挂上 `ding` 行 —— 这一行既把客户端 bundle 送上启动图，也在宿主里挂载 `/dsh-ding/focus`、`/dsh-ding/sound`、`/dsh-ding/notify`、`/dsh-ding/dismiss` 与 `/dsh-ding/settings` 路由。

> `koffi` 仅在 Windows 宿主用于提窗与 `PlaySoundW` 放音（DSH 桌面端自带，位于 `app.asar/dsh/node_modules/koffi`）；macOS 提示音使用系统自带 `/usr/bin/afplay`，不依赖 `koffi`；Linux 与远程浏览器在缺少宿主支持时也会静默降级，不影响插件加载与弹窗提醒。

1. 装进 profile（以桌面端默认 profile `~/.dsh/profiles/desktop` 为例）：

   Windows（PowerShell）：

   ```powershell
   cd $HOME\.dsh\profiles\desktop
   & "<DSH>\resources\runtime\primary-runtime\dependencies\node\node.exe" `
     "<DSH>\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.mjs" `
     add --save-exact "link:<插件源码目录>"
   ```

   macOS / Linux（bash / zsh）：

   ```bash
   cd ~/.dsh/profiles/desktop
   pnpm add --save-exact "link:/path/to/dsh-ding"
   ```

   其中 `<DSH>` 是 DSH 安装目录（含 `DeepSeek Harness.exe` 的那一层）。用 `link:` 装成本机开发模式；装给别人或固定副本可用 `file:`。

2. 在 `~/.dsh/profiles/desktop/cordis.patch.yml` 追加：

   ```yaml
   - insert:
       - id: ding
         name: dsh-ding
   ```

3. **完全退出并重启 DSH**（关键）：`dsh-hmr` 会监视 patch 文件，但首次挂载新增客户端 bundle 与宿主路由需要一次完整重启才会进入启动图。

4. 打开页面后：设置里多出“任务提醒”页；控制台有 `[dsh-ding] client half active` 一行，宿主日志有 `[dsh-ding] host half active` 一行。

### 卸载

删除第 2 步的 insert 行，重启 DSH，再执行 `pnpm remove dsh-ding`。

## 结构

- `lib/index.js` — host 半：挂载 `/dsh-ding/focus`（Windows 提窗）、`/dsh-ding/sound`（Windows `PlaySoundW` / macOS `afplay` 原生提示音，带 `-v` 音量）、`/dsh-ding/sound/custom`（自定义 WAV 上传校验与 hash 副本）、`/dsh-ding/notify`（Windows WinRT 提醒通知）、`/dsh-ding/dismiss`（按 tag 摘掉系统卡片）、`/dsh-ding/settings`（宿主 JSON 设置文档，带 revision 乐观并发）、`/dsh-ding/settings/export`（完整导出封套）与 `/dsh-ding/settings/import`（整份覆盖导入，4 MiB 上限）路由
- `lib/client.js` — client 半：`shell.overlay` 的 toast 栈、`settings.section` 的设置页、系统通知与 WebAudio 兜底
- `cordis.patch.yml` — carrier bundle 的 loader 行
- `test/client.test.mjs` — 客户端无头单测（假 DOM + 假 React + 假 Cordis context）
- `test/host.test.mjs` — 宿主单测（路由鉴权、WAV 生成、Win32/winmm 与跨平台降级路径）

客户端半是**零构建**的纯 JS：通过 `window.__ModuleLoader__.load({ id, factory })` 注册，只 `require("react")`。在 `link:` 开发模式下，只改 `lib/client.js` 刷新页面即可生效；修改 `lib/index.js` 后需完全重启 DSH 让宿主重新挂载。

## 测试

```powershell
cd <插件源码目录>
$env:ELECTRON_RUN_AS_NODE = "1"
& "<DSH>\DeepSeek Harness.exe" --expose-internals --test test/client.test.mjs test/host.test.mjs
```

也可直接用 Node.js >= 22 运行 `npm test`（共 242 项测试，覆盖客户端弹窗/宿主通知按钮与点击、停留时长与按 tag 摘卡、提示音路由与兜底逻辑、日志保留设置、审批提醒与事件开关、长任务运行中提醒与阈值、通知模板（五类事件、7 变量白名单与保存校验）、自定义铃声与音量（WAV 校验、hash 副本、音量缩放、试听与 WebAudio 降级）、设置导入导出（JSON 封套、严格校验、确认框、Blob 下载、localStorage 降级）、设置持久化与旧 localStorage 迁移，以及宿主通知/提窗/提示音/设置路由、WAV 合成、Win32 绑定、系统托盘唤醒与跨平台路径）。

## 设计要点

- **不改动既有 UI**：只往 `shell.overlay`（框架为 toast 栈预留的全局浮层）加一个新条目，不替换任何已有条目。
- **不拦截点击**：浮层给每个直接子元素开 `pointer-events:auto`，所以条目根节点就是右下角的小栈，**不是**全屏 wrapper（否则会吞掉整个应用的点击）。
- **只对状态迁移弹窗**：首帧快照只当基线，不补发历史提醒。
- **配色跟随主题**：卡面用 `--dsw-alias-bg-layer-2`、文字用 `--dsw-alias-label-*`、描边和阴影用 `--dsw-elevation-*`，所以明暗主题各是各的色。**刻意不用** `--dsw-alias-toast-bg`：那是壳里“系统提示”的固定深色底（浅色主题下仍是近黑的 `neutral-bluish-800`），再配 label 文字就成了看不清的黑块。
- **一切可选**：缺 slot、缺服务、缺 `Notification` / `AudioContext` / `koffi` / `afplay` / Windows PowerShell 时静默降级，绝不让外壳报错；宿主通知不可用时仍回退到原 Web Notification。
