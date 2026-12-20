# 旧 localStorage 设置的迁移与兼容：事实调研

- 票：#13《旧 localStorage 设置的迁移与兼容》（wayfinder:research）
- 调研日期：2026-12-18
- 事实来源：本机 DSH 安装 C:/Users/94932/AppData/Local/Programs/DeepSeek Harness/resources/app.asar（当前实装）；本仓库 lib/client.js、README.md、INSTALL.md。
- 引用约定：dsh/node_modules/...:行 是 app.asar 包内路径的行号（按源码原行号计）；简写 dsh-xxx = dsh/node_modules/@deepseek-ai/dsh-xxx。除标注「现场观测」的一条外，均为静态源码/文档证据，未做运行时实验。
- 版本更正：委托说本机是 DSH 0.3.0-rc.2，但当前 app.asar 的 dsh/package.json:3 是 0.3.0-rc.3，dsh-storage-domain/package.json:3 和 dsh-storage-json/package.json:3 也是 0.3.0-rc.3（app.asar 文件时间 2026-12-16 16:00:44）。docs/research/settings-persistence-channels.md:5 里的 rc.2 是 12-15 的旧记录。以下行号均按当前 rc.3 的 app.asar 抽取件核对。

## 一句话速览

- DomainGlobal.get() 在 medium 从未写过 global 时返回 spec.initial；get() 只读构造时算好的同一个 globalValue，没有「是否写过」的标记。DomainGlobal 只有 get/set，Domain 只有 name/global/table/close——没有公开 API 或字段能判断「宿主为空 / 从未写入」。snapshot.global === null 这个哨兵只在 DomainFacility.open 内部用一次。
- storage-json single layout：unit 文件不存在 = 空 unit（内存 global: null、每张声明表空 Map，不建文件，首次写才落盘）；文件里缺 global 字段时 globalValue ?? null 把它归一成 null。loadAll() 返回 { tables, global }，该 global 就是 null，DomainFacility.open 见 snapshot.global === null 就取 spec.initial。
- domain/changed 是宿主 Node 进程内的 Cordis 事件（this.ctx.emit('domain/changed', change)）：只同进程，不跨进程、不到浏览器窗口；README 明写「Single-process change visibility」。
- dsh-ding 的设置只在浏览器 localStorage 的单个键 STORAGE_KEY（dsh-ding.settings.v1，lib/client.js:52）。loadSettings（:262-279）按 DEFAULT_SETTINGS 的同型字段逐项读取、坏数据静默回退默认；saveSettings（:281-287）整份 JSON.stringify(settingsState) 写回。没有迁移 / 版本化的旧代码。
- DSH desktop host 每次启动给 runProfile 的 args 是 --host 127.0.0.1 --port 0（dsh-desktop-host/lib/index.js:730-736）→ 端口是 OS 分配的，不固定；URL 用 ctx.webServer.port 拼（:888）。没有找到「升级后 localStorage 仍同源可读」的证据或保证。

## 1. @deepseek-ai/dsh-storage-domain：medium 从未写过 global 时 get()/set() 的语义

### 1.1 返回什么

- DomainGlobal<G> 的完整公开接口只有两项：get(): G（dsh-storage-domain/src/domain.ts:21-25）和 set(value: G): Promise<void>（:27-34）。JSDoc 原文：get「Before the first set this is the spec's initial.」；set「the first set is what materializes the global on the medium.」（:28-29）。
- DomainFacility.open(spec) 的取值链（dsh-storage-domain/src/index.ts:118-150）：const snapshot = await unit.loadAll()（:118）；spec.global === undefined → globalValue = undefined（:146-147）；snapshot.global === null → globalValue = globalSpec.initial（:148-149）；否则 → parseRecord(..., () => globalSpec.schema.parse(snapshot.global))（:150）。注释原话：「A null stored global means "never written": serve initial without materializing it — the first set writes.」（:143-144）
- DomainImpl 构造函数把 globalValue 存进 this.globalValue（domain.ts:206-219）；get: () => { this.assertReadable(); return this.globalValue }（:209-212）。set 闭包先 await this.unit.setGlobal(value)，再 this.globalValue = value，再 this.emitChanged(...)（:213-217）。除了这个 globalValue 没有第二个「已写/未写」状态位。
- 因此：从未写过时 get() 得到的是 spec.initial 那个值；先 set 了与 initial 相同的值（setGlobal 写进 state.global 并落盘，single-unit.ts:113-124）再重开，snapshot.global 非 null，走 schema.parse，get() 得到的仍是同值。按返回值分不出「从未写过」与「存过同值」；DomainGlobal 也没有 has/written/isMaterialized 之类成员。
- spec.global.schema 被 defineDomain 强制「不接受 null」：dsh-storage-domain/src/spec.ts:99-102 注释「backends store the global as opaque JSON with null as the "never written" sentinel, so a nullable global would be indistinguishable from an absent one on reopen (a stored null silently reverts to initial)」；检查在 :139-144。

### 1.2 有没有公开 API/字段能判断「宿主为空 / 从未写入」

- 没有。Domain<S> 接口只有 name、global、table(name)、close()（domain.ts:114-136）；DomainGlobal 只有 get/set。DomainFacility.get(name)（index.ts:175-183，JSDoc: 「Diagnostic surface; untyped」）返回 DomainImpl | undefined，其 globalValue 是 TypeScript private 字段（domain.ts:162），不是 Domain 接口的一部分，DomainImpl 也不在包的公开导出清单里（index.ts:18-26）。
- snapshot.global === null 这个可判断的原始值只在 DomainFacility.open 内部读取（index.ts:118、:148）并立刻换算成 spec.initial，没有挂到返回的 handle 上，也没有字段/方法把 snapshot 交出去。
- 唯一余下的「看介质」办法是绕过 domain handle 直接读 $DSH_HOME/storages/<unit>.json（或底层 KvUnit.loadAll() 的返回）：那里的 global 是 null 就是没写过。但这不是 Domain/DomainGlobal 的公开 API，且 open 之后 domain 不会把原值告诉你。

## 2. storage-json 的 single layout：unit 文件不存在 / global 字段缺失时怎么读

路径：join(root, <descriptor.name>.json)，即 <root>/<unit>.json（dsh-storage-json/src/single-unit.ts:33）。

- unit 文件不存在：readFile 只在 ENOENT 时吞掉，text 变 undefined（:34-40，注释「Missing file = empty unit; materialization defers to the first write.」）；随后 text === undefined 分支造状态 { version: descriptor.version, global: null, tables: new Map(descriptor.tables.map(t => [t, new Map()])) }（:41-47）。openSingleUnit 不改文件，state.version = descriptor.version 后返回（:49-51）——open 不创建文件，第一次 publish 才写（:152-159）。
- global 字段缺失：JSON.parse 后 const { unit, global: globalValue, tables } = document（dsh-storage-json/src/format.ts:55），构造 state 时 global: globalValue ?? null（:76）→ 缺字段的 undefined 与显式 null 都读成 null（false/0 等不会被 ?? 动）。缺 global 不是错误：parse 只校验 unit 头（:56-69）和 tables 是 object（:73-75），不要求有 global 键。缺某张表同理按空 Map 供给（:79-81）。
- loadAll() 的返回值：async loadAll(): Promise<{ tables: Record<string, Record<string, unknown>>; global: unknown }>（single-unit.ts:67-74）——tables 由每张表的 Map 变 Object.fromEntries，global: this.state.global（:73）。所以文件不存在或 global 字段缺失时：{ tables: { <每个 descriptor.tables 里的表>: {} }, global: null }。
- null 是「没写过」的哨兵，出现处：format.ts:13 的 UnitState 注释「global is null until first written.」；format.ts:76 的 globalValue ?? null；single-unit.ts:44-46（缺文件造 global: null）；dsh-storage-domain/src/index.ts:143-150 的 snapshot.global === null ? globalSpec.initial : ...；spec.ts:99-102 / :139-144 的「null 是 the medium's 'never written' sentinel」。
- 写方向：SingleJsonUnit.setGlobal(value) 把 this.state.global = value 并 publish()，失败回滚 previous（:113-124）；serialize 永远把 global: state.global 写进文档（format.ts:31-35）。所以没有「把 global 清回 null」的接口（DomainGlobal 只有 set）。

## 3. domain/changed 是否跨进程 / 跨窗口

只同进程，不跨进程。

- 声明在 dsh-storage-domain/src/events.ts:35-46 的 declare module '@deepseek-ai/cordis' { interface Events { 'domain/changed'(change: DomainChanged): void } }，@mode emit（:43）；它在 DomainImpl.emitChanged 里由 this.ctx.emit('domain/changed', change) 发出（domain.ts:270-284，实际调用 :272）——Cordis 的 host Context 事件。
- dsh-storage-domain/README.md:145（Known Limitations）：「Single-process change visibility — domain/changed is an in-process event; a second host process or a reconnecting GUI observes no changes until the cross-process revision pattern lands」。同文 :128 也说「emits only the in-process domain/changed event」。
- events.ts:4-5 的模块注释：「This is the event source for cross-process change push (RPC frames) in a later phase.」——跨进程推送是尚未做的 later phase，不是现状。
- 全 app.asar 搜索 domain/changed：除 storage-domain 本身外，只有同进程的 host 侧 ctx.on('domain/changed', ...) 消费者（如 dsh-api-workspace-controller/src/directory-picker.ts:59），没有找到把该事件广播给另一个进程或浏览器窗口的通道；ctx.emit 就是本进程事件总线。

## 4. dsh-ding 现在的 localStorage 设置（lib/client.js:250-287）与迁移旧代码

- 键名：var STORAGE_KEY = "dsh-ding.settings.v1";（lib/client.js:52）；同一键名也写在 README.md:48、INSTALL.md:148-151（「设置存在浏览器 localStorage，键名 …」）。全 repo 只有这一个 key。
- DEFAULT_SETTINGS（lib/client.js:250-257）：{ toast: true, native: true, sound: true, durationMs: 8000, debug: false, retentionDays: 7 }，六个字段；var settingsState = loadSettings(); 在模块工厂求值时执行（:259）。
- loadSettings()（:262-279）：先 out 拷一份 DEFAULT_SETTINGS（:263-264）→ var raw = window.localStorage.getItem(STORAGE_KEY)（:266）→ if (raw) 则 JSON.parse(raw)（:268）→ 遍历 DEFAULT_SETTINGS 的 key，只接受 typeof saved[name] === typeof DEFAULT_SETTINGS[name] 的字段（:269-272）→ 其它字段忽略。整个 try 的 catch 全吞（:275-277，「unreadable or corrupt settings fall back to the defaults」）。没读到的字段/类型不对的字段保持默认。没有数值范围校验、没有版本号字段。
- saveSettings()（:281-287）：window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settingsState))（:283），catch 静默（storage 不可用仍只在内存）；唯一调用点是 setSetting 的 :323（改值后），而 setSetting 在 :315-318 对未知键/类型不符/值没变的请求直接 return。写的是整个 settingsState 的 JSON（含全部六字段）。
- 有没有迁移相关旧代码：没有。全仓 grep localStorage|migrat|迁移|legacy：lib/client.js 仅 :52/:266/:283 三处；其它只有 README.md:48、INSTALL.md:148/151、test/client.test.mjs:36-40 的 localStorage 假实现。git log --all 只有 3 个提交（初始提交 + 两条 chore），没有与设置迁移有关的历史提交；没有第二套旧键名，没有 STORAGE_VERSION 之类的字段，也没有 storage 事件监听。

## 5. DSH Web GUI 的 origin / 端口是否固定；old localStorage 升级后是否同源可读

- desktop host 的端口不是固定的：dsh-desktop-host/lib/index.js:730-736 的 runProfile args 硬编码 ["--no-open", "--host", "127.0.0.1", "--port", "0"]。dsh-host-webserver/README.md:38 原文：「port 0 requests an OS-assigned port; ctx.webServer.port reads the listening port afterwards」。desktop host 报给 Electron 的 URL 就是 ctx.webServer.protocol + //127.0.0.1: + String(ctx.webServer.port) + /（dsh-desktop-host/lib/index.js:888）。即 host 固定 127.0.0.1，端口由 OS 分配。
- dsh --profile web 的 CLI 路径：默认端口默认 3080、--port 可改（dsh-web-app/README.md:76）——这是另一条路径的默认值，不是 desktop host（desktop 用 --port 0 覆盖）。
- 现场观测（2026-12-18）：本会话 DSH_WEB_URL=http://127.0.0.1:9833；Get-NetTCPConnection -LocalPort 9833 -State Listen 得 LocalAddress 127.0.0.1、OwningProcess 9296，该进程命令行是 DeepSeek Harness.exe ... app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\index.js ... profiles\desktop ...。只是这一次的取值，不证明固定。当前 profile 的 cordis.patch.yml / ~/.dsh/settings.yaml 里 grep 不到 9833 或 webServer 端口配置。
- 同源规则：浏览器的 localStorage 按 origin 隔离，origin 是 scheme + host + port 的三元组（HTML Standard: https://html.spec.whatwg.org/multipage/webstorage.html#the-localstorage-attribute ；URL Standard: https://url.spec.whatwg.org/#origin）。若两次启动的 OS 分配端口不同，则 http://127.0.0.1:<旧port> 的 localStorage 不属于新 origin，页面读不到。
- 升级后是否仍同源可读：没查到出处。仓库/文档里没有关于 DSH 升级保留 localStorage、固定端口或迁移旧 origin 的说明或代码；相反 desktop 路径是 --port 0（上条）。另 dsh-host-webserver/README.md:11 说「It serves browsers only; Electron loads dist over file:// and carries fetch over an IPC bridge.」——Electron 窗口自身加载 file://（其 localStorage origin 不是 http 的 host:port）这条未核实，不能据此下结论。

## 6. storage-domain / storage-json 的版本与行号确认

- 当前 app.asar：dsh/package.json:3 → "version": "0.3.0-rc.3"；dsh/node_modules/@deepseek-ai/dsh-storage-domain/package.json:3 → 0.3.0-rc.3；dsh/node_modules/@deepseek-ai/dsh-storage-json/package.json:3 → 0.3.0-rc.3。
- 本笔记引用的 storage-domain 行号按 .local/new-storage-domain-domain.ts（414 行）、.local/new-storage-domain-spec.ts（163 行）、.local/new-storage-domain-index.ts、.local/new-storage-domain-events.ts 原行号；storage-json 按 .local/new-storage-json-single-unit.ts（161 行）、.local/new-storage-json-format.ts（130 行）。这批抽取件是从当前 app.asar 重新抽出核对的（首行有一个 UTF-8 字节偏移，行号不受影响）。
- defineDomain 的 null 拒绝在 spec.ts:139-144；DomainGlobal 注释行 domain.ts:20-34；globalValue 分支 index.ts:143-150；single-unit 缺文件分支 single-unit.ts:34-47；format 的 globalValue ?? null format.ts:76。

## 7. 没查到 / 未核实

- 没有运行时实验：没有调用 ctx.storageDomain / storage-json 真开域验证（除 §5 的 netstat/env 现场观测）。所有 get() 行为是从源码路径推导的静态结论。
- 没有找到公开 API/字段可判断「宿主为空 / 从未写入」——这是把 domain.ts 的 Domain/DomainGlobal 接口和包出口读完后的否定结论，不是官方文档的否定句。
- DSH 升级后旧 localStorage 是否仍同源可读：没查到文档/代码承诺；--port 0 的源码说明不能保证同源。Electron 窗口用 file:// 时 localStorage 的 origin、以及升级是否清浏览器 profile，均未查证。
- 之前的 docs/research/settings-persistence-channels.md 写的是 0.3.0-rc.2（12-15 的抽取）；本次没有 rc.2 的 app.asar 可对比，未核实 rc.2→rc.3 的差异。
