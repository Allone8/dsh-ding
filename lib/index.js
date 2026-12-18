/**
 * dsh-ding — host half.
 *
 * The client half owns the toasts. This half covers the jobs a
 * sandboxed/backgrounded renderer cannot reliably do alone:
 *   1. **Bring the DSH Desktop window to the foreground** on notification click.
 *   2. **Play the reminder chime natively** so minimized/unfocused reminders
 *      still sound reliably without browser autoplay or throttling issues.
 *   3. **Show the Windows reminder toast** with an Open session button. The
 *      Desktop page runs on the dsh-app: scheme, which cannot register a
 *      Service Worker, so the host posts the WinRT toast itself.
 *
 * Why a renderer cannot do it
 * ---------------------------
 * The GUI page runs in a sandboxed renderer with context isolation, and the
 * shell's preload exposes no window-activation channel (`dshDesktop` carries
 * file actions, the browser bridge, file drag, device info, shortcuts and
 * updates — nothing that raises the window). `window.focus()` inside a
 * renderer only moves focus *within* the web contents: it never restores a
 * minimized BrowserWindow and never takes the OS foreground. That is why
 * clicking the Windows notification used to appear to do nothing — the click
 * handler ran and the session switched underneath, but the window stayed
 * minimized behind every other app.
 *
 * So the click is answered here instead: the client POSTs `/dsh-ding/focus`,
 * and this process restores and foregrounds the window. A minimized window is
 * restored with Win32; a tray-hidden one is first woken through Electron's own
 * single-instance path, because raw `SW_SHOW` leaves its renderer hidden and
 * the visible window unresponsive.
 *
 * Disciplines (same three every healthy DSH plugin follows)
 * --------------------------------------------------------
 *   1. `apply()` never throws, and every optional capability is reached
 *      through `ctx.inject` / `ctx.get` behind its own try/catch. A
 *      composition without `webServer` simply never serves the route; the
 *      plugin still loads.
 *   2. Only `node:*` builtins at module scope. `koffi` is imported lazily
 *      inside the focus call, so non-Windows hosts and hosts without the
 *      binding never pay for it and never fail on it.
 *   3. No log noise: one `console.info` at boot, and failures stay inside the
 *      route response where the client can report them.
 *
 * @module dsh-ding
 */

/** Route the client POSTs to when the user clicks a system notification. */
export const FOCUS_PATH = "/dsh-ding/focus";

/** Route the client POSTs to when playing the reminder chime via the host. */
export const SOUND_PATH = "/dsh-ding/sound";

/** Route the client POSTs to for diagnostic logging controls and log folder access. */
export const DEBUG_PATH = "/dsh-ding/debug";

/** Route the client POSTs to when it wants a native Windows reminder toast. */
export const NOTIFY_PATH = "/dsh-ding/notify";

/** Route the client POSTs to when a native toast must be taken back off the screen. */
export const DISMISS_PATH = "/dsh-ding/dismiss";

/** Route the client reads and writes its persistent settings through. */
export const SETTINGS_PATH = "/dsh-ding/settings";

/** Domain name of the host-owned settings document. */
export const SETTINGS_DOMAIN_NAME = "dsh_ding_settings";

/** Windows AppUserModelId carried by the Desktop shortcut. */
const WINDOWS_TOAST_APP_ID = "electron.app.DeepSeek Harness";
/** Fresh script per toast; the Desktop renderer uses Chinese text that needs a BOM. */
const WINDOWS_TOAST_SCRIPT_NAME = "windows-toast.ps1";
/** A toast launch must fail fast enough for the client to fall back. */
const WINDOWS_TOAST_WAIT_MS = 4000;
/**
 * How long a native toast may stay on screen when the client asks for no
 * auto-dismiss (the "until dismissed" choice), and the floor applied to a
 * duration that arrives missing or nonsensical.
 *
 * Windows offers no API that changes a card's own display time, and
 * `scenario="reminder"` is documented to stay until dismissed, so the host
 * enforces the dwell time itself: it removes the card by tag when the time is
 * up. `ToastNotification.ExpirationTime` was measured NOT to hide a live
 * banner, and `History.Remove` was measured to remove it immediately (and to
 * leave the notification centre entry gone too).
 */
const WINDOWS_TOAST_MAX_LIFETIME_MS = 24 * 60 * 60 * 1000;
/** Shortest dwell the host accepts, so a 0 cannot flash-and-vanish a card. */
const WINDOWS_TOAST_MIN_DWELL_MS = 1000;
/**
 * Dwell used when a request carries no lifetime at all.
 *
 * A page still running a cached bundle from before this change sends no
 * lifetime, and it cannot retract a card either. Falling back to the product
 * default keeps that stale page's cards bounded instead of permanent.
 */
const WINDOWS_TOAST_DEFAULT_DWELL_MS = 8000;
/** Tag length the toast platform accepts (Creators Update and later). */
const WINDOWS_TOAST_TAG_LIMIT = 64;
/** Group every card this plugin shows shares, so a stale one can be swept. */
const WINDOWS_TOAST_GROUP = "dsh-ding";
/** Prefix for host-minted tags (short: the platform caps tags at 64 chars). */
const PACKAGE_TAG_PREFIX = "dsh-ding:auto-";


/** Stable Cordis function-plugin name. */
export const name = "ding";

/**
 * No *required* service: the route is mounted through `ctx.inject` so a shell
 * that ships no web server still loads this plugin instead of leaving its
 * fiber pending forever.
 */
export const inject = [];

/** `SW_RESTORE`: un-minimize and activate. */
const SW_RESTORE = 9;
/** `SW_SHOW`: last-resort un-hide when the Electron wake path is unavailable. */
const SW_SHOW = 5;
/** `PROCESS_QUERY_LIMITED_INFORMATION`: read a process image path. */
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
/** `VK_MENU` (Alt): the synthetic keypress that re-arms foreground rights. */
const VK_MENU = 18;
/** `KEYEVENTF_KEYUP`. */
const KEYEVENTF_KEYUP = 2;
/** The Chromium window class every Electron top-level window uses. */
const ELECTRON_WINDOW_CLASS = "Chrome_WidgetWin_1";
/** Upper bound on a window title / class name, in UTF-16 code units. */
const WINDOW_TEXT_CAPACITY = 256;
/** Upper bound on a process image path, in UTF-16 code units. */
const IMAGE_PATH_CAPACITY = 512;
/** How long a silent second-instance launch may take before it is treated as launched-but-slow. */
const HIDDEN_WAKE_TIMEOUT_MS = 1500;
/** `PlaySoundW` flags: play from file path, asynchronously, no system default fallback. */
const SND_ASYNC = 0x0001;
const SND_NODEFAULT = 0x0002;
const SND_FILENAME = 0x00020000;
/** PCM WAV parameters and musical chime patterns (matching the client chime). */
const CHIME_SAMPLE_RATE = 44100;
const CHIME_ATTACK_SEC = 0.012;
const CHIME_RELEASE_TAIL_SEC = 0.004;
const CHIME_TAIL_SEC = 0.05;
const CHIME_PEAK_AMPLITUDE = 0.14;
const CHIME_PATTERNS = {
  done: [
    [987.77, 0.0, 0.11],
    [1318.51, 0.13, 0.18]
  ],
  ask: [
    [880.0, 0.0, 0.09],
    [1108.73, 0.13, 0.09],
    [880.0, 0.26, 0.11]
  ]
};
const MAX_SOUND_BODY_BYTES = 4096;
const MAX_DEBUG_BODY_BYTES = 16384;
/** Diagnostic logs are kept for this many calendar days by default. */
const DEFAULT_DEBUG_RETENTION_DAYS = 7;
/** Daily log files this plugin owns: `dsh-ding-YYYY-MM-DD.log`. */
const DEBUG_LOG_NAME = /^dsh-ding-(\d{4})-(\d{2})-(\d{2})\.log$/;
/** One calendar day in milliseconds, for UTC date arithmetic. */
const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;
const winmmCache = new WeakMap();
const wavBufferCache = new Map();
let debugEnabledState = null;
let debugRetentionDaysState = null;

/* ------------------------------------------------------------------ *
 * koffi resolution
 * ------------------------------------------------------------------ */

/**
 * Load koffi from whichever runtime carries it.
 *
 * This plugin lives outside `app.asar`, so a bare `import("koffi")` cannot
 * resolve the copy the Desktop ships *inside* the archive. That copy is located
 * from `process.execPath`, which in the Host process **is** the Electron
 * executable.
 *
 * @returns the koffi binding, or null when no copy is reachable.
 */
async function loadKoffi() {
  try {
    const module = await import("koffi");
    const resolved = module.default ?? module;
    if (resolved) return resolved;
  } catch {
    /* not resolvable from the profile: try the Desktop runtime below */
  }
  try {
    const { createRequire } = await import("node:module");
    const { dirname, join } = await import("node:path");
    const runtime = join(dirname(process.execPath), "resources", "app.asar", "dsh");
    const require = createRequire(join(runtime, "package.json"));
    return require("koffi");
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * Win32 bindings
 * ------------------------------------------------------------------ */

/**
 * Read a UTF-16LE, NUL-terminated buffer koffi wrote into.
 *
 * @param buffer - raw bytes from an `_Out_ uint16 *` parameter.
 * @returns the decoded text, cut at the first NUL.
 */
function readUtf16(buffer) {
  let end = 0;
  while (end + 1 < buffer.length && buffer.readUInt16LE(end) !== 0) end += 2;
  return buffer.subarray(0, end).toString("utf16le");
}

/**
 * Normalize a window handle koffi returned to a comparable primitive.
 *
 * koffi hands back a BigInt for a `void *` return, and may hand back null for a
 * failed call; comparing the raw values directly would miss the null case.
 *
 * @param handle - value returned by a `void *` Win32 call.
 * @returns the handle as a BigInt, or 0n for "no window".
 */
function toHandle(handle) {
  if (handle === null || handle === undefined) return 0n;
  try {
    return BigInt(handle);
  } catch {
    return 0n;
  }
}

/**
 * Bind the Win32 surface this module needs.
 *
 * Every binding is kept in a plain object: `koffi.func()` **returns** the
 * callable and does not attach it to the loaded library object, so a discarded
 * return value leaves an unusable `user32.X`.
 *
 * @param koffi - loaded koffi binding.
 * @returns the bound functions, or null when a symbol is missing.
 */
function bindWin32(koffi) {
  try {
    const user32 = koffi.load("user32.dll");
    const kernel32 = koffi.load("kernel32.dll");
    let isHungAppWindow = null;
    try {
      isHungAppWindow = user32.func("__stdcall", "IsHungAppWindow", "int", ["void *"]);
    } catch {
      /* optional diagnostic helper */
    }
    return {
      koffi,
      isHungAppWindow,
      enumWindows: user32.func("__stdcall", "EnumWindows", "int", ["void *", "intptr"]),
      getWindowThreadProcessId: user32.func("__stdcall", "GetWindowThreadProcessId", "uint32", [
        "void *",
        "_Out_ uint32 *"
      ]),
      getClassNameW: user32.func("__stdcall", "GetClassNameW", "int", ["void *", "void *", "int"]),
      getWindowTextW: user32.func("__stdcall", "GetWindowTextW", "int", ["void *", "void *", "int"]),
      isWindowVisible: user32.func("__stdcall", "IsWindowVisible", "int", ["void *"]),
      isIconic: user32.func("__stdcall", "IsIconic", "int", ["void *"]),
      showWindow: user32.func("__stdcall", "ShowWindow", "int", ["void *", "int"]),
      bringWindowToTop: user32.func("__stdcall", "BringWindowToTop", "int", ["void *"]),
      setForegroundWindow: user32.func("__stdcall", "SetForegroundWindow", "int", ["void *"]),
      getForegroundWindow: user32.func("__stdcall", "GetForegroundWindow", "void *", []),
      attachThreadInput: user32.func("__stdcall", "AttachThreadInput", "int", ["uint32", "uint32", "int"]),
      keybdEvent: user32.func("__stdcall", "keybd_event", "void", ["uint8", "uint8", "uint32", "uintptr"]),
      getCurrentThreadId: kernel32.func("__stdcall", "GetCurrentThreadId", "uint32", []),
      openProcess: kernel32.func("__stdcall", "OpenProcess", "void *", ["uint32", "int", "uint32"]),
      queryFullProcessImageNameW: kernel32.func("__stdcall", "QueryFullProcessImageNameW", "int", [
        "void *",
        "uint32",
        "void *",
        "_Inout_ uint32 *"
      ]),
      closeHandle: kernel32.func("__stdcall", "CloseHandle", "int", ["void *"])
    };
  } catch {
    return null;
  }
}

/**
 * Resolve the image path of one process.
 *
 * @param api - bound Win32 surface.
 * @param pid - target process id.
 * @returns the lowercased absolute image path, or null when unreadable.
 */
function imagePathOf(api, pid) {
  let handle = null;
  try {
    handle = api.openProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if (!handle) return null;
    const buffer = Buffer.alloc(IMAGE_PATH_CAPACITY * 2);
    const size = [IMAGE_PATH_CAPACITY];
    if (!api.queryFullProcessImageNameW(handle, 0, buffer, size)) return null;
    return readUtf16(buffer).toLowerCase();
  } catch {
    return null;
  } finally {
    if (handle) {
      try {
        api.closeHandle(handle);
      } catch {
        /* the handle is already gone */
      }
    }
  }
}

/**
 * Find this application's main window.
 *
 * The match is exact rather than heuristic: a top-level window whose class is
 * Chromium's and whose owning process runs the *same executable image as this
 * process*. That cannot pick up another Electron app, and it needs no
 * knowledge of the window title or of the shell's internals.
 *
 * Hidden windows stay candidates: hiding to the system tray removes the
 * window's visibility without destroying it, and a tray-hidden workspace is
 * exactly the state where a notification click must bring the app back.
 *
 * @param api - bound Win32 surface.
 * @returns the window handle as a BigInt, or 0n when nothing matched.
 */
/** Cached `EnumWindows` callback prototypes, one per koffi module instance. */
const callbackProtoCache = new WeakMap();

/**
 * The `EnumWindows` callback prototype for one koffi instance.
 *
 * `koffi.proto()` registers the type by NAME in the module's global type
 * registry: a second registration throws "Duplicate type name", so before
 * this cache the first raise after a host restart worked and every later one
 * failed as "enumeration-failed".
 *
 * @param koffi - loaded koffi binding.
 * @returns the shared callback prototype.
 */
function enumWindowsCallbackProto(koffi) {
  let proto = callbackProtoCache.get(koffi);
  if (proto === undefined) {
    proto = koffi.proto("int __stdcall DshDingEnumWindowsProc(void *hwnd, intptr lparam)");
    callbackProtoCache.set(koffi, proto);
  }
  return proto;
}

function findAppWindow(api, debugCandidates) {
  const selfImage = String(process.execPath).toLowerCase();
  const proto = enumWindowsCallbackProto(api.koffi);
  /** @type {{ hwnd: bigint, titled: boolean, visible: boolean }[]} */
  const candidates = [];
  const callback = api.koffi.register((hwnd) => {
    try {
      const pidOut = [0];
      api.getWindowThreadProcessId(hwnd, pidOut);
      if (pidOut[0] === 0 || pidOut[0] === process.pid) return 1;
      const classBuffer = Buffer.alloc(WINDOW_TEXT_CAPACITY * 2);
      if (api.getClassNameW(hwnd, classBuffer, WINDOW_TEXT_CAPACITY) <= 0) return 1;
      if (readUtf16(classBuffer) !== ELECTRON_WINDOW_CLASS) return 1;
      if (imagePathOf(api, pidOut[0]) !== selfImage) return 1;
      const titleBuffer = Buffer.alloc(WINDOW_TEXT_CAPACITY * 2);
      const titleLength = api.getWindowTextW(hwnd, titleBuffer, WINDOW_TEXT_CAPACITY);
      const handle = toHandle(hwnd);
      const visible = api.isWindowVisible(hwnd) !== 0;
      candidates.push({
        hwnd: handle,
        titled: titleLength > 0,
        visible
      });
      if (Array.isArray(debugCandidates)) {
        debugCandidates.push({
          hwnd: String(handle),
          pid: pidOut[0],
          titled: titleLength > 0,
          visible,
          iconic: api.isIconic(hwnd) !== 0,
          title: readUtf16(titleBuffer).slice(0, 80)
        });
      }
    } catch {
      /* one unreadable window never stops the enumeration */
    }
    return 1;
  }, api.koffi.pointer(proto));
  try {
    api.enumWindows(callback, 0);
  } finally {
    try {
      api.koffi.unregister(callback);
    } catch {
      /* the callback registry is already gone */
    }
  }
  /* a titled window is the workspace; an untitled one is Chromium's helper.
   * Rank titled first (the workspace beats any helper), then visible (the
   * on-screen workspace beats a tray-hidden one), so a workspace hidden to
   * the tray still wins over an untitled visible helper window. */
  const ranked = candidates
    .slice()
    .sort((a, b) => Number(b.titled) - Number(a.titled) || Number(b.visible) - Number(a.visible));
  return ranked[0]?.hwnd ?? 0n;
}

/* ------------------------------------------------------------------ *
 * focus
 * ------------------------------------------------------------------ */

/**
 * Bring a hidden or minimized window back on screen before foregrounding it.
 *
 * A window hidden to the system tray is neither minimized nor visible:
 * `SW_RESTORE` alone only un-minimizes, and `SetForegroundWindow` never
 * un-hides a window. This is only the last-resort path for that case: callers
 * must prefer {@link wakeHiddenWindow}, because `SW_SHOW` makes the HWND
 * visible without telling Electron's renderer it was shown again.
 *
 * @param api - bound Win32 surface.
 * @param hwnd - the window handle.
 * @returns what was done: "restored" | "shown" | "already-visible".
 */
function revealWindow(api, hwnd) {
  if (api.isIconic(hwnd)) {
    api.showWindow(hwnd, SW_RESTORE);
    return "restored";
  }
  if (api.isWindowVisible(hwnd) === 0) {
    api.showWindow(hwnd, SW_SHOW);
    return "shown";
  }
  return "already-visible";
}

/**
 * Ask the already-running Desktop shell to show its window through Electron
 * instead of raw Win32.
 *
 * A window hidden with `win.hide()` (the system-tray path) has no icon and is
 * not minimized; Electron remembers it as invisible. Calling
 * `ShowWindow(SW_SHOW)` from this process makes the native HWND visible, but
 * Chromium never receives `WebContents::WasShown()`, so the page stays in
 * `document.visibilityState === "hidden"`: it shows its last frame and ignores
 * clicks until the tray icon is clicked. That is exactly the "window opens but
 * is frozen" report.
 *
 * The Desktop shell owns the correct path: a second launch of the executable
 * loses the single-instance lock, and the owner receives `second-instance`
 * and runs `focusPrimaryWindow()` → `window.restore()` + `window.show()` +
 * `window.focus()`. Launching one extra copy is therefore the same operation
 * as a tray click; the copy exits on the instance lock in about half a second.
 *
 * `ELECTRON_RUN_AS_NODE` must be removed from the child environment: this Host
 * itself is an Electron Node-mode child, and inheriting that flag would make
 * the second launch a plain Node process instead of the Desktop shell.
 *
 * @param options - optional test/runtime overrides.
 * @returns true when the extra launch was started and settled without an error.
 */
export async function wakeHiddenWindow(options = {}) {
  if ((options.platform ?? process.platform) !== "win32") return false;
  const execPath = options.execPath ?? process.execPath;
  if (!execPath) return false;
  let spawnFn = options.spawn;
  if (typeof spawnFn !== "function") {
    try {
      const childProcess = await import("node:child_process");
      spawnFn = childProcess.spawn;
    } catch {
      return false;
    }
  }
  const env = { ...(options.env ?? process.env) };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  return await new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      resolve(value);
    };
    try {
      const child = spawnFn(execPath, [], {
        env,
        stdio: "ignore",
        windowsHide: true
      });
      timer = setTimeout(() => finish(true), options.timeoutMs ?? HIDDEN_WAKE_TIMEOUT_MS);
      if (timer && typeof timer.unref === "function") timer.unref();
      child.once("exit", () => finish(true));
      child.once("error", () => finish(false));
    } catch {
      finish(false);
    }
  });
}

/**
 * Restore and foreground the DSH Desktop window.
 *
 * The sequence mirrors what a user's own click does, which is what Windows
 * requires before it grants foreground rights to a background process:
 * un-minimize or un-hide (the tray case), attach to the foreground thread's
 * input queue, nudge the Alt key (the OS reads it as user intent), then raise
 * and activate.
 *
 * A tray-hidden window must go through {@link wakeHiddenWindow} first; raw
 * `SW_SHOW` leaves its renderer hidden and the visible window unresponsive.
 * A minimized or merely covered window still uses the fast Win32 path.
 *
 * Every step is best effort and independent, and the returned reason says how
 * far it got.
 *
 * @param deps - optional test/runtime overrides.
 * @returns `{ focused, reason }` — never throws.
 */
export async function focusDesktopWindow(deps = {}) {
  const startedAt = Date.now();
  const platform = deps.platform ?? process.platform;
  const logging = await (deps.isDebugEnabled ?? isDebugEnabled)();
  if (platform !== "win32") return { focused: false, reason: "unsupported-platform" };
  let api = deps.api ?? null;
  if (api === null) {
    const koffi = await (deps.loadKoffi ?? loadKoffi)();
    if (koffi === null) {
      if (logging) await appendDebugLog("host", "focus-end", { focused: false, reason: "koffi-unavailable" });
      return { focused: false, reason: "koffi-unavailable" };
    }
    api = (deps.bindWin32 ?? bindWin32)(koffi);
    if (api === null) {
      if (logging) await appendDebugLog("host", "focus-end", { focused: false, reason: "win32-bindings-unavailable" });
      return { focused: false, reason: "win32-bindings-unavailable" };
    }
  }
  const debugCandidates = logging ? [] : null;
  let hwnd = deps.hwnd ?? 0n;
  if (deps.hwnd === undefined) {
    try {
      hwnd = (deps.findAppWindow ?? findAppWindow)(api, debugCandidates);
    } catch {
      if (logging) await appendDebugLog("host", "focus-end", { focused: false, reason: "enumeration-failed" });
      return { focused: false, reason: "enumeration-failed" };
    }
  }
  if (hwnd === 0n) {
    if (logging) {
      await appendDebugLog("host", "focus-end", {
        focused: false,
        reason: "window-not-found",
        candidates: debugCandidates
      });
    }
    return { focused: false, reason: "window-not-found" };
  }
  try {
    const beforeVisible = api.isWindowVisible(hwnd) !== 0;
    const beforeIconic = api.isIconic(hwnd) !== 0;
    const beforeHung = typeof api.isHungAppWindow === "function" ? api.isHungAppWindow(hwnd) !== 0 : null;
    let revealAction;
    let wakeAttempted = false;
    let woke = false;
    if (!beforeVisible) {
      wakeAttempted = true;
      woke = await (deps.wakeHiddenWindow ?? wakeHiddenWindow)({
        platform,
        execPath: deps.execPath,
        env: deps.env
      });
      /* Electron's own show is the only path that makes the renderer visible.
       * If the extra launch failed, fall back to SW_SHOW: the window may still
       * be unrepaired, but that is better than staying completely hidden. */
      revealAction = woke && api.isWindowVisible(hwnd) !== 0 ? "awakened" : revealWindow(api, hwnd);
    } else {
      revealAction = revealWindow(api, hwnd);
    }
    const foreground = toHandle(api.getForegroundWindow());
    let attachInfo = null;
    let bringRet = null;
    let fgStepRet = null;
    if (foreground !== hwnd) {
      const pidOut = [0];
      const currentThread = api.getCurrentThreadId();
      const foregroundThread = foreground === 0n ? 0 : api.getWindowThreadProcessId(foreground, pidOut);
      const targetThread = api.getWindowThreadProcessId(hwnd, pidOut);
      const attached = [];
      try {
        const fgAttached =
          foregroundThread !== 0 ? Boolean(api.attachThreadInput(currentThread, foregroundThread, 1)) : false;
        if (fgAttached) attached.push(foregroundThread);
        const targetAttached =
          targetThread !== 0 ? Boolean(api.attachThreadInput(currentThread, targetThread, 1)) : false;
        if (targetAttached) attached.push(targetThread);
        attachInfo = { currentThread, foregroundThread, targetThread, fgAttached, targetAttached };
        api.keybdEvent(VK_MENU, 0, 0, 0);
        api.keybdEvent(VK_MENU, 0, KEYEVENTF_KEYUP, 0);
        bringRet = api.bringWindowToTop(hwnd);
        fgStepRet = api.setForegroundWindow(hwnd);
      } finally {
        for (const thread of attached) {
          try {
            api.attachThreadInput(currentThread, thread, 0);
          } catch {
            /* detaching is best effort */
          }
        }
      }
    }
    const raised = api.setForegroundWindow(hwnd);
    const afterForeground = toHandle(api.getForegroundWindow());
    const focused = afterForeground === hwnd;
    const reason = focused ? "focused" : raised ? "raised" : "refused";
    if (logging) {
      await appendDebugLog("host", "focus-end", {
        hwnd: String(hwnd),
        focused,
        reason,
        revealAction,
        wakeAttempted,
        woke,
        beforeVisible,
        beforeIconic,
        beforeHung,
        afterVisible: api.isWindowVisible(hwnd) !== 0,
        afterIconic: api.isIconic(hwnd) !== 0,
        afterHung: typeof api.isHungAppWindow === "function" ? api.isHungAppWindow(hwnd) !== 0 : null,
        beforeForeground: String(foreground),
        afterForeground: String(afterForeground),
        attachInfo,
        bringRet,
        fgStepRet,
        raised,
        elapsedMs: Date.now() - startedAt,
        candidates: debugCandidates
      });
    }
    return { focused, reason };
  } catch {
    if (logging) {
      await appendDebugLog("host", "focus-end", {
        hwnd: String(hwnd),
        focused: false,
        reason: "activation-failed",
        elapsedMs: Date.now() - startedAt
      });
    }
    return { focused: false, reason: "activation-failed" };
  }
}

/* ------------------------------------------------------------------ *
 * native chime playback
 * ------------------------------------------------------------------ */

/**
 * Bind Win32 multimedia audio (`winmm.dll!PlaySoundW`).
 *
 * Cached per koffi module instance via WeakMap so repeated chimes avoid
 * re-registering callables while keeping unit test doubles isolated.
 *
 * @param koffi - loaded koffi binding.
 * @returns `{ playSoundW }` or null when unavailable.
 */
function bindWinmm(koffi) {
  if (!koffi || typeof koffi.load !== "function") return null;
  if (winmmCache.has(koffi)) return winmmCache.get(koffi);
  try {
    const winmm = koffi.load("winmm.dll");
    const bound = {
      playSoundW: winmm.func("__stdcall", "PlaySoundW", "int", ["const uint16 *", "void *", "uint32"])
    };
    winmmCache.set(koffi, bound);
    return bound;
  } catch {
    return null;
  }
}

/**
 * Synthesize a 16-bit mono 44.1kHz PCM WAV buffer for one chime kind.
 *
 * @param kind - `"done"` or `"ask"`.
 * @returns valid RIFF/WAVE Buffer.
 */
function buildChimeWav(kind) {
  const normalized = kind === "ask" ? "ask" : "done";
  const cached = wavBufferCache.get(normalized);
  if (cached) return cached;

  const pattern = CHIME_PATTERNS[normalized];
  let maxEndSec = 0;
  for (const [, startSec, durationSec] of pattern) {
    if (startSec + durationSec > maxEndSec) maxEndSec = startSec + durationSec;
  }
  const totalSamples = Math.max(1, Math.ceil((maxEndSec + CHIME_TAIL_SEC) * CHIME_SAMPLE_RATE));
  const mixed = new Float64Array(totalSamples);

  for (const [freq, startSec, durationSec] of pattern) {
    const startSample = Math.max(0, Math.floor(startSec * CHIME_SAMPLE_RATE));
    const endSample = Math.min(totalSamples, Math.ceil((startSec + durationSec) * CHIME_SAMPLE_RATE));
    const attackSec = Math.min(CHIME_ATTACK_SEC, durationSec * 0.3);
    const decaySpan = Math.max(0.001, durationSec - attackSec);

    for (let i = startSample; i < endSample; i++) {
      const localSec = (i - startSample) / CHIME_SAMPLE_RATE;
      let env;
      if (localSec < attackSec) {
        env = 0.5 * (1 - Math.cos(Math.PI * (localSec / attackSec)));
      } else {
        env = Math.pow(0.001, (localSec - attackSec) / decaySpan);
        if (localSec > durationSec - CHIME_RELEASE_TAIL_SEC) {
          const tailProgress = Math.max(0, (durationSec - localSec) / CHIME_RELEASE_TAIL_SEC);
          env *= 0.5 * (1 - Math.cos(Math.PI * tailProgress));
        }
      }
      mixed[i] += Math.sin(2 * Math.PI * freq * localSec) * CHIME_PEAK_AMPLITUDE * env;
    }
  }

  const dataBytes = totalSamples * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write("WAVE", 8, "ascii");
  wav.write("fmt ", 12, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(CHIME_SAMPLE_RATE, 24);
  wav.writeUInt32LE(CHIME_SAMPLE_RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < totalSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, mixed[i]));
    wav.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }

  wavBufferCache.set(normalized, wav);
  return wav;
}

/**
 * Pick an absolute writable directory for cached chime WAV files.
 *
 * `os.tmpdir()` can resolve to a relative `undefined\temp` when `TEMP`/`TMP`
 * are absent from a stripped process environment, so every candidate must be
 * absolute before use.
 *
 * @returns absolute cache directory path, or null when none is writable.
 */
async function resolveSoundCacheDir() {
  const { existsSync, mkdirSync } = await import("node:fs");
  const { homedir, tmpdir } = await import("node:os");
  const { isAbsolute, join } = await import("node:path");

  let osTmp = "";
  try {
    osTmp = tmpdir();
  } catch {
    osTmp = "";
  }
  const home = homedir();
  const candidates = [
    process.env.TEMP,
    process.env.TMP,
    process.env.TMPDIR,
    osTmp,
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Temp") : "",
    process.platform === "win32" && home ? join(home, "AppData", "Local", "Temp") : "",
    home ? join(home, ".dsh", "cache") : ""
  ];
  for (const base of candidates) {
    if (!base || !isAbsolute(base)) continue;
    const target = join(base, "dsh-ding");
    try {
      if (!existsSync(target)) mkdirSync(target, { recursive: true });
      return target;
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

/**
 * Ensure the cached WAV file for `kind` exists on disk with its exact bytes.
 *
 * Uses write-to-temp + rename so Windows `PlaySoundW(..., SND_ASYNC)` never
 * reads a half-written file.
 *
 * @param kind - `"done"` or `"ask"`.
 * @param customDir - optional directory override (primarily for tests).
 * @returns path to the WAV file, or null when caching failed.
 */
async function ensureChimeWav(kind, customDir) {
  const normalized = kind === "ask" ? "ask" : "done";
  const dir = customDir ?? (await resolveSoundCacheDir());
  if (!dir) return null;
  const { existsSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const wav = buildChimeWav(normalized);
  const filePath = join(dir, `dsh-ding-${normalized}-v1.wav`);
  try {
    if (existsSync(filePath) && statSync(filePath).size === wav.length) {
      return filePath;
    }
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const tmpPath = join(dir, `dsh-ding-${normalized}-${process.pid}-${Date.now()}.tmp`);
    try {
      writeFileSync(tmpPath, wav);
      renameSync(tmpPath, filePath);
      return filePath;
    } catch (error) {
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        /* best effort */
      }
      /* another concurrent writer may have finished first */
      if (existsSync(filePath) && statSync(filePath).size === wav.length) {
        return filePath;
      }
      throw error;
    }
  } catch {
    return null;
  }
}

/**
 * Play the reminder chime directly from the host process.
 *
 * On Windows, plays via `winmm.dll!PlaySoundW` using `SND_FILENAME | SND_ASYNC`,
 * so minimized/backgrounded windows and un-clicked sessions always sound.
 * On macOS, falls back to `/usr/bin/afplay`. Other platforms report
 * `played: false` so the client falls back to browser WebAudio.
 *
 * @param kind - `"done"` or `"ask"`.
 * @param deps - optional test doubles (`platform`, `cacheDir`, `winmm`).
 * @returns `{ played, backend, reason }` — never throws.
 */
export async function playChimeSound(kind, deps = {}) {
  const normalized = kind === "ask" ? "ask" : "done";
  const platform = deps.platform ?? process.platform;

  if (platform === "win32") {
    let api = deps.winmm;
    if (api === undefined) {
      const koffi = await loadKoffi();
      if (koffi === null) return { played: false, backend: "none", reason: "koffi-unavailable" };
      api = bindWinmm(koffi);
    }
    if (!api || typeof api.playSoundW !== "function") {
      return { played: false, backend: "none", reason: "winmm-unavailable" };
    }
    const wavPath = await ensureChimeWav(normalized, deps.cacheDir);
    if (!wavPath) return { played: false, backend: "none", reason: "wav-write-failed" };
    try {
      const ok = api.playSoundW(Buffer.from(wavPath + "\0", "utf16le"), null, SND_FILENAME | SND_ASYNC | SND_NODEFAULT);
      return {
        played: Boolean(ok),
        backend: "winmm",
        reason: ok ? "played" : "playsound-failed"
      };
    } catch {
      return { played: false, backend: "none", reason: "playsound-failed" };
    }
  }

  if (platform === "darwin") {
    const afplayPath = deps.afplayPath ?? "/usr/bin/afplay";
    const { existsSync } = await import("node:fs");
    if (!existsSync(afplayPath)) {
      return { played: false, backend: "none", reason: "afplay-unavailable" };
    }
    const wavPath = await ensureChimeWav(normalized, deps.cacheDir);
    if (!wavPath) return { played: false, backend: "none", reason: "wav-write-failed" };
    try {
      const { spawn } = await import("node:child_process");
      const child = spawn(afplayPath, [wavPath], { detached: true, stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
      return { played: true, backend: "afplay", reason: "played" };
    } catch {
      return { played: false, backend: "none", reason: "afplay-failed" };
    }
  }

  return { played: false, backend: "none", reason: "unsupported-platform" };
}

/* ------------------------------------------------------------------ *
 * route
 * ------------------------------------------------------------------ */

/**
 * Resolve the Connection service from whichever context exposes it.
 *
 * A real Cordis child context inherits `get`, but a composition may hand the
 * route a narrower scope, so both are consulted before giving up.
 *
 * @param scoped - the context the route was mounted in.
 * @param owner - the context `apply()` received.
 * @returns the Connection service, or undefined when none is mounted.
 */
function resolveConnection(scoped, owner) {
  for (const scope of [scoped, owner]) {
    try {
      if (scope && typeof scope.get === "function") {
        const found = scope.get("connection");
        if (found) return found;
      }
    } catch {
      /* a context without that service is a normal composition */
    }
  }
  return undefined;
}

/**
 * Write a JSON response without letting a broken socket throw.
 *
 * @param response - Node response.
 * @param status - HTTP status code.
 * @param body - JSON-serializable payload.
 */
function sendJson(response, status, body) {
  try {
    const payload = JSON.stringify(body);
    response.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "content-length": Buffer.byteLength(payload)
    });
    response.end(payload);
  } catch {
    /* the socket is already gone */
  }
}

/**
 * Enforce POST method and optional Connection trust fence before handling.
 *
 * @param lookupConnection - resolver for the optional Connection trust fence.
 * @param request - Node request.
 * @param response - Node response.
 * @returns true when the request may proceed; false once an error was sent.
 */
function gatePost(lookupConnection, request, response) {
  if (request.method !== "POST") {
    try {
      response.setHeader("allow", "POST");
    } catch {
      /* headers already sent */
    }
    sendJson(response, 405, { ok: false, reason: "method-not-allowed" });
    return false;
  }
  /* The same fence the shell's own routes use: a browser-session request
   * passes, a script that cannot present the cookie is refused. Compositions
   * that mount no Connection service stay allowed. */
  try {
    const connection = lookupConnection();
    if (connection && typeof connection.requestRejection === "function") {
      const rejection = connection.requestRejection(request);
      if (rejection !== undefined) {
        sendJson(response, rejection, { ok: false, reason: "unauthorized" });
        return false;
      }
    }
  } catch {
    /* a fence that cannot answer never blocks the route */
  }
  return true;
}

/**
 * Read an optional bounded JSON request body.
 *
 * @param request - Node IncomingMessage.
 * @param maxBytes - byte limit before rejecting oversized payloads.
 * @returns `{ ok: true, data }` or `{ ok: false, reason }`.
 */
async function readJsonBody(request, maxBytes = MAX_SOUND_BODY_BYTES) {
  return await new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        done({ ok: false, reason: "body-too-large" });
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) {
        done({ ok: true, data: {} });
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          done({ ok: false, reason: "invalid-body" });
          return;
        }
        done({ ok: true, data: parsed });
      } catch {
        done({ ok: false, reason: "invalid-body" });
      }
    });
    request.on("error", () => {
      done({ ok: false, reason: "read-failed" });
    });
  });
}

/**
 * Answer one focus request.
 *
 * @param lookupConnection - resolver for the optional Connection trust fence.
 * @param request - Node request.
 * @param response - Node response.
 * @returns completion once the response is written.
 */
async function handleFocus(lookupConnection, request, response) {
  if (!gatePost(lookupConnection, request, response)) return;
  const outcome = await focusDesktopWindow();
  sendJson(response, 200, { ok: outcome.focused, ...outcome });
}

/**
 * Escape a value for the small XML document the WinRT toast API accepts.
 *
 * @param value - untrusted title, body or button label.
 * @returns XML-safe text.
 */
function escapeXml(value) {
  return String(value).replace(/[&<>'"]/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case "'":
        return "&apos;";
      default:
        return "&quot;";
    }
  });
}

/**
 * Build the Windows reminder toast XML.
 *
 * "reminder" keeps the card on screen until it is dismissed, and it requires
 * at least one action button; that button is what replaces Chromium's
 * automatic Close button with an action useful to the user.
 *
 * @param payload - title, body and action text.
 * @returns toast XML.
 */
function buildWindowsToastXml(payload) {
  const title = escapeXml(payload.title);
  const body = escapeXml(payload.body);
  const action = escapeXml(payload.action || "打开会话");
  return `<toast scenario="reminder" activationType="protocol" launch="dsh://open">
  <visual>
    <binding template="ToastGeneric">
      <text>${title}</text>
      <text>${body}</text>
    </binding>
  </visual>
  <actions>
    <action content="${action}" activationType="protocol" arguments="dsh://open"/>
  </actions>
  <audio silent="true"/>
</toast>`;
}

/**
 * Build a self-contained PowerShell script for one toast.
 *
 * The script is written with a BOM because Windows PowerShell 5 reads
 * non-BOM UTF-8 as ANSI and would corrupt Chinese notification copy.
 *
 * Tag and Group are the card's primary key: they are what lets the host take
 * this exact card back off the screen later, and they must be assigned at
 * Show time because the platform has no "find my card" lookup.
 *
 * @param xml - toast XML.
 * @param tag - this card's primary key (validated by the caller).
 * @returns PowerShell source.
 */
function buildWindowsToastScript(xml, tag) {
  return `$ErrorActionPreference = 'Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType=WindowsRuntime] | Out-Null
$xml = @'
${xml}
'@
$doc = New-Object Windows.Data.Xml.Dom.XmlDocument
$doc.LoadXml($xml)
$toast = New-Object Windows.UI.Notifications.ToastNotification $doc
$toast.Tag = '${tag}'
$toast.Group = '${WINDOWS_TOAST_GROUP}'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${WINDOWS_TOAST_APP_ID}').Show($toast)
`;
}

/**
 * Build a self-contained PowerShell script that takes one card off the screen.
 *
 * `History.Remove` is measured to drop the live banner immediately and to
 * leave nothing behind in the notification centre. `ExpirationTime` is NOT a
 * substitute: a card given a six-second expiry was still on screen minutes
 * later, so expiry alone cannot implement "stay for N seconds".
 *
 * @param tag - the card's primary key, as handed to Show.
 * @returns PowerShell source.
 */
function buildWindowsToastRemoveScript(tag) {
  return `$ErrorActionPreference = 'Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] | Out-Null
[Windows.UI.Notifications.ToastNotificationManager]::History.Remove('${tag}', '${WINDOWS_TOAST_GROUP}', '${WINDOWS_TOAST_APP_ID}')
`;
}

/**
 * Validate a toast tag before it is interpolated into a PowerShell script.
 *
 * @param value - candidate tag.
 * @returns the tag, or null when it could not be one of ours.
 */
function normalizeToastTag(value) {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > WINDOWS_TOAST_TAG_LIMIT) return null;
  if (!/^[A-Za-z0-9:_-]+$/.test(value)) return null;
  return value;
}

let autoToastSeq = 0;

/**
 * Mint a tag for a request that arrived without one.
 *
 * A page still running an older cached bundle knows nothing about tags. Its
 * reminders must still work — and must still be taken down on time — so the
 * host gives the card a key of its own instead of refusing the request.
 *
 * @returns a short, collision-free tag.
 */
function mintToastTag() {
  autoToastSeq = (autoToastSeq + 1) % 1_000_000;
  return `${PACKAGE_TAG_PREFIX}${Date.now().toString(36)}-${autoToastSeq.toString(36)}`;
}

/**
 * Run one generated PowerShell helper to completion.
 *
 * @param source - PowerShell source (written with a BOM: Windows PowerShell 5
 *   reads non-BOM UTF-8 as ANSI and would corrupt Chinese copy).
 * @param options - `{ deps, dir, timeoutMs, name }`.
 * @returns `{ ok, reason }` — never throws.
 */
async function runPowerShellHelper(source, { deps, dir, timeoutMs, name }) {
  const { writeFileSync, unlinkSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { spawn } = deps.spawn ? { spawn: deps.spawn } : await import("node:child_process");
  const scriptPath = join(dir, `${name}-${process.pid}-${Date.now()}.ps1`);
  try {
    writeFileSync(scriptPath, "\ufeff" + source, "utf8");
  } catch {
    return { ok: false, reason: "script-write-failed" };
  }
  return await new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      try {
        unlinkSync(scriptPath);
      } catch {
        /* the helper may still hold the file briefly */
      }
      resolve(outcome);
    };
    let child;
    try {
      child = spawn("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        scriptPath
      ], { windowsHide: true, stdio: "ignore" });
    } catch {
      finish({ ok: false, reason: "powershell-spawn-failed" });
      return;
    }
    child.once("error", () => finish({ ok: false, reason: "powershell-spawn-failed" }));
    child.once("exit", (code) => finish(code === 0 ? { ok: true, reason: "shown" } : { ok: false, reason: "powershell-failed" }));
    timer = setTimeout(() => finish({ ok: true, reason: "spawned" }), timeoutMs);
    if (timer && typeof timer.unref === "function") timer.unref();
  });
}

/**
 * Cards this host currently has on screen, keyed by tag, with the timer that
 * takes each one down. Module scope because one host process owns one desktop:
 * a re-evaluated bundle must still be able to retract the cards it showed.
 */
const liveToasts = new Map();

/**
 * Take one card off the screen, now or when its dwell time runs out.
 *
 * @param tag - the card's primary key.
 * @param deps - optional test/runtime overrides.
 * @returns `{ removed, reason }` — never throws.
 */
export async function dismissWindowsToast(tag, deps = {}) {
  const normalized = normalizeToastTag(tag);
  if (normalized === null) return { removed: false, reason: "invalid-tag" };
  const entry = liveToasts.get(normalized);
  if (entry) {
    if (entry.timer !== null) clearTimeout(entry.timer);
    liveToasts.delete(normalized);
  }
  const platform = deps.platform ?? process.platform;
  if (platform !== "win32") return { removed: false, reason: "unsupported-platform" };
  if (typeof deps.removeToast === "function") return await deps.removeToast(normalized);
  let dir = deps.cacheDir;
  if (!dir) dir = await resolveSoundCacheDir();
  if (!dir) return { removed: false, reason: "cache-dir-unavailable" };
  const outcome = await runPowerShellHelper(buildWindowsToastRemoveScript(normalized), {
    deps,
    dir,
    timeoutMs: deps.timeoutMs ?? WINDOWS_TOAST_WAIT_MS,
    name: `${WINDOWS_TOAST_SCRIPT_NAME}-dismiss`
  });
  return { removed: outcome.ok, reason: outcome.reason };
}

/**
 * Remove every card this plugin left behind in the notification centre.
 *
 * A host that is killed while a card is up (app quit, crash, dev reload) never
 * gets to run its dwell timer, and that card would sit in the centre forever —
 * exactly the "permanent popup" symptom. Sweeping our own Group at startup
 * costs one short-lived PowerShell run and guarantees a clean slate.
 *
 * @param deps - optional test/runtime overrides.
 * @returns `{ swept, reason }` — never throws.
 */
export async function sweepWindowsToasts(deps = {}) {
  const platform = deps.platform ?? process.platform;
  if (platform !== "win32") return { swept: false, reason: "unsupported-platform" };
  if (typeof deps.sweepToasts === "function") return await deps.sweepToasts();
  let dir = deps.cacheDir;
  if (!dir) dir = await resolveSoundCacheDir();
  if (!dir) return { swept: false, reason: "cache-dir-unavailable" };
  const source = `$ErrorActionPreference = 'Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] | Out-Null
[Windows.UI.Notifications.ToastNotificationManager]::History.RemoveGroup('${WINDOWS_TOAST_GROUP}', '${WINDOWS_TOAST_APP_ID}')
`;
  const outcome = await runPowerShellHelper(source, {
    deps,
    dir,
    timeoutMs: deps.timeoutMs ?? WINDOWS_TOAST_WAIT_MS,
    name: `${WINDOWS_TOAST_SCRIPT_NAME}-sweep`
  });
  return { swept: outcome.ok, reason: outcome.reason };
}

/**
 * Show one Windows reminder toast through WinRT and schedule its own removal.
 *
 * The renderer is intentionally not asked to do this: the Desktop page uses
 * dsh-app:, a custom scheme without service-worker support, and a plain page
 * Notification always gets Chromium's automatic Close button when it sets
 * requireInteraction.
 *
 * The dwell time is enforced here rather than by the toast platform, because
 * `scenario="reminder"` is documented to stay on screen until dismissed and
 * the platform exposes no API that shortens a live card. `lifetimeMs` 0 means
 * "keep it until the client takes it back" (the settings' "until dismissed").
 *
 * @param payload - title, body, action text, originating session id, tag and
 *   dwell time.
 * @param deps - optional test/runtime overrides.
 * @returns `{ shown, reason, tag, lifetimeMs }` — never throws.
 */
export async function showWindowsToast(payload, deps = {}) {
  const platform = deps.platform ?? process.platform;
  if (platform !== "win32") return { shown: false, reason: "unsupported-platform" };
  const tag = normalizeToastTag(payload.tag);
  if (tag === null) return { shown: false, reason: "invalid-tag" };
  const lifetimeMs = normalizeToastLifetime(payload.lifetimeMs);
  let outcome;
  if (typeof deps.showToast === "function") {
    outcome = await deps.showToast(payload);
  } else {
    let dir = deps.cacheDir;
    if (!dir) dir = await resolveSoundCacheDir();
    if (!dir) return { shown: false, reason: "cache-dir-unavailable", tag, lifetimeMs };
    const ran = await runPowerShellHelper(buildWindowsToastScript(buildWindowsToastXml(payload), tag), {
      deps,
      dir,
      timeoutMs: deps.timeoutMs ?? WINDOWS_TOAST_WAIT_MS,
      name: WINDOWS_TOAST_SCRIPT_NAME
    });
    outcome = { shown: ran.ok, reason: ran.reason };
  }
  if (!outcome || !outcome.shown) {
    return { shown: false, reason: (outcome && outcome.reason) || "not-shown", tag, lifetimeMs };
  }
  scheduleToastRemoval(tag, lifetimeMs, deps);
  return { shown: true, reason: outcome.reason, tag, lifetimeMs };
}

/**
 * Arm the timer that retracts one card after its dwell time.
 *
 * @param tag - the card's primary key.
 * @param lifetimeMs - 0 keeps the card until the client retracts it.
 * @param deps - optional test/runtime overrides.
 */
function scheduleToastRemoval(tag, lifetimeMs, deps) {
  const previous = liveToasts.get(tag);
  if (previous && previous.timer !== null) clearTimeout(previous.timer);
  /* Bookkeeping must not grow without bound when a page disappears before it
   * retracts its "until dismissed" cards. The cards themselves are not
   * touched — only the re-entry ledger. */
  if (liveToasts.size >= 200 && !liveToasts.has(tag)) {
    const oldest = liveToasts.keys().next();
    if (!oldest.done) liveToasts.delete(oldest.value);
  }
  if (!(lifetimeMs > 0)) {
    liveToasts.set(tag, { timer: null, lifetimeMs });
    return;
  }
  const timer = setTimeout(() => {
    liveToasts.delete(tag);
    dismissWindowsToast(tag, deps).catch(() => {
      /* the card is gone either way: Windows drops it from the centre itself */
    });
  }, lifetimeMs);
  if (timer && typeof timer.unref === "function") timer.unref();
  liveToasts.set(tag, { timer, lifetimeMs });
}

/**
 * Clamp a requested toast dwell time into what the host can honour.
 *
 * @param value - milliseconds from the client, possibly missing.
 * @returns 0 (keep until retracted) or a bounded positive dwell.
 */
function normalizeToastLifetime(value) {
  if (!Number.isFinite(value)) return WINDOWS_TOAST_DEFAULT_DWELL_MS;
  if (value <= 0) return 0;
  return Math.min(Math.max(Math.round(value), WINDOWS_TOAST_MIN_DWELL_MS), WINDOWS_TOAST_MAX_LIFETIME_MS);
}

/**
 * Answer a request to show one native reminder toast.
 *
 * @param lookupConnection - resolver for the optional Connection trust fence.
 * @param request - Node request.
 * @param response - Node response.
 * @param options - optional test toast driver.
 * @returns completion once the response is written.
 */
async function handleNotify(lookupConnection, request, response, options = {}) {
  if (!gatePost(lookupConnection, request, response)) return;
  const body = await readJsonBody(request);
  if (!body.ok) {
    sendJson(response, 400, { ok: false, shown: false, reason: body.reason });
    return;
  }
  const title = body.data.title;
  const text = body.data.body;
  const sessionId = body.data.sessionId;
  const action = body.data.action;
  /* Older clients send no tag at all; one that sends a malformed tag is
   * rejected rather than trusted into a generated PowerShell script. */
  const tag = body.data.tag === undefined ? mintToastTag() : normalizeToastTag(body.data.tag);
  const lifetimeMs = body.data.lifetimeMs;
  if (
    typeof title !== "string" ||
    !title ||
    typeof text !== "string" ||
    typeof sessionId !== "string" ||
    !sessionId
  ) {
    sendJson(response, 400, { ok: false, shown: false, reason: "invalid-notification" });
    return;
  }
  if (tag === null) {
    sendJson(response, 400, { ok: false, shown: false, reason: "invalid-tag" });
    return;
  }
  if (lifetimeMs !== undefined && typeof lifetimeMs !== "number") {
    sendJson(response, 400, { ok: false, shown: false, reason: "invalid-lifetime" });
    return;
  }
  const outcome = await (options.showToast ?? showWindowsToast)({
    title,
    body: text,
    action: typeof action === "string" && action ? action : "打开会话",
    sessionId,
    tag,
    lifetimeMs
  });
  /* Echo the card's key and the dwell the host honours, so the client can
   * retract this exact card and knows when the host will do it for them. */
  sendJson(response, 200, {
    ok: Boolean(outcome.shown),
    ...outcome,
    tag,
    lifetimeMs: Number.isFinite(outcome.lifetimeMs) ? outcome.lifetimeMs : normalizeToastLifetime(lifetimeMs)
  });
}

/**
 * Answer a request to take one native toast back off the screen.
 *
 * The client calls this when the reminder stops being relevant before its
 * dwell time ran out (the user answered the question, or opened the session),
 * so a stale card never outlives the thing it was announcing.
 *
 * @param lookupConnection - resolver for the optional Connection trust fence.
 * @param request - Node request.
 * @param response - Node response.
 * @param options - optional test toast driver.
 * @returns completion once the response is written.
 */
async function handleDismiss(lookupConnection, request, response, options = {}) {
  if (!gatePost(lookupConnection, request, response)) return;
  const body = await readJsonBody(request);
  if (!body.ok) {
    sendJson(response, 400, { ok: false, removed: false, reason: body.reason });
    return;
  }
  const tag = normalizeToastTag(body.data.tag);
  if (tag === null) {
    sendJson(response, 400, { ok: false, removed: false, reason: "invalid-tag" });
    return;
  }
  const outcome = await (options.removeToast ?? dismissWindowsToast)(tag);
  sendJson(response, 200, { ok: Boolean(outcome.removed), ...outcome });
}

/**
 * Answer one sound playback request.
 *
 * @param lookupConnection - resolver for the optional Connection trust fence.
 * @param request - Node request.
 * @param response - Node response.
 * @returns completion once the response is written.
 */
async function handleSound(lookupConnection, request, response) {
  if (!gatePost(lookupConnection, request, response)) return;
  const body = await readJsonBody(request);
  if (!body.ok) {
    sendJson(response, 400, { ok: false, played: false, reason: body.reason });
    return;
  }
  const rawKind = body.data.kind;
  if (rawKind !== undefined && rawKind !== "done" && rawKind !== "ask") {
    sendJson(response, 400, { ok: false, played: false, reason: "invalid-kind" });
    return;
  }
  const outcome = await playChimeSound(rawKind === "ask" ? "ask" : "done");
  sendJson(response, 200, { ok: outcome.played, ...outcome });
}

/* ------------------------------------------------------------------ *
 * diagnostic logging & folder access
 * ------------------------------------------------------------------ */

/**
 * Pick an absolute writable directory for diagnostic log files.
 *
 * @param customDir - optional directory override (primarily for tests).
 * @returns absolute log directory path, or null when none is writable.
 */
async function resolveLogDir(customDir) {
  const { existsSync, mkdirSync } = await import("node:fs");
  const { homedir, tmpdir } = await import("node:os");
  const { isAbsolute, join } = await import("node:path");

  let osTmp = "";
  try {
    osTmp = tmpdir();
  } catch {
    osTmp = "";
  }
  const home = homedir();
  const candidates = [
    customDir,
    process.env.DSH_DING_LOG_DIR,
    home ? join(home, ".dsh", "logs", "dsh-ding") : "",
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "dsh-ding", "logs") : "",
    osTmp ? join(osTmp, "dsh-ding", "logs") : ""
  ];
  for (const target of candidates) {
    if (!target || !isAbsolute(target)) continue;
    try {
      if (!existsSync(target)) mkdirSync(target, { recursive: true });
      return target;
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

/**
 * Normalize a log-retention day count.
 *
 * 0 means "keep forever"; otherwise 1..3650 calendar days.
 *
 * @param value - candidate from config or an HTTP request.
 * @returns the integer, or null when invalid.
 */
function normalizeRetentionDays(value) {
  if (!Number.isInteger(value)) return null;
  if (value === 0) return 0;
  if (value < 1 || value > 3650) return null;
  return value;
}

/**
 * Read the diagnostic logging switch and retention policy (cached in memory
 * after the first read). Older `debug-config.json` files only carry
 * `enabled`; they read back with the default retention.
 *
 * @param customDir - optional directory override.
 * @returns `{ enabled, retentionDays }`.
 */
async function readDebugConfig(customDir) {
  if (typeof debugEnabledState === "boolean" && typeof debugRetentionDaysState === "number") {
    return { enabled: debugEnabledState, retentionDays: debugRetentionDaysState };
  }
  let enabled = false;
  let retentionDays = DEFAULT_DEBUG_RETENTION_DAYS;
  try {
    const dir = await resolveLogDir(customDir);
    if (dir) {
      const { existsSync, readFileSync } = await import("node:fs");
      const { join } = await import("node:path");
      const configPath = join(dir, "debug-config.json");
      if (existsSync(configPath)) {
        const parsed = JSON.parse(readFileSync(configPath, "utf8"));
        if (parsed && typeof parsed.enabled === "boolean") enabled = parsed.enabled;
        const stored = normalizeRetentionDays(parsed && parsed.retentionDays);
        if (stored !== null) retentionDays = stored;
      }
    }
  } catch {
    /* unreadable config falls back to disabled + default retention */
  }
  debugEnabledState = enabled;
  debugRetentionDaysState = retentionDays;
  return { enabled, retentionDays };
}

/**
 * Read whether diagnostic logging is enabled.
 *
 * @param customDir - optional directory override.
 * @returns true when diagnostic logging is enabled.
 */
async function isDebugEnabled(customDir) {
  return (await readDebugConfig(customDir)).enabled;
}

/**
 * Read the configured diagnostic-log retention in calendar days.
 *
 * @param customDir - optional directory override.
 * @returns 0 for "keep forever", otherwise the positive day count.
 */
async function getDebugRetentionDays(customDir) {
  return (await readDebugConfig(customDir)).retentionDays;
}

/**
 * Delete daily diagnostic log files older than the retention window.
 *
 * Only files this plugin owns (`dsh-ding-YYYY-MM-DD.log`) are touched; the
 * retention is counted in UTC calendar days, matching the file-name day used
 * by {@link appendDebugLog}. `retentionDays: 0` keeps everything.
 *
 * @param dir - absolute log directory.
 * @param retentionDays - number of calendar days to keep (0 = unlimited).
 * @param now - clock override, primarily for tests.
 * @returns names of the files removed.
 */
async function pruneDebugLogs(dir, retentionDays, now = new Date()) {
  const days = normalizeRetentionDays(retentionDays);
  if (days === null || days === 0) return [];
  const { readdirSync, unlinkSync } = await import("node:fs");
  const { join } = await import("node:path");
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const cutoffUtc = todayUtc - (days - 1) * DAY_MILLISECONDS;
  const removed = [];
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return removed;
  }
  for (const name of names) {
    const match = DEBUG_LOG_NAME.exec(name);
    if (match === null) continue;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const fileUtc = Date.UTC(year, month - 1, day);
    const check = new Date(fileUtc);
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      continue;
    }
    if (fileUtc >= cutoffUtc) continue;
    try {
      unlinkSync(join(dir, name));
      removed.push(name);
    } catch {
      /* another process may have removed it already */
    }
  }
  return removed;
}

/**
 * Run one retention pass at plugin activation, even when logging is currently
 * off, so a folder left behind by an earlier debug session ages out without
 * waiting for the next write.
 *
 * @param customDir - optional directory override.
 * @returns names of the files removed.
 */
async function maintainDebugLogs(customDir) {
  try {
    const config = await readDebugConfig(customDir);
    if (config.retentionDays <= 0) return [];
    const dir = await resolveLogDir(customDir);
    if (!dir) return [];
    return await pruneDebugLogs(dir, config.retentionDays);
  } catch {
    return [];
  }
}

/**
 * Update and persist the diagnostic logging switch and/or retention policy.
 *
 * @param changes - `{ enabled?, retentionDays? }` partial update.
 * @param customDir - optional directory override.
 * @returns resolved log directory (or null).
 */
async function setDebugConfig(changes, customDir) {
  const previous = await readDebugConfig(customDir);
  const nextEnabled = typeof changes.enabled === "boolean" ? changes.enabled : previous.enabled;
  const nextRetention =
    changes.retentionDays === undefined ? previous.retentionDays : normalizeRetentionDays(changes.retentionDays);
  if (nextRetention === null) throw new TypeError("invalid retentionDays");
  const dir = await resolveLogDir(customDir);
  if (previous.enabled && !nextEnabled) {
    await appendDebugLog("host", "debug-disabled", {}, customDir);
  }
  debugEnabledState = nextEnabled;
  debugRetentionDaysState = nextRetention;
  if (dir) {
    try {
      const { writeFileSync } = await import("node:fs");
      const { join } = await import("node:path");
      writeFileSync(
        join(dir, "debug-config.json"),
        JSON.stringify({ enabled: nextEnabled, retentionDays: nextRetention }, null, 2) + "\n",
        "utf8"
      );
    } catch {
      /* in-memory state still updated */
    }
  }
  if (dir && nextRetention > 0) {
    try {
      await pruneDebugLogs(dir, nextRetention);
    } catch {
      /* a cleanup failure never breaks the settings write */
    }
  }
  if (!previous.enabled && nextEnabled) {
    await appendDebugLog(
      "host",
      "debug-enabled",
      { pid: process.pid, platform: process.platform, retentionDays: nextRetention },
      customDir
    );
  }
  return dir;
}

/**
 * Update and persist the diagnostic logging switch.
 *
 * @param enabled - new boolean state.
 * @param customDir - optional directory override.
 * @returns resolved log directory (or null).
 */
async function setDebugEnabled(enabled, customDir) {
  return setDebugConfig({ enabled: Boolean(enabled) }, customDir);
}

/**
 * Update and persist the diagnostic-log retention policy.
 *
 * @param retentionDays - calendar days to keep (0 = keep forever).
 * @param customDir - optional directory override.
 * @returns resolved log directory (or null).
 */
async function setDebugRetentionDays(retentionDays, customDir) {
  return setDebugConfig({ retentionDays }, customDir);
}

/**
 * Append one JSONL diagnostic event when debugging is enabled, pruning files
 * outside the retention window on the same pass.
 *
 * @param source - `"host"` or `"client"`.
 * @param event - short event name.
 * @param data - structured metadata.
 * @param customDir - optional directory override.
 * @returns true when written.
 */
async function appendDebugLog(source, event, data, customDir) {
  try {
    const config = await readDebugConfig(customDir);
    if (!config.enabled) return false;
    const dir = await resolveLogDir(customDir);
    if (!dir) return false;
    const { appendFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const filePath = join(dir, "dsh-ding-" + day + ".log");
    const payload =
      data && typeof data === "object" && !Array.isArray(data) ? data : { detail: data ?? null };
    const line = JSON.stringify({
      ts: now.toISOString(),
      pid: process.pid,
      source: String(source || "host"),
      event: String(event || "unknown"),
      ...payload
    });
    appendFileSync(filePath, line + "\n", "utf8");
    if (config.retentionDays > 0) await pruneDebugLogs(dir, config.retentionDays, now);
    return true;
  } catch {
    return false;
  }
}

/**
 * Open the diagnostic log directory in the OS file manager.
 *
 * @param customDir - optional directory override.
 * @returns outcome `{ opened, logDir, reason }`.
 */
async function openLogDirectory(customDir) {
  const dir = await resolveLogDir(customDir);
  if (!dir) return { opened: false, logDir: null, reason: "log-dir-unavailable" };
  try {
    const { spawn } = await import("node:child_process");
    const cmd =
      process.platform === "win32"
        ? "explorer.exe"
        : process.platform === "darwin"
          ? "open"
          : "xdg-open";
    const child = spawn(cmd, [dir], { detached: true, stdio: "ignore" });
    if (typeof child.unref === "function") child.unref();
    return { opened: true, logDir: dir, reason: "opened" };
  } catch {
    return { opened: false, logDir: dir, reason: "open-failed" };
  }
}

/**
 * Answer one diagnostic control/log/open-folder request.
 *
 * @param lookupConnection - resolver for the optional Connection trust fence.
 * @param request - Node request.
 * @param response - Node response.
 * @param options - optional overrides for tests.
 * @returns completion once the response is written.
 */
async function handleDebug(lookupConnection, request, response, options = {}) {
  if (!gatePost(lookupConnection, request, response)) return;
  const body = await readJsonBody(request, MAX_DEBUG_BODY_BYTES);
  if (!body.ok) {
    sendJson(response, 400, { ok: false, reason: body.reason });
    return;
  }
  const action = body.data.action;
  const customDir = options.logDir;
  if (action === "status") {
    const config = await readDebugConfig(customDir);
    const logDir = await resolveLogDir(customDir);
    sendJson(response, 200, { ok: true, enabled: config.enabled, retentionDays: config.retentionDays, logDir });
    return;
  }
  if (action === "set") {
    if (body.data.enabled !== undefined && typeof body.data.enabled !== "boolean") {
      sendJson(response, 400, { ok: false, reason: "invalid-enabled" });
      return;
    }
    const retentionDays =
      body.data.retentionDays === undefined ? undefined : normalizeRetentionDays(body.data.retentionDays);
    if (body.data.retentionDays !== undefined && retentionDays === null) {
      sendJson(response, 400, { ok: false, reason: "invalid-retention-days" });
      return;
    }
    if (body.data.enabled === undefined && retentionDays === undefined) {
      sendJson(response, 400, { ok: false, reason: "invalid-enabled" });
      return;
    }
    const logDir = await setDebugConfig(
      {
        enabled: body.data.enabled,
        retentionDays
      },
      customDir
    );
    const config = await readDebugConfig(customDir);
    sendJson(response, 200, { ok: true, enabled: config.enabled, retentionDays: config.retentionDays, logDir });
    return;
  }
  if (action === "log") {
    if (typeof body.data.event !== "string" || !body.data.event) {
      sendJson(response, 400, { ok: false, reason: "invalid-event" });
      return;
    }
    const written = await appendDebugLog("client", body.data.event, body.data.data, customDir);
    sendJson(response, 200, { ok: true, written });
    return;
  }
  if (action === "open-dir") {
    const opener = typeof options.openDir === "function" ? options.openDir : openLogDirectory;
    const outcome = await opener(customDir);
    sendJson(response, 200, { ok: outcome.opened, ...outcome });
    return;
  }
  sendJson(response, 400, { ok: false, reason: "invalid-action" });
}

/* ------------------------------------------------------------------ *
 * persistent settings: dsh_ding_settings domain + /dsh-ding/settings
 * ------------------------------------------------------------------ */

const TEMPLATE_EVENT_KEYS = ["done", "approval", "plan-review", "question", "longtask"];
const TEMPLATE_TITLE_LIMIT = 80;
const TEMPLATE_BODY_LIMIT = 200;

function blankDefaultTemplates() {
  return {
    done: { title: "", body: "" },
    approval: { title: "", body: "" },
    "plan-review": { title: "", body: "" },
    question: { title: "", body: "" },
    longtask: { title: "", body: "" }
  };
}

function cloneTemplateSettings(value) {
  const out = blankDefaultTemplates();
  if (!isPlainObject(value)) return out;
  for (const event of TEMPLATE_EVENT_KEYS) {
    const slot = value[event];
    if (!isPlainObject(slot)) continue;
    if (typeof slot.title === "string") out[event].title = slot.title;
    if (typeof slot.body === "string") out[event].body = slot.body;
  }
  return out;
}

const DEFAULT_SETTINGS = Object.freeze({
  toast: true,
  native: true,
  sound: true,
  durationMs: 8000,
  debug: false,
  retentionDays: 7,
  approval: true,
  "plan-review": true,
  question: true,
  longtask: true,
  longtaskThresholdMs: 600000,
  templates: blankDefaultTemplates()
});

const MAX_SETTINGS_BODY_BYTES = 16384;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cloneDefaultSettings() {
  const out = {};
  for (const key in DEFAULT_SETTINGS) out[key] = DEFAULT_SETTINGS[key];
  out.templates = cloneTemplateSettings(DEFAULT_SETTINGS.templates);
  return out;
}

/**
 * Validate one full settings object and fill any omitted known key with its
 * default. Unknown keys are refused: settings are a closed document.
 */
function normalizeSettings(value) {
  if (!isPlainObject(value)) throw new Error("settings must be an object");
  for (const key of Object.keys(value)) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key)) {
      throw new Error("unknown settings key: " + key);
    }
  }
  const out = {};
  for (const key in DEFAULT_SETTINGS) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      out[key] = DEFAULT_SETTINGS[key];
      continue;
    }
    if (typeof value[key] !== typeof DEFAULT_SETTINGS[key]) {
      throw new Error("invalid settings value: " + key);
    }
    out[key] = value[key];
  }
  if (!Number.isInteger(out.durationMs) || out.durationMs < 0) throw new Error("invalid settings value: durationMs");
  if (!Number.isInteger(out.retentionDays) || out.retentionDays < 0) {
    throw new Error("invalid settings value: retentionDays");
  }
  if (!Number.isInteger(out.longtaskThresholdMs) || out.longtaskThresholdMs < 60000 || out.longtaskThresholdMs > 7200000) {
    throw new Error("invalid settings value: longtaskThresholdMs");
  }
  out.templates = normalizeTemplateSettings(out.templates);
  return out;
}

/** Closed-shape validation for the five-slot templates object; missing slots fill with blanks. */
function normalizeTemplateSettings(value) {
  if (!isPlainObject(value)) throw new Error("invalid settings value: templates");
  for (const key of Object.keys(value)) {
    if (!TEMPLATE_EVENT_KEYS.includes(key)) throw new Error("unknown settings key: templates." + key);
  }
  const out = blankDefaultTemplates();
  for (const event of TEMPLATE_EVENT_KEYS) {
    const slot = Object.prototype.hasOwnProperty.call(value, event) ? value[event] : {};
    if (!isPlainObject(slot)) throw new Error("invalid settings value: templates." + event);
    for (const field of Object.keys(slot)) {
      if (field !== "title" && field !== "body") throw new Error("unknown settings key: templates." + event + "." + field);
    }
    const title = slot.title === undefined ? "" : slot.title;
    const body = slot.body === undefined ? "" : slot.body;
    if (typeof title !== "string") throw new Error("invalid settings value: templates." + event + ".title");
    if (typeof body !== "string") throw new Error("invalid settings value: templates." + event + ".body");
    if (Array.from(title).length > TEMPLATE_TITLE_LIMIT) throw new Error("invalid settings value: templates." + event + ".title");
    if (Array.from(body).length > TEMPLATE_BODY_LIMIT) throw new Error("invalid settings value: templates." + event + ".body");
    out[event] = { title, body };
  }
  return out;
}

/** Validate the durable document (settings + the revision stored beside them). */
function normalizeSettingsDocument(value) {
  if (!isPlainObject(value)) throw new Error("settings document must be an object");
  for (const key of Object.keys(value)) {
    if (key !== "settings" && key !== "revision") throw new Error("unknown settings document key: " + key);
  }
  if (!Number.isInteger(value.revision) || value.revision < 0) {
    throw new Error("settings revision must be a non-negative integer");
  }
  return { settings: normalizeSettings(value.settings), revision: value.revision };
}

/** A zod-shaped schema: the storage-domain facility only needs parse/safeParse. */
const settingsDocumentSchema = {
  parse(value) {
    return normalizeSettingsDocument(value);
  },
  safeParse(value) {
    try {
      return { success: true, data: normalizeSettingsDocument(value) };
    } catch (error) {
      return { success: false, error };
    }
  }
};

/**
 * The storage-domain declaration. version 1, single layout, one global
 * object, no tables, no separate schemaVersion. `initial` is also what
 * global.get() serves while the medium has never been written (revision 0).
 */
const SETTINGS_DOMAIN_SPEC = {
  name: SETTINGS_DOMAIN_NAME,
  version: 1,
  layout: "single",
  global: {
    schema: settingsDocumentSchema,
    initial: { settings: cloneDefaultSettings(), revision: 0 }
  },
  tables: {}
};

function readSettingsDocument(domain) {
  return normalizeSettingsDocument(domain.global.get());
}

/* One write chain makes the revision compare-and-set atomic across requests. */
let settingsWriteChain = Promise.resolve();
function withSettingsWriteLock(task) {
  const run = settingsWriteChain.then(task, task);
  settingsWriteChain = run.then(
    function () {},
    function () {}
  );
  return run;
}

/**
 * Enforce GET/POST and the optional Connection trust fence for the settings
 * route. Unlike gatePost this admits the read as well as the write.
 */
function gateSettingsRequest(lookupConnection, request, response) {
  if (request.method !== "GET" && request.method !== "POST") {
    try {
      response.setHeader("allow", "GET, POST");
    } catch {
      /* headers already sent */
    }
    sendJson(response, 405, { ok: false, reason: "method-not-allowed" });
    return false;
  }
  try {
    const connection = lookupConnection();
    if (connection && typeof connection.requestRejection === "function") {
      const rejection = connection.requestRejection(request);
      if (rejection !== undefined) {
        sendJson(response, rejection, { ok: false, reason: "unauthorized" });
        return false;
      }
    }
  } catch {
    /* a fence that cannot answer never blocks the route */
  }
  return true;
}

/**
 * Answer one /dsh-ding/settings request: GET returns the document; POST does
 * an optimistic compare-and-set of the whole settings object and bumps the
 * durable revision. The caller supplies the open domain (or a getter for it)
 * through options.domain so apply() can hand in its closure-held handle.
 */
async function handleSettings(lookupConnection, request, response, options = {}) {
  if (!gateSettingsRequest(lookupConnection, request, response)) return;
  const domain =
    typeof options.domain === "function" ? options.domain() : options.domain;
  if (!domain || !domain.global || typeof domain.global.get !== "function" || typeof domain.global.set !== "function") {
    sendJson(response, 503, { ok: false, error: "unavailable" });
    return;
  }
  if (request.method === "GET") {
    try {
      const doc = readSettingsDocument(domain);
      sendJson(response, 200, { ok: true, settings: doc.settings, revision: doc.revision });
    } catch {
      sendJson(response, 503, { ok: false, error: "unavailable" });
    }
    return;
  }
  const body = await readJsonBody(request, MAX_SETTINGS_BODY_BYTES);
  if (!body.ok) {
    sendJson(response, 400, { ok: false, error: "invalid" });
    return;
  }
  let incoming;
  try {
    incoming = normalizeSettings(body.data.settings);
  } catch {
    sendJson(response, 400, { ok: false, error: "invalid" });
    return;
  }
  if (!Number.isInteger(body.data.baseRevision) || body.data.baseRevision < 0) {
    sendJson(response, 400, { ok: false, error: "invalid" });
    return;
  }
  try {
    await withSettingsWriteLock(async function () {
      let current;
      try {
        current = readSettingsDocument(domain);
      } catch {
        sendJson(response, 503, { ok: false, error: "unavailable" });
        return;
      }
      if (body.data.baseRevision !== current.revision) {
        sendJson(response, 409, { ok: false, error: "stale", settings: current.settings, revision: current.revision });
        return;
      }
      const next = { settings: incoming, revision: current.revision + 1 };
      try {
        await domain.global.set(next);
      } catch {
        sendJson(response, 503, { ok: false, error: "unavailable" });
        return;
      }
      sendJson(response, 200, { ok: true, settings: next.settings, revision: next.revision });
    });
  } catch {
    sendJson(response, 503, { ok: false, error: "unavailable" });
  }
}

/* ------------------------------------------------------------------ *
 * route mounting
 * ------------------------------------------------------------------ */
/**
 * Mount the focus and sound routes.
 *
 * @param ctx - host Cordis context.
 */
export function apply(ctx) {
  let settingsDomain = null;
  try {
    ctx.inject(["webServer"], (scoped) => {
      try {
        const webServer = scoped?.webServer ?? ctx.get?.("webServer");
        if (!webServer || typeof webServer.register !== "function") return;
        const lookupConnection = () => resolveConnection(scoped, ctx);
        const routes = [
          {
            path: FOCUS_PATH,
            label: "dsh-ding: focus route",
            handler: (request, response) => handleFocus(lookupConnection, request, response)
          },
          {
            path: SOUND_PATH,
            label: "dsh-ding: sound route",
            handler: (request, response) => handleSound(lookupConnection, request, response)
          },
          {
            path: DEBUG_PATH,
            label: "dsh-ding: debug route",
            handler: (request, response) => handleDebug(lookupConnection, request, response)
          },
          {
            path: NOTIFY_PATH,
            label: "dsh-ding: native Windows notification route",
            handler: (request, response) => handleNotify(lookupConnection, request, response)
          },
          {
            path: DISMISS_PATH,
            label: "dsh-ding: native Windows notification dismissal route",
            handler: (request, response) => handleDismiss(lookupConnection, request, response)
          },
          {
            path: SETTINGS_PATH,
            label: "dsh-ding: settings route",
            handler: (request, response) =>
              handleSettings(lookupConnection, request, response, { domain: () => settingsDomain })
          }
        ];
        for (const route of routes) {
          scoped.effect(
            () =>
              webServer.register({
                kind: "exact",
                path: route.path,
                handler: route.handler
              }),
            route.label
          );
        }
      } catch (error) {
        console.warn("[dsh-ding] routes unavailable:", error);
      }
    });
  } catch (error) {
    console.warn("[dsh-ding] cannot mount routes:", error);
  }
  try {
    ctx.inject(["storageDomain"], (scoped) => {
      try {
        const storageDomain = scoped?.storageDomain ?? ctx.get?.("storageDomain");
        if (!storageDomain || typeof storageDomain.open !== "function") return;
        Promise.resolve(storageDomain.open(SETTINGS_DOMAIN_SPEC))
          .then(function (domain) {
            settingsDomain = domain;
            try {
              if (scoped && typeof scoped.effect === "function") {
                scoped.effect(function () {
                  return function () {
                    try {
                      if (domain && typeof domain.close === "function") domain.close();
                    } catch {
                      /* closing a domain is best effort */
                    }
                  };
                });
              }
            } catch {
              /* an effect-less scope still keeps the opened domain */
            }
          })
          .catch(function (error) {
            console.warn("[dsh-ding] settings domain unavailable:", error);
          });
      } catch (error) {
        console.warn("[dsh-ding] cannot open settings domain:", error);
      }
    });
  } catch (error) {
    console.warn("[dsh-ding] cannot inject storageDomain:", error);
  }
  try {
    maintainDebugLogs().catch(function () {
      /* retention maintenance is best effort */
    });
  } catch {
    /* retention maintenance is best effort */
  }
  /* A card left over from a previous run must not outlive it. */
  try {
    sweepWindowsToasts().catch(function () {
      /* sweeping is best effort */
    });
  } catch {
    /* sweeping is best effort */
  }
  try {
    console.info("[dsh-ding] host half active — focus, chime & notification routes ready");
  } catch {
    /* logging is a convenience only */
  }
}

/** Test seam: the pieces the routes, focus, and chime calls are built from. */
export const __internals = {
  FOCUS_PATH,
  SOUND_PATH,
  DEBUG_PATH,
  NOTIFY_PATH,
  DISMISS_PATH,
  SETTINGS_PATH,
  SETTINGS_DOMAIN_NAME,
  SETTINGS_DOMAIN_SPEC,
  DEFAULT_SETTINGS,
  TEMPLATE_EVENT_KEYS,
  TEMPLATE_TITLE_LIMIT,
  TEMPLATE_BODY_LIMIT,
  normalizeTemplateSettings,
  normalizeSettings,
  normalizeSettingsDocument,
  handleSettings,
  handleFocus,
  handleSound,
  handleDebug,
  handleNotify,
  handleDismiss,
  showWindowsToast,
  dismissWindowsToast,
  sweepWindowsToasts,
  liveToasts,
  normalizeToastTag,
  normalizeToastLifetime,
  buildWindowsToastXml,
  buildWindowsToastScript,
  buildWindowsToastRemoveScript,
  WINDOWS_TOAST_GROUP,
  resolveLogDir,
  DEFAULT_DEBUG_RETENTION_DAYS,
  isDebugEnabled,
  getDebugRetentionDays,
  setDebugEnabled,
  setDebugRetentionDays,
  pruneDebugLogs,
  maintainDebugLogs,
  appendDebugLog,
  openLogDirectory,
  resetDebugStateForTests() {
    debugEnabledState = null;
    debugRetentionDaysState = null;
  },
  focusDesktopWindow,
  wakeHiddenWindow,
  playChimeSound,
  buildChimeWav,
  ensureChimeWav,
  resolveSoundCacheDir,
  bindWinmm,
  readJsonBody,
  findAppWindow,
  revealWindow,
  bindWin32,
  readUtf16,
  toHandle,
  loadKoffi,
  resolveConnection
};
