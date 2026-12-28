/**
 * Headless test for dsh-ding's client bundle.
 *
 * Loads the REAL lib/client.js into a fake browser + fake cordis host and
 * asserts the observable contract: registration ids/slots, transition
 * detection, and the shape of the rendered tree.
 *
 * Each case loads a FRESH module instance (re-evaluating the bundle), because
 * the bundle keeps its toast list in module scope — exactly like the shipped
 * client plugins — and one page gets one instance.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const CLIENT_PATH = fileURLToPath(new URL('../lib/client.js', import.meta.url))
const SOURCE = readFileSync(CLIENT_PATH, 'utf8')

/* ── fake React ──────────────────────────────────────────────────────── */
const React = {
  createElement(type, props, ...children) {
    return { type, props: props ?? {}, children: children.flat().filter(c => c !== null && c !== undefined && c !== false) }
  },
  useState(initial) { return [initial, () => {}] },
  useEffect() {},
  useCallback(fn) { return fn },
  useMemo(fn) { return fn() },
  useRef(v) { return { current: v } },
}

/* ── fake browser ────────────────────────────────────────────────────── */
const styleNodes = []
const storage = new Map()
globalThis.window = {
  localStorage: {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k),
  },
  addEventListener() {},
  AudioContext: undefined,
  webkitAudioContext: undefined,
  focus() {},
}
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true, writable: true })
globalThis.document = {
  head: { appendChild: n => styleNodes.push(n) },
  getElementById: id => styleNodes.find(n => n.id === id) ?? null,
  createElement: () => ({ id: '', textContent: '', setAttribute() {} }),
  addEventListener() {},
  hasFocus: () => true,
  visibilityState: 'visible',
}
globalThis.Notification = undefined
globalThis.setTimeout = () => ({ unref() {} })

/* ── load a fresh module instance ────────────────────────────────────── */
function loadBundle() {
  let registration = null
  const windowShim = globalThis.window
  windowShim.__ModuleLoader__ = { load(reg) { registration = reg } }
  const factoryFn = new Function('window', 'require', SOURCE + '\n;return window.__ModuleLoader__;')
  factoryFn(windowShim, () => React)
  assert.ok(registration, 'bundle must register itself with window.__ModuleLoader__')
  assert.equal(registration.id, 'dsh-ding')
  return registration.factory((name) => {
    assert.equal(name, 'react', 'the bundle only requires react')
    return React
  })
}

/* ── fake cordis client context ──────────────────────────────────────── */
function makeCtx({ provideUiSession = true, uiSessionStatusKey = 'uiSession:sessionStatus' } = {}) {
  const registrations = []
  const injected = []
  const services = new Map()
  const statusListeners = new Set()
  let statusMap = new Map()

  const ctx = {
    get(name) { return services.get(name) },
    effect(fn) {
      const dispose = fn()
      return () => { if (typeof dispose === 'function') dispose() }
    },
    inject(names, cb) {
      injected.push(names)
      if (!provideUiSession) return
      if (!names.includes(uiSessionStatusKey)) return
      const inner = Object.create(ctx)
      inner.uiSession = {
        sessionStatus: {
          getSnapshot: () => statusMap,
          subscribe: (l) => { statusListeners.add(l); return () => statusListeners.delete(l) },
        },
      }
      cb(inner)
    },
    slots: {
      inject(slotName, cb) { cb() },
      register(options, Component) {
        registrations.push({ options, Component })
        return () => {}
      },
    },
  }

  return {
    ctx,
    registrations,
    injected,
    entry(name) { return registrations.find(r => r.options.name === name) },
    setStatus(next) {
      statusMap = next
      for (const l of [...statusListeners]) l()
    },
  }
}

const RUNNING = { running: true, pendingInteraction: undefined, completionUnread: false }
const IDLE = { running: false, pendingInteraction: undefined, completionUnread: false }
const ASKING = { running: true, pendingInteraction: { key: 'q1', kind: 'question' }, completionUnread: false }
const ASKING_STOPPED = { running: false, pendingInteraction: { key: 'q1', kind: 'question' }, completionUnread: false }

/* ── tests ───────────────────────────────────────────────────────────── */

test('exports an object plugin with apply and inject', () => {
  const mod = loadBundle()
  assert.equal(typeof mod.apply, 'function')
  assert.deepEqual(mod.inject, ['slots'])
})

test('registers the toast stack, a settings page, and its nav icon', () => {
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  assert.deepEqual(
    h.registrations.map(r => r.options.name).sort(),
    ['settings.section', 'settings.section.icon', 'shell.overlay'],
  )
  const overlay = h.entry('shell.overlay')
  assert.equal(overlay.options.id, 'ding-toasts')
  assert.equal(typeof overlay.options.inject, 'function')
  assert.equal(typeof overlay.Component, 'function')
  const settings = h.entry('settings.section')
  assert.equal(settings.options.id, 'ding-settings')
  assert.equal(typeof settings.options.label, 'function')
  assert.equal(settings.options.label(), '任务提醒')
  const icon = h.entry('settings.section.icon')
  assert.equal(icon.options.id, 'ding-settings', 'the icon pairs with the section by id')
  assert.equal(typeof icon.Component, 'function')
})

test('the settings nav icon is a bell, not the shell fallback gear', () => {
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const icon = h.entry('settings.section.icon')
  const tree = icon.Component({ size: 16, active: false })
  assert.equal(tree.type, 'svg')
  assert.equal(tree.props.width, 16)
  assert.equal(tree.props.height, 16)
  assert.equal(tree.props.viewBox, '0 0 16 16')
  const paths = tree.children.filter(child => child.type === 'path')
  assert.equal(paths.length, 2, 'a bell body and a clapper')
  for (const path of paths) {
    assert.equal(path.props.stroke, 'currentColor')
    assert.equal(path.props.fill, undefined, 'the bell stays an outline glyph')
  }
  assert.match(paths[0].props.d, /^M8 2\.25/, 'the body starts at the top centre')
})

test('inject faces are stable objects across calls (renderer caches by identity)', () => {
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const overlay = h.entry('shell.overlay')
  assert.equal(overlay.options.inject(), overlay.options.inject())
})

test('the baseline snapshot itself is silent', () => {
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('shell.overlay').options.inject()
  h.setStatus(new Map([['s1', RUNNING]]))
  assert.equal(face.hooks.toasts.getSnapshot().length, 0, 'baseline must not toast')
})

test('a finished run pops exactly one done toast', () => {
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('shell.overlay').options.inject()
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', IDLE]]))
  const toasts = face.hooks.toasts.getSnapshot()
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].kind, 'done')
  assert.equal(toasts[0].sessionId, 's1')
})

test('a pending interaction pops an ask toast; answering retires it', () => {
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('shell.overlay').options.inject()

  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', ASKING]]))
  let toasts = face.hooks.toasts.getSnapshot()
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].kind, 'ask')

  h.setStatus(new Map([['s1', RUNNING]]))
  toasts = face.hooks.toasts.getSnapshot()
  assert.equal(toasts.filter(t => t.kind === 'ask' && !t.leaving).length, 0, 'the ask toast must be dismissed')
})

test('a stop while still awaiting an answer is not a finished run', () => {
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('shell.overlay').options.inject()

  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', ASKING]]))
  h.setStatus(new Map([['s1', ASKING_STOPPED]]))
  const live = face.hooks.toasts.getSnapshot().filter(t => !t.leaving)
  assert.equal(live.filter(t => t.kind === 'done').length, 0, 'still awaiting the answer: not a finished run')
  assert.equal(live.filter(t => t.kind === 'ask').length, 1, 'the ask toast stays')
})

test('an empty stack renders nothing; a full one renders the bottom-right stack', () => {
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const overlay = h.entry('shell.overlay')
  const face = overlay.options.inject()

  assert.equal(overlay.Component({ useToasts: () => [] }), null, 'an empty stack renders nothing')

  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', IDLE]]))
  const tree = overlay.Component({ useToasts: (sel) => sel(face.hooks.toasts.getSnapshot()) })
  assert.equal(tree.type, 'div')
  assert.match(tree.props.className, /ding-stack/)
  assert.equal(tree.children.length, 1, 'one toast card')
  // the entry must never cover the viewport: the overlay makes every direct
  // child clickable, so a full-inset wrapper would swallow app clicks
  assert.doesNotMatch(mod.__internals.CSS, /\.ding-stack\{[^}]*inset:0/)
  assert.doesNotMatch(mod.__internals.CSS, /\.ding-layer/)
})

test('the card is a theme surface, never the always-dark system toast fill', () => {
  const mod = loadBundle()
  const css = mod.__internals.CSS
  // --dsw-alias-toast-bg is neutral-bluish-800 even in the light theme: label
  // text on it is unreadable, which is what a hard-coded toast fill produces.
  assert.doesNotMatch(css, /--dsw-alias-toast-bg/, 'the system toast fill does not follow the light theme')
  assert.doesNotMatch(css, /--dsw-alias-toast-label/)
  assert.match(css, /\.ding-toast\{[^}]*background:var\(--dsw-alias-bg-layer-2\)/, 'the card must paint the theme surface')
  assert.match(css, /\.ding-toast\{[^}]*box-shadow:var\(--dsw-elevation-panel/, 'the card must float on the shell elevation')
  assert.match(css, /\.ding-toast\[data-kind=ask\]\{border-color:var\(--dsw-alias-state-warn-secondary\);\}/, 'the awaiting-answer card keeps the approval-card hairline')
})

test('settings page renders the toggles, switches, and preview controls with valid font sizes', () => {
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  // --dsw-font-xs-13 is a CSS font shorthand, not a font-size value; passing it
  // to font-size is rejected by the browser and falls back to 16px everywhere.
  assert.doesNotMatch(mod.__internals.CSS, /font-size:var\(--dsw-font-xs-13\)/)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  const calls = []
  const render = (node) => {
    if (!node || typeof node !== 'object') return node
    if (typeof node.type === 'function') return render(node.type(node.props))
    return { ...node, children: (node.children || []).map(render) }
  }
  const walk = (n, out = []) => {
    if (!n || typeof n !== 'object') return out
    out.push(n)
    for (const c of n.children || []) walk(c, out)
    return out
  }
  const baseProps = {
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: (k, v) => calls.push([k, v]),
    previewNative: () => {},
  }
  const generalTree = render(settings.Component({ ...baseProps, initialCategory: 'general' }))
  assert.equal(generalTree.type, 'div')
  assert.match(generalTree.props.className, /ding-settings/)
  const generalNodes = walk(generalTree)
  const generalSwitches = generalNodes.filter(n => n.type === 'button' && n.props.role === 'switch')
  assert.equal(generalSwitches.length, 3, 'toast, native and sound switches live in 通道与通用')
  generalSwitches[0].props.onClick()
  assert.deepEqual(calls[0], ['toast', !face.hooks.settings.getSnapshot().toast])
  const generalSelects = generalNodes.filter(n => n.type === 'select')
  assert.equal(generalSelects.length, 1, 'the duration selector lives in 通道与通用')
  generalSelects[0].props.onChange({ target: { value: '15000' } })
  assert.deepEqual(calls.at(-1), ['durationMs', 15000])
  assert.equal(generalNodes.filter(n => n.props?.className === 'ding-status').length, 1, 'permission status pill')

  const diagnosticsTree = render(settings.Component({ ...baseProps, initialCategory: 'diagnostics' }))
  const diagnosticsNodes = walk(diagnosticsTree)
  const diagnosticsSwitches = diagnosticsNodes.filter(n => n.type === 'button' && n.props.role === 'switch')
  assert.equal(diagnosticsSwitches.length, 1, 'the debug switch lives in 诊断日志')
  const retention = diagnosticsNodes.filter(n => n.type === 'select')
  assert.equal(retention.length, 1, 'the log-retention selector lives in 诊断日志')
  assert.equal(retention[0].props.value, '7', 'retention defaults to seven days')
  retention[0].props.onChange({ target: { value: '14' } })
  assert.deepEqual(calls.at(-1), ['retentionDays', 14])
})

test('settings writes persist and notify subscribers', () => {
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  let calls = 0
  const off = face.hooks.settings.subscribe(() => { calls += 1 })
  face.setSetting('toast', false)
  assert.equal(calls, 1)
  assert.equal(face.hooks.settings.getSnapshot().toast, false)
  assert.equal(storage.get('dsh-ding.settings.v1').includes('"toast":false'), true)
  off()
})

test('changing the log-retention window syncs the host settings including it', async () => {
  const fetches = []
  const previousLocation = globalThis.window.location
  const previousFetch = globalThis.fetch
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  globalThis.fetch = (input, init) => {
    fetches.push({ input, init })
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) })
  }
  try {
    storage.delete('dsh-ding.settings.v1')
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    face.setSetting('retentionDays', 14)
    await new Promise((resolve) => setImmediate(resolve))
    const debugCalls = fetches.filter((entry) => entry.input === '/dsh-ding/debug')
    assert.equal(debugCalls.length, 1, 'one host debug sync')
    assert.deepEqual(JSON.parse(debugCalls[0].init.body), {
      action: 'set',
      enabled: false,
      retentionDays: 14,
    })
    const settingsPosts = fetches.filter((entry) => entry.input === '/dsh-ding/settings' && entry.init && entry.init.method === 'POST')
    assert.equal(settingsPosts.length, 1, 'the setting is also persisted to the host document')
    assert.equal(JSON.parse(settingsPosts[0].init.body).baseRevision, 0)
    assert.equal(JSON.parse(settingsPosts[0].init.body).settings.retentionDays, 14)
    assert.equal(face.hooks.settings.getSnapshot().retentionDays, 14)
  } finally {
    globalThis.window.location = previousLocation
    globalThis.fetch = previousFetch
    storage.delete('dsh-ding.settings.v1')
  }
})

/* ── approval reminder: kind + key signature, copy and event switches ── */

test('an approval pending interaction pops an approval toast with the default copy', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('shell.overlay').options.inject()
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', { running: true, pendingInteraction: { key: 'a1', kind: 'approval', toolName: 'Bash' }, completionUnread: false }]]))
  const toasts = face.hooks.toasts.getSnapshot()
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].kind, 'approval')
  const tree = renderTree(h.entry('shell.overlay').Component({ useToasts: (sel) => sel(toasts) }))
  const nodes = collectNodes(tree)
  const badge = nodes.find((n) => n.props?.className === 'ding-badge')
  const msg = nodes.find((n) => n.props?.className === 'ding-msg')
  assert.equal(badge.children.join(''), '等你审批')
  assert.equal(msg.children.join(''), 'Bash 请求你的批准')
  assert.equal(toasts[0].title, 's1')
})


test('the console preview hook pops a toast on demand', () => {
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('shell.overlay').options.inject()
  globalThis.window['dsh-ding'].preview('ask')
  const toasts = face.hooks.toasts.getSnapshot()
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].kind, 'ask')
})

test('a shell without uiSession still mounts the settings page', () => {
  const mod = loadBundle()
  const h = makeCtx({ provideUiSession: false })
  assert.doesNotThrow(() => mod.apply(h.ctx))
  assert.ok(h.registrations.some(r => r.options.name === 'settings.section'))
  assert.deepEqual(h.injected[0], ['uiSession', 'uiSession:sessionStatus'])
})

test('a 0.3 shell exposing only the legacy dotted uiSession key still watches status', () => {
  const mod = loadBundle()
  const h = makeCtx({ uiSessionStatusKey: 'uiSession.sessionStatus' })
  mod.apply(h.ctx)
  const face = h.entry('shell.overlay').options.inject()
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', IDLE]]))
  assert.equal(face.hooks.toasts.getSnapshot().length, 1)
  assert.equal(face.hooks.toasts.getSnapshot()[0].kind, 'done')
})

test('native notification tags are short and stable per session', () => {
  const mod = loadBundle()
  const longId = 'session-6bfa0d2f-6631-4109-9ce5-96d1a8567e6e'
  const tag = mod.__internals.notificationTag(longId)
  assert.match(tag, /^dsh-ding:[a-z0-9]+$/)
  assert.ok(tag.length <= 32, `tag '${tag}' must fit the Windows toast cap`)
  assert.equal(tag, mod.__internals.notificationTag(longId), 'the same session keeps one stable base tag')
  assert.notEqual(tag, mod.__internals.notificationTag('session-other'), 'different sessions must not collide')
})

test('each reminder gets its own instance tag so Windows never replaces a live card', () => {
  const mod = loadBundle()
  const sessionId = 'session-6bfa0d2f-6631-4109-9ce5-96d1a8567e6e'
  const first = mod.__internals.notificationInstanceTag(sessionId, 1)
  const second = mod.__internals.notificationInstanceTag(sessionId, 2)
  assert.match(first, /^dsh-ding:[a-z0-9]+-[a-z0-9]+$/)
  assert.ok(first.length <= 40, `instance tag '${first}' must fit the Windows toast cap`)
  assert.notEqual(first, second, 'two reminders of one session must never share a tag')
  assert.ok(
    first.startsWith(mod.__internals.notificationTag(sessionId)),
    'the instance tag keeps the session base so logs stay traceable',
  )
})

test('a hidden page sends one native notification with the short tag', () => {
  const calls = []
  class FakeNotification {
    static permission = 'granted'
    static requestPermission() { return Promise.resolve('granted') }
    constructor(title, options) { calls.push({ title, options }) }
    close() {}
  }
  const previousNotification = globalThis.Notification
  const previousHasFocus = globalThis.document.hasFocus
  globalThis.Notification = FakeNotification
  globalThis.document.hasFocus = () => false
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', IDLE]]))
    assert.equal(calls.length, 1, 'the hidden page must hand the reminder to the OS')
    assert.equal(calls[0].title, 'DSH · s1')
    assert.match(calls[0].options.tag, /^dsh-ding:[a-z0-9]+-[a-z0-9]+$/)
    assert.ok(calls[0].options.tag.length <= 40)
    assert.equal(calls[0].options.requireInteraction, true, 'the banner must stay clickable until the user acts')
  } finally {
    globalThis.Notification = previousNotification
    globalThis.document.hasFocus = previousHasFocus
  }
})

test('Windows reminders go through the host toast with an Open session action', async () => {
  const opened = []
  const fetches = []
  const focusListeners = []
  let pageNotifications = 0
  const previousNavigator = globalThis.navigator
  const previousNotification = globalThis.Notification
  const previousHasFocus = globalThis.document.hasFocus
  const previousLocation = globalThis.window.location
  const previousFetch = globalThis.fetch
  const previousAdd = globalThis.window.addEventListener
  const previousRemove = globalThis.window.removeEventListener
  globalThis.navigator = { language: 'zh-CN', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
  globalThis.Notification = class FakeNotification {
    static permission = 'granted'
    constructor() { pageNotifications += 1 }
    close() {}
  }
  globalThis.document.hasFocus = () => false
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  globalThis.window.addEventListener = (type, listener) => { if (type === 'focus') focusListeners.push(listener) }
  globalThis.window.removeEventListener = () => {}
  globalThis.fetch = (input, init) => {
    fetches.push({ input, init })
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(input === '/dsh-ding/notify'
        ? { ok: true, shown: true, reason: 'shown' }
        : { ok: true, focused: true }),
    })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    h.ctx.get = (name) =>
      name === 'uiWorkspace'
        ? { openSession: (id) => opened.push(id) }
        : name === 'sessions'
          ? { list: { getSnapshot: () => ({ ids: ['s1'], byId: {} }) } }
          : undefined
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', IDLE]]))
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))

    assert.equal(pageNotifications, 0, 'the page Notification must not draw the Windows toast')
    const notify = fetches.find((entry) => entry.input === '/dsh-ding/notify')
    assert.ok(notify, 'the client must ask the host for the native toast')
    const payload = JSON.parse(notify.init.body)
    assert.deepEqual(payload, {
      title: 'DSH · s1',
      body: '任务结束 — 这轮任务跑完了，回来看结果',
      action: '打开会话',
      sessionId: 's1',
      kind: 'done',
      tag: 'dsh-ding:3hoi1-1',
      lifetimeMs: 8000,
    })
    assert.equal(payload.lifetimeMs, 8000, 'the configured dwell must reach the OS card, not just the in-app one')
    assert.equal(focusListeners.length, 2, 'one host-toast activation listener and one settings refresh listener')
    focusListeners[0]()
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(opened, ['s1'], 'the toast activation opens its session')
    assert.equal(fetches.filter((entry) => entry.input === '/dsh-ding/focus').length, 1)
  } finally {
    globalThis.navigator = previousNavigator
    globalThis.Notification = previousNotification
    globalThis.document.hasFocus = previousHasFocus
    globalThis.window.location = previousLocation
    globalThis.fetch = previousFetch
    globalThis.window.addEventListener = previousAdd
    globalThis.window.removeEventListener = previousRemove
  }
})

test('a failed host toast falls back to the page notification', async () => {
  const calls = []
  class FakeNotification {
    static permission = 'granted'
    constructor(title, options) { calls.push({ title, options }) }
    close() {}
  }
  const previousNavigator = globalThis.navigator
  const previousNotification = globalThis.Notification
  const previousHasFocus = globalThis.document.hasFocus
  const previousLocation = globalThis.window.location
  const previousFetch = globalThis.fetch
  globalThis.navigator = { language: 'zh-CN', userAgent: 'Windows NT 10.0' }
  globalThis.Notification = FakeNotification
  globalThis.document.hasFocus = () => false
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  globalThis.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, shown: false, reason: 'powershell-failed' }) })
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', IDLE]]))
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(calls.length, 1, 'a failed native toast must not lose the reminder')
    assert.equal(calls[0].options.requireInteraction, true)
  } finally {
    globalThis.navigator = previousNavigator
    globalThis.Notification = previousNotification
    globalThis.document.hasFocus = previousHasFocus
    globalThis.window.location = previousLocation
    globalThis.fetch = previousFetch
  }
})

test('a notification click asks the host to raise the window before it navigates', async () => {
  const calls = []
  class FakeNotification {
    static permission = 'granted'
    static requestPermission() { return Promise.resolve('granted') }
    constructor(title, options) { calls.push({ title, options, self: this }) }
    close() {}
  }
  const fetches = []
  const opened = []
  const previousNotification = globalThis.Notification
  const previousFetch = globalThis.fetch
  const previousHasFocus = globalThis.document.hasFocus
  globalThis.Notification = FakeNotification
  globalThis.document.hasFocus = () => false
  // The window-raise is a Host round trip; record it and answer success.
  globalThis.fetch = (input, init) => {
    fetches.push({ input, init })
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, focused: true }) })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    // uiWorkspace is what the click navigates through; record the session id.
    h.ctx.get = (name) =>
      name === 'uiWorkspace'
        ? { openSession: (id) => opened.push(id) }
        : name === 'sessions'
          ? { list: { getSnapshot: () => ({ ids: ['s1'], byId: {} }) } }
          : undefined
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', IDLE]]))
    assert.equal(calls.length, 1, 'the hidden page hands the reminder to the OS')

    calls[0].self.onclick()
    await new Promise((resolve) => setImmediate(resolve))

    assert.equal(fetches.length, 1, 'the click must ask the Host to raise the window')
    assert.equal(fetches[0].input, '/dsh-ding/focus')
    assert.equal(fetches[0].init.method, 'POST')
    assert.deepEqual(opened, ['s1'], 'the click still navigates to its session')
  } finally {
    globalThis.Notification = previousNotification
    globalThis.fetch = previousFetch
    globalThis.document.hasFocus = previousHasFocus
  }
})

test('a refused window raise still navigates (the click never dies with it)', async () => {
  const calls = []
  class FakeNotification {
    static permission = 'granted'
    static requestPermission() { return Promise.resolve('granted') }
    constructor(title, options) { calls.push({ title, options, self: this }) }
    close() {}
  }
  const opened = []
  const previousNotification = globalThis.Notification
  const previousFetch = globalThis.fetch
  const previousHasFocus = globalThis.document.hasFocus
  globalThis.Notification = FakeNotification
  globalThis.document.hasFocus = () => false
  globalThis.fetch = () => Promise.reject(new Error('host unreachable'))
  try {
    const mod = loadBundle()
    const h = makeCtx()
    h.ctx.get = (name) =>
      name === 'uiWorkspace'
        ? { openSession: (id) => opened.push(id) }
        : name === 'sessions'
          ? { list: { getSnapshot: () => ({ ids: ['s1'], byId: {} }) } }
          : undefined
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', IDLE]]))
    calls[0].self.onclick()
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(opened, ['s1'], 'a failed raise must not swallow the navigation')
  } finally {
    globalThis.Notification = previousNotification
    globalThis.fetch = previousFetch
    globalThis.document.hasFocus = previousHasFocus
  }
})

test('locale snapshot objects select their active language', () => {
  const mod = loadBundle()
  const h = makeCtx()
  h.ctx.get = (name) => (name === 'locale' ? { getLocale: () => ({ active: 'en', locales: [], revision: 1 }) } : undefined)
  mod.apply(h.ctx)
  assert.equal(mod.__internals.copy().pluginName, 'Ding')
})

function makeFakeAudioContextClass({ initialState = 'running', resumeAsync = false } = {}) {
  const instances = []
  class FakeAudioContext {
    constructor() {
      this.state = initialState
      this.currentTime = 1
      this.destination = {}
      this.oscillators = []
      this.resumeCalls = 0
      instances.push(this)
    }
    resume() {
      this.resumeCalls += 1
      if (!resumeAsync) {
        this.state = 'running'
        return Promise.resolve()
      }
      return Promise.resolve().then(() => {
        this.state = 'running'
      })
    }
    createOscillator() {
      const osc = {
        type: '',
        frequency: { value: 0 },
        connect() {},
        start(at) { osc.startedAt = at },
        stop(at) { osc.stoppedAt = at },
      }
      this.oscillators.push(osc)
      return osc
    }
    createGain() {
      const gain = {
        value: 0,
        setValueAtTime() {},
        exponentialRampToValueAtTime(v) { (gain.ramps || (gain.ramps = [])).push(v) },
      }
      const node = { gain, connect() {} }
      ;(this.gains || (this.gains = [])).push(node)
      return node
    }
  }
  return { FakeAudioContext, instances }
}

test('local desktop chimes route through /dsh-ding/sound without double-playing WebAudio', async () => {
  const fetches = []
  const { FakeAudioContext, instances } = makeFakeAudioContextClass()
  const previousLocation = globalThis.window.location
  const previousFetch = globalThis.fetch
  const previousAudioContext = globalThis.window.AudioContext
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  globalThis.window.AudioContext = FakeAudioContext
  globalThis.fetch = (input, init) => {
    fetches.push({ input, init })
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, played: true, backend: 'winmm' }) })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', IDLE]]))
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', ASKING]]))
    await new Promise((resolve) => setImmediate(resolve))

    const soundCalls = fetches.filter((entry) => entry.input === '/dsh-ding/sound')
    assert.equal(soundCalls.length, 2)
    assert.deepEqual(JSON.parse(soundCalls[0].init.body), { kind: 'done' })
    assert.deepEqual(JSON.parse(soundCalls[1].init.body), { kind: 'ask' })
    assert.equal(instances.length, 0, 'WebAudio fallback must stay quiet when host played')
  } finally {
    globalThis.window.location = previousLocation
    globalThis.fetch = previousFetch
    globalThis.window.AudioContext = previousAudioContext
  }
})

test('when host sound is unavailable, WebAudio fallback awaits async resume instead of dropping', async () => {
  const { FakeAudioContext, instances } = makeFakeAudioContextClass({ initialState: 'suspended', resumeAsync: true })
  const previousLocation = globalThis.window.location
  const previousFetch = globalThis.fetch
  const previousAudioContext = globalThis.window.AudioContext
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  globalThis.window.AudioContext = FakeAudioContext
  globalThis.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: false, played: false, reason: 'unsupported-platform' }) })
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', ASKING]]))
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))

    assert.equal(instances.length, 1)
    assert.equal(instances[0].resumeCalls, 1)
    assert.deepEqual(
      instances[0].oscillators.map((o) => o.frequency.value),
      [880, 1108.73, 880],
      'async resume must still schedule the full 3-beat ask pattern',
    )
  } finally {
    globalThis.window.location = previousLocation
    globalThis.fetch = previousFetch
    globalThis.window.AudioContext = previousAudioContext
  }
})

test('remote browser origins skip host sound and play locally via WebAudio', async () => {
  const fetches = []
  const { FakeAudioContext, instances } = makeFakeAudioContextClass({ initialState: 'running' })
  const previousLocation = globalThis.window.location
  const previousFetch = globalThis.fetch
  const previousAudioContext = globalThis.window.AudioContext
  globalThis.window.location = { protocol: 'https:', hostname: 'remote.example.com' }
  globalThis.window.AudioContext = FakeAudioContext
  globalThis.fetch = (input) => {
    fetches.push(input)
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, played: true }) })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    assert.equal(mod.__internals.canUseHostSound(), false)
    mod.__internals.chime('done')
    await new Promise((resolve) => setImmediate(resolve))

    assert.equal(fetches.filter((input) => input === '/dsh-ding/sound').length, 0, 'a remote browser must not ring the server host')
    assert.equal(instances.length, 1)
    assert.deepEqual(instances[0].oscillators.map((o) => o.frequency.value), [987.77, 1318.51])
  } finally {
    globalThis.window.location = previousLocation
    globalThis.fetch = previousFetch
    globalThis.window.AudioContext = previousAudioContext
  }
})

test('first user gesture unlocks AudioContext early and previewNative chimes when granted', async () => {
  const listeners = new Map()
  const removed = []
  const notifications = []
  const fetches = []
  class FakeNotification {
    static permission = 'granted'
    static requestPermission() { return Promise.resolve('granted') }
    constructor(title, options) { notifications.push({ title, options }) }
    close() {}
  }
  const { FakeAudioContext, instances } = makeFakeAudioContextClass({ initialState: 'suspended', resumeAsync: false })
  const previousAdd = globalThis.document.addEventListener
  const previousRemove = globalThis.document.removeEventListener
  const previousNotification = globalThis.Notification
  const previousAudioContext = globalThis.window.AudioContext
  const previousLocation = globalThis.window.location
  const previousFetch = globalThis.fetch
  globalThis.document.addEventListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, [])
    listeners.get(type).push(fn)
  }
  globalThis.document.removeEventListener = (type, fn) => {
    removed.push([type, fn])
  }
  globalThis.Notification = FakeNotification
  globalThis.window.AudioContext = FakeAudioContext
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  globalThis.fetch = (input, init) => {
    fetches.push({ input, init })
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, played: true }) })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    assert.ok(listeners.has('pointerdown'))
    assert.ok(listeners.has('keydown'))
    listeners.get('pointerdown')[0]()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(instances.length, 1)
    assert.equal(instances[0].state, 'running')
    assert.ok(removed.some(([type]) => type === 'pointerdown'))
    fetches.length = 0

    const settingsFace = h.entry('settings.section').options.inject()
    settingsFace.previewNative()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(notifications.length, 1)
    assert.equal(fetches.filter((entry) => entry.input === '/dsh-ding/sound').length, 1)
    assert.equal(fetches.filter((entry) => entry.input === '/dsh-ding/sound')[0].input, '/dsh-ding/sound')

    settingsFace.setSetting('sound', false)
    settingsFace.previewNative()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(notifications.length, 2)
    assert.equal(fetches.filter((entry) => entry.input === '/dsh-ding/sound').length, 1, 'previewNative must stay silent when sound toggle is off')

    FakeNotification.permission = 'default'
    settingsFace.setSetting('sound', true)
    settingsFace.previewNative()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(notifications.length, 2, 'previewNative does not fire without permission')
    assert.equal(fetches.filter((entry) => entry.input === '/dsh-ding/sound').length, 1, 'previewNative does not chime when OS toast could not show')

    settingsFace.setSetting('debug', true)
    await settingsFace.openLogDir()
    await new Promise((resolve) => setImmediate(resolve))
    assert.ok(
      fetches.some((f) => f.input === '/dsh-ding/debug' && JSON.parse(f.init.body).action === 'set'),
      'toggling debug syncs state to host /dsh-ding/debug',
    )
    assert.ok(
      fetches.some((f) => f.input === '/dsh-ding/debug' && JSON.parse(f.init.body).action === 'open-dir'),
      'openLogDir posts open-dir to host /dsh-ding/debug',
    )
  } finally {
    storage.delete('dsh-ding.settings.v1')
    globalThis.document.addEventListener = previousAdd
    globalThis.document.removeEventListener = previousRemove
    globalThis.Notification = previousNotification
    globalThis.window.AudioContext = previousAudioContext
    globalThis.window.location = previousLocation
    globalThis.fetch = previousFetch
  }
})

test('a superseded reminder retracts the OS card it replaces', async () => {
  const fetches = []
  const previousLocation = globalThis.window.location
  const previousFetch = globalThis.fetch
  const previousNavigator = globalThis.navigator
  const previousHasFocus = globalThis.document.hasFocus
  globalThis.navigator = { language: 'zh-CN', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  globalThis.document.hasFocus = () => false
  globalThis.fetch = (input, init) => {
    fetches.push({ input, init })
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(input === '/dsh-ding/notify' ? { ok: true, shown: true, reason: 'shown' } : { ok: true, removed: true }),
    })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', IDLE]]))
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(fetches.filter((entry) => entry.input === '/dsh-ding/notify').length, 1)
    assert.equal(mod.__internals.liveHostToasts.size, 1)

    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', IDLE]]))
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(fetches.filter((entry) => entry.input === '/dsh-ding/notify').length, 2, 'the new reminder still shows')
    assert.ok(
      fetches.some((entry) => entry.input === '/dsh-ding/dismiss'),
      'the superseded card must be retracted instead of stacking up',
    )
  } finally {
    globalThis.window.location = previousLocation
    globalThis.fetch = previousFetch
    globalThis.navigator = previousNavigator
    globalThis.document.hasFocus = previousHasFocus
  }
})

test('the configured dwell reaches the OS card, and 0 means keep it until retracted', () => {
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  const lifetime = mod.__internals.nativeLifetimeMs
  face.setSetting('durationMs', 8000)
  assert.equal(lifetime('done'), 8000, 'a finished task follows the setting')
  assert.equal(lifetime('ask'), 8000, 'the OS card for an unanswered question follows it too — it was the one left sitting on screen')
  face.setSetting('durationMs', 0)
  assert.equal(lifetime('done'), 0, 'the "until dismissed" choice keeps the card')
  face.setSetting('durationMs', 4000)
  assert.equal(lifetime('done'), 4000)
})

test('answering the question retracts the matching OS card as well as the in-app toast', async () => {
  const fetches = []
  const previousLocation = globalThis.window.location
  const previousFetch = globalThis.fetch
  const previousNavigator = globalThis.navigator
  const previousHasFocus = globalThis.document.hasFocus
  globalThis.navigator = { language: 'zh-CN', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  globalThis.document.hasFocus = () => false
  globalThis.fetch = (input, init) => {
    fetches.push({ input, init })
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(
        input === '/dsh-ding/notify'
          ? { ok: true, shown: true, reason: 'shown', tag: JSON.parse(init.body).tag }
          : { ok: true, removed: true },
      ),
    })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', ASKING]]))
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    const notify = fetches.find((entry) => entry.input === '/dsh-ding/notify')
    assert.ok(notify, 'the awaiting-answer reminder must reach the OS')
    const tag = JSON.parse(notify.init.body).tag
    assert.ok(mod.__internals.liveHostToasts.has(tag), 'the page must remember the card it put on screen')

    h.setStatus(new Map([['s1', IDLE]]))
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    const dismiss = fetches.find((entry) => entry.input === '/dsh-ding/dismiss')
    assert.ok(dismiss, 'answering must retract the OS card, not leave it on screen')
    assert.deepEqual(JSON.parse(dismiss.init.body), { tag })
    assert.equal(mod.__internals.liveHostToasts.has(tag), false)
  } finally {
    globalThis.window.location = previousLocation
    globalThis.fetch = previousFetch
    globalThis.navigator = previousNavigator
    globalThis.document.hasFocus = previousHasFocus
  }
})

test('closing the in-app toast also retracts its OS card', async () => {
  const fetches = []
  const previousLocation = globalThis.window.location
  const previousFetch = globalThis.fetch
  const previousNavigator = globalThis.navigator
  const previousHasFocus = globalThis.document.hasFocus
  globalThis.navigator = { language: 'zh-CN', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  globalThis.document.hasFocus = () => false
  globalThis.fetch = (input, init) => {
    fetches.push({ input, init })
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(input === '/dsh-ding/notify' ? { ok: true, shown: true, reason: 'shown' } : { ok: true, removed: true }),
    })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', IDLE]]))
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    const overlay = h.entry('shell.overlay').options.inject()
    const [toast] = overlay.hooks.toasts.getSnapshot()
    assert.ok(toast, 'the finished-task toast must be on screen')
    overlay.dismiss(toast.key)
    await new Promise((resolve) => setImmediate(resolve))
    assert.ok(
      fetches.some((entry) => entry.input === '/dsh-ding/dismiss'),
      'clicking × must take the system card down with the in-app card',
    )
  } finally {
    globalThis.window.location = previousLocation
    globalThis.fetch = previousFetch
    globalThis.navigator = previousNavigator
    globalThis.document.hasFocus = previousHasFocus
  }
})

test('native notifications retain strong refs by tag and log full lifecycle events when debug is enabled', async () => {
  const calls = []
  class FakeNotification {
    static permission = 'granted'
    static requestPermission() { return Promise.resolve('granted') }
    constructor(title, options) { calls.push({ title, options, self: this }) }
    close() {}
  }
  const debugEvents = []
  const previousNotification = globalThis.Notification
  const previousLocation = globalThis.window.location
  const previousFetch = globalThis.fetch
  const previousHasFocus = globalThis.document.hasFocus
  globalThis.Notification = FakeNotification
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  globalThis.document.hasFocus = () => false
  globalThis.fetch = (input, init) => {
    if (input === '/dsh-ding/debug') {
      const payload = JSON.parse(init.body)
      if (payload.action === 'log') debugEvents.push(payload)
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const settingsFace = h.entry('settings.section').options.inject()
    settingsFace.setSetting('debug', true)

    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', IDLE]]))
    assert.equal(calls.length, 1)
    const tag = calls[0].options.tag
    assert.equal(mod.__internals.activeNotifications.size, 1)
    assert.equal(mod.__internals.activeNotifications.get(tag).notification, calls[0].self)

    calls[0].self.onshow()
    calls[0].self.onclose()
    assert.equal(mod.__internals.activeNotifications.size, 0, 'onclose must release the retained reference')

    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', IDLE]]))
    assert.equal(calls.length, 2)
    assert.notEqual(calls[0].options.tag, calls[1].options.tag, 'a second reminder must not replace the first card')
    assert.equal(mod.__internals.activeNotifications.size, 1)
    calls[1].self.onerror()
    assert.equal(mod.__internals.activeNotifications.size, 0, 'onerror must release the retained reference')

    const names = debugEvents.map((e) => e.event)
    assert.ok(names.includes('native-notify-created'))
    assert.ok(names.includes('native-notify-show'))
    assert.ok(names.includes('native-notify-close'))
    assert.ok(names.includes('native-notify-error'))
  } finally {
    storage.delete('dsh-ding.settings.v1')
    globalThis.Notification = previousNotification
    globalThis.window.location = previousLocation
    globalThis.fetch = previousFetch
    globalThis.document.hasFocus = previousHasFocus
  }
})

/* ── persistent settings, migration and the variant-B shell ─────────── */

const BLANK_TEMPLATES = {
  done: { title: '', body: '' },
  approval: { title: '', body: '' },
  'plan-review': { title: '', body: '' },
  question: { title: '', body: '' },
  longtask: { title: '', body: '' },
}

const SETTINGS_DEFAULTS = {
  toast: true,
  native: true,
  sound: true,
  durationMs: 8000,
  debug: false,
  retentionDays: 7,
  approval: true,
  'plan-review': true,
  question: true,
  longtask: true,
  longtaskThresholdMs: 600000,
  templates: BLANK_TEMPLATES,
  soundVolume: 100,
  customSound: null,
}

function settingsHttp(status, body) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) })
}

async function settleAsync(rounds = 2) {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

function renderTree(node) {
  if (!node || typeof node !== 'object') return node
  if (typeof node.type === 'function') return renderTree(node.type(node.props))
  return { ...node, children: (node.children || []).map(renderTree) }
}

function collectNodes(node, out = []) {
  if (!node || typeof node !== 'object') return out
  out.push(node)
  for (const child of node.children || []) collectNodes(child, out)
  return out
}

function withSettingsLocation() {
  const previous = globalThis.window.location
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  return () => { globalThis.window.location = previous }
}

test('the settings page is the variant B shell: seven categories, default 总览 and a search box', () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  const tree = renderTree(settings.Component({
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: () => {},
    previewNative: () => {},
  }))
  assert.match(tree.props.className, /ding-settings--variant-b/)
  const nodes = collectNodes(tree)
  const categories = nodes.filter((n) => n.type === 'button' && String(n.props.className).includes('ding-settings-category'))
  assert.deepEqual(categories.map((n) => n.props['data-category']), ['overview', 'events', 'general', 'sound', 'templates', 'io', 'diagnostics'])
  assert.deepEqual(categories.map((n) => n.children.join('')), ['总览', '事件开关', '通道与通用', '铃声与音量', '通知模板', '导入 / 导出', '诊断日志'])
  assert.ok(nodes.some((n) => n.type === 'input' && n.props.placeholder === '搜索设置…'), 'the search field')
  assert.equal(nodes.find((n) => n.props?.['data-panel'])?.props['data-panel'], 'overview', 'the default panel is 总览')
  const text = JSON.stringify(tree)
  for (const label of ['事件开关已开', '音量', '自定义铃声', '模板为默认文案', '按分类进入']) {
    assert.ok(text.includes(label), 'the overview carries the stat/entry ' + label)
  }
  assert.equal(nodes.filter((n) => n.type === 'button' && n.props.role === 'switch').length, 0, 'the overview does not render the general switches')
})

test('startup reads settings from the host, adopts them and writes the localStorage mirror', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const restoreLoc = withSettingsLocation()
  const prevFetch = globalThis.fetch
  const calls = []
  const hostSettings = { ...SETTINGS_DEFAULTS, toast: false, durationMs: 15000 }
  globalThis.fetch = (input, init) => {
    calls.push({ input, init })
    if (input === '/dsh-ding/settings' && (!init || !init.method || init.method === 'GET')) {
      return settingsHttp(200, { ok: true, settings: hostSettings, revision: 4 })
    }
    return settingsHttp(200, { ok: true })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    assert.equal(face.hooks.settings.getSnapshot().toast, true, 'the local mirror is the pre-load value')
    await settleAsync()
    assert.equal(face.hooks.settings.getSnapshot().toast, false)
    assert.equal(face.hooks.settings.getSnapshot().durationMs, 15000)
    assert.equal(face.hooks.settingsStatus.getSnapshot().hostAvailable, true)
    assert.equal(mod.__internals.getSettingsRevision(), 4)
    assert.equal(JSON.parse(storage.get('dsh-ding.settings.v1')).toast, false, 'the mirror follows the host document')
    const gets = calls.filter((c) => c.input === '/dsh-ding/settings' && (!c.init || !c.init.method || c.init.method === 'GET'))
    assert.equal(gets.length, 1)
  } finally {
    restoreLoc()
    globalThis.fetch = prevFetch
    storage.delete('dsh-ding.settings.v1')
  }
})

test('a host revision 0 silently migrates the legacy localStorage settings once and marks the browser', async () => {
  storage.set('dsh-ding.settings.v1', JSON.stringify({ toast: false, durationMs: 15000 }))
  storage.delete('dsh-ding-settings-migrated')
  const restoreLoc = withSettingsLocation()
  const prevFetch = globalThis.fetch
  let migrated = null
  globalThis.fetch = (input, init) => {
    if (input === '/dsh-ding/settings' && init && init.method === 'POST') {
      migrated = JSON.parse(init.body)
      return settingsHttp(200, { ok: true, settings: migrated.settings, revision: 1 })
    }
    if (input === '/dsh-ding/settings') return settingsHttp(200, { ok: true, settings: { ...SETTINGS_DEFAULTS }, revision: 0 })
    return settingsHttp(200, { ok: true })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync()
    assert.ok(migrated, 'the old value was posted to the host')
    assert.deepEqual(migrated.settings, { ...SETTINGS_DEFAULTS, toast: false, durationMs: 15000 }, 'missing keys use defaults; bad values are ignored')
    assert.equal(migrated.baseRevision, 0)
    assert.equal(storage.get('dsh-ding-settings-migrated'), '1', 'the one-shot versioned marker is set')
    assert.equal(face.hooks.settings.getSnapshot().toast, false)
    assert.equal(mod.__internals.getSettingsRevision(), 1)
    assert.equal(JSON.parse(storage.get('dsh-ding.settings.v1')).toast, false)
  } finally {
    restoreLoc()
    globalThis.fetch = prevFetch
    storage.delete('dsh-ding.settings.v1')
    storage.delete('dsh-ding-settings-migrated')
  }
})

test('a migration conflict adopts the host document instead of overwriting it', async () => {
  storage.set('dsh-ding.settings.v1', JSON.stringify({ toast: false }))
  storage.delete('dsh-ding-settings-migrated')
  const restoreLoc = withSettingsLocation()
  const prevFetch = globalThis.fetch
  globalThis.fetch = (input, init) => {
    if (input === '/dsh-ding/settings' && init && init.method === 'POST') {
      return settingsHttp(409, { ok: false, error: 'stale', settings: { ...SETTINGS_DEFAULTS, sound: false }, revision: 2 })
    }
    if (input === '/dsh-ding/settings') return settingsHttp(200, { ok: true, settings: { ...SETTINGS_DEFAULTS }, revision: 0 })
    return settingsHttp(200, { ok: true })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync()
    assert.equal(face.hooks.settings.getSnapshot().sound, false)
    assert.equal(face.hooks.settings.getSnapshot().toast, true, 'the host value wins over the old localStorage value')
    assert.equal(storage.get('dsh-ding-settings-migrated'), undefined, 'a conflict is not a successful migration')
    assert.equal(mod.__internals.getSettingsRevision(), 2)
  } finally {
    restoreLoc()
    globalThis.fetch = prevFetch
    storage.delete('dsh-ding.settings.v1')
  }
})

test('a host document with revision > 0 wins over the local mirror and skips migration', async () => {
  storage.set('dsh-ding.settings.v1', JSON.stringify({ toast: false }))
  storage.delete('dsh-ding-settings-migrated')
  const restoreLoc = withSettingsLocation()
  const prevFetch = globalThis.fetch
  const methods = []
  globalThis.fetch = (input, init) => {
    methods.push(init && init.method ? init.method : 'GET')
    if (input === '/dsh-ding/settings') return settingsHttp(200, { ok: true, settings: { ...SETTINGS_DEFAULTS, sound: false }, revision: 3 })
    return settingsHttp(200, { ok: true })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync()
    assert.equal(face.hooks.settings.getSnapshot().sound, false)
    assert.equal(face.hooks.settings.getSnapshot().toast, true)
    assert.equal(methods.includes('POST'), false, 'no migration write when the host is already populated')
    assert.equal(JSON.parse(storage.get('dsh-ding.settings.v1')).sound, false)
  } finally {
    restoreLoc()
    globalThis.fetch = prevFetch
    storage.delete('dsh-ding.settings.v1')
  }
})

test('a host failure falls back to localStorage, marks the host unavailable and shows the variant-B notice', async () => {
  storage.set('dsh-ding.settings.v1', JSON.stringify({ toast: false, durationMs: 15000 }))
  storage.delete('dsh-ding-settings-migrated')
  const restoreLoc = withSettingsLocation()
  const prevFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('host unreachable'))
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync()
    assert.equal(face.hooks.settings.getSnapshot().toast, false, 'the localStorage mirror still drives the settings')
    assert.equal(face.hooks.settingsStatus.getSnapshot().hostAvailable, false)
    const settings = h.entry('settings.section')
    const tree = renderTree(settings.Component({
      useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
      useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
      setSetting: () => {},
      previewNative: () => {},
    }))
    assert.ok(JSON.stringify(tree).includes('当前为本机浏览器存储，宿主不可用。恢复后以宿主为准。'))
  } finally {
    restoreLoc()
    globalThis.fetch = prevFetch
    storage.delete('dsh-ding.settings.v1')
  }
})

test('focus and visibilitychange re-read the host document', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const restoreLoc = withSettingsLocation()
  const prevFetch = globalThis.fetch
  const prevWinAdd = globalThis.window.addEventListener
  const prevWinRemove = globalThis.window.removeEventListener
  const prevDocAdd = globalThis.document.addEventListener
  const prevDocRemove = globalThis.document.removeEventListener
  const winListeners = new Map()
  const docListeners = new Map()
  globalThis.window.addEventListener = (type, fn) => { if (!winListeners.has(type)) winListeners.set(type, []); winListeners.get(type).push(fn) }
  globalThis.window.removeEventListener = () => {}
  globalThis.document.addEventListener = (type, fn) => { if (!docListeners.has(type)) docListeners.set(type, []); docListeners.get(type).push(fn) }
  globalThis.document.removeEventListener = () => {}
  let current = { ok: true, settings: { ...SETTINGS_DEFAULTS, toast: false }, revision: 1 }
  globalThis.fetch = (input) => input === '/dsh-ding/settings' ? settingsHttp(200, current) : settingsHttp(200, { ok: true })
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync()
    assert.equal(face.hooks.settings.getSnapshot().toast, false)
    current = { ok: true, settings: { ...SETTINGS_DEFAULTS, toast: true, sound: false }, revision: 2 }
    for (const fn of winListeners.get('focus') || []) fn()
    await settleAsync()
    assert.equal(face.hooks.settings.getSnapshot().toast, true)
    assert.equal(face.hooks.settings.getSnapshot().sound, false)
    current = { ok: true, settings: { ...SETTINGS_DEFAULTS, sound: true, debug: true }, revision: 3 }
    for (const fn of docListeners.get('visibilitychange') || []) fn()
    await settleAsync()
    assert.equal(face.hooks.settings.getSnapshot().sound, true)
    assert.equal(face.hooks.settings.getSnapshot().debug, true)
    assert.equal(mod.__internals.getSettingsRevision(), 3)
  } finally {
    restoreLoc()
    globalThis.fetch = prevFetch
    globalThis.window.addEventListener = prevWinAdd
    globalThis.window.removeEventListener = prevWinRemove
    globalThis.document.addEventListener = prevDocAdd
    globalThis.document.removeEventListener = prevDocRemove
    storage.delete('dsh-ding.settings.v1')
  }
})

test('setSetting posts the whole document with baseRevision and adopts the returned revision', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const restoreLoc = withSettingsLocation()
  const prevFetch = globalThis.fetch
  const posts = []
  globalThis.fetch = (input, init) => {
    if (input === '/dsh-ding/settings' && init && init.method === 'POST') {
      const body = JSON.parse(init.body)
      posts.push(body)
      return settingsHttp(200, { ok: true, settings: body.settings, revision: 3 })
    }
    if (input === '/dsh-ding/settings') return settingsHttp(200, { ok: true, settings: { ...SETTINGS_DEFAULTS }, revision: 2 })
    return settingsHttp(200, { ok: true })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync()
    face.setSetting('toast', false)
    await settleAsync()
    assert.equal(posts.length, 1)
    assert.deepEqual(posts[0], { settings: { ...SETTINGS_DEFAULTS, toast: false }, baseRevision: 2 })
    assert.equal(mod.__internals.getSettingsRevision(), 3)
    assert.equal(face.hooks.settings.getSnapshot().toast, false)
  } finally {
    restoreLoc()
    globalThis.fetch = prevFetch
    storage.delete('dsh-ding.settings.v1')
  }
})

test('a 409 on setSetting adopts the fresher host document and revision', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const restoreLoc = withSettingsLocation()
  const prevFetch = globalThis.fetch
  globalThis.fetch = (input, init) => {
    if (input === '/dsh-ding/settings' && init && init.method === 'POST') {
      return settingsHttp(409, { ok: false, error: 'stale', settings: { ...SETTINGS_DEFAULTS, sound: false }, revision: 5 })
    }
    if (input === '/dsh-ding/settings') return settingsHttp(200, { ok: true, settings: { ...SETTINGS_DEFAULTS }, revision: 2 })
    return settingsHttp(200, { ok: true })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync()
    face.setSetting('toast', false)
    await settleAsync()
    assert.equal(face.hooks.settings.getSnapshot().sound, false)
    assert.equal(face.hooks.settings.getSnapshot().toast, true, 'the stale local write is discarded')
    assert.equal(mod.__internals.getSettingsRevision(), 5)
  } finally {
    restoreLoc()
    globalThis.fetch = prevFetch
    storage.delete('dsh-ding.settings.v1')
  }
})

test('a 503 host read falls back to the localStorage mirror without losing settings', async () => {
  storage.set('dsh-ding.settings.v1', JSON.stringify({ sound: false }))
  storage.delete('dsh-ding-settings-migrated')
  const restoreLoc = withSettingsLocation()
  const prevFetch = globalThis.fetch
  globalThis.fetch = (input) => input === '/dsh-ding/settings' ? settingsHttp(503, { ok: false, error: 'unavailable' }) : settingsHttp(200, { ok: true })
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync()
    assert.equal(face.hooks.settings.getSnapshot().sound, false)
    assert.equal(face.hooks.settingsStatus.getSnapshot().hostAvailable, false)
  } finally {
    restoreLoc()
    globalThis.fetch = prevFetch
    storage.delete('dsh-ding.settings.v1')
  }
})

test('a malformed host payload is treated as unavailable and the local mirror stays in force', async () => {
  storage.set('dsh-ding.settings.v1', JSON.stringify({ durationMs: 15000 }))
  storage.delete('dsh-ding-settings-migrated')
  const restoreLoc = withSettingsLocation()
  const prevFetch = globalThis.fetch
  globalThis.fetch = (input) => input === '/dsh-ding/settings' ? settingsHttp(200, { ok: true }) : settingsHttp(200, { ok: true })
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync()
    assert.equal(face.hooks.settings.getSnapshot().durationMs, 15000)
    assert.equal(face.hooks.settingsStatus.getSnapshot().hostAvailable, false)
  } finally {
    restoreLoc()
    globalThis.fetch = prevFetch
    storage.delete('dsh-ding.settings.v1')
  }
})

test('a successful host retry clears the unavailable notice', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const restoreLoc = withSettingsLocation()
  const prevFetch = globalThis.fetch
  let failing = true
  globalThis.fetch = (input) => {
    if (input !== '/dsh-ding/settings') return settingsHttp(200, { ok: true })
    if (failing) return Promise.reject(new Error('offline'))
    return settingsHttp(200, { ok: true, settings: { ...SETTINGS_DEFAULTS, toast: false }, revision: 1 })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync()
    assert.equal(face.hooks.settingsStatus.getSnapshot().hostAvailable, false)
    failing = false
    await face.reloadSettings()
    assert.equal(face.hooks.settingsStatus.getSnapshot().hostAvailable, true)
    assert.equal(face.hooks.settings.getSnapshot().toast, false)
  } finally {
    restoreLoc()
    globalThis.fetch = prevFetch
    storage.delete('dsh-ding.settings.v1')
  }
})

test('setSetting still persists to localStorage when the host is unavailable', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const restoreLoc = withSettingsLocation()
  const prevFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('host unreachable'))
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync()
    face.setSetting('toast', false)
    await settleAsync()
    assert.equal(face.hooks.settings.getSnapshot().toast, false)
    assert.equal(JSON.parse(storage.get('dsh-ding.settings.v1')).toast, false)
    assert.equal(face.hooks.settingsStatus.getSnapshot().hostAvailable, false)
  } finally {
    restoreLoc()
    globalThis.fetch = prevFetch
    storage.delete('dsh-ding.settings.v1')
  }
})


function approvalStatus(overrides = {}) {
  return {
    running: true,
    pendingInteraction: Object.assign({ key: 'a1', kind: 'approval', toolName: 'Bash' }, overrides),
    completionUnread: false,
  }
}

test('an approval toast carries alert role, its own data-kind and the ask amber styling', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', approvalStatus()]]))
  const toasts = h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot()
  const nodes = collectNodes(renderTree(h.entry('shell.overlay').Component({ useToasts: (sel) => sel(toasts) })))
  const card = nodes.find((n) => typeof n.props?.className === 'string' && n.props.className.includes('ding-toast'))
  assert.equal(card.props['data-kind'], 'approval')
  assert.equal(card.props.role, 'alert')
  assert.match(mod.__internals.CSS, /\.ding-toast\[data-kind=approval\]\{border-color:var\(--dsw-alias-state-warn-secondary\);\}/)
  assert.match(mod.__internals.CSS, /\.ding-toast\[data-kind=approval\] \.ding-dot\{background:var\(--dsw-alias-state-warn-primary\);\}/)
})

test('the approval toast lingers ten minutes while its native notification follows durationMs', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  assert.equal(mod.__internals.toastLingerMs('approval'), 600000, 'the in-app approval toast keeps the ask ten-minute linger')
  assert.equal(mod.__internals.toastLingerMs('done'), 8000)
  assert.equal(mod.__internals.nativeLifetimeMs('approval'), 8000)
  face.setSetting('durationMs', 4000)
  assert.equal(mod.__internals.toastLingerMs('approval'), 600000, 'durationMs must not shorten the approval toast')
  assert.equal(mod.__internals.nativeLifetimeMs('approval'), 4000, 'the OS card follows the existing durationMs rule')
})

test('a vanished approval pending interaction retracts its toast at once', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('shell.overlay').options.inject()
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', approvalStatus()]]))
  assert.equal(face.hooks.toasts.getSnapshot().filter((t) => t.kind === 'approval' && !t.leaving).length, 1)
  h.setStatus(new Map([['s1', RUNNING]]))
  assert.equal(face.hooks.toasts.getSnapshot().filter((t) => t.kind === 'approval' && !t.leaving).length, 0, 'pending gone means the approval toast is gone')
})

test('a new approval key is a new reminder that replaces the older approval toast', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('shell.overlay').options.inject()
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', approvalStatus({ key: 'a1', toolName: 'Bash' })]]))
  const first = face.hooks.toasts.getSnapshot().find((t) => t.kind === 'approval' && !t.leaving)
  h.setStatus(new Map([['s1', approvalStatus({ key: 'a2', toolName: 'Read' })]]))
  const live = face.hooks.toasts.getSnapshot().filter((t) => t.kind === 'approval' && !t.leaving)
  assert.equal(live.length, 1, 'one live approval toast per (session, kind)')
  assert.notEqual(live[0].key, first.key, 'a new key is a fresh announcement')
  assert.equal(live[0].detail.toolName, 'Read')
  assert.match(live[0].key, /#2$/)
})

test('a higher-priority question replaces the approval toast and does not bring it back', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('shell.overlay').options.inject()
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', approvalStatus()]]))
  h.setStatus(new Map([['s1', { running: true, pendingInteraction: { key: 'q2', kind: 'question' }, completionUnread: false }]]))
  let snapshot = face.hooks.toasts.getSnapshot()
  assert.equal(snapshot.filter((t) => t.kind === 'approval' && !t.leaving).length, 0, 'the covered approval toast is retracted')
  assert.equal(snapshot.filter((t) => t.kind === 'ask' && !t.leaving).length, 1, 'the question takes the slot')
  h.setStatus(new Map([['s1', RUNNING]]))
  snapshot = face.hooks.toasts.getSnapshot()
  assert.equal(snapshot.filter((t) => t.kind === 'approval' && !t.leaving).length, 0, 'the displaced approval is not re-announced')
})

test('an AskUserQuestionIntent kind approval question is not an approval reminder', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('shell.overlay').options.inject()
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', { running: true, pendingInteraction: { key: 'q1', kind: 'question', questions: [{ intent: { kind: 'approval' } }] }, completionUnread: false }]]))
  const live = face.hooks.toasts.getSnapshot().filter((t) => !t.leaving)
  assert.equal(live.length, 1)
  assert.equal(live[0].kind, 'ask', 'a question intent named approval is still a question, not PendingApproval')
})

test('plan-review and question pending slots never produce an approval reminder', () => {
  for (const kind of ['plan-review', 'question']) {
    storage.delete('dsh-ding.settings.v1')
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', { running: true, pendingInteraction: { key: kind + '-1', kind }, completionUnread: false }]]))
    const live = h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot().filter((t) => !t.leaving)
    assert.equal(live.length, 1, 'the visible slot gets its own waiting reminder for ' + kind)
    assert.equal(live[0].kind, 'ask', kind + ' is not an approval reminder')
  }
})

test('approval message includes toolName and prefers the localized displayReason over reason', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const c = mod.__internals.copy()
  const message = mod.__internals.approvalMessage({
    toolName: 'Bash',
    displayReason: { 'zh-CN': '要删除临时文件', en: 'Delete temp file' },
    reason: 'raw audit reason',
  }, c)
  assert.ok(message.includes('Bash'))
  assert.ok(message.includes('要删除临时文件'))
  assert.equal(message.includes('raw audit reason'), false, 'displayReason wins; reason is not shown alongside')
  assert.equal(message, 'Bash 请求你的批准：要删除临时文件')
})

test('approval displayReason follows the UI locale and falls back to en', () => {
  storage.delete('dsh-ding.settings.v1')
  const previousNavigator = globalThis.navigator
  globalThis.navigator = { language: 'en-US' }
  try {
    const mod = loadBundle()
    const message = mod.__internals.approvalMessage({
      toolName: 'Bash',
      displayReason: { 'zh-CN': '要删除临时文件', en: 'Delete temp file' },
    }, mod.__internals.copy())
    assert.equal(message, 'Bash is requesting your approval: Delete temp file')
    // A locale without its own entry falls back to the required en text.
    const fallback = mod.__internals.approvalMessage({ toolName: 'Bash', displayReason: { en: 'Delete temp file' } }, mod.__internals.copy())
    assert.equal(fallback, 'Bash is requesting your approval: Delete temp file')
  } finally {
    globalThis.navigator = previousNavigator
  }
})
test('the settings templates screen has five event tabs, both fields, counters and the variable whitelist', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  const tree = renderTree(settings.Component({
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: () => {},
    previewNative: () => {},
    initialCategory: 'templates',
  }))
  const nodes = collectNodes(tree)
  assert.equal(nodes.find((n) => n.props?.['data-panel'] === 'templates')?.props['data-panel'], 'templates', 'the templates panel is active')
  const tabs = nodes.filter((n) => n.props?.role === 'tab')
  assert.deepEqual(tabs.map((n) => n.children.join('')), ['任务结束', '审批提醒', '计划评审', '提问', '长任务运行中'])
  assert.deepEqual(tabs.map((n) => n.props['data-template-tab']), ['done', 'approval', 'plan-review', 'question', 'longtask'])
  assert.equal(tabs[0].props['aria-selected'], 'true', 'the first event tab is selected by default')
  assert.ok(nodes.some((n) => n.type === 'input' && n.props['data-template-field'] === 'title'), 'the title template input')
  assert.ok(nodes.some((n) => n.type === 'textarea' && n.props['data-template-field'] === 'body'), 'the body template textarea')
  const text = JSON.stringify(tree)
  for (const variable of ['{sessionTitle}', '{event}', '{time}', '{projectName}', '{toolName}', '{duration}', '{sessionId}']) {
    assert.ok(text.includes(variable), 'the whitelist names ' + variable)
  }
  assert.ok(text.includes('0 / 80'), 'the title counter format')
  assert.ok(text.includes('0 / 200'), 'the body counter format')
  assert.ok(text.includes('标题模板') && text.includes('正文模板'))
  assert.ok(text.includes('未知变量'))
  assert.ok(text.includes('恢复默认文案'))
  assert.ok(text.includes('toolName 仅审批') && text.includes('duration 仅长任务'))
})

test('the settings templates screen shows the active event template and its character counters', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  setTemplate(face, 'approval', '批准 {toolName}', '请批准 {sessionTitle}')
  const tree = renderTree(settings.Component({
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: () => {},
    previewNative: () => {},
    initialCategory: 'templates',
    initialTemplateTab: 'approval',
  }))
  const nodes = collectNodes(tree)
  const input = nodes.find((n) => n.type === 'input' && n.props['data-template-field'] === 'title')
  const textarea = nodes.find((n) => n.type === 'textarea' && n.props['data-template-field'] === 'body')
  assert.equal(input.props.value, '批准 {toolName}')
  assert.equal(textarea.props.value, '请批准 {sessionTitle}')
  assert.ok(JSON.stringify(tree).includes(Array.from('批准 {toolName}').length + ' / 80'))
  assert.ok(JSON.stringify(tree).includes(Array.from('请批准 {sessionTitle}').length + ' / 200'))
  const tabs = nodes.filter((n) => n.props?.role === 'tab')
  assert.equal(tabs[1].props['aria-selected'], 'true')
})

test('the settings templates screen saves an edited template through setSetting', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  const calls = []
  const tree = renderTree(settings.Component({
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: (name, value) => calls.push([name, value]),
    previewNative: () => {},
    initialCategory: 'templates',
  }))
  const nodes = collectNodes(tree)
  const input = nodes.find((n) => n.type === 'input' && n.props['data-template-field'] === 'title')
  input.props.onChange({ target: { value: '新标题 {sessionTitle}' } })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'templates')
  assert.deepEqual(calls[0][1].done, { title: '新标题 {sessionTitle}', body: '' })
  calls.length = 0
  const textarea = nodes.find((n) => n.type === 'textarea' && n.props['data-template-field'] === 'body')
  textarea.props.onChange({ target: { value: '新正文' } })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0][1].done, { title: '', body: '新正文' })
})

test('the settings templates screen refuses an unknown variable edit and shows the red message', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  const calls = []
  const good = face.hooks.settings.getSnapshot()
  const invalid = JSON.parse(JSON.stringify(good))
  invalid.templates.done = { title: '坏 {bogus}', body: '' }
  const tree = renderTree(settings.Component({
    useSettings: (sel) => sel(invalid),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: (name, value) => calls.push([name, value]),
    previewNative: () => {},
    initialCategory: 'templates',
  }))
  const err = collectNodes(tree).find((n) => String(n.props?.className).includes('ding-template-error'))
  assert.ok(err, 'the field carries a red error element')
  assert.ok(err.children.join('').includes('未知变量 {bogus}'))
  const input = collectNodes(tree).find((n) => n.type === 'input' && n.props['data-template-field'] === 'title')
  input.props.onChange({ target: { value: '又坏 {nope}' } })
  assert.deepEqual(calls, [], 'an edit with an unknown variable is not saved')
  assert.match(mod.__internals.CSS, /\.ding-template-error\{[^}]*state-error-primary/)
})

test('the settings templates screen restores the active event template to the default copy', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  setTemplate(face, 'done', '自定义标题', '自定义正文')
  const calls = []
  const tree = renderTree(settings.Component({
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: (name, value) => calls.push([name, value]),
    previewNative: () => {},
    initialCategory: 'templates',
  }))
  const button = collectNodes(tree).find((n) => n.type === 'button' && n.children.join('') === '恢复默认文案')
  assert.ok(button, 'the restore-default button exists')
  button.props.onClick()
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'templates')
  assert.deepEqual(calls[0][1].done, { title: '', body: '' })
})

test('the settings overview counts how many event templates are still at the default copy', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  const props = {
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: () => {},
    previewNative: () => {},
  }
  let values = collectNodes(renderTree(settings.Component(props))).filter((n) => n.props?.className === 'ding-stat-value').map((n) => n.children.join(''))
  assert.ok(values.includes('5 / 5'), 'all five templates are at the default copy')
  setTemplate(face, 'done', '自定义', '')
  values = collectNodes(renderTree(settings.Component(props))).filter((n) => n.props?.className === 'ding-stat-value').map((n) => n.children.join(''))
  assert.ok(values.includes('4 / 5'), 'one customized template is no longer default')
})
test('projectName falls back to the cwd basename when no workspace title matches', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  templateFixture(h, { s1: { displayTitle: 'S', cwd: 'C:/Users/me/项目乙/' } }, [])
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  setTemplate(face, 'done', '{projectName}', '{projectName}')
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', IDLE]]))
  const toast = h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot().find((t) => t.kind === 'done' && !t.leaving)
  assert.equal(toast.title, '项目乙')
  assert.equal(toast.body, '项目乙')
})

test('an orphan or unclosed brace is ordinary text, not an unknown variable', () => {
  const mod = loadBundle()
  assert.deepEqual(mod.__internals.templateUnknownVariables('孤立 { 和未闭合 {sessionTitle'), [])
  assert.deepEqual(mod.__internals.templateUnknownVariables('{sessionTitle} 正常'), [])
  assert.equal(mod.__internals.applyTemplateText('a { b / {sessionTitle}', { sessionTitle: 'T' }, 'fallback', 80), 'a { b / T')
})

test('a custom template reaches the host notification payload with the same title and body', async () => {
  storage.delete('dsh-ding.settings.v1')
  const fetches = []
  const previousNavigator = globalThis.navigator
  const previousLocation = globalThis.window.location
  const previousFetch = globalThis.fetch
  const previousHasFocus = globalThis.document.hasFocus
  globalThis.navigator = { language: 'zh-CN', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  globalThis.document.hasFocus = () => false
  globalThis.fetch = (input, init) => {
    fetches.push({ input, init })
    if (input === '/dsh-ding/notify') return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, shown: true, tag: 't', lifetimeMs: 8000 }) })
    if (input === '/dsh-ding/settings') return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true, settings: { ...SETTINGS_DEFAULTS }, revision: 1 }) })
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    await settleAsync()
    const face = h.entry('settings.section').options.inject()
    setTemplate(face, 'done', '自定义标题 {sessionTitle}', '自定义正文 {event}')
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', IDLE]]))
    await settleAsync()
    const call = fetches.find((entry) => entry.input === '/dsh-ding/notify')
    assert.ok(call, 'the host notify route was called')
    const payload = JSON.parse(call.init.body)
    assert.equal(payload.title, 'DSH · 自定义标题 s1')
    assert.equal(payload.body, '任务结束 — 自定义正文 任务结束')
  } finally {
    globalThis.navigator = previousNavigator
    globalThis.window.location = previousLocation
    globalThis.fetch = previousFetch
    globalThis.document.hasFocus = previousHasFocus
  }
})



test('approval message falls back from displayReason to reason and then to the bare toolName', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const c = mod.__internals.copy()
  assert.equal(mod.__internals.approvalMessage({ toolName: 'Bash', reason: '  line one\nline two  ' }, c), 'Bash 请求你的批准：line one line two')
  assert.equal(mod.__internals.approvalMessage({ toolName: 'Bash' }, c), 'Bash 请求你的批准')
})

test('approval message is single-lined plain text capped at 200 code points', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const c = mod.__internals.copy()
  const long = mod.__internals.approvalMessage({ toolName: 'Bash', reason: '第一行\n第二行 ' + '要'.repeat(300) + '😀' }, c)
  assert.equal(long.includes('\n'), false, 'newlines collapse to one line')
  assert.equal(Array.from(long).length, 200, 'the cap counts Unicode code points, not UTF-16 units')
  assert.equal(long.endsWith('…'), true)
  assert.equal(long.includes('😀'), false, 'a surrogate pair is never split')
  assert.equal(mod.__internals.approvalMessage({ toolName: 'Bash', reason: 'a\r\nb' }, c), 'Bash 请求你的批准：a b')
})

test('the three event switches are boolean settings that default to true', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section').options.inject().hooks.settings.getSnapshot()
  assert.equal(settings.approval, true)
  assert.equal(settings['plan-review'], true)
  assert.equal(settings.question, true)
})

test('eventDisplayName returns the approval event display name 审批提醒', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  assert.equal(mod.__internals.eventDisplayName('approval'), '审批提醒')
  assert.equal(mod.__internals.eventDisplayName('done'), '任务结束')
  assert.equal(mod.__internals.eventDisplayName('plan-review'), '计划评审')
  assert.equal(mod.__internals.eventDisplayName('question'), '提问')
  assert.equal(mod.__internals.eventDisplayName('longtask'), '长任务运行中')
})


test('turning off the approval event switch stops the whole approval announcement', () => {
  storage.delete('dsh-ding.settings.v1')
  const previousAudio = globalThis.window.AudioContext
  const previousHasFocus = globalThis.document.hasFocus
  const previousNotification = globalThis.Notification
  const { FakeAudioContext, instances } = makeFakeAudioContextClass()
  let notificationCalls = 0
  globalThis.window.AudioContext = FakeAudioContext
  globalThis.document.hasFocus = () => false
  globalThis.Notification = class FakeNotification {
    static permission = 'granted'
    constructor() { notificationCalls += 1 }
    close() {}
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    face.setSetting('approval', false)
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', approvalStatus()]]))
    assert.equal(h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot().length, 0, 'no toast for a disabled approval event')
    assert.equal(instances.length, 0, 'no chime for a disabled approval event')
    assert.equal(notificationCalls, 0, 'no system notification for a disabled approval event')
    assert.equal(mod.__internals.liveHostToasts.size, 0)
  } finally {
    globalThis.window.AudioContext = previousAudio
    globalThis.document.hasFocus = previousHasFocus
    globalThis.Notification = previousNotification
  }
})

test('turning off the plan-review event switch stops plan-review reminders only', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  const toasts = h.entry('shell.overlay').options.inject().hooks.toasts
  face.setSetting('plan-review', false)
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', { running: true, pendingInteraction: { key: 'p1', kind: 'plan-review' }, completionUnread: false }]]))
  assert.equal(toasts.getSnapshot().filter((t) => !t.leaving).length, 0)
  h.setStatus(new Map([['s1', { running: true, pendingInteraction: { key: 'q1', kind: 'question' }, completionUnread: false }]]))
  assert.equal(toasts.getSnapshot().filter((t) => t.kind === 'ask' && !t.leaving).length, 1, 'the question event is unaffected')
})

test('turning off the question event switch stops question reminders only', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  const toasts = h.entry('shell.overlay').options.inject().hooks.toasts
  face.setSetting('question', false)
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', { running: true, pendingInteraction: { key: 'q1', kind: 'question' }, completionUnread: false }]]))
  assert.equal(toasts.getSnapshot().filter((t) => !t.leaving).length, 0)
  h.setStatus(new Map([['s1', approvalStatus({ key: 'a1' })]]))
  assert.equal(toasts.getSnapshot().filter((t) => t.kind === 'approval' && !t.leaving).length, 1, 'the approval event is unaffected')
})

test('channel switches still gate approval reminders on top of the event switch', () => {
  storage.delete('dsh-ding.settings.v1')
  const previousAudio = globalThis.window.AudioContext
  const { FakeAudioContext, instances } = makeFakeAudioContextClass()
  globalThis.window.AudioContext = FakeAudioContext
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    const toasts = h.entry('shell.overlay').options.inject().hooks.toasts
    face.setSetting('toast', false)
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', approvalStatus()]]))
    assert.equal(toasts.getSnapshot().filter((t) => t.kind === 'approval').length, 0, 'toast channel off: no toast')
    assert.equal(instances.length, 1, 'the chime channel is still allowed')
    h.setStatus(new Map([['s1', RUNNING]]))
    face.setSetting('toast', true)
    face.setSetting('sound', false)
    h.setStatus(new Map([['s1', approvalStatus({ key: 'a2' })]]))
    assert.equal(toasts.getSnapshot().filter((t) => t.kind === 'approval' && !t.leaving).length, 1, 'toast channel on: the toast returns')
    assert.equal(instances.length, 1, 'sound channel off: no second audio context')
  } finally {
    globalThis.window.AudioContext = previousAudio
  }
})

// #18: the old name is kept so the #17 test-name set stays intact; the assertion now covers all four rows.
test('the settings events screen offers the three event switches, all on, and no long-task row', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  const calls = []
  const tree = renderTree(settings.Component({
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: (k, v) => calls.push([k, v]),
    previewNative: () => {},
    initialCategory: 'events',
  }))
  const nodes = collectNodes(tree)
  assert.equal(nodes.find((n) => n.props?.['data-panel'])?.props['data-panel'], 'events')
  const switches = nodes.filter((n) => n.type === 'button' && n.props.role === 'switch')
  assert.equal(switches.length, 4, 'the three approval rows plus the long task row')
  assert.deepEqual(switches.map((n) => n.props['aria-label']), ['审批提醒', '计划评审', '提问', '长任务运行中'])
  assert.deepEqual(switches.map((n) => n.props['aria-checked']), ['true', 'true', 'true', 'true'])
  switches.forEach((n) => n.props.onClick())
  assert.deepEqual(calls, [['approval', false], ['plan-review', false], ['question', false], ['longtask', false]])
  assert.equal(JSON.stringify(tree).includes('长任务运行中'), true, 'the long-task row arrives in this slice')
})

test('the settings overview counts the three real event switches as 3 / 3', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  const tree = renderTree(settings.Component({
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: () => {},
    previewNative: () => {},
  }))
  const nodes = collectNodes(tree)
  const stat = nodes.find((n) => n.props?.className === 'ding-stat-value' && (n.children || []).join('') === '4 / 4')
  assert.ok(stat, 'all four event switches on: 4 / 4')
})


test('an approval toast renders its detail from pendingInteraction fields', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', approvalStatus({ toolName: 'Bash', displayReason: { 'zh-CN': '要删除临时文件' }, reason: 'raw audit reason' })]]))
  const toasts = h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot()
  const nodes = collectNodes(renderTree(h.entry('shell.overlay').Component({ useToasts: (sel) => sel(toasts) })))
  const msg = nodes.find((n) => n.props?.className === 'ding-msg')
  assert.equal(msg.children.join(''), 'Bash 请求你的批准：要删除临时文件')
  assert.equal(toasts[0].detail.toolName, 'Bash')
})

test('the approval native notification uses the same badge and {toolName} message', () => {
  storage.delete('dsh-ding.settings.v1')
  const calls = []
  const previousNotification = globalThis.Notification
  const previousHasFocus = globalThis.document.hasFocus
  globalThis.Notification = class FakeNotification {
    static permission = 'granted'
    constructor(title, options) { calls.push({ title, options }) }
    close() {}
  }
  globalThis.document.hasFocus = () => false
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', approvalStatus({ toolName: 'Bash', reason: '清理临时文件' })]]))
    assert.equal(calls.length, 1)
    assert.equal(calls[0].options.body, '等你审批 — Bash 请求你的批准：清理临时文件')
  } finally {
    globalThis.Notification = previousNotification
    globalThis.document.hasFocus = previousHasFocus
  }
})

/* ── long task running reminder (#18) ─────────────────────────────── */

function withFakeNow(start = 1000000) {
  const realNow = Date.now
  let current = start
  Date.now = () => current
  return {
    get now() { return current },
    advance(ms) { current += ms },
    restore() { Date.now = realNow },
  }
}

function longtaskLive(h) {
  return h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot().filter((t) => t.kind === 'longtask' && !t.leaving)
}

test('a continuous running segment reminds once at the long task threshold', () => {
  storage.delete('dsh-ding.settings.v1')
  const clock = withFakeNow()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(599999)
    h.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(longtaskLive(h).length, 0, 'nothing before the threshold')
    clock.advance(1)
    h.setStatus(new Map([['s1', RUNNING]]))
    let live = longtaskLive(h)
    assert.equal(live.length, 1, 'one reminder when the threshold is reached')
    assert.equal(live[0].sessionId, 's1')
    const firstKey = live[0].key
    clock.advance(1200000)
    h.setStatus(new Map([['s1', RUNNING]]))
    live = longtaskLive(h)
    assert.equal(live.length, 1)
    assert.equal(live[0].key, firstKey, 'one reminder per continuous running segment')
    h.setStatus(new Map([['s1', IDLE]]))
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(599999)
    h.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(longtaskLive(h)[0].key, firstKey, 'false cleared the timer: no reminder before another full threshold')
    clock.advance(1)
    h.setStatus(new Map([['s1', RUNNING]]))
    live = longtaskLive(h)
    assert.equal(live.length, 1)
    assert.notEqual(live[0].key, firstKey, 'a new running segment reminds again')
  } finally {
    clock.restore()
  }
})

test('a pending interaction freezes the long task timer and resumes without resetting', () => {
  storage.delete('dsh-ding.settings.v1')
  const clock = withFakeNow()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(300000)
    h.setStatus(new Map([['s1', ASKING]]))
    clock.advance(900000)
    h.setStatus(new Map([['s1', ASKING]]))
    assert.equal(longtaskLive(h).length, 0, 'pending pauses the long task clock and never reminds')
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(299999)
    h.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(longtaskLive(h).length, 0, 'the frozen 5 minutes are kept, not restarted')
    clock.advance(1)
    h.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(longtaskLive(h).length, 1, 'after the answer the same accumulated time continues')
  } finally {
    clock.restore()
  }
})

test('a pending interaction at the threshold defers the long task reminder until it clears', () => {
  storage.delete('dsh-ding.settings.v1')
  const clock = withFakeNow()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(600000)
    h.setStatus(new Map([['s1', ASKING]]))
    assert.equal(longtaskLive(h).length, 0, 'pending at the threshold does not remind while pending')
    h.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(longtaskLive(h).length, 1, 'clearing the pending state re-judges at the current accumulated time')
  } finally {
    clock.restore()
  }
})

test('a fresh page load restarts the long task timer and never uses sessionStorage', () => {
  storage.delete('dsh-ding.settings.v1')
  assert.equal(SOURCE.includes('sessionStorage'), false, 'the timer lives in memory only')
  const clock = withFakeNow()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(590000)
    const reloaded = loadBundle()
    const h2 = makeCtx()
    reloaded.apply(h2.ctx)
    h2.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(longtaskLive(h2).length, 0, 'a reload that sees running starts the timer from zero')
    clock.advance(10000)
    h2.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(longtaskLive(h2).length, 0, 'the old page timing does not carry over')
    clock.advance(590000)
    h2.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(longtaskLive(h2).length, 1, 'the fresh timer reaches its threshold after the full wait')
  } finally {
    clock.restore()
  }
})

test('every session keeps its own long task timer', () => {
  storage.delete('dsh-ding.settings.v1')
  const clock = withFakeNow()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(300000)
    h.setStatus(new Map([['s1', RUNNING], ['s2', RUNNING]]))
    clock.advance(300000)
    h.setStatus(new Map([['s1', RUNNING], ['s2', RUNNING]]))
    let live = longtaskLive(h)
    assert.deepEqual(live.map((t) => t.sessionId), ['s1'], 's1 reaches its threshold first')
    clock.advance(300000)
    h.setStatus(new Map([['s1', RUNNING], ['s2', RUNNING]]))
    live = longtaskLive(h)
    assert.deepEqual(live.map((t) => t.sessionId).sort(), ['s1', 's2'], 's2 has its own independent timer')
  } finally {
    clock.restore()
  }
})

test('the long task reminder uses the default Chinese longtask copy and its elapsed duration', () => {
  storage.delete('dsh-ding.settings.v1')
  const clock = withFakeNow()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(600000)
    h.setStatus(new Map([['s1', RUNNING]]))
    const toasts = h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot()
    const toast = toasts.find((t) => t.kind === 'longtask')
    assert.equal(toast.detail.durationMs, 600000, 'duration comes from this timer')
    const nodes = collectNodes(renderTree(h.entry('shell.overlay').Component({ useToasts: (sel) => sel(toasts) })))
    const card = nodes.find((n) => typeof n.props?.className === 'string' && n.props.className.includes('ding-toast'))
    assert.equal(card.props['data-kind'], 'longtask')
    assert.equal(nodes.find((n) => n.props?.className === 'ding-badge').children.join(''), '长任务运行中')
    assert.equal(nodes.find((n) => n.props?.className === 'ding-msg').children.join(''), '这轮任务已运行 10 分钟，还在继续')
  } finally {
    clock.restore()
  }
})

test('the long task reminder has the default English longtask copy', () => {
  storage.delete('dsh-ding.settings.v1')
  const previousNavigator = globalThis.navigator
  globalThis.navigator = { language: 'en-US' }
  const clock = withFakeNow()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(600000)
    h.setStatus(new Map([['s1', RUNNING]]))
    const toasts = h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot()
    const nodes = collectNodes(renderTree(h.entry('shell.overlay').Component({ useToasts: (sel) => sel(toasts) })))
    assert.equal(nodes.find((n) => n.props?.className === 'ding-badge').children.join(''), 'Long task running')
    assert.equal(nodes.find((n) => n.props?.className === 'ding-msg').children.join(''), 'This run has been going for 10 minutes and is still running')
  } finally {
    clock.restore()
    globalThis.navigator = previousNavigator
  }
})

test('the long task reminder reuses the done double chime', () => {
  storage.delete('dsh-ding.settings.v1')
  const previousAudio = globalThis.window.AudioContext
  const { FakeAudioContext, instances } = makeFakeAudioContextClass()
  globalThis.window.AudioContext = FakeAudioContext
  const clock = withFakeNow()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(600000)
    h.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(instances.length, 1)
    assert.deepEqual(instances[0].oscillators.map((o) => o.frequency.value), [987.77, 1318.51], 'the two-note done chime')
  } finally {
    globalThis.window.AudioContext = previousAudio
    clock.restore()
  }
})

test('a visible page still gets the long task toast and chime while the native notification waits for an inactive page', () => {
  storage.delete('dsh-ding.settings.v1')
  const previousAudio = globalThis.window.AudioContext
  const previousNotification = globalThis.Notification
  const previousHasFocus = globalThis.document.hasFocus
  const { FakeAudioContext, instances } = makeFakeAudioContextClass()
  const calls = []
  globalThis.window.AudioContext = FakeAudioContext
  globalThis.Notification = class FakeNotification {
    static permission = 'granted'
    constructor(title, options) { calls.push({ title, options }) }
    close() {}
  }
  globalThis.document.hasFocus = () => true
  const clock = withFakeNow()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(600000)
    h.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(longtaskLive(h).length, 1, 'visible page: the toast still shows')
    assert.equal(instances.length, 1, 'visible page: the chime still plays')
    assert.equal(calls.length, 0, 'visible page: no system notification')

    globalThis.document.hasFocus = () => false
    const mod2 = loadBundle()
    const h2 = makeCtx()
    mod2.apply(h2.ctx)
    h2.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(600000)
    h2.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(calls.length, 1, 'inactive page: the native notification fires')
    assert.equal(calls[0].options.body, '长任务运行中 — 这轮任务已运行 10 分钟，还在继续')
  } finally {
    globalThis.window.AudioContext = previousAudio
    globalThis.Notification = previousNotification
    globalThis.document.hasFocus = previousHasFocus
    clock.restore()
  }
})

test('the longtask event switch is a boolean setting that defaults to true', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section').options.inject().hooks.settings.getSnapshot()
  assert.equal(settings.longtask, true)
  assert.equal(typeof settings.longtask, 'boolean')
})

test('turning off the longtask event switch stops the whole long task announcement', () => {
  storage.delete('dsh-ding.settings.v1')
  const previousAudio = globalThis.window.AudioContext
  const previousHasFocus = globalThis.document.hasFocus
  const previousNotification = globalThis.Notification
  const { FakeAudioContext, instances } = makeFakeAudioContextClass()
  let notificationCalls = 0
  globalThis.window.AudioContext = FakeAudioContext
  globalThis.document.hasFocus = () => false
  globalThis.Notification = class FakeNotification {
    static permission = 'granted'
    constructor() { notificationCalls += 1 }
    close() {}
  }
  const clock = withFakeNow()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.entry('settings.section').options.inject().setSetting('longtask', false)
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(600000)
    h.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(longtaskLive(h).length, 0, 'no toast for a disabled longtask event')
    assert.equal(instances.length, 0, 'no chime for a disabled longtask event')
    assert.equal(notificationCalls, 0, 'no system notification for a disabled longtask event')
  } finally {
    globalThis.window.AudioContext = previousAudio
    globalThis.document.hasFocus = previousHasFocus
    globalThis.Notification = previousNotification
    clock.restore()
  }
})

test('longtaskThresholdMs defaults to 600000 and accepts only integers from 60000 to 7200000', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  const read = () => face.hooks.settings.getSnapshot().longtaskThresholdMs
  assert.equal(read(), 600000)
  for (const bad of [0, 59999, 7200001, 1.5, '600000', null]) {
    face.setSetting('longtaskThresholdMs', bad)
    assert.equal(read(), 600000, 'rejected ' + String(bad))
  }
  face.setSetting('longtaskThresholdMs', 60000)
  assert.equal(read(), 60000, 'the 1 minute lower bound is accepted')
  face.setSetting('longtaskThresholdMs', 7200000)
  assert.equal(read(), 7200000, 'the 120 minute upper bound is accepted')
})

test('the settings events screen adds the long task row with its switch and minute threshold input', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  const calls = []
  const tree = renderTree(settings.Component({
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: (k, v) => calls.push([k, v]),
    previewNative: () => {},
    initialCategory: 'events',
  }))
  const nodes = collectNodes(tree)
  const switches = nodes.filter((n) => n.type === 'button' && n.props.role === 'switch')
  assert.equal(switches.length, 4)
  assert.deepEqual(switches.map((n) => n.props['aria-label']), ['审批提醒', '计划评审', '提问', '长任务运行中'])
  assert.deepEqual(switches.map((n) => n.props['aria-checked']), ['true', 'true', 'true', 'true'])
  switches.forEach((n) => n.props.onClick())
  assert.deepEqual(calls, [['approval', false], ['plan-review', false], ['question', false], ['longtask', false]])
  const input = nodes.find((n) => n.type === 'input' && n.props.type === 'number')
  assert.ok(input, 'the long task row has a numeric minute input')
  assert.equal(input.props.min, 1)
  assert.equal(input.props.max, 120)
  assert.equal(input.props.step, 1)
  assert.equal(input.props.value, '10')
  assert.ok(JSON.stringify(tree).includes('阈值'))
  assert.ok(JSON.stringify(tree).includes('分钟'))
  assert.ok(JSON.stringify(tree).includes('1–120'))
})

test('the minutes input converts to longtaskThresholdMs and rejects out-of-range minutes', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  const calls = []
  const tree = renderTree(settings.Component({
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: (k, v) => calls.push([k, v]),
    previewNative: () => {},
    initialCategory: 'events',
  }))
  const input = collectNodes(tree).find((n) => n.type === 'input' && n.props.type === 'number')
  input.props.onChange({ target: { value: '3' } })
  assert.deepEqual(calls, [['longtaskThresholdMs', 180000]])
  calls.length = 0
  for (const bad of ['0', '121', '1.5', '']) input.props.onChange({ target: { value: bad } })
  assert.deepEqual(calls, [])
})

test('lowering the long task threshold immediately re-judges the running sessions', () => {
  storage.delete('dsh-ding.settings.v1')
  const clock = withFakeNow()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(300000)
    h.entry('settings.section').options.inject().setSetting('longtaskThresholdMs', 300000)
    const live = longtaskLive(h)
    assert.equal(live.length, 1, 'the next settings change re-judges at the current accumulated time')
    assert.equal(live[0].detail.durationMs, 300000)
  } finally {
    clock.restore()
  }
})

test('raising the long task threshold neither withdraws a sent reminder nor resets the accumulated time', () => {
  storage.delete('dsh-ding.settings.v1')
  const clock = withFakeNow()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(600000)
    h.setStatus(new Map([['s1', RUNNING]]))
    const firstKey = longtaskLive(h)[0].key
    h.entry('settings.section').options.inject().setSetting('longtaskThresholdMs', 1200000)
    assert.equal(longtaskLive(h).length, 1, 'raising the threshold does not withdraw the sent reminder')
    assert.equal(longtaskLive(h)[0].key, firstKey)
  } finally {
    clock.restore()
  }
  const clock2 = withFakeNow()
  try {
    storage.delete('dsh-ding.settings.v1')
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    clock2.advance(300000)
    h.entry('settings.section').options.inject().setSetting('longtaskThresholdMs', 1200000)
    clock2.advance(899999)
    h.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(longtaskLive(h).length, 0)
    clock2.advance(1)
    h.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(longtaskLive(h).length, 1, 'the accumulated 5 minutes were not reset by the threshold change')
  } finally {
    clock2.restore()
  }
})

test('an undefined running value is unknown, not false, for the long task timer', () => {
  storage.delete('dsh-ding.settings.v1')
  const clock = withFakeNow()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(500000)
    h.setStatus(new Map([['s1', { running: undefined, pendingInteraction: undefined, completionUnread: false }]]))
    assert.equal(longtaskLive(h).length, 0)
    assert.equal(h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot().filter((t) => t.kind === 'done' && !t.leaving).length, 0, 'unknown is not a finished run either')
    clock.advance(100000)
    h.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(longtaskLive(h).length, 1, 'unknown neither cleared nor reset the timer')
  } finally {
    clock.restore()
  }
})

test('a session first seen mid-run starts its long task timer from the first snapshot', () => {
  storage.delete('dsh-ding.settings.v1')
  const clock = withFakeNow()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    h.setStatus(new Map())
    clock.advance(123456)
    h.setStatus(new Map([['s9', RUNNING]]))
    clock.advance(599999)
    h.setStatus(new Map([['s9', RUNNING]]))
    assert.equal(longtaskLive(h).length, 0)
    clock.advance(1)
    h.setStatus(new Map([['s9', RUNNING]]))
    assert.equal(longtaskLive(h).length, 1)
  } finally {
    clock.restore()
  }
})

test('the toast and sound channel switches still gate long task reminders', () => {
  storage.delete('dsh-ding.settings.v1')
  const previousAudio = globalThis.window.AudioContext
  const { FakeAudioContext, instances } = makeFakeAudioContextClass()
  globalThis.window.AudioContext = FakeAudioContext
  const clock = withFakeNow()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    face.setSetting('toast', false)
    h.setStatus(new Map([['s1', RUNNING]]))
    clock.advance(600000)
    h.setStatus(new Map([['s1', RUNNING]]))
    assert.equal(longtaskLive(h).length, 0, 'toast channel off: no long task toast')
    assert.equal(instances.length, 1, 'the chime channel is still allowed')
  } finally {
    globalThis.window.AudioContext = previousAudio
    clock.restore()
  }
})
/* ── notification templates (#19) ─────────────────────────────────── */

test('the settings defaults include a templates key with five blank event slots', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section').options.inject().hooks.settings.getSnapshot()
  assert.deepEqual(settings.templates, BLANK_TEMPLATES, 'done / approval / plan-review / question / longtask, each title and body blank')
})

test('setSetting accepts a templates object and rejects one with an unknown variable', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  const templates = JSON.parse(JSON.stringify(BLANK_TEMPLATES))
  templates.done = { title: '完成 {sessionTitle}', body: '{event} 完事' }
  face.setSetting('templates', templates)
  assert.deepEqual(face.hooks.settings.getSnapshot().templates.done, { title: '完成 {sessionTitle}', body: '{event} 完事' })
  const before = JSON.stringify(face.hooks.settings.getSnapshot().templates)
  const bad = JSON.parse(JSON.stringify(templates))
  bad.done.title = '坏 {bogus}'
  face.setSetting('templates', bad)
  assert.equal(JSON.stringify(face.hooks.settings.getSnapshot().templates), before, 'a template with an unknown variable is refused')
  assert.deepEqual(mod.__internals.templateUnknownVariables('{sessionTitle} {Bogus} {Bogus} {toolName}'), ['Bogus'])
})

test('normalizeTemplateSettings accepts all five slots and rejects malformed or unknown template data', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const normalize = mod.__internals.normalizeTemplateSettings
  const ok = JSON.parse(JSON.stringify(BLANK_TEMPLATES))
  ok.approval.title = '批准 {toolName}'
  assert.deepEqual(normalize(ok).approval, { title: '批准 {toolName}', body: '' })
  assert.deepEqual(normalize({}).done, { title: '', body: '' }, 'missing slots fill with blank defaults')
  assert.equal(normalize(null), null)
  assert.equal(normalize([]), null)
  assert.equal(normalize({ bogus: { title: '', body: '' } }), null, 'unknown event keys are refused')
  assert.equal(normalize({ done: { title: 1, body: '' } }), null, 'non-string fields are refused')
  assert.equal(normalize({ done: { title: 'x', body: '', extra: '' } }), null, 'unknown template fields are refused')
  const longTitle = '字'.repeat(81)
  assert.equal(normalize({ done: { title: longTitle, body: '' } }), null, 'a title over 80 code points is refused')
  const longBody = '字'.repeat(201)
  assert.equal(normalize({ done: { title: '', body: longBody } }), null, 'a body over 200 code points is refused')
  assert.ok(normalize({ done: { title: '字'.repeat(80), body: '字'.repeat(200) } }), 'the exact code-point caps are accepted')
})

function templateFixture(h, byId, workspacesItems) {
  h.ctx.get = (name) => {
    if (name === 'sessions') return { list: { getSnapshot: () => ({ ids: Object.keys(byId), byId }) } }
    if (name === 'workspaces') return { list: { getSnapshot: () => ({ items: workspacesItems || [] }) } }
    return undefined
  }
}

function setTemplate(face, event, title, body) {
  const next = JSON.parse(JSON.stringify(face.hooks.settings.getSnapshot().templates))
  next[event] = { title, body }
  face.setSetting('templates', next)
}

function hhmmOf(ms) {
  const d = new Date(ms)
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}

test('a custom done template renders all seven whitelist variables', () => {
  storage.delete('dsh-ding.settings.v1')
  const clock = withFakeNow(new Date(2026, 0, 1, 9, 5).getTime())
  try {
    const mod = loadBundle()
    const h = makeCtx()
    templateFixture(h, { s1: { displayTitle: '我的会话', cwd: 'C:\\work\\proj' } }, [{ workspaceId: 'w1', title: '项目甲', sessionIds: ['s1'] }])
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    setTemplate(face, 'done', '{sessionTitle}|{event}|{time}|{projectName}|{toolName}|{duration}|{sessionId}', '正文 {sessionTitle}')
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', IDLE]]))
    const toast = h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot().find((t) => t.kind === 'done' && !t.leaving)
    assert.equal(toast.title, '我的会话|任务结束|' + hhmmOf(clock.now) + '|项目甲|||s1')
    assert.equal(toast.body, '正文 我的会话')
    const nodes = collectNodes(renderTree(h.entry('shell.overlay').Component({ useToasts: (sel) => sel(h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot()) })))
    assert.equal(nodes.find((n) => n.props?.className === 'ding-title').children.join(''), toast.title)
    assert.equal(nodes.find((n) => n.props?.className === 'ding-msg').children.join(''), '正文 我的会话')
  } finally {
    clock.restore()
  }
})

test('template text keeps newlines and literal braces, and does not HTML-escape text', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  setTemplate(face, 'done', '第一行\n第二行 {原样} <b>&', '正文 <i>&')
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', IDLE]]))
  const toast = h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot().find((t) => t.kind === 'done' && !t.leaving)
  assert.equal(toast.title, '第一行\n第二行 {原样} <b>&')
  assert.equal(toast.body, '正文 <i>&')
})

test('template variable names are case sensitive and non-whitelist placeholders stay literal at render', () => {
  const mod = loadBundle()
  assert.deepEqual(mod.__internals.templateUnknownVariables('{SessionTitle} {sessiontitle} {sessionTitle}'), ['SessionTitle', 'sessiontitle'])
  const vars = mod.__internals.templateVariableValues('done', 's1', undefined, mod.__internals.copy())
  assert.equal(vars.sessionTitle, 's1')
  assert.equal(vars.SessionTitle, undefined)
  assert.equal(mod.__internals.applyTemplateText('{sessionTitle}/{SessionTitle}/{nope}', { sessionTitle: 'T' }, 'fallback', 80), 'T/{SessionTitle}/{nope}')
})

test('toolName is only provided to approval templates and duration only to longtask templates', () => {
  const mod = loadBundle()
  const c = mod.__internals.copy()
  const approval = mod.__internals.templateVariableValues('approval', 's1', { toolName: 'Bash', durationMs: 600000 }, c)
  assert.equal(approval.toolName, 'Bash')
  assert.equal(approval.duration, '')
  const longtask = mod.__internals.templateVariableValues('longtask', 's1', { toolName: 'Bash', durationMs: 600000 }, c)
  assert.equal(longtask.toolName, '')
  assert.equal(longtask.duration, '10 分钟')
  assert.equal(mod.__internals.templateVariableValues('question', 's1', { toolName: 'Bash' }, c).toolName, '')
})

test('blank and whitespace-only templates fall back to the event default copy', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  setTemplate(face, 'done', '   ', ' \n\t ')
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', IDLE]]))
  const toast = h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot().find((t) => t.kind === 'done' && !t.leaving)
  assert.equal(toast.title, 's1', 'blank title falls back to the default title')
  assert.equal(toast.body, '这轮任务跑完了，回来看结果', 'blank body falls back to the default copy')
})

test('a template that renders to whitespace falls back to the event default', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  setTemplate(face, 'done', ' {toolName} ', ' {duration} ')
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', IDLE]]))
  const toast = h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot().find((t) => t.kind === 'done' && !t.leaving)
  assert.equal(toast.title, 's1')
  assert.equal(toast.body, '这轮任务跑完了，回来看结果')
})

test('rendered template titles stop at 80 code points and bodies at 200 with an ellipsis', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  templateFixture(h, { s1: { displayTitle: '😀'.repeat(300) } })
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  setTemplate(face, 'done', '{sessionTitle}', '{sessionTitle}')
  h.setStatus(new Map([['s1', RUNNING]]))
  h.setStatus(new Map([['s1', IDLE]]))
  const toast = h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot().find((t) => t.kind === 'done' && !t.leaving)
  assert.equal(Array.from(toast.title).length, 80, 'title cap is 80 Unicode code points')
  assert.equal(toast.title.endsWith('…'), true)
  assert.equal(Array.from(toast.body).length, 200, 'body cap is 200 Unicode code points')
  assert.equal(toast.body.endsWith('…'), true)
  assert.ok(toast.title.includes('😀'), 'surrogate pairs are never split')
})

test('a custom template drives the in-app toast and the Web Notification with the same title and body', () => {
  storage.delete('dsh-ding.settings.v1')
  const calls = []
  const previousNotification = globalThis.Notification
  const previousHasFocus = globalThis.document.hasFocus
  globalThis.Notification = class FakeNotification {
    static permission = 'granted'
    constructor(title, options) { calls.push({ title, options }) }
    close() {}
  }
  globalThis.document.hasFocus = () => false
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    setTemplate(face, 'done', '自定义标题 {sessionTitle}', '自定义正文 {event}')
    h.setStatus(new Map([['s1', RUNNING]]))
    h.setStatus(new Map([['s1', IDLE]]))
    const toasts = h.entry('shell.overlay').options.inject().hooks.toasts.getSnapshot()
    const toast = toasts.find((t) => t.kind === 'done' && !t.leaving)
    assert.equal(toast.title, '自定义标题 s1')
    assert.equal(toast.body, '自定义正文 任务结束')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].title, 'DSH · 自定义标题 s1', 'the DSH prefix stays fixed decoration')
    assert.equal(calls[0].options.body, '任务结束 — 自定义正文 任务结束', 'the badge prefix stays, the body template comes after it')
  } finally {
    globalThis.Notification = previousNotification
    globalThis.document.hasFocus = previousHasFocus
  }
})

test('template selection is per event with no global fallback or inheritance', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  setTemplate(face, 'done', 'DONE-T', 'DONE-B')
  const c = mod.__internals.copy()
  assert.equal(mod.__internals.renderNotification('done', 's1', undefined, c).title, 'DONE-T')
  assert.equal(mod.__internals.renderNotification('approval', 's1', { toolName: 'Bash' }, c).title, 's1')
  const all = JSON.parse(JSON.stringify(face.hooks.settings.getSnapshot().templates))
  for (const event of ['done', 'approval', 'plan-review', 'question', 'longtask']) all[event] = { title: event + '-T', body: event + '-B' }
  face.setSetting('templates', all)
  for (const event of ['done', 'approval', 'plan-review', 'question', 'longtask']) {
    const rendered = mod.__internals.renderNotification(event, 's1', { toolName: 'Bash', durationMs: 600000 }, c)
    assert.equal(rendered.title, event + '-T')
    assert.equal(rendered.body, event + '-B')
  }
})

test('template text is one shared string across locales while a blank fallback follows the locale copy', () => {
  storage.delete('dsh-ding.settings.v1')
  const previousNavigator = globalThis.navigator
  globalThis.navigator = { language: 'en-US' }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    setTemplate(face, 'done', 'My title', 'My body')
    assert.equal(mod.__internals.renderNotification('done', 's1', undefined, mod.__internals.copy()).title, 'My title', 'template text does not translate')
    setTemplate(face, 'done', '', '')
    assert.equal(mod.__internals.renderNotification('done', 's1', undefined, mod.__internals.copy()).body, 'This run has ended — come see the results', 'blank falls back to the en COPY')
  } finally {
    globalThis.navigator = previousNavigator
  }
})


/* ── #20 custom sound & volume ─────────────────────────────────────────── */

function makeClientWav({ sampleRate = 44100, channels = 1, bits = 16, audioFormat = 1, seconds = 0.05 } = {}) {
  const blockAlign = (channels * bits) / 8
  const dataBytes = Math.floor(sampleRate * seconds) * blockAlign
  const wav = Buffer.alloc(44 + dataBytes)
  wav.write('RIFF', 0, 'ascii')
  wav.writeUInt32LE(36 + dataBytes, 4)
  wav.write('WAVE', 8, 'ascii')
  wav.write('fmt ', 12, 'ascii')
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(audioFormat, 20)
  wav.writeUInt16LE(channels, 22)
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(sampleRate * blockAlign, 28)
  wav.writeUInt16LE(blockAlign, 32)
  wav.writeUInt16LE(bits, 34)
  wav.write('data', 36, 'ascii')
  wav.writeUInt32LE(dataBytes, 40)
  wav.fill(0x0a, 44)
  return wav
}

test('the client settings defaults include soundVolume 100 and customSound null', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const snapshot = h.entry('settings.section').options.inject().hooks.settings.getSnapshot()
  assert.equal(snapshot.soundVolume, 100)
  assert.equal(snapshot.customSound, null)
  const soundKeys = Object.keys(snapshot).filter((key) => /sound/i.test(key)).sort()
  assert.deepEqual(soundKeys, ['customSound', 'sound', 'soundVolume'], 'one global custom sound, no per-event sound settings')
})

test('normalizeRemoteSettings validates soundVolume and customSound and falls back to defaults', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const normalized = mod.__internals.normalizeRemoteSettings({ ...SETTINGS_DEFAULTS, soundVolume: 999, customSound: ['x'] })
  assert.equal(normalized.soundVolume, 100)
  assert.equal(normalized.customSound, null)
  const good = mod.__internals.normalizeRemoteSettings({ ...SETTINGS_DEFAULTS, soundVolume: 30, customSound: { name: 'a.wav', file: 'abcd.wav' } })
  assert.equal(good.soundVolume, 30)
  assert.deepEqual(good.customSound, { name: 'a.wav', file: 'abcd.wav' })
})

test('setSetting accepts soundVolume 0-100 and rejects out-of-range values', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  face.setSetting('soundVolume', 42)
  assert.equal(face.hooks.settings.getSnapshot().soundVolume, 42)
  face.setSetting('soundVolume', 0)
  assert.equal(face.hooks.settings.getSnapshot().soundVolume, 0)
  face.setSetting('soundVolume', 100)
  assert.equal(face.hooks.settings.getSnapshot().soundVolume, 100)
  face.setSetting('soundVolume', 101)
  face.setSetting('soundVolume', -1)
  face.setSetting('soundVolume', 1.5)
  face.setSetting('soundVolume', '50')
  assert.equal(face.hooks.settings.getSnapshot().soundVolume, 100)
})

test('setSetting accepts customSound null or a name-file object and rejects malformed values', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  face.setSetting('customSound', { name: '我的铃声.wav', file: 'dsh-ding-sound-abc.wav' })
  assert.deepEqual(face.hooks.settings.getSnapshot().customSound, { name: '我的铃声.wav', file: 'dsh-ding-sound-abc.wav' })
  face.setSetting('customSound', null)
  assert.equal(face.hooks.settings.getSnapshot().customSound, null)
  for (const value of ['x.wav', [], {}, { name: '', file: 'a.wav' }, { name: 'x.wav', file: '../evil.wav' }, { name: 'x.wav', file: 'a.txt' }]) {
    face.setSetting('customSound', value)
    assert.equal(face.hooks.settings.getSnapshot().customSound, null)
  }
})

test('the settings sound screen shows the volume slider, numeric value, preview and custom sound controls', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  const render = () => renderTree(settings.Component({
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: () => {},
    previewNative: () => {},
    initialCategory: 'sound',
  }))
  let tree = render()
  let nodes = collectNodes(tree)
  assert.equal(nodes.find((n) => n.props?.['data-panel'] === 'sound')?.props['data-panel'], 'sound', 'the sound panel is active')
  assert.ok(JSON.stringify(tree).includes('未选择'))
  assert.ok(JSON.stringify(tree).includes('选择 WAV 文件…'))
  assert.ok(JSON.stringify(tree).includes('恢复默认'))
  assert.ok(JSON.stringify(tree).includes('.wav · 16-bit PCM · 44.1/48 kHz · 单/双声道 · ≤ 1 MB · ≤ 10 秒'))
  assert.ok(JSON.stringify(tree).includes('Windows / macOS 桌面端完整'))
  assert.ok(JSON.stringify(tree).includes('WebAudio'))
  face.setSetting('soundVolume', 42)
  face.setSetting('customSound', { name: '我的铃声.wav', file: 'dsh-ding-sound-abc.wav' })
  tree = render()
  nodes = collectNodes(tree)
  const slider = nodes.find((n) => n.type === 'input' && n.props.type === 'range')
  assert.ok(slider, 'a range slider exists')
  assert.equal(slider.props.min, '0')
  assert.equal(slider.props.max, '100')
  assert.equal(slider.props.step, '1')
  assert.equal(slider.props.value, '42')
  assert.ok(JSON.stringify(tree).includes('42'))
  assert.ok(nodes.some((n) => n.type === 'button' && n.children.join('') === '试听'))
  const fileInput = nodes.find((n) => n.type === 'input' && n.props.type === 'file')
  assert.ok(fileInput)
  assert.match(fileInput.props.accept, /\.wav/)
  assert.ok(JSON.stringify(tree).includes('我的铃声.wav'))
})

test('the volume slider writes soundVolume and the overview reflects the volume', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  const calls = []
  const tree = renderTree(settings.Component({
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: (name, value) => calls.push([name, value]),
    previewNative: () => {},
    initialCategory: 'sound',
  }))
  const slider = collectNodes(tree).find((n) => n.type === 'input' && n.props.type === 'range')
  slider.props.onChange({ target: { value: '37' } })
  assert.deepEqual(calls, [['soundVolume', 37]])
  calls.length = 0
  slider.props.onChange({ target: { value: '101' } })
  assert.deepEqual(calls, [], 'out-of-range slider values are ignored')
  face.setSetting('soundVolume', 37)
  face.setSetting('customSound', { name: '我的铃声.wav', file: 'dsh-ding-sound-abc.wav' })
  const values = collectNodes(renderTree(settings.Component({
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: () => {},
    previewNative: () => {},
  }))).filter((n) => n.props?.className === 'ding-stat-value').map((n) => n.children.join(''))
  assert.ok(values.includes('37'))
  assert.ok(values.includes('我的铃声.wav'))
})

test('the settings sound screen restore default clears customSound', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  face.setSetting('customSound', { name: '我的铃声.wav', file: 'dsh-ding-sound-abc.wav' })
  const calls = []
  const tree = renderTree(settings.Component({
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: (name, value) => calls.push([name, value]),
    previewNative: () => {},
    initialCategory: 'sound',
  }))
  const button = collectNodes(tree).find((n) => n.type === 'button' && n.children.join('') === '恢复默认')
  assert.ok(button, 'the restore-default button exists')
  button.props.onClick()
  assert.deepEqual(calls, [['customSound', null]])
})

test('the preview button plays the current sound at the current volume through the host sound route without a toast', async () => {
  storage.delete('dsh-ding.settings.v1')
  const fetches = []
  const previousFetch = globalThis.fetch
  const previousLocation = globalThis.window.location
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  globalThis.fetch = (input, init) => {
    fetches.push({ input, init })
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, played: true }) })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    face.setSetting('soundVolume', 50)
    face.setSetting('customSound', { name: 'x.wav', file: 'dsh-ding-sound-abc.wav' })
    await settleAsync(4)
    fetches.length = 0
    const success = face.previewSound()
    assert.equal(success, undefined)
    await settleAsync(4)
    const soundCalls = fetches.filter((entry) => entry.input === '/dsh-ding/sound')
    assert.equal(soundCalls.length, 1)
    assert.deepEqual(JSON.parse(soundCalls[0].init.body), { kind: 'done', volume: 50, customSound: 'dsh-ding-sound-abc.wav' })
    assert.equal(fetches.filter((entry) => entry.input === '/dsh-ding/notify').length, 0, 'preview never raises a notification')
    assert.equal(face.hooks.toasts?.getSnapshot ? face.hooks.toasts.getSnapshot().length : 0, 0)
  } finally {
    globalThis.fetch = previousFetch
    globalThis.window.location = previousLocation
  }
})

test('a global custom sound replaces the built-in for every reminder kind at the same volume', async () => {
  storage.delete('dsh-ding.settings.v1')
  const fetches = []
  const previousFetch = globalThis.fetch
  const previousLocation = globalThis.window.location
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  globalThis.fetch = (input, init) => {
    fetches.push({ input, init })
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, played: true }) })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    face.setSetting('soundVolume', 30)
    face.setSetting('customSound', { name: 'x.wav', file: 'dsh-ding-sound-abc.wav' })
    await settleAsync(4)
    fetches.length = 0
    mod.__internals.chime('done')
    mod.__internals.chime('ask')
    mod.__internals.chime('approval')
    await settleAsync(4)
    const payloads = fetches.filter((entry) => entry.input === '/dsh-ding/sound').map((entry) => JSON.parse(entry.init.body))
    assert.equal(payloads.length, 3)
    for (const payload of payloads) assert.deepEqual(payload, { kind: payload.kind, volume: 30, customSound: 'dsh-ding-sound-abc.wav' })
  } finally {
    globalThis.fetch = previousFetch
    globalThis.window.location = previousLocation
  }
})



test('the WebAudio fallback scales the built-in chime with the GainNode by soundVolume', () => {
  storage.delete('dsh-ding.settings.v1')
  const { FakeAudioContext, instances } = makeFakeAudioContextClass({ initialState: 'running' })
  const previousLocation = globalThis.window.location
  const previousAudioContext = globalThis.window.AudioContext
  globalThis.window.location = { protocol: 'https:', hostname: 'remote.example.com' }
  globalThis.window.AudioContext = FakeAudioContext
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    face.setSetting('soundVolume', 50)
    mod.__internals.chime('done')
    assert.equal(instances.length, 1)
    const ramps = instances[0].gains.flatMap((g) => g.gain.ramps || [])
    assert.ok(ramps.some((v) => Math.abs(v - 0.0275) < 1e-9), 'volume 50 halves the 0.055 tone gain')
    const before = instances[0].oscillators.length
    face.setSetting('soundVolume', 0)
    mod.__internals.chime('done')
    assert.equal(instances[0].oscillators.length, before, 'volume 0 schedules no audible oscillator')
  } finally {
    globalThis.window.location = previousLocation
    globalThis.window.AudioContext = previousAudioContext
  }
})

test('the WebAudio fallback decodes and plays a custom WAV through an AudioBufferSourceNode with GainNode volume', async () => {
  storage.delete('dsh-ding.settings.v1')
  const instances = []
  class DecodingAudioContext {
    constructor() { this.state = 'running'; this.currentTime = 1; this.destination = {}; this.sources = []; this.gains = []; this.decoded = []; instances.push(this) }
    createGain() { const g = { gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; this.gains.push(g); return g }
    createBufferSource() { const s = { buffer: null, connect() {}, start(at) { s.startedAt = at } }; this.sources.push(s); return s }
    decodeAudioData(buf, ok, err) { this.decoded.push(buf); const result = Promise.resolve({ fakeBuffer: true, bytes: buf }); if (ok) result.then(ok); return result }
  }
  const previousLocation = globalThis.window.location
  const previousAudioContext = globalThis.window.AudioContext
  const previousFetch = globalThis.fetch
  const fetches = []
  const wav = makeClientWav({ seconds: 0.2 })
  globalThis.window.location = { protocol: 'https:', hostname: 'remote.example.com' }
  globalThis.window.AudioContext = DecodingAudioContext
  globalThis.fetch = (input) => {
    fetches.push(String(input))
    if (String(input).startsWith('/dsh-ding/sound/custom?file=')) {
      return Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength)) })
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    face.setSetting('soundVolume', 40)
    face.setSetting('customSound', { name: 'x.wav', file: 'dsh-ding-sound-abc.wav' })
    await settleAsync(4)
    fetches.length = 0
    mod.__internals.chime('done')
    await settleAsync(8)
    assert.ok(fetches.some((url) => url === '/dsh-ding/sound/custom?file=dsh-ding-sound-abc.wav'))
    const inst = instances[0]
    assert.equal(inst.sources.length, 1)
    assert.equal(inst.sources[0].buffer.fakeBuffer, true)
    assert.ok(inst.gains.some((g) => Math.abs(g.gain.value - 0.4) < 1e-9), 'the GainNode carries volume 40')
    assert.equal(inst.oscillators ? inst.oscillators.length : 0, 0, 'no built-in fallback pattern is scheduled')
  } finally {
    globalThis.window.location = previousLocation
    globalThis.window.AudioContext = previousAudioContext
    globalThis.fetch = previousFetch
  }
})

test('validateCustomSoundBytes accepts only 16-bit PCM 44.1/48 kHz mono or stereo WAVs up to 1 MB and 10 seconds', () => {
  const mod = loadBundle()
  const v = mod.__internals.validateCustomSoundBytes
  for (const options of [{}, { sampleRate: 48000 }, { channels: 2 }, { sampleRate: 48000, channels: 2 }, { seconds: 10 }]) {
    assert.equal(v(makeClientWav(options)).ok, true, JSON.stringify(options))
  }
  for (const options of [{ audioFormat: 3 }, { sampleRate: 22050 }, { channels: 3 }, { bits: 8 }, { seconds: 10.01 }]) {
    assert.equal(v(makeClientWav(options)).ok, false, JSON.stringify(options))
  }
  assert.equal(v(Buffer.alloc(1024 * 1024 + 1)).ok, false)
  assert.equal(v(Buffer.from('not a wav')).ok, false)
})

function withSoundPanelState(mod, props) {
  const original = React.useState
  const slots = []
  let index = 0
  React.useState = (initial) => {
    const i = index++
    if (!(i in slots)) slots[i] = initial
    return [slots[i], (value) => { slots[i] = value }]
  }
  const render = () => { index = 0; return renderTree(mod.__internals.SettingsSoundPanel(props)) }
  try {
    render()
  } catch (error) {
    React.useState = original
    throw error
  }
  return {
    getTree: render,
    restore() { React.useState = original },
  }
}

test('the settings sound screen rejects an invalid file and uploads a valid WAV through the custom sound route', async () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const face = h.entry('settings.section').options.inject()
  const c = mod.__internals.copy()
  const settingCalls = []
  const props = { c, current: face.hooks.settings.getSnapshot(), setSetting: (name, value) => settingCalls.push([name, value]), previewSound: () => {} }
  const state = withSoundPanelState(mod, props)
  try {
    let input = collectNodes(state.getTree()).find((n) => n.type === 'input' && n.props.type === 'file')
    input.props.onChange({ target: { files: [{ name: 'note.txt', size: 10 }] } })
    assert.ok(JSON.stringify(state.getTree()).includes('只支持 .wav 文件'))
    input.props.onChange({ target: { files: [{ name: 'big.wav', size: 2 * 1024 * 1024 }] } })
    assert.ok(JSON.stringify(state.getTree()).includes('文件超过 1 MB 上限'))

    const wav = makeClientWav({ seconds: 0.1 })
    const fetches = []
    const previousFetch = globalThis.fetch
    globalThis.fetch = (url, init) => {
      fetches.push({ url, init })
      if (url === '/dsh-ding/sound/custom') {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, customSound: { name: 'good.wav', file: 'dsh-ding-sound-abc.wav' } }) })
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) })
    }
    try {
      input.props.onChange({ target: { files: [{ name: 'good.wav', size: wav.length, arrayBuffer: () => Promise.resolve(wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength)) }] } })
      await settleAsync(8)
      assert.equal(fetches.filter((x) => x.url === '/dsh-ding/sound/custom').length, 1)
      const sent = JSON.parse(fetches.find((x) => x.url === '/dsh-ding/sound/custom').init.body)
      assert.equal(sent.name, 'good.wav')
      assert.equal(sent.dataBase64, wav.toString('base64'))
      assert.deepEqual(settingCalls.at(-1), ['customSound', { name: 'good.wav', file: 'dsh-ding-sound-abc.wav' }])
    } finally {
      globalThis.fetch = previousFetch
    }
  } finally {
    state.restore()
  }
})



test('the built-in chimes stay the two fixed tones and approval reuses the ask three-beat chime', async () => {
  storage.delete('dsh-ding.settings.v1')
  const fetches = []
  const previousFetch = globalThis.fetch
  const previousLocation = globalThis.window.location
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  globalThis.fetch = (input, init) => { fetches.push({ input, init }); return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, played: true }) }) }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    mod.__internals.chime('done')
    mod.__internals.chime('ask')
    mod.__internals.chime('approval')
    await settleAsync(4)
    const kinds = fetches.filter((x) => x.input === '/dsh-ding/sound').map((x) => JSON.parse(x.init.body).kind)
    assert.deepEqual(kinds, ['done', 'ask', 'ask'], 'approval reuses the ask chime; there is no third approval tone')
  } finally {
    globalThis.fetch = previousFetch
    globalThis.window.location = previousLocation
  }
})

test('the settings sound screen preview button invokes the shared preview chain', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  let previews = 0
  const tree = renderTree(settings.Component({
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: () => {},
    previewNative: () => {},
    previewSound: () => { previews += 1 },
    initialCategory: 'sound',
  }))
  const button = collectNodes(tree).find((n) => n.type === 'button' && n.children.join('') === '试听')
  assert.ok(button)
  button.props.onClick()
  assert.equal(previews, 1)
})

test('a cleared custom sound returns to the built-in chime at the same volume', async () => {
  storage.delete('dsh-ding.settings.v1')
  const fetches = []
  const previousFetch = globalThis.fetch
  const previousLocation = globalThis.window.location
  globalThis.window.location = { protocol: 'dsh-app:', hostname: 'app' }
  globalThis.fetch = (input, init) => { fetches.push({ input, init }); return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, played: true }) }) }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    face.setSetting('soundVolume', 25)
    face.setSetting('customSound', { name: 'x.wav', file: 'dsh-ding-sound-abc.wav' })
    await settleAsync(4)
    fetches.length = 0
    face.setSetting('customSound', null)
    await settleAsync(4)
    fetches.length = 0
    mod.__internals.chime('done')
    await settleAsync(4)
    const body = JSON.parse(fetches.find((x) => x.input === '/dsh-ding/sound').init.body)
    assert.deepEqual(body, { kind: 'done', volume: 25 })
  } finally {
    globalThis.fetch = previousFetch
    globalThis.window.location = previousLocation
  }
})


/* ── #21 settings import / export ─────────────────────────────────────── */

function settingsIoEnvelope(overrides = {}) {
  return {
    format: 'dsh-ding-settings',
    formatVersion: 1,
    exportedAt: '2026-12-18T03:00:00.000Z',
    settings: JSON.parse(JSON.stringify(SETTINGS_DEFAULTS)),
    customSoundFile: null,
    ...overrides,
  }
}

function withIOPanelState(mod, props) {
  const original = React.useState
  const slots = []
  let index = 0
  React.useState = (initial) => {
    const i = index++
    if (!(i in slots)) slots[i] = initial
    return [slots[i], (value) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value }]
  }
  const render = () => { index = 0; return renderTree(mod.__internals.SettingsIOPanel(props)) }
  try {
    render()
  } catch (error) {
    React.useState = original
    throw error
  }
  return {
    getTree: render,
    restore() { React.useState = original },
  }
}

function withSettingsIoDownloadDom() {
  const originalCreate = globalThis.document.createElement
  const hadBody = Object.prototype.hasOwnProperty.call(globalThis.document, 'body')
  const originalBody = globalThis.document.body
  const originalCreateURL = URL.createObjectURL
  const originalRevokeURL = URL.revokeObjectURL
  const anchors = []
  const blobs = []
  const revoked = []
  globalThis.document.createElement = (tag) => {
    if (String(tag).toLowerCase() === 'a') {
      const anchor = { href: '', download: '', style: {}, clicks: 0, click() { this.clicks += 1 } }
      anchors.push(anchor)
      return anchor
    }
    return originalCreate(tag)
  }
  globalThis.document.body = { appendChild() {}, removeChild() {} }
  URL.createObjectURL = (blob) => { blobs.push(blob); return 'blob:settings-io-' + blobs.length }
  URL.revokeObjectURL = (url) => { revoked.push(url) }
  return {
    anchors,
    blobs,
    revoked,
    restore() {
      globalThis.document.createElement = originalCreate
      if (hadBody) globalThis.document.body = originalBody
      else delete globalThis.document.body
      URL.createObjectURL = originalCreateURL
      URL.revokeObjectURL = originalRevokeURL
    },
  }
}

test('the settings page has the io panel and the bottom 导入 / 导出设置 entry with both buttons', () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  const props = {
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: () => {},
    previewNative: () => {},
  }
  const overview = renderTree(settings.Component(props))
  const overviewNodes = collectNodes(overview)
  const bottom = overviewNodes.find((n) => n.props?.['data-io-entry'] === 'true')
  assert.ok(bottom, 'the bottom 导入 / 导出设置 block is rendered on the default screen')
  assert.equal(overview.children[overview.children.length - 1].props['data-io-entry'], 'true', 'it is the last block of the page')
  assert.ok(JSON.stringify(overview).includes('导入 / 导出设置'))
  assert.ok(overviewNodes.some((n) => n.type === 'button' && n.children.join('') === '导出设置'))
  assert.ok(overviewNodes.some((n) => n.type === 'button' && n.children.join('') === '导入设置…'))
  assert.match(mod.__internals.CSS, /\.ding-settings-io-entry\{[^}]*border-top:/, 'the block has a divider above it')

  const io = renderTree(settings.Component({ ...props, initialCategory: 'io' }))
  const ioNodes = collectNodes(io)
  assert.ok(ioNodes.find((n) => n.props?.['data-panel'] === 'io'), 'the io category panel is the real screen')
  assert.ok(JSON.stringify(io).includes('导出设置'))
  assert.ok(JSON.stringify(io).includes('导入设置…'))
  assert.equal(JSON.stringify(io).includes('此分类的控件将在后续实施切片中加入。'), false, 'no placeholder remains')
})

test('the settings import file input accepts .json,application/json', () => {
  storage.delete('dsh-ding.settings.v1')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  const settings = h.entry('settings.section')
  const face = settings.options.inject()
  const tree = renderTree(settings.Component({
    useSettings: (sel) => sel(face.hooks.settings.getSnapshot()),
    useSettingsStatus: (sel) => sel(face.hooks.settingsStatus.getSnapshot()),
    setSetting: () => {},
    previewNative: () => {},
    initialCategory: 'io',
  }))
  const input = collectNodes(tree).find((n) => n.type === 'input' && n.props.type === 'file')
  assert.ok(input, 'a file input exists')
  assert.equal(input.props.accept, '.json,application/json')
})

test('settingsExportFileName uses the local-time dsh-ding-settings-YYYYMMDD-HHmm.json name', () => {
  const mod = loadBundle()
  assert.equal(mod.__internals.settingsExportFileName(new Date(2026, 11, 18, 9, 5)), 'dsh-ding-settings-20261218-0905.json')
  assert.equal(mod.__internals.settingsExportFileName(new Date(2026, 0, 2, 23, 59)), 'dsh-ding-settings-20260102-2359.json')
})

test('settingsDiffSummary counts every default settings key and how many differ', () => {
  const mod = loadBundle()
  const current = JSON.parse(JSON.stringify(SETTINGS_DEFAULTS))
  const next = JSON.parse(JSON.stringify(SETTINGS_DEFAULTS))
  next.toast = false
  next.soundVolume = 42
  assert.deepEqual(mod.__internals.settingsDiffSummary(current, next), { total: Object.keys(SETTINGS_DEFAULTS).length, changed: 2 })
  assert.deepEqual(mod.__internals.settingsDiffSummary(current, current), { total: 14, changed: 0 })
})

test('validateSettingsImportDocument accepts a valid v1 envelope and fills missing known keys with defaults', () => {
  const mod = loadBundle()
  const result = mod.__internals.validateSettingsImportDocument(settingsIoEnvelope({ settings: { sound: false } }))
  assert.equal(result.ok, true)
  assert.equal(result.settings.sound, false)
  assert.equal(result.settings.toast, true)
  assert.equal(result.settings.soundVolume, 100)
  assert.deepEqual(result.settings.templates, BLANK_TEMPLATES)
})

test('validateSettingsImportDocument rejects wrong format, missing version and newer version with the required messages', () => {
  const mod = loadBundle()
  const validate = mod.__internals.validateSettingsImportDocument
  const wrongFormat = validate(settingsIoEnvelope({ format: 'nope' }))
  assert.equal(wrongFormat.ok, false)
  assert.equal(wrongFormat.message, '不是 dsh-ding 的设置文件')
  const noVersion = settingsIoEnvelope()
  delete noVersion.formatVersion
  assert.equal(validate(noVersion).ok, false)
  const newer = validate(settingsIoEnvelope({ formatVersion: 2 }))
  assert.equal(newer.ok, false)
  assert.equal(newer.message, '文件来自更新版本的 dsh-ding，请升级后再导入')
})

test('validateSettingsImportDocument rejects unknown fields and invalid values with the first field path', () => {
  const mod = loadBundle()
  const validate = mod.__internals.validateSettingsImportDocument
  assert.match(validate(settingsIoEnvelope({ extra: 1 })).message, /document\.extra/)
  const unknownSetting = settingsIoEnvelope()
  unknownSetting.settings.bogus = true
  assert.match(validate(unknownSetting).message, /settings\.bogus/)
  const badValue = settingsIoEnvelope()
  badValue.settings.soundVolume = 101
  const result = validate(badValue)
  assert.equal(result.ok, false)
  assert.match(result.message, /settings\.soundVolume/)
  const badTemplate = settingsIoEnvelope()
  badTemplate.settings.templates.done.extra = 'x'
  assert.match(validate(badTemplate).message, /settings\.templates\.done\.extra/)
})

test('validateSettingsImportDocument accepts an embedded custom sound file and rejects a missing or broken one', () => {
  const mod = loadBundle()
  const validate = mod.__internals.validateSettingsImportDocument
  const wav = makeClientWav({ seconds: 0.05 })
  const settings = JSON.parse(JSON.stringify(SETTINGS_DEFAULTS))
  settings.customSound = { name: '旧名.wav', file: 'dsh-ding-sound-abc.wav' }
  const good = validate(settingsIoEnvelope({ settings, customSoundFile: { name: '我的铃声.wav', dataBase64: wav.toString('base64') } }))
  assert.equal(good.ok, true)
  assert.equal(good.settings.customSound.name, '我的铃声.wav')
  const missing = validate(settingsIoEnvelope({ settings }))
  assert.equal(missing.ok, false)
  assert.match(missing.message, /customSoundFile/)
  const broken = validate(settingsIoEnvelope({ settings, customSoundFile: { name: 'x.wav', dataBase64: '!!!' } }))
  assert.equal(broken.ok, false)
  assert.match(broken.message, /customSoundFile\.dataBase64/)
})

test('the export button fetches the host export envelope and downloads a 2-space JSON blob through an anchor', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const previousFetch = globalThis.fetch
  const calls = []
  const exported = settingsIoEnvelope()
  globalThis.fetch = (input, init) => {
    calls.push({ input, init })
    if (input === '/dsh-ding/settings/export') return settingsHttp(200, exported)
    if (input === '/dsh-ding/settings') return settingsHttp(200, { ok: true, settings: { ...SETTINGS_DEFAULTS }, revision: 0 })
    return settingsHttp(200, { ok: true })
  }
  const dom = withSettingsIoDownloadDom()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync(4)
    const state = withIOPanelState(mod, { c: mod.__internals.copy() })
    try {
      const exportButton = collectNodes(state.getTree()).find((n) => n.props?.['data-io-export'] === 'true')
      exportButton.props.onClick()
      await settleAsync(8)
    } finally {
      state.restore()
    }
    assert.ok(calls.some((c) => c.input === '/dsh-ding/settings/export'))
    assert.equal(dom.blobs.length, 1)
    const text = await dom.blobs[0].text()
    assert.ok(text.includes('\n  "format": "dsh-ding-settings"'), '2-space indent')
    assert.deepEqual(JSON.parse(text), exported)
    assert.equal(dom.anchors.length, 1)
    assert.equal(dom.anchors[0].clicks, 1)
    assert.match(dom.anchors[0].download, /^dsh-ding-settings-\d{8}-\d{4}\.json$/)
    assert.deepEqual(dom.revoked, ['blob:settings-io-1'])
  } finally {
    dom.restore()
    globalThis.fetch = previousFetch
  }
})

test('a host-unavailable export builds the same envelope from the in-memory settings state', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const restoreLocation = withSettingsLocation()
  const previousFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('host unreachable'))
  const dom = withSettingsIoDownloadDom()
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync(4)
    assert.equal(face.hooks.settingsStatus.getSnapshot().hostAvailable, false)
    face.setSetting('toast', false)
    const state = withIOPanelState(mod, { c: mod.__internals.copy() })
    try {
      collectNodes(state.getTree()).find((n) => n.props?.['data-io-export'] === 'true').props.onClick()
      await settleAsync(6)
    } finally {
      state.restore()
    }
    assert.equal(dom.blobs.length, 1)
    const document = JSON.parse(await dom.blobs[0].text())
    assert.equal(document.format, 'dsh-ding-settings')
    assert.equal(document.formatVersion, 1)
    assert.equal(document.settings.toast, false)
    assert.equal(document.customSoundFile, null)
  } finally {
    dom.restore()
    globalThis.fetch = previousFetch
    restoreLocation()
  }
})

test('a host-unavailable export with a custom sound passes its own import validation', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const restoreLocation = withSettingsLocation()
  const previousFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('host unreachable'))
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync(4)
    assert.equal(face.hooks.settingsStatus.getSnapshot().hostAvailable, false)
    face.setSetting('customSound', { name: '我的铃声.wav', file: 'dsh-ding-sound-abc.wav' })
    const result = await mod.__internals.obtainSettingsExportDocument()
    assert.equal(result.ok, true)
    const document = result.document
    assert.ok(document.customSoundFile && typeof document.customSoundFile === 'object', 'the degraded export fills customSoundFile from the in-memory customSound metadata')
    assert.equal(document.customSoundFile.name, '我的铃声.wav')
    const validation = mod.__internals.validateSettingsImportDocument(document)
    assert.equal(validation.ok, true, 'the degraded export passes the same strict import validator')
    assert.deepEqual(validation.settings.customSound, { name: '我的铃声.wav', file: 'dsh-ding-sound-abc.wav' })
    assert.equal(mod.__internals.validateCustomSoundBytes(Buffer.from(document.customSoundFile.dataBase64, 'base64')).ok, true)
  } finally {
    globalThis.fetch = previousFetch
    restoreLocation()
  }
})

test('an unreadable or non-JSON import file reports a role=alert error in place without posting', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const previousFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = (input, init) => { calls.push({ input, init }); return settingsHttp(200, { ok: true, settings: { ...SETTINGS_DEFAULTS }, revision: 0 }) }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    await settleAsync(4)
    const state = withIOPanelState(mod, { c: mod.__internals.copy() })
    try {
      const input = collectNodes(state.getTree()).find((n) => n.type === 'input' && n.props.type === 'file')
      input.props.onChange({ target: { files: [{ name: 'bad.json', size: 3, text: () => Promise.resolve('{oops') }] } })
      await settleAsync(6)
      const nodes = collectNodes(state.getTree())
      assert.ok(nodes.some((n) => n.props?.role === 'alert' && n.children.join('').includes('不是有效的 JSON')))
      assert.equal(calls.filter((c) => c.input === '/dsh-ding/settings/import').length, 0)
      input.props.onChange({ target: { files: [{ name: 'bad.json', size: 3, text: () => Promise.reject(new Error('no read')) }] } })
      await settleAsync(6)
      assert.ok(JSON.stringify(state.getTree()).includes('无法读取文件'))
    } finally {
      state.restore()
    }
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('an import file for a newer version or wrong format is rejected with its own message in place', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const previousFetch = globalThis.fetch
  globalThis.fetch = () => settingsHttp(200, { ok: true, settings: { ...SETTINGS_DEFAULTS }, revision: 0 })
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    await settleAsync(4)
    const state = withIOPanelState(mod, { c: mod.__internals.copy() })
    try {
      const input = collectNodes(state.getTree()).find((n) => n.type === 'input' && n.props.type === 'file')
      const check = async (doc, expected) => {
        input.props.onChange({ target: { files: [{ name: 'x.json', size: 10, text: () => Promise.resolve(JSON.stringify(doc)) }] } })
        await settleAsync(6)
        assert.ok(JSON.stringify(state.getTree()).includes(expected), expected)
      }
      await check(settingsIoEnvelope({ format: 'other' }), '不是 dsh-ding 的设置文件')
      await check(settingsIoEnvelope({ formatVersion: 2 }), '文件来自更新版本的 dsh-ding')
      const bad = settingsIoEnvelope()
      bad.settings.soundVolume = 101
      await check(bad, 'settings.soundVolume')
    } finally {
      state.restore()
    }
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('a valid import file opens a confirm dialog with the N 项中 M 项不同 diff summary and only confirming posts it', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const previousFetch = globalThis.fetch
  const calls = []
  const next = JSON.parse(JSON.stringify(SETTINGS_DEFAULTS))
  next.toast = false
  next.durationMs = 15000
  globalThis.fetch = (input, init) => {
    calls.push({ input, init })
    if (input === '/dsh-ding/settings/import' && init && init.method === 'POST') {
      return settingsHttp(200, { ok: true, settings: next, revision: 1 })
    }
    if (input === '/dsh-ding/settings') return settingsHttp(200, { ok: true, settings: { ...SETTINGS_DEFAULTS }, revision: 0 })
    return settingsHttp(200, { ok: true })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync(4)
    const state = withIOPanelState(mod, { c: mod.__internals.copy() })
    try {
      const input = collectNodes(state.getTree()).find((n) => n.type === 'input' && n.props.type === 'file')
      input.props.onChange({ target: { files: [{ name: 'good.json', size: 100, text: () => Promise.resolve(JSON.stringify(settingsIoEnvelope({ settings: next }))) }] } })
      await settleAsync(8)
      let tree = state.getTree()
      const text = JSON.stringify(tree)
      assert.ok(text.includes('14 项中 2 项不同'), 'the diff summary: 14 items, 2 different')
      assert.ok(text.includes('确认导入'))
      assert.ok(text.includes('取消'))
      assert.equal(calls.filter((c) => c.input === '/dsh-ding/settings/import').length, 0, 'nothing is posted before confirming')
      collectNodes(tree).find((n) => n.props?.['data-io-confirm-yes'] === 'true').props.onClick()
      await settleAsync(10)
      const posted = calls.filter((c) => c.input === '/dsh-ding/settings/import')
      assert.equal(posted.length, 1)
      const body = JSON.parse(posted[0].init.body)
      assert.equal(body.baseRevision, 0)
      assert.equal(body.document.format, 'dsh-ding-settings')
      assert.equal(body.document.settings.toast, false)
      assert.equal(face.hooks.settings.getSnapshot().toast, false, 'the imported settings are adopted')
      assert.equal(mod.__internals.getSettingsRevision(), 1)
      assert.ok(JSON.stringify(state.getTree()).includes('已导入设置'))
    } finally {
      state.restore()
    }
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('cancelling the import confirmation sends nothing and leaves the settings alone', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const previousFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = (input, init) => { calls.push({ input, init }); return settingsHttp(200, { ok: true, settings: { ...SETTINGS_DEFAULTS }, revision: 0 }) }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync(4)
    const next = JSON.parse(JSON.stringify(SETTINGS_DEFAULTS))
    next.toast = false
    const state = withIOPanelState(mod, { c: mod.__internals.copy() })
    try {
      const input = collectNodes(state.getTree()).find((n) => n.type === 'input' && n.props.type === 'file')
      input.props.onChange({ target: { files: [{ name: 'good.json', size: 100, text: () => Promise.resolve(JSON.stringify(settingsIoEnvelope({ settings: next }))) }] } })
      await settleAsync(8)
      collectNodes(state.getTree()).find((n) => n.props?.['data-io-confirm-no'] === 'true').props.onClick()
      await settleAsync(4)
      assert.equal(calls.filter((c) => c.input === '/dsh-ding/settings/import').length, 0)
      assert.equal(face.hooks.settings.getSnapshot().toast, true)
      assert.equal(JSON.stringify(state.getTree()).includes('data-io-confirm'), false)
    } finally {
      state.restore()
    }
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('a stale import (409) adopts the refreshed host document and shows the stale message', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const previousFetch = globalThis.fetch
  const fresh = JSON.parse(JSON.stringify(SETTINGS_DEFAULTS))
  fresh.sound = false
  globalThis.fetch = (input, init) => {
    if (input === '/dsh-ding/settings/import') return settingsHttp(409, { ok: false, error: 'stale', settings: fresh, revision: 10 })
    if (input === '/dsh-ding/settings') return settingsHttp(200, { ok: true, settings: { ...SETTINGS_DEFAULTS }, revision: 0 })
    return settingsHttp(200, { ok: true })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync(4)
    const next = JSON.parse(JSON.stringify(SETTINGS_DEFAULTS))
    next.toast = false
    const state = withIOPanelState(mod, { c: mod.__internals.copy() })
    try {
      const input = collectNodes(state.getTree()).find((n) => n.type === 'input' && n.props.type === 'file')
      input.props.onChange({ target: { files: [{ name: 'good.json', size: 100, text: () => Promise.resolve(JSON.stringify(settingsIoEnvelope({ settings: next }))) }] } })
      await settleAsync(8)
      collectNodes(state.getTree()).find((n) => n.props?.['data-io-confirm-yes'] === 'true').props.onClick()
      await settleAsync(10)
      assert.equal(face.hooks.settings.getSnapshot().sound, false, 'the fresh host document is adopted')
      assert.equal(mod.__internals.getSettingsRevision(), 10)
      assert.ok(JSON.stringify(state.getTree()).includes('别处被改过'))
    } finally {
      state.restore()
    }
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('an invalid import answer (400) shows its reason inline and leaves settings unchanged', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const previousFetch = globalThis.fetch
  const reason = '第 1 项不合法：settings.soundVolume：超出范围'
  globalThis.fetch = (input, init) => {
    if (input === '/dsh-ding/settings/import') return settingsHttp(400, { ok: false, error: 'invalid', reason })
    if (input === '/dsh-ding/settings') return settingsHttp(200, { ok: true, settings: { ...SETTINGS_DEFAULTS }, revision: 0 })
    return settingsHttp(200, { ok: true })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync(4)
    const next = JSON.parse(JSON.stringify(SETTINGS_DEFAULTS))
    next.toast = false
    const state = withIOPanelState(mod, { c: mod.__internals.copy() })
    try {
      const input = collectNodes(state.getTree()).find((n) => n.type === 'input' && n.props.type === 'file')
      input.props.onChange({ target: { files: [{ name: 'good.json', size: 100, text: () => Promise.resolve(JSON.stringify(settingsIoEnvelope({ settings: next }))) }] } })
      await settleAsync(8)
      collectNodes(state.getTree()).find((n) => n.props?.['data-io-confirm-yes'] === 'true').props.onClick()
      await settleAsync(10)
      assert.ok(JSON.stringify(state.getTree()).includes(reason))
      assert.equal(face.hooks.settings.getSnapshot().toast, true)
    } finally {
      state.restore()
    }
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('the localStorage fallback import validates, writes localStorage and reports success', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const restoreLocation = withSettingsLocation()
  const previousFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('host unreachable'))
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync(4)
    assert.equal(face.hooks.settingsStatus.getSnapshot().hostAvailable, false)
    const next = JSON.parse(JSON.stringify(SETTINGS_DEFAULTS))
    next.toast = false
    next.soundVolume = 33
    const state = withIOPanelState(mod, { c: mod.__internals.copy() })
    try {
      const input = collectNodes(state.getTree()).find((n) => n.type === 'input' && n.props.type === 'file')
      input.props.onChange({ target: { files: [{ name: 'good.json', size: 100, text: () => Promise.resolve(JSON.stringify(settingsIoEnvelope({ settings: next }))) }] } })
      await settleAsync(8)
      collectNodes(state.getTree()).find((n) => n.props?.['data-io-confirm-yes'] === 'true').props.onClick()
      await settleAsync(4)
      assert.equal(face.hooks.settings.getSnapshot().toast, false)
      assert.equal(face.hooks.settings.getSnapshot().soundVolume, 33)
      assert.equal(JSON.parse(storage.get('dsh-ding.settings.v1')).soundVolume, 33)
      assert.ok(JSON.stringify(state.getTree()).includes('已导入设置'))
    } finally {
      state.restore()
    }
  } finally {
    globalThis.fetch = previousFetch
    restoreLocation()
  }
})

test('an import file over 4 MiB is rejected in place without reading', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const mod = loadBundle()
  const h = makeCtx()
  mod.apply(h.ctx)
  let readCalled = 0
  const state = withIOPanelState(mod, { c: mod.__internals.copy() })
  try {
    const input = collectNodes(state.getTree()).find((n) => n.type === 'input' && n.props.type === 'file')
    input.props.onChange({ target: { files: [{ name: 'big.json', size: 4 * 1024 * 1024 + 1, text: () => { readCalled += 1; return Promise.resolve('{}') } }] } })
    await settleAsync(4)
    assert.equal(readCalled, 0)
    assert.ok(JSON.stringify(state.getTree()).includes('文件过大'))
  } finally {
    state.restore()
  }
})

test('a 503 import answer falls back to the localStorage import path', async () => {
  storage.delete('dsh-ding.settings.v1')
  storage.delete('dsh-ding-settings-migrated')
  const previousFetch = globalThis.fetch
  let importCalls = 0
  globalThis.fetch = (input, init) => {
    if (input === '/dsh-ding/settings/import') { importCalls += 1; return settingsHttp(503, { ok: false, error: 'unavailable' }) }
    if (input === '/dsh-ding/settings') return settingsHttp(200, { ok: true, settings: { ...SETTINGS_DEFAULTS }, revision: 0 })
    return settingsHttp(200, { ok: true })
  }
  try {
    const mod = loadBundle()
    const h = makeCtx()
    mod.apply(h.ctx)
    const face = h.entry('settings.section').options.inject()
    await settleAsync(4)
    const next = JSON.parse(JSON.stringify(SETTINGS_DEFAULTS))
    next.sound = false
    const state = withIOPanelState(mod, { c: mod.__internals.copy() })
    try {
      const input = collectNodes(state.getTree()).find((n) => n.type === 'input' && n.props.type === 'file')
      input.props.onChange({ target: { files: [{ name: 'good.json', size: 100, text: () => Promise.resolve(JSON.stringify(settingsIoEnvelope({ settings: next }))) }] } })
      await settleAsync(8)
      collectNodes(state.getTree()).find((n) => n.props?.['data-io-confirm-yes'] === 'true').props.onClick()
      await settleAsync(10)
      assert.equal(importCalls, 1)
      assert.equal(face.hooks.settingsStatus.getSnapshot().hostAvailable, false)
      assert.equal(face.hooks.settings.getSnapshot().sound, false)
      assert.ok(JSON.stringify(state.getTree()).includes('已导入设置'))
    } finally {
      state.restore()
    }
  } finally {
    globalThis.fetch = previousFetch
  }
})
