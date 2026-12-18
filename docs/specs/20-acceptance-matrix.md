# #20《自定义铃声与音量》验收矩阵

- 日期：2026-12-18
- 实现提交：ticket/20-sound-volume 本片提交（提交消息含 (#20)）
- 基线：原 170 条测试全绿；本片新增 30 条自动测试（client 16 + host 14）；`npm test` 200/200（0 fail / 0 skipped）。
- 说明：`总测试 ≥136` 是 #14 的六片合计目标（本片到第五段，200 条）；本片按切片下限「新增 ≥8」已达到。

| 已拍板决策 | 自动测试（node:test 用例全名） | 手测 |
|---|---|---|
| #5-Q1 内置音色：保留现有 done 双音、ask 三连音，语义不变；不做可选音色库 | the built-in chimes stay the two fixed tones and approval reuses the ask three-beat chime；buildChimeWav produces valid 16-bit mono 44.1kHz RIFF/WAVE chimes | 自动 |
| #5-Q2 不新增独立审批音：审批沿用 ask 三连音 | the built-in chimes stay the two fixed tones and approval reuses the ask three-beat chime | 自动 |
| #5-Q3 覆盖范围：只做一套全局自定义铃声，所有提醒都播它，不按事件分；提供「恢复默认」回内置音 | a global custom sound replaces the built-in for every reminder kind at the same volume；a cleared custom sound returns to the built-in chime at the same volume；the settings sound screen restore default clears customSound | H5 |
| #5-Q4 来源、格式与上限：系统文件选择器（无路径输入框）；只收 .wav（16-bit PCM、44.1/48 kHz、单/双声道）、≤ 1 MB、≤ 10 秒；超限或解析失败当场拒绝并提示，macOS 不放宽 | validateCustomSoundBytes accepts only 16-bit PCM 44.1/48 kHz mono or stereo WAVs up to 1 MB and 10 seconds；validateCustomSoundWav accepts 16-bit PCM WAVs at 44.1 or 48 kHz mono or stereo；validateCustomSoundWav rejects non-PCM, wrong rates, channels, bit depth, long and large input；the settings sound screen rejects an invalid file and uploads a valid WAV through the custom sound route | H5 |
| #5-Q5 文件存放：选中即复制到宿主数据目录（dshPath('data','dsh-ding',…) 下按内容 hash 命名），只记副本文件名、不记原路径；换文件或清除时删旧副本 | POST /dsh-ding/sound/custom stores a content-hashed copy under dshPath(data, dsh-ding, …)；the custom sound upload rejects wrong extensions, malformed WAVs and oversized files without writing；replacing or clearing customSound deletes the old copy from the data directory | 自动 |
| #5-Q6 音量：0–100 整数滑块默认 100 = 现在默认响度；只作用于提示音；一个全局值对内置音与自定义铃声都生效，不按事件分；0 = 静音不等于关掉「提示音」开关；三平台同值（Windows 逐样本缩放 WAV、macOS afplay -v、WebAudio GainNode） | setSetting accepts soundVolume 0-100 and rejects out-of-range values；buildChimeWav scales every sample by soundVolume and volume 0 is silent；playChimeSound scales the built-in WAV by soundVolume on win32；macOS afplay receives -v derived from soundVolume；the WebAudio fallback scales the built-in chime with the GainNode by soundVolume；the volume slider writes soundVolume and the overview reflects the volume；the sound route rejects an out-of-range volume or an unsafe custom sound name | H5 |
| #5-Q7 平台降级：Windows / macOS 桌面端完整（宿主进程发声，最小化 / 未聚焦也响）；Linux 与远程浏览器仅页面内 WebAudio（需手势解锁，未解锁无声，不承诺最小化 / 隐藏可靠） | the WebAudio fallback scales the built-in chime with the GainNode by soundVolume；the WebAudio fallback decodes and plays a custom WAV through an AudioBufferSourceNode with GainNode volume；macOS afplay receives -v derived from soundVolume；playChimeSound scales the built-in WAV by soundVolume on win32；playChimeSound plays a custom sound copy and scales it by volume on win32；remote browser origins skip host sound and play locally via WebAudio | 冒烟 |
| #5-Q8 试听：设置页音色选择 / 音量旁的「试听」按钮用当前音色当前音量走真提醒同一条播放链路（宿主→WebAudio 兜底），只放声、不弹通知 | the preview button plays the current sound at the current volume through the host sound route without a toast；the settings sound screen preview button invokes the shared preview chain | H5 |
| #5-Q9 设置键：既有 settings 文档新增 soundVolume: 100（number 0–100）、customSound: null（null 或 {name,file} 对象，file 为宿主数据目录里的副本名） | the client settings defaults include soundVolume 100 and customSound null；the settings defaults include soundVolume 100 and customSound null；normalizeSettings accepts soundVolume only as an integer from 0 to 100；normalizeSettings accepts customSound only as null or a name-file object；normalizeRemoteSettings validates soundVolume and customSound and falls back to defaults；setSetting accepts customSound null or a name-file object and rejects malformed values；the sound route passes volume and customSound from the settings domain to the player | 自动 |
| #12 定版·铃声与音量屏：音量 0–100 滑块 + 数值 + 试听；自定义铃声「选择 WAV 文件…」、未选择 / 文件名、「恢复默认」；约束 .wav · 16-bit PCM · 44.1/48 kHz · 单/双声道 · ≤ 1 MB · ≤ 10 秒；平台说明（Windows/macOS 完整，Linux/远程浏览器仅页面内 WebAudio） | the settings sound screen shows the volume slider, numeric value, preview and custom sound controls；the volume slider writes soundVolume and the overview reflects the volume；the settings sound screen restore default clears customSound | H6 |
| #14-Q3 设置页随切片补「铃声与音量」屏（不增删或挪动其它分区与控件） | the settings sound screen shows the volume slider, numeric value, preview and custom sound controls；the settings sound screen preview button invokes the shared preview chain | H6 |
| #14-Q4 最低测试条数：本片新增 ≥8 | 本片新增 30 条（≥8），原 170 条全绿：200/200 pass, 0 fail, 0 skipped | — |
| #14-Q8 回归红线：原 170 条不删不 skip，0 fail | npm test 200/200，0 fail / 0 skipped；原 170 条测试名全在 | — |
| #14-Q9 切片 DoD 五条硬门 | 见本表、提交记录；README / INSTALL 同 PR 更新；无新依赖、零构建纯 JS | — |
| #14-Q10 README / INSTALL 同 PR 回写 | README 行为/设置/测试「共 200 项测试」；INSTALL「pass 200」已改；未留旧计数话 | — |

## 旧断言 → 新断言 → 对应决策

| 旧测试/夹具（同名保留） | 旧断言 → 新断言 | 对应决策 |
|---|---|---|
| apply() mounts the focus, sound, debug, notification and dismissal routes without replacing anything（test/host.test.mjs，同名保留） | routes.length 6 → 7，并加入 /dsh-ding/sound/custom 路由的 exact / handler 断言 | #5-Q5（新增自定义声音副本路由） |
| 共享夹具 SETTINGS_DEFAULTS（test/client.test.mjs） | 追加 soundVolume: 100, customSound: null 两键（所有以它为底的设置对象期望随之含新默认） | #5-Q9 |

## 手测（H5 铃声部分）

未在本环境启动真实 DSH GUI 做真机手测；等价的自动覆盖见上表。H5 的 WAV 试听、音量 0–100、恢复默认由本人按 #14-Q7 复核；macOS afplay -v 与 Linux / 远程浏览器 WebAudio 兜底两条冒烟也只做了自动覆盖（未在对应系统真机执行）。
