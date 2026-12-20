# 落地顺序与验收口径：基线事实调研

- 票：#14《落地顺序与验收口径》（wayfinder:research）
- 调研日期：2026-12-18
- 事实来源：仓库 `C:\Developing\dsh-ding` 的 `package.json`、`README.md`、`INSTALL.md`、`lib/client.js`、`lib/index.js`、`test/client.test.mjs`、`test/host.test.mjs`、`docs/agents/*.md`；2026-12-18 在本机（Windows）实际运行 `npm test` 与分文件 `node --test`（Node v26.13.0）。
- 引用约定：`文件:行` 是仓库根相对路径的 1-based 行号（`read` 工具编号）；「本轮实测」是 2026-12-18 的本机命令输出，不是源码原文。未注明即静态源码/文档事实；标「推断」的是判断。

## 一句话速览

- **`npm test` 基线：72 项全过（`tests 72` / `pass 72` / `fail 0`），client 32 + host 40。** 入口是 `package.json:41` 的 `node --test "test/**/*.test.mjs"`。
- 引擎门槛：`package.json:21` `"node": ">=22"`；本机 Node v26.13.0，`npm test` 耗时约 0.74 秒。
- 零依赖、零构建：`package.json` 全文没有 `dependencies`/`devDependencies` 字段，也没有 build 脚本；`README.md:111` 自称「零构建的纯 JS」，`INSTALL.md:3` 自称「零外部依赖」。
- 设置现状：6 个键的 `DEFAULT_SETTINGS`（`lib/client.js:250-257`）+ `loadSettings`（`:262-279`）+ `saveSettings`（`:281-287`）；四文件行数 2210 / 2009 / 1069 / 873。
- headless 测试全用手搭的假 DOM / 假 React / 假 Cordis + 假 Win32/音频；真通知、真提窗、真声音、真 UI 只能真机手测（推断）。
- 仓内没有别的「验收」规范：无 CONTRIBUTING、无 .github/CI，全仓搜「验收 / acceptance / DoD / 检查清单」0 命中；只有 `docs/agents/issue-tracker.md:41-50` 的 wayfinder 流程约定。

## 1. `npm test` 基线（2026-12-18 本轮实测）

- 唯一测试入口：`package.json:40-42` 的 `"scripts"` 只有一条 `"test": "node --test \"test/**/*.test.mjs\""`（`:41`）。
- 在 `C:\Developing\dsh-ding` 跑 `npm test`（`node --version` → v26.13.0，`npm --version` → 11.20.0）：退出码 0，末段 `ℹ tests 72` / `ℹ suites 0` / `ℹ pass 72` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 0` / `ℹ todo 0` / `ℹ duration_ms 742.5062`。
- 分文件实跑：`node --test test/client.test.mjs` → `tests 32` / `pass 32` / `fail 0`；`node --test test/host.test.mjs` → `tests 40` / `pass 40` / `fail 0`；32 + 40 = 72。源码里的 `test(` 声明数也对上：client 32 条（首条 `test/client.test.mjs:127`），host 40 条（首条 `test/host.test.mjs:90`）。
- 引擎要求：`package.json:20-23` 的 `engines` 写 `"node": ">=22"`（`:21`）与 `"dsh": "^0.3.0-rc.2"`（`:22`）；`README.md:121` 也说「也可直接用 Node.js >= 22 运行 npm test」。
- 另一条跑法（本轮未跑）：`README.md:115-121` 与 `INSTALL.md:177-183` 用 DSH 的 Electron 可执行文件 + `ELECTRON_RUN_AS_NODE=1` + `--expose-internals --test test/client.test.mjs test/host.test.mjs`（`README.md:118`）。

## 2. 零依赖 / 零构建

- `package.json:1-43` 全文无 `dependencies`、`devDependencies`、`peerDependencies` 字段；本轮 `npm ls --depth=0` 输出 `dsh-ding@0.1.0 ... -- (empty)`；根目录无 node_modules、无 lockfile。
- 无构建步骤：`scripts` 只有 test（`package.json:40-42`）；`main` 直接指向 `./lib/index.js`（`:7`），`exports` 直接指向 `./lib/index.js` / `./lib/client.js`（`:8-12`）；没有 dist 或构建配置。
- `README.md:111`：「客户端半是**零构建**的纯 JS：通过 `window.__ModuleLoader__.load({ id, factory })` 注册，只 `require("react")`」→ `lib/client.js:27-33`（`:27` 是 `window.__ModuleLoader__.load({`，`:33` 是 `var React = require("react")`）；`test/client.test.mjs:68` 断言唯一 require 是 react。
- `INSTALL.md:3`：「本插件零外部依赖（客户端只 require("react")，那是 DSH 外壳自带的基线模块）」。宿主声明「Only `node:*` builtins at module scope」（`lib/index.js:37-39`），`koffi` 是延迟 `require`（`lib/index.js:187`）。

## 3. README「设置」章节现状（README.md:36-50）与旧表述

| README 行 | 现写什么 |
| --- | --- |
| :40 | 右下角弹窗 开/关 |
| :41 | 系统通知 开/关（含权限状态与手动开启按钮） |
| :42 | 提示音 开/关 |
| :43 | 弹窗停留时间：4 秒 / 8 秒 / 15 秒 / 30 秒 / 直到手动关闭（应用内弹窗与系统通知（含“等你回答”提醒）共用这一项） |
| :44 | 诊断日志 开/关 + 打开日志文件夹；日志按 UTC 日期写入 `dsh-ding-YYYY-MM-DD.log` |
| :45 | 日志保留：3 / 7（默认）/ 14 / 30 天 / 永久保留；写入和插件启动时自动删除超出保留天数的旧日志 |
| :46 | “试一下弹窗”预览按钮（无视开关，总能预览）；“试一下系统通知”直接验证当前环境的系统通知与提示音是否可达 |
| :48 | 设置存于浏览器 localStorage（键 `dsh-ding.settings.v1`） |
| :50 | 系统通知受操作系统与浏览器权限控制的提示 |

- 全节 `README.md:36-50` 只列上面 7 个功能向条目 + 一行存储说明，没有任何事件级开关、长任务阈值、音量、自定义铃声、通知模板、导入导出的字样；`docs/prototypes/README.md:16` 列的新增控件（据已拍板票）在 README 里全缺（缺项为实查，是否改写待 #14）。
- 会过期的旧表述：`README.md:48`「设置存于浏览器 localStorage（键 …）」与已拍板方向（#4/#13：宿主 JSON 为真源、localStorage 改写作写穿镜像缓存，见 #1 Decisions so far）冲突，必改。`README.md:43` 的「应用内弹窗与系统通知（含“等你回答”提醒）共用这一项」在事件级设置/多事件落地后需重写（**推断**，改法待定）。`README.md:40-42` 的三个总闸没有事件级开关。
- 测试段：`README.md:113` 起；「共 72 项测试」在 `README.md:121`（本轮实测 72 仍对，扩测后这条数字要改）；该段只有总数和一句覆盖范围，没有分文件数（实测 client 32 / host 40）。
- INSTALL.md 的旧表述：`:148`「设置存在浏览器 localStorage，键名 …」+ `:151` 的 `localStorage.removeItem("…")` + `:154`「不删也无害（没有插件读它）」——按 #4/#13 方向过期；`:183`「预期：`pass 39` / `fail 0`」——本轮实测 `pass 72` / `fail 0`，过期；`:175-183` 的测试段只有同一条命令和预期数字，无分文件数。

## 4. 现有设置实现的位置与规模

- 存储键：`lib/client.js:52` `var STORAGE_KEY = "dsh-ding.settings.v1"`。
- `DEFAULT_SETTINGS`：`lib/client.js:250-257`（8 行，6 键）：`toast:true, native:true, sound:true, durationMs:8000, debug:false, retentionDays:7`。
- `loadSettings`：`lib/client.js:262-279`（18 行）——先拷 `DEFAULT_SETTINGS`（`:263-264`）→ `window.localStorage.getItem(STORAGE_KEY)`（`:266`）→ `JSON.parse`（`:268`）→ 只按 `typeof saved[name] === typeof DEFAULT_SETTINGS[name]` 收（`:269-273`）→ 整个 try 的 catch 静默回默认（`:275-277`）。
- `saveSettings`：`lib/client.js:281-287`（7 行）——`window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settingsState))`（`:283`），唯一调用点 `setSetting` 的 `:323`；`setSetting` 本体 `:315-328`。
- 设置核心块 `lib/client.js:248-328`（`/* ── settings ── */` 起，81 行）：`var settingsState = loadSettings()`（`:259`）、`settingsListeners`（`:260`）、`settingsObservable`（`:303-313`）。设置页 `SettingsSection` `:1707-1962`（256 行），注册 `:2021-2046`。
- 行数（`read` 的 totalLines）：`lib/client.js` **2210**、`lib/index.js` **2009**、`test/client.test.mjs` **1069**、`test/host.test.mjs` **873**。

## 5. 现有 headless 测试的能力边界

- 自我描述：`README.md:108-109` 称 client 为「客户端无头单测（假 DOM + 假 React + 假 Cordis context）」；`test/client.test.mjs:4`「Loads the REAL lib/client.js into a fake browser + fake cordis host」。
- 假 React（`test/client.test.mjs:20-30`）：`createElement` 只返回 `{ type, props, children }` 普通对象（`:21-24`）；`useState` 返回 `[initial, () => {}]` 不触发重渲染（`:25`）；`useEffect` 空（`:26`）；`useCallback`/`useMemo`/`useRef` 是简化版（`:27-29`）。不是 React 渲染器。
- 假浏览器（`test/client.test.mjs:32-56`）：`window.localStorage` 是 Map（`:35-40`）、`addEventListener` 空函数（`:41`）、`AudioContext` 初始 undefined（`:42-43`）、document 是 `head/getElementById/createElement/addEventListener` 的桩（`:47-54`，`hasFocus: true`、`visibilityState: 'visible'` 在 `:52-53`）、`globalThis.Notification = undefined`（`:55`）、`setTimeout = () => ({ unref() {} })`（`:56`）。
- 真源码直载：`new Function('window', 'require', SOURCE)`（`test/client.test.mjs:63-70`）执行真的 `lib/client.js`；假 `require` 只接受 `'react'`（`:68`）。
- 假 Cordis client context：`makeCtx`（`test/client.test.mjs:73-118`）手写 `get` / `effect` / `inject` / `slots.inject` / `slots.register`；`uiSession.sessionStatus` 是 Map 的 getSnapshot + subscribe（`:91-97`），`setStatus` 由测试自调 listener（`:113-116`）。
- 逐用例临时补丁：`globalThis.fetch`（如 `:328-331`）、`globalThis.Notification`（比如 `:400-405` 的 FakeNotification）、`window.AudioContext`（`:634-677` 的 FakeAudioContext，只记 oscillator 调用）、`document.hasFocus`（`:409`）、`window.location`（`:327`）。
- host 套件：`mountHost` 假 host context 只收集 `webServer.register`（`test/host.test.mjs:38-66`）；`callRoute` 用真 `node:http` 起 127.0.0.1 临时端口（`:69-88`）——HTTP 序列化真、Cordis 假；notify 的 `showToast` 是 test double（`:121-127`）。
- 宿主外部世界全打桩：`fakeWin32SurfaceForWindows`（`:551-597`）、`fakeFocusSurface`（`:675-701`）、`wakeHiddenWindow` 的 spawn 桩（`:644-652`）、`playChimeSound` 的 winmm 桩（`:442-447`）；非 win32 上 `if (process.platform !== 'win32') return` 直接跳过（`:494-506`）；日志目录改临时目录（`:33`、`:765` 等）。
- **只能真机手测（推断）**：真 React/DSH shell 的渲染、样式、点击（`test/client.test.mjs:25` 假 useState 无状态更新，`:101-104` 假 ctx 的 slots.register）；真实系统通知的弹出、权限和“打开会话”按钮（`test/client.test.mjs:400-405` FakeNotification、`test/host.test.mjs:121-127` showToast 桩）；真声播放（`test/client.test.mjs:634-677` FakeAudioContext、`test/host.test.mjs:442-447` winmm 桩）；真提窗/最小化/托盘恢复（`test/host.test.mjs:675-701` fakeFocusSurface、`:644-652` spawn 桩）；真实 DSH 加载/挂载与设置页外观；OS 通知设置拦截。

## 6. 仓内有没有别的「验收」或流程约定

- 没有成文验收标准：全仓（git 跟踪文件 + docs）搜 `验收|acceptance|DoD|definition of done|检查清单` 0 命中；目录实查无 `CONTRIBUTING.md`、无 `.github/`、无 CI 配置。README/INSTALL 的测试段只给命令和预期数字（`README.md:115-121`、`INSTALL.md:177-183`），不叫验收。
- 唯一可引的流程材料：`docs/agents/issue-tracker.md:41-50` 的「Wayfinding operations」（map/child 票、blocked、claim、resolve，`:45-50`）与 `:5-15` 的 gh 操作约定；`docs/agents/triage-labels.md:5-13` 只管标签。这些只讲怎么记票，不定义验收标准。
- `AGENTS.md:1-13` 只是三份 docs/agents 的索引；`docs/prototypes/README.md:18-21` 只声明原型一次性、不进 main。故没有现成验收模板可引，验收口径是 #14 要新定的（判断）。

## 7. 未核实 / 边界

- 本轮实测只有 `npm test` / 分文件 `node --test` 的终端输出；未启动 DSH GUI，未做任何真机手测。
- `pass 39` 的旧数字只能确认现在过时（本轮 `pass 72`），无法回溯它当时对应哪个 commit。
- 「哪些只能真机手测」是按上节假件边界做的推断，不是测试文件原话。
