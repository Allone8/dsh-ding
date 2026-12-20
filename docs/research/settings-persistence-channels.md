# 设置持久化的可用通道（DSH 0.3.0-rc.2）

- 票：#2《设置持久化的可用通道》（wayfinder:research）
- 调研日期：2026-12-15
- 事实来源：本机 DSH 0.3.0-rc.2 的安装包 `C:/Users/94932/AppData/Local/Programs/DeepSeek Harness/resources/app.asar`（`dsh/package.json:4` 的 `version` 为 `0.3.0-rc.2`）
- 引用约定：`dsh/node_modules/...:行` 是 app.asar 的包内路径行号（按源码原行号计，已去掉拆包读出的 1 字节偏移）；简写 `dsh-xxx` = `dsh/node_modules/@deepseek-ai/dsh-xxx`。与 `.local/dsh-src` 的抽取副本一致。静态源码/文档证据，未做运行时实验。

## 一句话速览

- **base bundle 已经把 storage 栈挂好**：`storage` + `storage-json`（`root: !!js dshHomePath('storages')`，本机即 `C:\Users\94932\.dsh\storages`）+ `storage-domain`（`backend: json`）。第三方 host 插件用 `ctx.storageDomain.open(defineDomain({...zod...}))` 就能拿到自己的 domain：同步内存读、异步持久化写、同进程 `domain/changed` 事件。这是 0.3.0-rc.2 里最像「宿主 JSON 真源」的现成通道。
- **dsh-settings 只认 `.volatile()` 字段**：在插件 `Config`（schemastery）的字段上调用 `.volatile()`，`ctx.settings` 才会把该字段作为「可实时编辑表单」。改 volatile 字段不重启插件（原引用 `.get()` 变新值 + `loader/volatile-update` 事件）；改普通字段会 dispose/re-apply 整个插件。写盘目标是 profile 的 `cordis.patch.yml`（或 home patch），不是独立 JSON。
- **`node:fs` 直写也能做**：host 插件就是 Node 进程（dsh-ding 已经用 node:fs 写日志）。但 `storages/` 是 storage-json 的 unit root，不是给普通插件划的「约定目录」；新文件按 dsh-home-paths 的约定应 `dshPath('data', 'dsh-ding', ...)` 这样的分类目录，别自己拼 `<unit>.json`。
- **自建 `/dsh-ding/settings` 路由（webServer.register）有通用先例**（dsh-ding 已挂 5 条；experimental-inspector、host-open-in-app 也这么挂），但**「插件设置读写」没有现成先例**：内置设置的读写走 `settingsController` 的 Remote 通道，不是 `webServer.register`。要自建就自己兜住鉴权（默认 `auth: 'required'`）和 body 校验。

## 1. base bundle 已挂的 storage 栈

### 1.1 三个条目与 root

`dsh/node_modules/@deepseek-ai/dsh-base/cordis.patch.yml:190-205`：

| id | name | config | 行 |
|---|---|---|---|
| `storage` | `@deepseek-ai/dsh-storage` | — | :194-195 |
| `storage-json` | `@deepseek-ai/dsh-storage-json` | `root: !!js dshHomePath('storages')` | :197-200 |
| `storage-domain` | `@deepseek-ai/dsh-storage-domain` | `backend: json` | :202-205 |

- `dshHomePath(...segments)` = `join(resolveDshHome(), ...segments)`（`dsh-home-paths/src/index.ts:162-164`）；`resolveDshHome` 的优先级是显式配置 > `$DSH_HOME` > `~/.dsh`（同文件 :136-138，README:40）。本机 `$DSH_HOME = C:\Users\94932\.dsh`，所以 root 是 `C:\Users\94932\.dsh\storages`（实存：`workspace.json`、`session_projcache/`、`remote_config/` 等）。
- `storage-json` 的 `root` 是 required、没有默认值（`dsh-storage-json/src/index.ts:34-35`）；打开时 `mkdir(..., { recursive: true, mode: 0o700 })`（同文件 :65）。这是 **storage 栈所有 domain 共用的根**。
- 文件布局：默认 `single` 是每个 unit 一份 `<root>/<unit>.json`（`dsh-storage-json/README.md:13`；实例格式见 :84-89：`{"unit":{"name":...,"version":...},"global":...,"tables":{...}}`）；`per-record` 是 `<root>/<unit>/<table>/<key>.json` 与可选 `<root>/<unit>/global.json`（同 README :91）。`single` 每次写整份重写（:143）；没有跨进程写锁，同文件并发是最后完成者胜（:144）。

### 1.2 对第三方 host 插件暴露的 API

全部是 host-only（不面向模型，不产生 tool/prompt）。入口是 `ctx.storageDomain`（`DomainFacility`）：

- 类型声明：`dsh-storage-domain/src/index.ts:36-40`（`interface Context { storageDomain: DomainFacility }`，:37）；由 `apply` 里的 `domainCtx.provide('storageDomain', facility)` 提供（:234）。同一个对象也可经 `ctx.storage.domain` 取到（`dsh-storage/src/index.ts:90-93`；README:52）。
- 打开：`await ctx.storageDomain.open(spec): Promise<Domain<S>>`（`dsh-storage-domain/src/index.ts:103`）。`open` 会按序：重名 `already-open`（:105）→ 路由（`routes[spec.name] ?? config.backend`）→ 必须 `kv` facet → `backend.kv.open(descriptorOf(spec))` → `loadAll` 并逐条 zod 校验（`invalid-record`）→ 构造 Domain。**同一个 domain 名同时只能被一个 owner open**；`close()` 后才会释放。
- 生命周期：**调用方自己拥有返回的 handle，必须 `Domain.close()`**（通常放进 `ctx.effect` 的 disposer；facility 在卸载时也会 closeAll 死掉的 domain）——见 `dsh-storage-domain/src/index.ts:95-103` 的 JSDoc 与 `domain.ts:129-137`。
- `Domain<S>` 的读接口都是同步内存：`domain.name`；`domain.global.get(): G` / `await domain.global.set(G)`（`domain.ts:21-37`）；`domain.table(name)` 返回 `KvTable`：`get(key)` / `entries()` / `keys()` / `size` / `await put(key,value)` / `await delete(key)` / `await deleteMany(keys)` / `await update(key, fn)`（`domain.ts:44-109`）。
- 写语义：每次写排队在同一条 domain write chain，**先 backend 持久化成功，再改内存，再发 `domain/changed`**；被拒的写不动内存。`update(key, fn)` 是链上的原子读-改-写。`domain/changed` 的载荷 `{ domain, table, key, operation: 'put'|'deleted', value? }`，`table`/`key` 为空串表示 global；只有同进程事件，不跨进程（`events.ts:11-48`）。
- 另外 `ctx.storage` 是 hub：`ctx.storage.backend` 是 `BackendRegistry`（`register(name, backend)`/`get(name)`/`names()`），`ctx.storage.mount/form` 是数据表单挂载点（`dsh-storage/src/index.ts:47-94`）。普通消费方不用它，直接用 `ctx.storageDomain` 即可。
- 插件依赖：DSH 自带的包从 DSH 安装解析，bundle 不必在 `package.json` 声明对它们的依赖（`dsh-doc/references/plugin-development.md:14`）。源码里已有 7 个 `defineDomain` 的消费者（workspace、session_projcache、session_auto_resume、schedule、remote_config、cua 等）。

### 1.3 怎么定义自己的 domain / schema

`defineDomain` + `domainTable` 从 `@deepseek-ai/dsh-storage-domain` 导出（`dsh-storage-domain/src/index.ts:21`）。记录 schema 是 **zod**（不是 schemastery；plugin 的 `Config` 才用 schemastery——`spec.ts:6-8`）。

```ts
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

const Settings = z.object({
  popup: z.boolean(),
  notification: z.boolean(),
  sound: z.boolean(),
  durationMs: z.number().int().nonnegative(),
}).strict()

export const dingSettings = defineDomain({
  name: 'dsh_ding_settings',   // 必须匹配 UNIT_NAME_RE：/^[a-z][a-z0-9_]*$/
  version: 1,
  global: { schema: Settings, initial: { popup: true, notification: true, sound: true, durationMs: 8000 } },
  tables: {},                   // 也可以 domainTable(z.object(...)) 声明表
})

// apply(ctx) 里：
const domain = await ctx.storageDomain.open(dingSettings)
ctx.effect(() => () => domain.close())
const s = domain.global.get()
await domain.global.set({ ...s, sound: false })
```

要点：

- `DomainSpec` 的字段：`name`（须 `UNIT_NAME_RE` = `/^[a-z][a-z0-9_]*$/`，`dsh-storage/src/backend.ts:11`）、`version`（非负整数）、可选 `layout: 'single' | 'per-record'`（默认 single）、`compatibleVersions`、`invalidRecords: 'backup-and-skip'`、`global: { schema, initial }`、`tables: Record<string, DomainTableSpec>`（`spec.ts:35-73`）。**global 的 schema 不能接受 null**（null 是「没写过」的哨兵，`defineDomain` 抛错，`spec.ts:141-146`）。
- `defineDomain(spec)` 在模块加载时就校验名字/版本/table 名等（`spec.ts:107-148`）；`domainTable<K,V>(schema)` 声明一张表（`spec.ts:91-94`）。
- 真实样例：`dsh-session-auto-resume/src/domain.ts:61-67`（`autoResumeDomain`）；`dsh-session-projection-cache/src/spec.ts:116`、`dsh-workspace/src/spec.ts:77` 等。
- **`global.set()` 不再按 schema 校验**（`domain.ts:30-35` 的 JSDoc 原话「must satisfy the spec's schema (not re-checked here — validation happens at the durable read boundary)」）。写之前要自己校验；写进去坏数据会在下次 `open` 时以 `invalid-record` 拒整域。可用 `invalidRecords:'backup-and-skip'` 只在 `per-record` 布局有效（`spec.ts:58-68`）。
- `open` 的失败码：`already-open`、`backend-not-found`、`facet-unsupported`、`version-mismatch`、`malformed-medium`、`invalid-record`。这些错误是 `DomainError`（`dsh-storage-domain/src/error.ts`）。

## 2. dsh-settings 的 `.volatile()` 字段与 settings 服务

### 2.1 挂载与启用条件

`dsh-base/cordis.patch.yml:106-112` 有两条 `config-editor`（:106-108）和 `settings`（:110-112），二者都 `disabled: !!js "!ctx.get('profileContext')"`——**只有带 profile 的启动（profileContext 存在）才启用**。不要把它们当必有；用 `ctx.get('settings')` / `ctx.inject(['settings'], ...)` 做可选依赖。

`ctx.settings` 是 `SettingsForms extends Service`，`static inject = ['configEditor', 'profileContext']`（`dsh-settings/src/index.ts:224-225`）。它**只暴露活动、可唯一寻址的 profile 条目里的 volatile 字段**（README:34）。普通字段不显示，也不可通过 settings 表单改。

- `.volatile()` 是 `@deepseek-ai/schemastery` 的 schema 修饰：`Schema.string().default('Hello').volatile()`。它「preserves a field's schema type and metadata while parsing its value into a stable reference read with `.get()`」（`schemastery/README.md:394`）；默认值仍是普通数据，缺省可选字段也有引用（`.get()` 得 undefined）。`simplify()` 会拆引用做持久化。
- 声明后插件里读取必须**每次都 `config.field.get()`**：引用本身稳定，值在 volatile 更新时原地换。不要缓存上一次 `.get()` 的结果（`05-config.md:92`）。
- 支持位置：「Declare volatile fields at fixed object paths, or mark an entire object or array volatile. Independent references inside arrays, dictionaries, union or intersect branches, lazy schemas, transforms, or another volatile value are rejected.」(`05-config.md:96`)。可以整个 object 当 volatile，但不能在数组/字典里放独立 volatile 引用。
- 变更通知：`ctx.on('loader/volatile-update', (paths) => ...)`，`paths: readonly (readonly string[])[]`（`cordis-plugin-loader/src/index.ts:35`；`entry.ts:205` 发射）。变更值是引用已换过的。
- 插件若自带设置页（dsh-ding 已经是 `settings.section` 的自定义页）：在 `apply` 里用 `ctx.inject(['settings'], ...)` 的 child 调 `ctx.settings.configure({ auto: false }, ctx.fiber)`（`dsh-settings/README.md:40`）；否则 `autoGenerate` 默认 true，会由「会搭页面的客户端」自动生成表单（README:40 同时说 no shipped client does so yet）。

### 2.2 `ctx.settings` 的 API（host 侧）

- `describe(options?): SettingsDescriptor[]`：`ns`（= profile entry id，比如 `ding`）、`autoGenerate`、`schema`、`value`、`base`、`user`、`revision`、`applies:'live'`、`secrets`（`dsh-settings/src/index.ts:21-32,305-344`；wire 类型见 `dsh-settings/src/types.ts:23-46`）。`value` 是 schema 默认→composition base→user 的合并；`user` 是用户层；`revision` 用于拒绝过期写（`SettingsConflictError`）。
- 写：`await settings.update(ns, patch, expectedRevision?)` 合并；`replace(ns, section, ...)` 重置后整体设；`mutate(ns, ops, ...)` 按 path 操作（`src/index.ts:351-379`）。写前会校验整份 Config，并 `configEditor.edit(...)`（:394-425）→ 最终写 profile patch。
- `configure({auto?:boolean}, ownerFiber=...)` 注册实例级 UI 策略、返回 disposer（:267-278；README:40）。`settings/document-updated` 事件是 UI 通知（`types.ts:67-77`）。
- 客户端读写的既有通道是 `dsh-api-settings-controller` 的 `SettingsController`（`ctx.settingsController`，`super(..., {namespace:'settings'})`，`dsh-api-settings-controller/src/index.ts:78-90` 的 `@Remote` `describe`/`update`/`replace`/`mutate`，:102-160）。这属于 DSH 内置设置页，不是给任意插件自建 HTTP 路由。
- `settings` 没有 `Config` 自身字段；它本身没有配置字段（README:34）。

### 2.3 写盘的语义与代价（和 §3 是同一个 `configEditor`）

- `settings.*` 的持久化：`dsh-settings/README.md:13` ——「Changes persist through the active profile's Cordis patch, or through the Harness home patch when it overrides the config of an entry declared by a bundle or the profile patch.」
- 改的若是普通字段（非 `.volatile()`）→ **Loader 按普通 update 生命周期重启插件、重新 `apply`**；改的若是 `.volatile()` 字段 → **不重启**，原地把运行中的引用换值并发 `loader/volatile-update`。dsh-doc 原话：`Editing an ordinary field restarts the plugin so apply rebuilds its state; a field declared .volatile() updates in place and is read with config.field.get()`（`dsh-doc/references/configuration.md:13`）。
- 快路径的具体判定在 `cordis-plugin-loader/src/config/entry.ts:160-166`：`changes.length === 1 && changes[0] === 'config' && this.fiber.state === FiberState.ACTIVE && Object.getPrototypeOf(this.ctx) === this.parent.ctx && equalExceptVolatile(legacy.config, this.options.config, this.fiber.runtime?.Config)`；`equalExceptVolatile` 在 `config/diff.ts:18-46` 里对 schema `meta.volatile` 的节点一律 return true。`_commitVolatile()` 解析候选、`updateVolatile` 更新 refs、`emit('loader/volatile-update', paths)`（`entry.ts:178-212`）。候选不合法只记 warn、运行引用不变（:186-190）；普通有效值也变了就退回普通重启（:192-195）。
- 所以「改设置就会重启 dsh-ding」只在普通字段成立；把全部可改设置都做成顶层 `.volatile()` 对象，可以做到设置保存即时生效且不重挂插件。反之，为了省事把字段都放普通 Config，每次保存都重启（会走 dsh-ding 的 `apply` 重新挂路由）。

## 3. `ctx.fiber.entry` + configEditor 写 `cordis.patch.yml`

dsh-doc 的权威写法（`dsh-agent-preset/skills/dsh-doc/references/configuration.md:4-13`）：

```js
const entry = ctx.fiber.entry
const editor = ctx.get('configEditor')
if (entry === undefined || editor === undefined) throw new Error('Configuration cannot be saved in this profile')
await editor.edit(entry, current => ({ ...current, field: value }))
```

- **不要自己找 / 自己改 profile 的 `cordis.patch.yml`**：`configuration.md:4` 说「Plugin code never persists configuration by reading, filtering, and rewriting the active profile's cordis.patch.yml ... that file is not your bundle's patch: it belongs to the user」。必须通过 configEditor。
- `ctx.fiber.entry` 的类型是 loader 增广的 `interface Fiber { entry?: Entry }`（`cordis-plugin-loader/src/index.ts:53-55`），在 `internal/plugin` 事件里 `fiber.entry = fiber.parent[Entry.key]`（同文件 :150-156）。不是 loader 管的 fiber（如普通子插件、ctx.plugin 的 child）可能是 `undefined`。它还有 `entry.options.id` = 这个插件在 profile 条目里的 id（用于 settings namespace）。
- `configEditor.edit(entry, change)`：`change(current, inherited) => next` **返回该行完整 config**（不是补丁）。`edit` 会先 `entry.fiber.resolveConfig(next)` 验证（`dsh-config-editor/src/index.ts:234`），该 entry 必须是 ACTIVE 的 `entry.fiber`（:233-235）；然后落盘时用 `writeFileAtomic(path, text, {mode:0o600})`（:347）并 `reconcile(patches, [...keys])`（:349）让 Loader 生效；失败就 `writeFileAtomic(path, before, ...)` 回滚并 reconcile 旧 patch（:350-359）。`edit` 有整套互斥：`withFileLock(profileContext.dir/package.json)` → `withFileLock(homePatchPath)` → `hmr.runExclusive(...)`（:259-265）。
- 写到哪：默认 `documentPath = profileContext.patchPath`（即 active profile 的 `cordis.patch.yml`，:63）；如果 home patch 已经覆盖了该条目的 config（「declared below home & overridden by home」），则写 `$DSH_HOME` 下的 home patch（:119-130, 236-253, 297）。只对 `configEditor.entries()` 里、parent 是顶层 include、id 唯一的条目开放（:68-73）；被命令行 overlay 覆盖的会报 `overridden`。
- 保真：写回 YAML 用 `parseDocument` 的文档级编辑，保留注释、`!!js` 表达式等（README:46），但整份文件被重新写出（`String(document)`），保留顺序/格式大体尽力而为。写之前会核对组合后的 effective config 等于期望值，否则拒绝（`commit` :343-346）。
- `configEditor.edit` 的代价主要就是：拿锁 + 写整个 patch 文件 + 同步 Loader reconcile，返回时已经生效。**是否重启就是 §2.3 的判定**：普通字段变更 ⇒ 重启（dispose/re-apply）；只改 `.volatile()` 字段 ⇒ 不重启，引用原地换 + `loader/volatile-update`。
- 邻近 API：`configEditor.editRow(entry, change)`（可以处理 disabled/failed 的行：`src/index.ts:155-160`）；`insert(row)`（:169-184）、`remove(entry)`（:194-214）。这些会改 profile patch 的行。
- `configEditor` 同样只在 `profileContext` 存在时启用（`dsh-base/cordis.patch.yml:106-108`）——没有 profile 的 host 里应 `ctx.get('configEditor') === undefined` 并告知用户，不要读文件。

## 4. 能不能用 `node:fs` 自己写 `dshHomePath('storages')` 下的 JSON 文件？有没有约定目录？

**能写，但不是约定做法。** 事实：

- host 插件跑在宿主 Node 进程里，`node:fs` 可用；dsh-ding 自己就大量用（`lib/index.js:1503-1526` 的 `resolveLogDir` 用 `node:fs` 建目录写 `dsh-ding-YYYY-MM-DD.log`，候选里有 `~/.dsh/logs/dsh-ding`，`lib/index.js:1518`）。这里是 `os.homedir()` 拼的路径，没走 `DSH_HOME` 也不是 `dshPath`；它不能说明「storages 可当自由目录」。
- **`storages/` 是 storage-json 后端的 root**（`dsh-base/cordis.patch.yml:200`），它里面所有 `<unit>.json`、`<unit>/<table>/<key>.json` 的**文件格式和版本号由 storage-json + DomainSpec 管**（README:13,57,91）。自己往里塞 `dsh-ding-settings.json` 会占一个 unit 名（若之后被某个 `defineDomain` 打开，会 `malformed-medium`/`version-mismatch`），且绕过 domain 的 zod 校验、写链与 `domain/changed` 事件。**没有任何文档说普通插件可以在 `storages/` 下拥有一个自己的目录**。
- **dsh-home-paths 的约定目录**是「category 目录」：`dshPath(category, ...segments)` —— 新文件必须用这个，并把 owner 的目录名（通常包名去掉 `@deepseek-ai/dsh-` 前缀）放第一段：`dshPath('data', 'dsh-ding', 'settings.json')` 或 `dshPath('state', ...)`（README:54）。五个 category 的语义：`config` 人写的配置；`data` 丢了会丢用户工作/登录/已安装软件；`state` 日志/索引/可丢的派生记录；`cache` 可重建；`backup` 备份（同句）。`dshPath` 只返回绝对路径，**不创建目录**（README:42 的 dshCachePath 段和 :54）。
- 这两个函数也挂在 Context 上：`dsh-app-boot/src/index.ts:44-50` 的 `dshHomePath?: typeof dshHomePath` / `dshPath?: typeof dshPath` 声明，:1376-1377 `ctx.provide('dshHomePath', ...)` / `ctx.provide('dshPath', ...)`。它们是 optional 的，要用 `ctx.get('dshPath')`/`ctx.dshPath?.(...)` 兜空；`!!js dshPath('data','my-plugin')` 在 loader config 表达式里也拿得到（README:54 同句）。
- 如果非要自己写 JSON：自己负责 mkdir、临时文件+rename 原子写、JSON 校验、并发串行；并且路径用 `dshPath('data','dsh-ding', ...)` 而不是 `storages`。更省事的是直接用 §1 的 storageDomain（它已经把原子写、版本、zod 校验、事件包好了）。
- 本机实证：`$env:DSH_HOME` = `C:\Users\94932\.dsh`，目录 `C:\Users\94932\.dsh\storages` 实存，其中 `workspace.json:1-5` 是 `{"unit":{"name":"workspace","version":2},...}` 的 single 文档，`session_projcache/...` 是 per-record 树——和 README 的布局一致。

## 5. 新开 `/dsh-ding/settings` 路由（webServer.register）有没有先例？

### 5.1 webServer.register 的契约

`dsh-host-webserver/src/index.ts`：
- `register(route: WebRoute | WebResourceRoute): () => void`（:521-528），重复 `(kind,path)` 抛错（:523-525）。返回 disposer，要放进 `ctx.effect`。
- `WebRoute { kind: 'exact'|'prefix'; path: string; handler: (req: IncomingMessage, res: ServerResponse, peer?: PeerScope) => void|Promise<void>; auth?: WebAuthenticationRule }`（:114-126）。`kind: 'exact'` 逐字匹配 pathname，`prefix` 匹配 `p` 及 `p/...`（:114）。`path` 是「绝对 pathname, no trailing slash」（:120-121）。
- `auth` 默认 `required`（:124「Defaults to required」）：`authPolicy` = `auth ?? 'required'`（:781-782），required 下没有 live Peer 就 503（:791），`anonymous` 直接放行（:789 行附近）；`WebAuthenticationRule` 还可以是函数（:109）。如果要只许本机/owner，可看 host-open-in-app 的 `peer?.principal.kind !== 'owner'` → 403 写法（:174-178）。
- `WebResourceRoute` 只应答 GET/HEAD（:128-144）；要 POST 用 `WebRoute` 的 `handler`（读 `req.method` 等自判）。

### 5.2 现有先例

- **dsh-ding 自己就是先例**：`lib/index.js:1884-1932` 的 `apply(ctx)` 里 `ctx.inject(['webServer'], (scoped) => { ... })`（:1886），`const webServer = scoped?.webServer ?? ctx.get?.('webServer')`（:1888），5 条 `{kind:'exact', path, handler}`（:1891-1917），`scoped.effect(() => webServer.register({ kind:'exact', path: route.path, handler: route.handler }), route.label)`（:1919-1928）。再加 `/dsh-ding/settings` 就是在 routes 数组里加一条；不传 `auth` 时 webServer 默认 `required`，而路由内部已有 `gatePost`（`lib/index.js:952-978`）用 `connection.requestRejection(request)`（:966-973）兜底；新路由必须同样过闸（或显式设 `auth:'required'` + 检查 `peer?.principal.kind === 'owner'`）。
- **第三方/内置 host 插件用 webServer.register 的例子**：`dsh-experimental-inspector/src/host/plugin.ts:207-236` 用 `ctx.webServer.register({kind:'prefix', path: DEVTOOLS_PATH, auth:'required', handler: ...})`，还有一个 prefix 的和一个 `registerUpgrade`（:248-250）；`dsh-host-open-in-app/src/index.ts:170-185` 用 `kind:'exact', auth:'required'` 并在 handler 里判 `peer?.principal.kind !== 'owner'`（:174-178）→ 403；:187-224、:226-... 还有两条。`dsh-host-authentication-token/src/index.ts:107` 也注册。`dsh-client-modules/src/index.ts:731` 用 `auth:'anonymous'` 提供插件 bundle —— 那是公开资源，不适合设置路由。
- **「设置读写」专用没有先例**：我把 `dsh/node_modules/@deepseek-ai/**/src/**` 的 `webServer.register` 调用点都数过（11 个文件，26 处左右），没有一条是「插件设置」的读取/写入。内置设置的方案是 `dsh-api-settings-controller` 的 `SettingsController`（`ctx.settingsController`，`super(ctx,'settingsController',{namespace:'settings'})`，`dsh-api-settings-controller/src/index.ts:78-90`）用 `@Remote` 的 `describe/update/replace/mutate`（:102-160），在客户端走 `ctx.remote.settings`；它不经过手写 `/settings` 路由。`dsh-settings` 自己也只有 host service，不注册路由。
- 结论：**路由本身有先例；把「插件设置」通过自建 webServer 路由暴露没有专属先例，属于自己定义的新接口**（现有 dsh-ding 的 `/dsh-ding/sound` 等就是同样意义的前例）。要开可以，照 dsh-ding 已有写法并在 handler 里做 `gatePost`。它只是传输层，不当数据源。

## 6. 备选与建议（判断部分）

| # | 方案 | 真源位置 | 写后生效 | 代价 / 风险 | 适合 |
|---|---|---|---|---|---|
| A | `ctx.storageDomain.open(defineDomain(...))`（推荐） | `$DSH_HOME/storages/dsh_ding_settings.json`（single；`<root>` 由 base 的 storage-json 配） | 立即写盘；同进程 `domain/changed` 事件可监听；不重启插件 | 要自己包 zod schema；`global.set` 不做 schema 校验（写前自己验）；同域名互斥；无跨进程锁；single 每次整文件重写 | 想要「宿主 JSON 为真源」+ 规则/生命周期都现成；大而稀疏的用 per-record |
| B | 插件 Config 字段 `.volatile()` + `ctx.settings` / `settingsController` 表单 | 用户 profile 的 `cordis.patch.yml`（home 覆盖时 `~/.dsh/cordis.patch.yml`），**不是独立 JSON** | 改 volatile 字段：不重启（引用原地 + `loader/volatile-update`）；普通字段：重启 | 只有 schema 声明的 volatile 字段能进表单；字段须固定 path；用户可手动改该 YAML；设置了就在 profile 里 | 想要 DSH 原生设置页/可手改、配置型选项；不需要「独立 JSON 文件」 |
| C | `ctx.fiber.entry` + `ctx.configEditor.edit(entry, change)` 直写 | 同 B：active profile `cordis.patch.yml` / home patch | 同上（只有 volatile 免重启；普通字段重启） | 要自己处理完整 config（change 返回整行）；会重写 patch 文本；要 `profileContext` 在（否则 configEditor 不存在） | 给自带设置页的插件做「保存按钮」：`entry+editor` 就是官方推荐路径 |
| D | `node:fs` 自己写 JSON | 自己选，推荐 `ctx.dshPath('data','dsh-ding','settings.json')`（约定 categories；`dshPath` 不建目录） | 完全自己：读、写、缓存、通知全自己；不重启 | 要自造原子写/校验/并发；没有 `domain/changed`；误写 `storages/` 的 `<unit>.json` 干扰 storage | 只有「不依赖任何 DSH 服务、能接受手工实现」的极简选择 |
| E | 新 `/dsh-ding/settings` 读写的 HTTP 路由（webServer.register） | 不产生持久化——只当传输层，配 A/C/D | 不适用 | 鉴权要自己做（默认 required + `gatePost`/owner 检查）；无设置专用先例；要自己定义 JSON 协议 | 客户端设置页与宿主交换数据时用（与 A 搭配最自然） |

**建议（主观）**：

1. 主选 **A + E**：声明 `dsh_ding_settings` 这个 domain（`name: 'dsh_ding_settings'`, `version:1`, `global` 放全量设置），在 `apply` 里 `ctx.storageDomain.open(...)` 并把 `domain.close()` 注册进 `ctx.effect`；加 `/dsh-ding/settings` 的 `kind:'exact'` POST/GET 路由，用现有 `gatePost` 鉴权（不设 auth 也默认 required），读写 `domain.global.get()/set()`。数据落在 `$DSH_HOME/storages/dsh_ding_settings.json`，是「宿主 JSON 真源 + 客户端读写」的最短实现。事件 `ctx.on('domain/changed', ...)` 可以通知宿主内其他逻辑（跨进程仍需客户端自行拉）。
2. 如果要把设置「显示在 DSH 原生设置页」并且可被人用表单编辑：把 `Config` 的字段都用 `.volatile()` 声明（顶层对象整体 `.volatile()` 可以），走 **B**；因为 dsh-ding 已有 `settings.section` 自定义页，需按 `dsh-settings/README.md:40` 在 `ctx.inject(['settings'], ...)` 里 `settings.configure({auto:false}, ctx.fiber)` 关掉自动生成页。注意这意味着设置值写进 `cordis.patch.yml`，并非你要的独立 JSON。
3. 不要选 D 的「直接写 storages」；如果要 D，按 `ctx.dshPath('data','dsh-ding',...)` 的约定目录，且自己补齐原子写。
4. E 的鉴权不能省：沿用 `lib/index.js:952-978` 的 `gatePost`；可对照 `dsh-host-open-in-app/src/index.ts:174-178` 的 owner check。不要用 `auth:'anonymous'`（唯一匿名的是 `dsh-client-modules` 的静态 bundle 路由）。

## 7. 没核实/不确定

- 「base bundle 已挂」是读 dsh-base 的 patch 文件（`dsh-base/cordis.patch.yml:194-205`）和本机 `storages/` 实际有文件推的；没有在线调用 `ctx.storageDomain` 做运行时实验（子代理只读）。0.3.0-rc.2 的 `dsh/package.json:4` 版本吻合。
- 没找到专门写「第三方插件不得直接写 storages」的禁令；上面说的是「没有约定/文档支持」+ storage-json 格式约束，属制度推断不是硬拦截。
- `.volatile()` 的「无重启」是 Loader 代码路径的结论，没做运行时试验；条件见 §2.3。
- 安装里是否存在运行的 `settings` 与 `configEditor` 服务取决于启动是否有 `profileContext`（静态看 base 的 disabled 条件）。