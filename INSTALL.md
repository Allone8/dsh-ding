# 安装 / 卸载指南（跨机器）

本插件零外部依赖（客户端只 require("react")，那是 DSH 外壳自带的基线模块），所以**整包拷过去就能用**，不需要 npm 发布。

---

## 一、代码在哪

| 内容 | 路径 |
| --- | --- |
| 插件源码（开发目录，改这里） | `<插件源码目录>`（即 git clone 下来的 `dsh-ding/`） |
| 分发包（拷给别人用这个） | `dsh-ding-<版本>.zip`（从 GitHub Releases 下载，或自行打包源码目录） |
| 安装后落点（DSH 实际加载的） | `~/.dsh/profiles/<profile>/node_modules/dsh-ding`（本机是指向开发目录的符号链接） |
| 挂载行（决定是否启用） | `~/.dsh/profiles/<profile>/cordis.patch.yml` |

`~` 在 Windows 上是 `C:\Users\<你的用户名>`。`<profile>` 桌面版通常是 `desktop`。

包内文件：

```
dsh-ding/
  package.json          # 包身份 + dsh.bundle / dsh.client 声明
  cordis.patch.yml      # carrier bundle：挂载 Loader 行
  lib/index.js          # host 半：挂载 focus/sound/sound-custom/notify/dismiss/settings 与 settings/export、settings/import 路由及宿主设置文档
  lib/client.js         # client 半：弹窗 + 设置页 + 系统通知 + WebAudio 兜底
  test/client.test.mjs  # 客户端 headless 测试
  test/host.test.mjs    # 宿主路由、WAV 音频与平台降级测试
  README.md             # 功能说明
  INSTALL.md            # 本文件
```

---

## 二、装到另一台机器

### 方式 A：拷文件夹（推荐，最简单）

1. 把 `dsh-ding-0.2.0.zip` 拷到目标机器，解压到任意位置，例如（解压后的文件夹请命名为 `dsh-ding`）：

   ```
   C:\Users\<用户名>\.dsh\plugins\dsh-ding\
   ```

   （路径随意，但建议就放 `~/.dsh/plugins/` 下，便于统一管理。）

2. 打开目标机器的 profile 目录 `~/.dsh/profiles/desktop/`，编辑 `cordis.patch.yml`，在**文件末尾**追加：

   ```yaml
   - insert:
       - id: ding
         name: dsh-ding
   ```

   > 注意 YAML 缩进：`- insert:` 顶格，下面两层依次缩进 4 和 6 个空格。

3. 把解压出来的文件夹**复制**到 profile 的 `node_modules` 下，最终要能读到：

   ```
   ~/.dsh/profiles/desktop/node_modules/dsh-ding/package.json
   ~/.dsh/profiles/desktop/node_modules/dsh-ding/lib/client.js
   ```

   PowerShell 一条命令（源路径按实际改）：

   ```powershell
   $src = "$HOME\.dsh\plugins\dsh-ding"
   $dst = "$HOME\.dsh\profiles\desktop\node_modules\dsh-ding"
   New-Item -ItemType Directory -Force -Path (Split-Path $dst) | Out-Null
   if (Test-Path $dst) { Remove-Item $dst -Recurse -Force }
   Copy-Item $src $dst -Recurse -Force
   ```

4. **完全退出 DSH 再重新打开**（不是关窗口，要退进程）。

5. 验证：

   - 浏览器控制台（F12）出现 `[dsh-ding] client half active`
   - 设置 → 出现「任务提醒」页
   - 控制台跑 `window["dsh-ding"].preview("done")` 应立刻在右下角弹出卡片

### 方式 B：用 pnpm（会写进 lockfile，更规范）

在目标机器上：

```powershell
cd $HOME\.dsh\profiles\desktop

# <DSH> = DSH 安装目录（含 DeepSeek Harness.exe 的那一层）
$exe  = "<DSH>\DeepSeek Harness.exe"
$pnpm = "<DSH>\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.mjs"

$env:ELECTRON_RUN_AS_NODE = "1"
& $exe --expose-internals $pnpm add --save-exact "file:C:\Users\<用户名>\.dsh\plugins\dsh-ding"
```

然后同样在 `cordis.patch.yml` 追加那三行 `insert`，再重启 DSH。

> **DSH 安装目录怎么找**：任务管理器 → 找到 DeepSeek Harness 进程 → 右键「打开文件所在位置」。

### 装完必须重启

`dsh-hmr` 会监视 `cordis.patch.yml` 并尝试热重组，但**插件首次挂载**属于「新增 Loader 条目 + 新增客户端 bundle」，需要一次完整启动才会进入 `window.__DSH_BOOT__` 的浏览器模块表。实测：不重启时 `/plugins/dsh-ding/client.js` 返回 404。

---

## 三、卸载

任选其一，最后都要重启 DSH。

### 方式 A：只停用，保留文件（可随时再开）

编辑 `~/.dsh/profiles/desktop/cordis.patch.yml`，删掉这段：

```yaml
- insert:
    - id: ding
      name: dsh-ding
```

或者加 `disabled: true` 而不是删：

```yaml
- insert:
    - id: ding
      name: dsh-ding
      disabled: true
```

### 方式 B：彻底删除

```powershell
# 1. 删挂载行（手动编辑 cordis.patch.yml，删掉那三行）

# 2. 删 profile 里的副本
Remove-Item "$HOME\.dsh\profiles\desktop\node_modules\dsh-ding" -Recurse -Force

# 3. 如果当初用 pnpm 装的，再从依赖里摘掉
cd $HOME\.dsh\profiles\desktop
$env:ELECTRON_RUN_AS_NODE = "1"
& "<DSH>\DeepSeek Harness.exe" --expose-internals "<DSH>\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.mjs" remove dsh-ding

# 4. 删源码副本（可选）
Remove-Item "$HOME\.dsh\plugins\dsh-ding" -Recurse -Force
```

### 残留清理（可选）

设置真源是宿主 JSON 文档 `$DSH_HOME/storages/dsh_ding_settings.json`（domain `dsh_ding_settings`）。自定义铃声副本在 `$DSH_HOME/data/dsh-ding/sounds`（`dshPath('data','dsh-ding','sounds')` 下，按内容 sha256 命名，换文件或清除时自动删旧副本）。升级后旧版 localStorage 的键 `dsh-ding.settings.v1` 只作写穿镜像缓存，不再为真源；确认迁移成功后可在控制台执行：

```js
localStorage.removeItem("dsh-ding.settings.v1")
```

不删也无害（它只是镜像缓存）。

设置页最底部有「导入 / 导出设置」区块：可把当前设置（含自定义铃声 base64）导出为单个 `dsh-ding-settings-YYYYMMDD-HHmm.json`，或导入同样格式的文件整份覆盖（先确认、失败就地报错；宿主不可用的 localStorage 降级态也可用）。

---

## 四、改代码后怎么生效

**本机开发（link 安装）：改完直接刷新页面即可，不用重启 DSH。**

`~/.dsh/profiles/desktop/node_modules/dsh-ding` 是指向 `<插件源码目录>` 的符号链接，改源码就是改 DSH 加载的那份。

只有这几种情况才需要重启 DSH：

- 改了 `lib/index.js`（宿主进程需要重新加载路由）
- 改了 `package.json`（尤其是 `dsh.client` / `exports` / `main`）
- 改了 `cordis.patch.yml`
- 新增/删除文件（新增模块文件需要重新进入 boot graph）

**别的机器（file: 拷贝安装）：** 改了源码要重新同步，`pnpm add file:...` 会缓存副本，必须 `pnpm remove` 再 `pnpm add`，否则它说 "Already up to date" 却不更新文件。

---

## 五、跑测试

```powershell
cd <插件源码目录>
$env:ELECTRON_RUN_AS_NODE = "1"
& "<DSH>\DeepSeek Harness.exe" --expose-internals --test test/client.test.mjs test/host.test.mjs
```

也可直接用 Node.js >= 22 运行 `npm test`。预期：`pass 242` / `fail 0`。

---

## 六、没生效时按顺序排查

```powershell
$prof = "$HOME\.dsh\profiles\desktop"

# 1. 依赖写进去了吗
Select-String -Path "$prof\package.json" -Pattern "dsh-ding"

# 2. 链接/副本在不在
Get-Item "$prof\node_modules\dsh-ding" | Select-Object Name, LinkType, Target

# 3. 挂载行在不在
Select-String -Path "$prof\cordis.patch.yml" -Pattern "dsh-ding"

# 4. 客户端 bundle 路由通不通（<端口> 换成 DSH GUI 实际端口；通了 200，没通 404）
try { (Invoke-WebRequest 'http://127.0.0.1:<端口>/plugins/dsh-ding/client.js' -UseBasicParsing).StatusCode } catch { $_.Exception.Message }
```

> 第 4 步返回「需要认证」是正常的（GUI 有 token 保护）。真正的判断依据是控制台那行 `[dsh-ding] client half active`。
