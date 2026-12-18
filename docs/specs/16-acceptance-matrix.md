# #16《设置持久化底座：宿主 JSON 真源与旧 localStorage 迁移》验收矩阵

- 日期：2026-12-18
- 实现提交：9418569
- 基线：原 72 条测试全绿；本片新增 27 条自动测试；`npm test` 99/99（0 fail / 0 skipped）。
- 说明：`总测试 ≥136` 是 #14 的六片合计目标（本片只到第一段，99 条）；本片按切片下限「新增 ≥20」已达到。

| 已拍板决策 | 自动测试（node:test 用例全名） | 手测 |
|---|---|---|
| #4-Q1 主通道 ctx.storageDomain / dsh_ding_settings | the settings domain spec is dsh_ding_settings v1 single/global with no tables or schemaVersion；apply() opens dsh_ding_settings through storageDomain and serves the settings route | H4 |
| #4-Q2 文件形态与版本 | the settings domain spec is dsh_ding_settings v1 single/global with no tables or schemaVersion | 自动 |
| #4-Q3 键、未知键 400、缺键默认 | POST settings fills missing known keys with defaults；POST settings rejects unknown keys without writing；POST settings rejects invalid value types | 自动 |
| #4-Q4 读写协议与状态码 | GET /dsh-ding/settings returns the canonical settings document and revision；POST /dsh-ding/settings validates, replaces the whole document and bumps revision；POST settings answers 409 with the current document when baseRevision is stale；the settings route allows only GET and POST；the settings route reports 503 unavailable while no domain is open | 自动 |
| #4-Q5 乐观并发 | two concurrent POSTs at the same baseRevision let exactly one writer win；POST settings answers 409 with the current document when baseRevision is stale；focus and visibilitychange re-read the host document | H4 |
| #4-Q6 宿主不可用回退 | a host failure falls back to localStorage, marks the host unavailable and shows the variant-B notice；a 503 host read falls back to the localStorage mirror without losing settings；a malformed host payload is treated as unavailable and the local mirror stays in force；a successful host retry clears the unavailable notice；setSetting still persists to localStorage when the host is unavailable | H4 |
| #13-Q1 首次迁移自动静默 | a host revision 0 silently migrates the legacy localStorage settings once and marks the browser | H4 |
| #13-Q2 用 revision 0 判空 | a host revision 0 silently migrates the legacy localStorage settings once and marks the browser；the settings domain spec is dsh_ding_settings v1 single/global with no tables or schemaVersion | H4 |
| #13-Q3 迁移内容宽容校验 | a host revision 0 silently migrates the legacy localStorage settings once and marks the browser | 自动 |
| #13-Q4 写入与并发 | a host revision 0 silently migrates the legacy localStorage settings once and marks the browser；a migration conflict adopts the host document instead of overwriting it | 自动 |
| #13-Q5 两边有值宿主赢 | a migration conflict adopts the host document instead of overwriting it；a host document with revision > 0 wins over the local mirror and skips migration | 自动 |
| #13-Q6 写穿镜像缓存 | startup reads settings from the host, adopts them and writes the localStorage mirror；a host revision 0 silently migrates the legacy localStorage settings once and marks the browser | 自动 |
| #13-Q7 防重迁标记 | a host revision 0 silently migrates the legacy localStorage settings once and marks the browser | 自动 |
| #13-Q8 回滚靠镜像 | startup reads settings from the host, adopts them and writes the localStorage mirror（写穿镜像） | 自动 |
| #12 变体 B 七类导航骨架 / 总览 / 搜索框 / 状态提示 | the settings page is the variant B shell: seven categories, default 总览 and a search box；settings page renders the toggles, switches, and preview controls with valid font sizes | H6 |
| #14-Q3 设置页随切片逐类长 | the settings page is the variant B shell: seven categories, default 总览 and a search box | H6 |
| #14-Q4 最低测试条数 | 本片新增 27 条（≥20），原 72 条保留：99/99 pass, 0 fail, 0 skipped | — |
| #14-Q8 回归红线 | 原 72 条名字全部保留；无 skip；npm test 0 fail | — |
| #14-Q9 切片 DoD | 见本表与提交 9418569；README / INSTALL 同 PR 更新；无新依赖 | — |
| #14-Q10 README / INSTALL | README 设置/结构/测试、INSTALL 残留清理/测试段已改；无「设置存于 localStorage」「pass 39」「共 72 项」旧话 | — |

## 旧断言 → 新断言 → 对应决策（原 72 条不删不 skip）

| 旧测试（同名保留） | 旧断言 → 新断言 | 对应决策 |
|---|---|---|
| settings page renders the toggles, switches, and preview controls with valid font sizes | 一屏 4 个 switch、2 个 select → 「通道与通用」3 个 switch + 1 个 select；「诊断日志」1 个 switch + 1 个 select | #12 变体 B 把原控件分到两类；#14-Q3 设置页随切片 |
| changing the log-retention window syncs the host settings including it | fetches.length 1（只 /dsh-ding/debug）→ debugCalls 1 + settingsPosts 1（baseRevision 0，retentionDays 14） | #4-Q4/Q5 新增设置写回 |
| Windows reminders go through the host toast with an Open session action | focusListeners.length 1 → 2（多一条 settings refresh） | #4-Q5 focus 时 GET 重读 |
| local desktop chimes route through /dsh-ding/sound without double-playing WebAudio | fetches.length 2 → filter('/dsh-ding/sound') 2（新增启动 GET /settings） | #4-Q1 客户端启动读宿主设置 |
| remote browser origins skip host sound and play locally via WebAudio | fetches.length 0 → filter('/dsh-ding/sound') 0（启动 GET /settings 不算） | #4-Q1 客户端启动读宿主设置 |
| first user gesture unlocks AudioContext early and previewNative chimes when granted | 启动后 fetches 清零；按 /dsh-ding/sound 过滤断言（新增 settings GET/POST） | #4-Q1/Q4 |
| apply() mounts the focus, sound, debug, notification and dismissal routes without replacing anything | routes.length 5 → 6，新增 /dsh-ding/settings 并纳入 exact 断言 | #4-Q4 新增设置路由 |

## 手测（H4 / H6）

未在本环境启动真实 DSH GUI 做真机手测；等价的自动覆盖见上表。H4（设置重启仍在 / 宿主不可用回退 localStorage / 旧 localStorage 静默迁移）与 H6（设置页七类逐屏对照 #12 变体 B 原型）由本人按 #14-Q7 复核。
