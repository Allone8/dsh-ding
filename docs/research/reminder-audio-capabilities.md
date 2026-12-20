# 提醒声的宿主能力边界

- 票：#6《提醒声的宿主能力边界》（wayfinder:research）
- 调研日期：2026-12-15
- 事实来源：本机 DSH 0.3.0-rc.2 的安装包（`dsh/package.json:5` 的 `version` 为 `0.3.0-rc.2`）与仓库 HEAD 的 `lib/index.js`、`lib/client.js`。
- 引用约定：`lib/...:行` 是仓库文件行号；`dsh/...:行` 是 app.asar 的包内路径行号。另引了 app.asar 根层的 `lib/main.js`（Electron 主进程源码），写作 `app.asar!/lib/main.js:行`。app.asar = `C:\Users\94932\AppData\Local\Programs\DeepSeek Harness\resources\app.asar`。
- 证据等级：官方文档 + 源码的静态证据，**没有做真机播放实测**；文中标「推断」的地方是推理，不是已证事实。

## 一句话速览

三条通道的格式与音量能力完全不对称。Windows `winmm.dll!PlaySoundW` 的签名只有 3 个参数（无音量），只吃 waveform-audio（WAV 家族）；要音量只能自己想办法：最省事的是合成 WAV 时逐样本乘系数（现有 `CHIME_PEAK_AMPLITUDE=0.14` 就是入口），`waveOutSetVolume` 是设备级音量（用设备 ID 会波及该设备所有实例，还要自己查询/恢复），要真正的 per-session 音量得换 WASAPI 的 `ISimpleAudioVolume::SetMasterVolume`，代价大。macOS 的 `/usr/bin/afplay` **确实有** `-v | --volume VOLUME`（来自 `afplay --help` 的文本，不是传闻），只是现行代码没传它。浏览器 WebAudio 要在用户手势后 `resume()`，之前 `AudioContext` 是 `suspended`；隐藏页面确实有 Chrome 的定时器节流（最长一分钟一次），且 Electron 的 `backgroundThrottling` 默认 `true`、DSH 没关它。宿主的两条路（PlaySoundW、afplay）在宿主进程发声，不受窗口最小化/未聚焦/页面隐藏影响；Linux 和远程浏览器没有宿主路，只剩 WebAudio。

## 1. 三条通道总表

| 维度 | winmm!PlaySoundW（Windows 宿主） | macOS afplay（macOS 宿主） | 浏览器 WebAudio（客户端兜底） |
|---|---|---|---|
| 支持格式 | waveform-audio（WAV 家族）；官方未列具体编码子集 | Core Audio 能解的格式（AAC/MP3/WAV/AIFF/M4A/ALAC 等）；`afplay --help` 不列格式 | `decodeAudioData` 可解浏览器支持的格式；**现有代码只用 OscillatorNode 合成，不读文件** |
| 音量 | API 无音量参数（§2.1） | `-v \| --volume VOLUME`（§3.2） | `GainNode` 可调；现有 `tone()` 把 gain 写死 0.055（`lib/client.js:1278-1279`） |
| 最小化 / 未聚焦 / 页面隐藏 | 能：宿主进程直接调 Win32，不依赖窗口 | 能：宿主 spawn 的独立子进程 | 未解锁不能出声；隐藏有 timer 节流（§4.3） |
| 现有入口 | `lib/index.js:845-871`，调用在 :862 | `lib/index.js:873-889`，调用在 :883 | `lib/client.js:1206-1233`、:1254-1270 |

## 2. winmm!PlaySoundW

### 2.1 签名：没有音量参数

官方签名（[PlaySound function (Windows) — Microsoft Learn](<https://learn.microsoft.com/en-us/previous-versions/dd743680(v=vs.85)>)）：

```c
BOOL PlaySoundW(LPCWSTR pszSound, HMODULE hmod, DWORD fdwSound);
```

只有 `pszSound`、`hmod`、`fdwSound` 三个入参，返回 `BOOL`；没有任何音量字段或音量相关标志（同页的 `SND_*` 标志表也没有）。同页：`pszSound`「The maximum length, including the null terminator, is 256 characters.」。winmm 的 Unicode 名是 `PlaySoundW`（同页 Requirements）。当前代码的绑定见 `lib/index.js:670`，是 `winmm.func("__stdcall", "PlaySoundW", "int", ["const uint16 *", "void *", "uint32"])`。

### 2.2 支持格式：确认是 waveform-audio（WAV），别承诺其他格式

- 同页 Remarks：「The sound specified by pszSound must fit into available physical memory and be playable by an installed waveform-audio device driver.」——只承诺 waveform-audio，且能否播还取决于已安装的 device driver。
- [Using PlaySound to Play Waveform-Audio Files — Microsoft Learn](https://learn.microsoft.com/en-us/windows/win32/multimedia/using-playsound-to-play-waveform-audio-files) 只举了 `.WAV`：「Most waveform-audio files use the .WAV filename extension.」
- 官方没有给「WAV 里哪些编码（PCM/ADPCM/float）可以」的白名单——这是**查不到**的部分，不要编。可以确认的边界：WAV 家族；官方文档没有任何支持 MP3 / OGG / AAC 直读的说明。
- `SND_MEMORY`（`pszSound` 指向内存里的声音）在 PlaySound 页的标志表里存在，可用于不落盘；当前代码没有用它，只传了文件名（`lib/index.js:862`）。
- [The PlaySound Function](https://learn.microsoft.com/en-us/windows/win32/multimedia/the-playsound-function) 页顶的注：Waveform Audio 是 legacy feature，已被 WASAPI 和 Audio Graphs 取代，Microsoft 强烈建议新代码用 WASAPI。

### 2.3 现有调用到底传了什么

- `lib/index.js:862`：`api.playSoundW(Buffer.from(wavPath + "\0", "utf16le"), null, SND_FILENAME | SND_ASYNC | SND_NODEFAULT)`；三个常量在 `lib/index.js:127-129`：`SND_ASYNC=0x0001`、`SND_NODEFAULT=0x0002`、`SND_FILENAME=0x00020000`。
- 官方对这些标志的解释（同上 PlaySound 页）：`SND_ASYNC`「the sound is played asynchronously and PlaySound returns immediately after beginning the sound」；`SND_FILENAME`「the pszSound parameter is a file name」；`SND_NODEFAULT`「No default sound event is used」。
- **没传 `SND_NOSTOP`**：官方说「If this flag is not specified, PlaySound attempts to stop any sound that is currently playing in the same process. Sounds played in other processes are not affected.」→ 同一进程连续两声时后一声会打断前一声；别的进程不影响它。
- **没传 `SND_SYSTEM`**：官方说若带它，声音属于「the audio session for system notification sounds」，SndVol 上那个「系统通知声音」音量滑杆会控制它；不带则「the sound is assigned to the default audio session for the application's process」→ 现在归 app 的默认音频会话，Windows 音量合成器里是 app 自己的音量条在管。
- 文件路径：`ensureChimeWav` 写在 `dsh-ding-${normalized}-v1.wav`（`lib/index.js:805`）；复用条件只比较文件大小（`:807`）。`wavBufferCache` 只有 kind 一个维度的 Map（`:156`）。
- 音量提不了还有一个容易忽略的：`buildChimeWav` 根本没读外部文件，音色由写死的 `CHIME_PATTERNS`（`:136-146`）与 `CHIME_PEAK_AMPLITUDE`（`:135`，0.14）决定；`buildChimeWav(kind)` 只收 kind（`:685`）。要做自定义铃声，得新增输入路径与解码。

### 2.4 「PlaySoundW 没有音量参数」时，音量还能怎么做（与各自代价）

| 方案 | 做法 | 代价 / 副作用 |
|---|---|---|
| **A. 逐样本缩放 WAV**（改动最小，推荐） | 在 `buildChimeWav` 的 Float64 `mixed` 混合后、量化前乘一个系数 v：当前 `:716` 处就是 `Math.sin(...) * CHIME_PEAK_AMPLITUDE * env`；`:737-738` 再 clamp 到 ±1 并 `Math.round(clamped * 32767)` 写 int16LE。0≤v≤1。 | 无系统副作用，只是重算小数组（~1.6–1.9 万个样本，见 `:695` 的 totalSamples 公式）。代价：`wavBufferCache` 现在只按 kind 缓存（`:156`）；缓存文件名固定 `dsh-ding-${kind}-v1.wav`（`:805`）且只比文件大小（`:807`）→ 要加 v 的维度（换文件名或 hash），否则同尺寸的旧文件会被复用。16-bit 量化在极低音量下变粗（0.14×32767≈4587 的峰值，有约 7 倍余量）。自定义用户文件要先解成 PCM WAV 才能走这条路。 |
| **B. waveOutSetVolume**（设备级，不建议直接用于「提醒音量」） | `waveOutSetVolume(hwo, dwVolume)`：0x0 静音、0xFFFF 最大，低 16 位左声道、高 16 位右声道，对数刻度；还要 `waveOutGetVolume` 先读旧值、`waveOutSetVolume` 后尽快恢复。 | **不是 per-sound**：官方说「If a device identifier is used, then the result ... applies to all instances of the device. If a device handle is used, then the result applies only to the instance of the device referenced by the device handle.」还「Not all devices support volume changes」（要查 `WAVECAPS_VOLUME`）。`PlaySoundW` 只回 BOOL、不返回 `HWAVEOUT`，拿不到可限定范围的 handle，只能传设备标识 → 会改该设备的全部实例（用户的其他声音一起变）。Microsoft 自己说：unless 你能做 master volume control，先开设备、先查旧值、尽快恢复。NAudio #668 的实测：设 `WaveOutEvent.Volume` 会把 Windows 混音器的 app 音量 100→33，所有游戏声音跟着变轻；维护者答「it's calling a Windows API that sets the volume for that output device」。→ 有把用户整体音量改掉的副作用。 |
| **C. 换 API：WASAPI `ISimpleAudioVolume::SetMasterVolume`** | 「sets the master volume level for the audio session」；`fLevel` 是 0.0–1.0 的 float。`Session Volume Controls` 说 WASAPI 可以**逐个 audio session** 控音量（session 的 stream 统一生效）。要放弃 PlaySoundW，改用 IAudioClient/IAudioRenderClient 的 WASAPI 音频流。 | 这是「per-session 音量」的正路，但要从 `PlaySoundW` 换成 COM/WASAPI：koffi 还得自己写 vtable 调用，初始化、缓冲、释放、错误处理、测试都重，且坏一个指针会崩宿主主进程。只为提示音音量，代价明显高于 A。 |
| **D. 不动 API：交给系统音量滑杆** | `SND_SYSTEM` 把声音归到「系统通知声音」的 audio session（SndVol 有专门滑杆）；不带则是 app 的默认会话，用户可在 Windows 音量合成器调 app 的音量。 | 零代码；但不是应用内的「音量」设置，完全依赖用户自己找。 |

额外的来源：waveOut 的说明来自 [waveOutSetVolume function (mmeapi.h)](https://learn.microsoft.com/en-us/windows/win32/api/mmeapi/nf-mmeapi-waveoutsetvolume) 与 [Changing the Volume of Waveform-Audio Playback](https://learn.microsoft.com/en-us/windows/win32/multimedia/changing-the-volume-of-waveform-audio-playback)；WASAPI 来自 [ISimpleAudioVolume::SetMasterVolume](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-isimpleaudiovolume-setmastervolume)；NAudio 案例来自 [NAudio issue #668](https://github.com/naudio/NAudio/issues/668)（维护者 markheath 的评论）。

**给 dsh-ding 的推断建议（不是事实）**：要做「音量」设置，Windows 侧走 A（在 `buildChimeWav` 乘 v，另存一份对应 v 的 WAV）；macOS 侧给 afplay 加 `-v`（见 §3）；WebAudio 侧改 `tone()` 的 GainNode。三条都能做「应用内音量」且不改系统音量。不要走 B。

### 2.5 最小化 / 未聚焦 / 页面隐藏时能不能响

- **能，而且完全不看窗口状态**：`/dsh-ding/sound` 的处理器 `handleSound` 在宿主进程里直接 `await playChimeSound(...)`（`lib/index.js:1477-1491`，`:1489`），`playChimeSound` 的 win32 分支只做 koffi 加载与 `PlaySoundW` 调用（`:849-871`），不读任何 window/visibility/focus。`PlaySoundW` 的签名本身也没有窗口参数。这就是 `lib/index.js:7-8` 的注释和 README:9 说「即使窗口最小化、藏入托盘或尚未点击过页面也能稳定发声」的机制。
- 唯一前提：客户端还得出得了这次 `chime(kind)` 的调用（`announce` 里同步调，`lib/client.js:584`）；页面隐藏不阻止事件回调。后面 `playHostSound` 的 800ms 超时计时器（`lib/client.js:72`、`:1292`）会被 Chrome 的 timer 节流拖慢只是兜底延迟，不影响已经发出的请求。

## 3. macOS afplay

### 3.1 现有实现

`playChimeSound` 的 darwin 分支（`lib/index.js:873-889`）：`afplayPath = deps.afplayPath ?? "/usr/bin/afplay"`（`:874`），`existsSync` 判存在（`:876-878`），同样先生成/取缓存 WAV（`:879`），然后 `spawn(afplayPath, [wavPath], { detached: true, stdio: "ignore" })`（`:883`），`child.on("error", () => {})`（`:884`）、`child.unref()`（`:885`）、立刻 `return { played: true, backend: "afplay", reason: "played" }`（`:886`）。→ 现在**没有传任何音量参数**；也不看退出码/是否真的播了（spawn 成功就算 played:true）。

### 3.2 afplay 有没有音量参数：有，`-v | --volume VOLUME`（附原文证据）

- macOS 上 `afplay --help` 的原文（Version 2.0，Copyright 2003-2013, Apple Inc.）转录：`Usage: afplay [option...] audio_file` / `Options: (may appear before or after arguments)` / `{-v | --volume} VOLUME set the volume for playback of the file`。见 [josh8.com 的 `afplay --help` 全文转录](https://josh8.com/blog/commandline-audio-mac.html) 与 [SS64 afplay](https://ss64.com/mac/afplay.html)。
- **证据的坑**：`man afplay`（[keith.github.io 的 xcode-man-pages 镜像](https://keith.github.io/xcode-man-pages/afplay.1.html)）只有 2007 年那版，只写 `-h`，**看不到 `-v`**。所以只信 man 会误判「没有音量参数」；要看 `afplay --help` 的 help 文本。Apple 没有公开发布 afplay 的官方 manpage 全文（这份 manpage 本身也只到 `-h`）。
- 取值范围：`afplay --help` 没有说。SS64 的转述（二手）说 Apple 未定义范围，但实测 0=静音、1=正常（默认）、最大可到 255（非常响），对数刻度且是叠加在其它音量控制之上的。→ 这是**二手观察**，不要当官方规定；实现上可以把 0–1 的线形旋钮映射过去。
- `-v` 的原文是「set the volume **for playback of the file**」——它只管这一次 playback，不是改系统音量。

### 3.3 afplay 的格式能力

- `afplay --help` 不列格式。afplay 走 macOS Core Audio；[Apple 的 Supported Audio File and Data Formats in OS X](https://developer.apple.com/library/archive/documentation/MusicAudio/Conceptual/CoreAudioOverview/SupportedAudioFormatsMacOSX/SupportedAudioFormatsMacOSX.html) 列了 Core Audio 能解的：AAC (.aac)、AIFF/AIFC、MP3、MPEG-4 Audio (.m4a/.mp4)、WAVE (.wav)、CAF、SD2 等。这是「按 Core Audio 推断」不是 afplay 自己的承诺。
- 第三方实测（[osxdaily](https://osxdaily.com/2009/10/27/play-mp3s-and-other-music-from-the-command-line/)）说 afplay 能播 M4A、AAC、MP3、WAV、AIFF 等。若做「自定义铃声」，macOS 侧可以比 Windows 宽松（让 Core Audio 去解）；但不要引用成 Apple 的官方白名单。
- 安全底色：`.wav` 由 `ensureChimeWav` 合成的 44.1kHz 16bit 单声道 PCM 对 afplay 当然可播（`lib/index.js:727-734`）。

## 4. 浏览器 WebAudio

### 4.1 能播什么格式 & 现有用法

- 通用能力：`BaseAudioContext.decodeAudioData(ArrayBuffer)` 「used to asynchronously decode audio file data ... The decoded AudioBuffer is resampled to the AudioContext's sampling rate」([MDN decodeAudioData](https://developer.mozilla.org/en-US/docs/Web/API/BaseAudioContext/decodeAudioData))。能解哪些容器/编码由浏览器的解码器决定，MDN 没有固定清单。
- **现有 client 的 WebAudio 兜底根本没用音频文件**：只有 `scheduleChimePattern` 里写死的两段频率数组（`lib/client.js:1197-1200`，与宿主 CHIME_PATTERNS 同一套），`tone()` 用 `audioContext.createOscillator()` 正弦波 + `createGain()`（`:1273-1283`）。所以今天「WebAudio 支持哪些格式」对行为没影响，只影响将来做「自定义铃声」的实现方向。
- 音量：WebAudio 本来就有 `GainNode.gain`。现有代码把它写死：`tone()` 里 `gain.gain.exponentialRampToValueAtTime(0.055, at + 0.012)`（`:1278`）→ `0.0001`（`:1279`）。没暴露任何音量参数。

### 4.2 自动播放限制（Autoplay policy）

[Chrome 的 Autoplay policy in Chrome](https://developer.chrome.com/blog/autoplay) 原文：

- 「For the Web Audio API, the autoplay policy launched in Chrome 71.」
- 「If an `AudioContext` is created before the document receives a user gesture, it will be created in the "suspended" state, and you will need to call `resume()` after the user gesture.」
- 允许自动有声的通用条件（同页）：用户与网域互动过（点击、轻触等）、桌面端 MEI（媒体参与指数）超过阈值、移动端加主屏/桌面装 PWA、顶层 frame 给 iframe 委托 autoplay。→ 不是「永远被拒」，没互动/低 MEI 的新来源就是被 suspended。
- 现存代码的对应：`ensureAudioContext` 直接 `new Ctor()`（`lib/client.js:1136-1138`）；`armAudioUnlock` 在 document 的 `pointerdown` / `keydown`（capture）上等第一次手势并 `ctx.resume()`（`:1186-1187`、`:1169-1177`），在 `apply()` 里无条件挂上（`:2094`）。`playWebAudioChime` 遇 `suspended` 也只是调用 `ctx.resume()` 并等 Promise（`:1215-1225`）——没有用户手势时 Chrome 不会给授权。→ **从没在页面点过/按过键的会话，WebAudio 兜底发不出声**；`armAudioUnlock` 是 `pointerdown`/`keydown` 才来得及解锁。

### 4.3 后台节流：存在，Chrome 的定时器节流会影响页面逻辑

[Heavy throttling of chained JS timers beginning in Chrome 88](https://developer.chrome.com/blog/timer-throttling-in-chrome-88) 原文：

- 「Generally, _hidden_ means a different tab is active, or the window has been minimized」——未聚焦但可见不算 hidden。
- 普通节流：hidden 少于 5 分钟 / chain count <5 / WebRTC 在用 → 浏览器「check timers in this group once per second」。
- 重节流（Chrome 88起）：页面 hidden 超过 5 分钟 AND chain count ≥5 AND 页面已安静至少 30 秒 AND 不用 WebRTC → 「once per minute」。
- 有豁免：「The page has made noises in the past 30 seconds. This can be from any of the sound-making APIs, but a silent audio track doesn't count.」→ 刚发过声的页面是「minimal throttling」，不节流。
- 这个节流针对 `setTimeout` / `setInterval` 的 chained JS timers，不是 `AudioContext` 的音频渲染时钟：已经 `running` 的 AudioContext 的音频节点仍由音频线程按 `currentTime` 走。**推断**：解锁过的 AudioContext 隐藏时一般还能响（而且 30 秒内发声 → 拿豁免）；依赖 setTimeout 的调度会迟到（本插件只用在 `postHostJson` 的 800ms 超时 `lib/client.js:1292`）。
- Electron 侧：`BrowserWindowConstructorOptions.webPreferences.backgroundThrottling` 的文档原文「Whether to throttle animations and timers when the page becomes background. This also affects the Page Visibility API. ... Defaults to true.」([Electron docs](https://www.electronjs.org/docs/latest/api/structures/browser-window-options))。DSH 的 `createWindow` 的 `webPreferences` 没写它（`app.asar!/lib/main.js:25946-25954`，只有 preload/nodeIntegration/contextIsolation/sandbox/webSecurity/webviewTag/devTools），整份 `lib/main.js` 搜 `backgroundThrottling` 0 命中 → Electron 的默认 `true` 生效。

### 4.4 现有 client WebAudio 兜底的限制清单

1. 只能发两种写死的音：`scheduleChimePattern`（`lib/client.js:1194-1204`）的 `done` 两音与 `ask` 三音，没有 `decodeAudioData`、没有用户文件、没有自定义频率。
2. 音量写死 `0.055` 的 exponential ramp（`:1278-1279`）；没有设置项。
3. 无用户手势 → `AudioContext` 起不来（§4.2）；`armAudioUnlock` 只挂了 pointerdown/keydown（`:1186-1187`）。
4. `chime` 先走 `playHostSound`（`:1258-1263`）等它 resolve；`SOUND_WAIT_MS=800`（`:72`）的 abort 计时到后才 fallback 到 `playWebAudioChime`（`:1261`）→ 最坏晚 800ms 才响。
5. `canUseHostSound()`（`:1235-1245`）只看 `location.protocol === "dsh-app:"` 或 hostname 是 `127.0.0.1` / `localhost` / `::1` / `[::1]`；不检查 host 是否真的在支持平台。
6. `AudioContext` 是单例（`:1133`、`:1138`）一直不 close；不记录 `statechange` 后续重试（`playWebAudioChime` 里只在 `state === running` 时 `scheduleChimePattern`，`:1195`）。
7. 全部异常吞掉（`:1230-1232`）：闹钟坏了不影响通知，但也听不到错误。

## 5. Linux 与远程浏览器：没有宿主路，只剩 WebAudio

- `playChimeSound` 只有 `win32` 与 `darwin` 两个分支：其余平台直接 `return { played:false, backend:"none", reason:"unsupported-platform" }`（`lib/index.js:892`）。仓库里没有任何 Linux 宿主放音代码（无 paplay/aplay/ffplay）。
- 客户端门禁：`canUseHostSound()` 只认 `dsh-app:` 协议或 `127.0.0.1` / `localhost` / `::1` / `[::1]` 主机（`lib/client.js:1235-1245`）。**远程浏览器**（如 `http://192.168.x.x:4505`）`canUseHostSound()` 直接 false → `chime` 走 `playWebAudioChime(normalized)`（`:1266`），根本不会发 `/dsh-ding/sound`。**本地 Linux** 会先打宿主路由 → 拿到 `played:false` → 再回退 WebAudio（`:1259-1261`）。README:9 说的「Linux 或远程浏览器访问时自动回退到浏览器 WebAudio」与代码一致。
- 因此两者都受 §4.2 的自动播放限制：没在页面上点击/按键过就是 silent；隐藏时受 §4.3 的 timer 节流（但解锁过的 AudioContext 自己还能播）。远程浏览器能响的是「用户那台电脑的浏览器」，宿主是服务器不是播放端。
- 若要做 Linux 宿主原生，只能另起一条新实现（候选：`paplay`/`aplay` 等），这一轮没有考证这些工具，不写死结论。

## 6. 主要来源（访问日期 2026-12-15）

1. [PlaySound function (Windows) — Microsoft Learn](<https://learn.microsoft.com/en-us/previous-versions/dd743680(v=vs.85)>)（签名、SND_* 标志、256 字符、设备 driver）
2. [The PlaySound Function — Microsoft Learn](https://learn.microsoft.com/en-us/windows/win32/multimedia/the-playsound-function)（legacy 说明）
3. [Using PlaySound to Play Waveform-Audio Files — Microsoft Learn](https://learn.microsoft.com/en-us/windows/win32/multimedia/using-playsound-to-play-waveform-audio-files)
4. [waveOutSetVolume function — Microsoft Learn](https://learn.microsoft.com/en-us/windows/win32/api/mmeapi/nf-mmeapi-waveoutsetvolume)
5. [Changing the Volume of Waveform-Audio Playback — Microsoft Learn](https://learn.microsoft.com/en-us/windows/win32/multimedia/changing-the-volume-of-waveform-audio-playback)
6. [ISimpleAudioVolume::SetMasterVolume — Microsoft Learn](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-isimpleaudiovolume-setmastervolume)
7. [NAudio issue #668](https://github.com/naudio/NAudio/issues/668)
8. [Autoplay policy in Chrome](https://developer.chrome.com/blog/autoplay)
9. [Heavy throttling of chained JS timers beginning in Chrome 88](https://developer.chrome.com/blog/timer-throttling-in-chrome-88)
10. [Electron BrowserWindowConstructorOptions — backgroundThrottling](https://www.electronjs.org/docs/latest/api/structures/browser-window-options)
11. [afplay --help 转录（josh8.com）](https://josh8.com/blog/commandline-audio-mac.html)、[SS64 afplay](https://ss64.com/mac/afplay.html)、[afplay(1) 旧 man page](https://keith.github.io/xcode-man-pages/afplay.1.html)
12. [Apple: Supported Audio File and Data Formats in OS X](https://developer.apple.com/library/archive/documentation/MusicAudio/Conceptual/CoreAudioOverview/SupportedAudioFormatsMacOSX/SupportedAudioFormatsMacOSX.html)
13. [MDN: BaseAudioContext.decodeAudioData()](https://developer.mozilla.org/en-US/docs/Web/API/BaseAudioContext/decodeAudioData)

## 7. 没查到 / 不要过度声称的地方

- PlaySoundW 官方没有列可接受的 WAV 编码子集，只说 device driver 能播（§2.2）。不要写「支持所有 PCM/WAV」当作官方承诺。
- afplay 的 `-v` 取值范围没有 Apple 官方定义；0/1/255 的说法是 SS64 的二手观察（§3.2）。
- 没有在 macOS 或 Windows 真机上实测；afplay 的 --help 转录取自 2021 年的 blog 与 2026 年的 SS64 页（同文），本机是 Windows。
- Chrome 的 timer 节流阈值来自 2021 年的 Chrome 88 博客，浏览器版本会变。
- 本机上 DSH `app.asar` 的 `lib/main.js` 全文搜 `backgroundThrottling` 0 命中，`createWindow` 的 webPreferences 没这一项 → 默认 true（Electron 文档）。
- 本轮的 `playChimeSound`、`lib/client.js` 行号按仓库 HEAD 的 2009 行与 2210 行版本核对。
