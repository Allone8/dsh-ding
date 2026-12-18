/**
 * Headless test for dsh-ding's host half.
 *
 * The host half exists for one reason: a renderer cannot raise the Desktop
 * window. These tests pin the contract the client relies on — the route is
 * mounted additively, it answers only POST, and it reports what actually
 * happened instead of throwing — plus the two bugs that shipped in the first
 * draft of this file:
 *
 *   1. `koffi.func()` RETURNS the callable; it does not attach it to the
 *      library object. Discarding the return value left `user32.EnumWindows`
 *      undefined and every focus attempt failed as "enumeration-failed".
 *   2. A window handle returned as a BigInt never equals `null`, so "no window"
 *      comparisons silently reported a match.
 *   3. A tray-hidden window revealed with raw `ShowWindow(SW_SHOW)` became a
 *      visible but frozen HWND: Electron's renderer stayed hidden until the
 *      tray icon called `window.show()`. The host must wake the shell through
 *      the single-instance path before falling back to Win32.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import * as host from '../lib/index.js'

/* Keep the suite out of the user's real ~/.dsh/logs/dsh-ding file. The debug
 * route and the focus test exercise the real logging path, and without this
 * redirect every test run appends its own events to the diagnostic log the
 * user is reading while chasing a notification bug. */
process.env.DSH_DING_LOG_DIR = path.resolve(os.tmpdir(), 'dsh-ding-host-test')
host.__internals.resetDebugStateForTests()

/* ── the route ───────────────────────────────────────────────────────── */

/** Build the fake host context `apply()` expects and return the routes it mounted. */
function mountHost({ provideWebServer = true, connection, dshPath } = {}) {
  const registered = []
  const webServer = {
    register(route) {
      registered.push(route)
      return () => {}
    },
  }
  const ctx = {
    get(name) {
      if (name === 'webServer') return webServer
      if (name === 'connection') return connection
      if (name === 'dshPath') return dshPath
      return undefined
    },
    inject(names, cb) {
      if (!provideWebServer) return
      if (!names.includes('webServer')) return
      cb({
        webServer,
        effect(fn) {
          fn()
        },
      })
    },
  }
  host.apply(ctx)
  return registered
}

/** Drive one route handler through a real HTTP exchange. */
async function callRoute(route, method, bodyText) {
  const server = http.createServer((req, res) => route.handler(req, res))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    return await new Promise((resolve, reject) => {
      const headers = bodyText !== undefined ? { 'content-type': 'application/json' } : undefined
      const req = http.request({ host: '127.0.0.1', port, path: route.path, method, headers }, (res) => {
        let body = ''
        res.on('data', (chunk) => (body += chunk))
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
      })
      req.on('error', reject)
      if (bodyText !== undefined) req.write(bodyText)
      req.end()
    })
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('the host half exports a Cordis function plugin', () => {
  assert.equal(typeof host.apply, 'function')
  assert.equal(host.name, 'ding')
  assert.deepEqual(host.inject, [], 'no service is required, or the fiber would pend forever')
  assert.equal(host.FOCUS_PATH, '/dsh-ding/focus')
  assert.equal(host.SOUND_PATH, '/dsh-ding/sound')
})

test('apply() mounts the focus, sound, debug, notification and dismissal routes without replacing anything', () => {
  const routes = mountHost()
  assert.equal(routes.length, 9)
  const focus = routes.find((r) => r.path === '/dsh-ding/focus')
  const sound = routes.find((r) => r.path === '/dsh-ding/sound')
  const customSound = routes.find((r) => r.path === '/dsh-ding/sound/custom')
  const debug = routes.find((r) => r.path === '/dsh-ding/debug')
  const notify = routes.find((r) => r.path === '/dsh-ding/notify')
  const dismiss = routes.find((r) => r.path === '/dsh-ding/dismiss')
  const settings = routes.find((r) => r.path === '/dsh-ding/settings')
  const settingsExport = routes.find((r) => r.path === '/dsh-ding/settings/export')
  const settingsImport = routes.find((r) => r.path === '/dsh-ding/settings/import')
  assert.ok(focus, 'focus route must be mounted')
  assert.ok(sound, 'sound route must be mounted')
  assert.ok(customSound, 'custom sound route must be mounted')
  assert.ok(debug, 'debug route must be mounted')
  assert.ok(notify, 'native notification route must be mounted')
  assert.ok(dismiss, 'native notification dismissal route must be mounted')
  assert.ok(settings, 'settings route must be mounted')
  assert.ok(settingsExport, 'settings export route must be mounted')
  assert.ok(settingsImport, 'settings import route must be mounted')
  for (const route of [focus, sound, customSound, debug, notify, dismiss, settings, settingsExport, settingsImport]) {
    assert.equal(route.kind, 'exact', 'an exact route can never shadow a prefix owner')
    assert.equal(typeof route.handler, 'function')
  }
})

test('apply() survives a composition with no web server', () => {
  assert.doesNotThrow(() => mountHost({ provideWebServer: false }))
})

/** Build a notify route whose host toast driver is a test double. */
function notifyRoute(showToast) {
  return {
    path: '/dsh-ding/notify',
    handler: (request, response) => host.__internals.handleNotify(() => null, request, response, { showToast }),
  }
}

test('the notify route asks the host for a native reminder and reports its outcome', async () => {
  const shown = []
  const route = notifyRoute(async (payload) => {
    shown.push(payload)
    return { shown: true, reason: 'shown' }
  })
  const response = await callRoute(
    route,
    'POST',
    JSON.stringify({
      title: 'DSH · [草稿][新增需求]',
      body: '等你回答 — 任务停在这里，等你输入',
      action: '打开会话',
      sessionId: 's1',
      tag: 'dsh-ding:abc-1',
      lifetimeMs: 8000,
    }),
  )
  assert.equal(response.status, 200)
  const parsed = JSON.parse(response.body)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.shown, true)
  assert.equal(parsed.tag, 'dsh-ding:abc-1')
  assert.equal(parsed.lifetimeMs, 8000, 'the host reports the dwell it actually honours')
  assert.deepEqual(shown, [{
    title: 'DSH · [草稿][新增需求]',
    body: '等你回答 — 任务停在这里，等你输入',
    action: '打开会话',
    sessionId: 's1',
    tag: 'dsh-ding:abc-1',
    lifetimeMs: 8000,
  }])
})

test('the notify route rejects malformed payloads and reports a host failure', async () => {
  const route = notifyRoute(async () => ({ shown: false, reason: 'powershell-failed' }))
  const missing = await callRoute(route, 'POST', JSON.stringify({ title: 'x' }))
  assert.equal(missing.status, 400)
  assert.equal(JSON.parse(missing.body).reason, 'invalid-notification')

  const noTag = await callRoute(route, 'POST', JSON.stringify({ title: 'x', body: 'y', sessionId: 's1' }))
  assert.equal(noTag.status, 200, 'a page from an older bundle still gets its reminder')
  assert.match(JSON.parse(noTag.body).tag, /^dsh-ding:auto-/, 'the host mints a tag so it can retract that card itself')

  const badTag = await callRoute(
    route,
    'POST',
    JSON.stringify({ title: 'x', body: 'y', sessionId: 's1', tag: "x'; calc" }),
  )
  assert.equal(badTag.status, 400)
  assert.equal(JSON.parse(badTag.body).reason, 'invalid-tag', 'a tag is never interpolated unvalidated into a script')

  const badLifetime = await callRoute(
    route,
    'POST',
    JSON.stringify({ title: 'x', body: 'y', sessionId: 's1', tag: 'dsh-ding:a-1', lifetimeMs: 'soon' }),
  )
  assert.equal(badLifetime.status, 400)
  assert.equal(JSON.parse(badLifetime.body).reason, 'invalid-lifetime')

  const failed = await callRoute(
    route,
    'POST',
    JSON.stringify({ title: 'x', body: 'y', sessionId: 's1', tag: 'dsh-ding:a-1' }),
  )
  assert.equal(failed.status, 200)
  assert.equal(JSON.parse(failed.body).shown, false)
  assert.equal(JSON.parse(failed.body).reason, 'powershell-failed')
})

test('a toast tag that could break out of the generated script is refused', () => {
  const hostile = "x'; Remove-Item -Recurse C:\\ ; '"
  assert.equal(host.__internals.normalizeToastTag(hostile), null)
  assert.equal(host.__internals.normalizeToastTag('dsh-ding:abc-1'), 'dsh-ding:abc-1')
  assert.equal(host.__internals.normalizeToastTag(''), null)
  assert.equal(host.__internals.normalizeToastTag('a'.repeat(65)), null, 'the platform caps tags at 64 characters')
})

test('the generated removal script retracts exactly one tagged card', () => {
  const source = host.__internals.buildWindowsToastRemoveScript('dsh-ding:abc-1')
  assert.match(source, /History\.Remove\('dsh-ding:abc-1', 'dsh-ding', 'electron\.app\./)
  assert.match(source, /ContentType=WindowsRuntime/)
})

test('the generated show script gives the card its tag and group', () => {
  const source = host.__internals.buildWindowsToastScript('<toast/>', 'dsh-ding:abc-1')
  assert.match(source, /\$toast.Tag = 'dsh-ding:abc-1'/)
  assert.match(source, /\$toast.Group = 'dsh-ding'/)
})

test('a requested dwell time is clamped into what the host can honour', () => {
  const normalize = host.__internals.normalizeToastLifetime
  assert.equal(normalize(0), 0, 'zero means "keep it until the client retracts it"')
  assert.equal(normalize(-5), 0)
  assert.equal(normalize(8000), 8000)
  assert.equal(normalize(1), 1000, 'a card is never flashed for a millisecond')
  assert.equal(normalize(10 * 24 * 60 * 60 * 1000), 24 * 60 * 60 * 1000, 'no card outlives a day')
  assert.equal(normalize(undefined), 8000, 'a missing dwell falls back to the product default, never to "forever"')
})

test('showing a card arms its removal, and retracting it disarms that timer', async () => {
  const internals = host.__internals
  const tag = 'dsh-ding:timer-1'
  const shown = await internals.showWindowsToast(
    { title: 't', body: 'b', tag, lifetimeMs: 60_000 },
    { platform: 'win32', showToast: async () => ({ shown: true, reason: 'shown' }) },
  )
  assert.equal(shown.shown, true)
  assert.equal(shown.lifetimeMs, 60_000)
  const armed = internals.liveToasts.get(tag)
  assert.ok(armed, 'a live card must be tracked so it can be retracted')
  assert.notEqual(armed.timer, null, 'the dwell timer must be armed')

  const removed = await internals.dismissWindowsToast(tag, {
    platform: 'win32',
    removeToast: async (t) => ({ removed: t === tag, reason: 'removed' }),
  })
  assert.equal(removed.removed, true)
  assert.equal(internals.liveToasts.has(tag), false, 'a retracted card is no longer tracked')
})

test('a card asked to stay until dismissed arms no timer', async () => {
  const internals = host.__internals
  const tag = 'dsh-ding:timer-2'
  await internals.showWindowsToast(
    { title: 't', body: 'b', tag, lifetimeMs: 0 },
    { platform: 'win32', showToast: async () => ({ shown: true, reason: 'shown' }) },
  )
  assert.equal(internals.liveToasts.get(tag).timer, null)
  await internals.dismissWindowsToast(tag, { platform: 'win32', removeToast: async () => ({ removed: true }) })
  assert.equal(internals.liveToasts.has(tag), false)
})

test('the host sweeps its own stale cards at startup', async () => {
  let swept = 0
  const outcome = await host.__internals.sweepWindowsToasts({
    platform: 'win32',
    sweepToasts: async () => {
      swept += 1
      return { swept: true, reason: 'swept' }
    },
  })
  assert.equal(outcome.swept, true)
  assert.equal(swept, 1)
  const skipped = await host.__internals.sweepWindowsToasts({ platform: 'darwin' })
  assert.equal(skipped.swept, false)
  assert.equal(skipped.reason, 'unsupported-platform')
})

test('a card with no tag is never shown, because it could never be retracted', async () => {
  const outcome = await host.__internals.showWindowsToast(
    { title: 't', body: 'b' },
    { platform: 'win32', showToast: async () => ({ shown: true, reason: 'shown' }) },
  )
  assert.equal(outcome.shown, false)
  assert.equal(outcome.reason, 'invalid-tag')
})

test('the dismissal route retracts one card and refuses a malformed request', async () => {
  const removed = []
  const route = {
    path: '/dsh-ding/dismiss',
    handler: (request, response) =>
      host.__internals.handleDismiss(() => null, request, response, {
        removeToast: async (tag) => {
          removed.push(tag)
          return { removed: true, reason: 'removed' }
        },
      }),
  }
  const ok = await callRoute(route, 'POST', JSON.stringify({ tag: 'dsh-ding:abc-1' }))
  assert.equal(ok.status, 200)
  assert.equal(JSON.parse(ok.body).removed, true)
  assert.deepEqual(removed, ['dsh-ding:abc-1'])

  const bad = await callRoute(route, 'POST', JSON.stringify({ tag: 'nope nope' }))
  assert.equal(bad.status, 400)
  assert.equal(JSON.parse(bad.body).reason, 'invalid-tag')
  assert.deepEqual(removed, ['dsh-ding:abc-1'], 'a refused request must not touch a live card')
})

test('the Windows toast XML escapes user text and keeps one Open session action', () => {
  const xml = host.__internals.buildWindowsToastXml({
    title: 'A&B <tag>',
    body: 'x \' y "z"',
    action: '打开会话',
  })
  assert.match(xml, /scenario="reminder"/)
  assert.match(xml, /activationType="protocol"/)
  assert.match(xml, /launch="dsh:\/\/open"/)
  assert.match(xml, /<text>A&amp;B &lt;tag&gt;<\/text>/)
  assert.match(xml, /<action content="打开会话" activationType="protocol" arguments="dsh:\/\/open"\/>/)
  assert.doesNotMatch(xml, /<text>A&B/)
})

test('the focus route answers POST only', async () => {
  const focus = mountHost().find((r) => r.path === '/dsh-ding/focus')
  const get = await callRoute(focus, 'GET')
  assert.equal(get.status, 405)
  assert.equal(get.headers.allow, 'POST')
  assert.equal(JSON.parse(get.body).reason, 'method-not-allowed')
})

test('the focus route reports the focus outcome instead of throwing', async () => {
  const focus = mountHost().find((r) => r.path === '/dsh-ding/focus')
  const post = await callRoute(focus, 'POST')
  assert.equal(post.status, 200, 'a refused raise is a report, not a failure')
  const body = JSON.parse(post.body)
  assert.equal(typeof body.ok, 'boolean')
  assert.equal(typeof body.reason, 'string')
  assert.ok(body.reason.length > 0)
  // The reason must name the real path it took, so a user's report is actionable.
  assert.ok(
    ['focused', 'raised', 'refused', 'window-not-found', 'unsupported-platform', 'koffi-unavailable', 'win32-bindings-unavailable', 'enumeration-failed', 'activation-failed'].includes(body.reason),
    `unexpected focus reason: ${body.reason}`,
  )
})

test('the focus route honours the Connection fence when the composition mounts one', async () => {
  const focus = mountHost({ connection: { requestRejection: () => 401 } }).find((r) => r.path === '/dsh-ding/focus')
  const post = await callRoute(focus, 'POST')
  assert.equal(post.status, 401, 'a request the fence refuses must not raise the window')
  assert.equal(JSON.parse(post.body).reason, 'unauthorized')
})

test('the focus route still works when the fence cannot answer', async () => {
  const focus = mountHost({
    connection: {
      requestRejection() {
        throw new Error('no peer')
      },
    },
  }).find((r) => r.path === '/dsh-ding/focus')
  const post = await callRoute(focus, 'POST')
  assert.equal(post.status, 200, 'a fence that throws must not block the focus')
})

/* ── the sound route & WAV primitives ────────────────────────────────── */

test('the sound route answers POST only and honours the Connection fence', async () => {
  const denied = mountHost({ connection: { requestRejection: () => 403 } }).find((r) => r.path === '/dsh-ding/sound')
  const get = await callRoute(denied, 'GET')
  assert.equal(get.status, 405)
  assert.equal(get.headers.allow, 'POST')

  const refused = await callRoute(denied, 'POST', '{"kind":"done"}')
  assert.equal(refused.status, 403)
  assert.equal(JSON.parse(refused.body).reason, 'unauthorized')
})

test('the sound route rejects malformed bodies and unknown chime kinds', async () => {
  const sound = mountHost().find((r) => r.path === '/dsh-ding/sound')
  const badJson = await callRoute(sound, 'POST', '{not json')
  assert.equal(badJson.status, 400)
  assert.equal(JSON.parse(badJson.body).reason, 'invalid-body')

  const badKind = await callRoute(sound, 'POST', '{"kind":"alarm"}')
  assert.equal(badKind.status, 400)
  assert.equal(JSON.parse(badKind.body).reason, 'invalid-kind')
})

test('buildChimeWav produces valid 16-bit mono 44.1kHz RIFF/WAVE chimes', () => {
  const doneWav = host.__internals.buildChimeWav('done')
  const askWav = host.__internals.buildChimeWav('ask')
  for (const wav of [doneWav, askWav]) {
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
    assert.equal(wav.toString('ascii', 12, 16), 'fmt ')
    assert.equal(wav.readUInt16LE(20), 1, 'PCM audio format')
    assert.equal(wav.readUInt16LE(22), 1, 'mono channel')
    assert.equal(wav.readUInt32LE(24), 44100, '44.1kHz sample rate')
    assert.equal(wav.readUInt16LE(34), 16, '16-bit PCM')
    assert.equal(wav.toString('ascii', 36, 40), 'data')
    const dataBytes = wav.readUInt32LE(40)
    assert.equal(wav.length, 44 + dataBytes)
    let peak = 0
    for (let offset = 44; offset + 1 < wav.length; offset += 2) {
      const sample = Math.abs(wav.readInt16LE(offset))
      if (sample > peak) peak = sample
    }
    assert.ok(peak > 1000, 'chime waveform must contain audible samples')
  }
  assert.ok(askWav.length > doneWav.length, '3-beat ask chime is longer than 2-tone done chime')
})

test('bindWinmm keeps the PlaySoundW callable and handles missing exports', () => {
  const bound = host.__internals.bindWinmm({
    load: (dll) => {
      assert.equal(dll, 'winmm.dll')
      return {
        func: (...args) => () => args[1],
      }
    },
  })
  assert.ok(bound)
  assert.equal(bound.playSoundW(), 'PlaySoundW')

  const missing = host.__internals.bindWinmm({
    load: () => {
      throw new Error('missing winmm')
    },
  })
  assert.equal(missing, null)
})

test('playChimeSound writes WAV and invokes PlaySoundW on win32 without throwing', async () => {
  const baseTmp = path.isAbsolute(os.tmpdir()) ? os.tmpdir() : os.homedir()
  const tempRoot = fs.mkdtempSync(path.join(baseTmp, 'dsh-ding-test-'))
  try {
    const calls = []
    const outcome = await host.playChimeSound('ask', {
      platform: 'win32',
      cacheDir: tempRoot,
      winmm: {
        playSoundW(pathBuf, hmod, flags) {
          calls.push({ pathText: host.__internals.readUtf16(pathBuf), hmod, flags })
          return 1
        },
      },
    })
    assert.equal(outcome.played, true)
    assert.equal(outcome.backend, 'winmm')
    assert.equal(outcome.reason, 'played')
    assert.equal(calls.length, 1)
    assert.ok(calls[0].pathText.endsWith('dsh-ding-ask-v1.wav'))
    assert.equal(fs.existsSync(calls[0].pathText), true)
    assert.equal(calls[0].hmod, null)
    assert.equal(calls[0].flags, 0x00020003, 'SND_FILENAME | SND_ASYNC | SND_NODEFAULT')

    const failed = await host.playChimeSound('done', {
      platform: 'win32',
      cacheDir: tempRoot,
      winmm: { playSoundW: () => 0 },
    })
    assert.equal(failed.played, false)
    assert.equal(failed.reason, 'playsound-failed')

    const unsupported = await host.playChimeSound('done', { platform: 'linux' })
    assert.equal(unsupported.played, false)
    assert.equal(unsupported.reason, 'unsupported-platform')
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
})

/* ── the Win32 primitives ────────────────────────────────────────────── */

test('readUtf16 stops at the first NUL', () => {
  const buffer = Buffer.alloc(16)
  buffer.write('DSH', 0, 'utf16le')
  assert.equal(host.__internals.readUtf16(buffer), 'DSH')
})

test('toHandle normalizes a missing window to 0n (never null)', () => {
  const { toHandle } = host.__internals
  assert.equal(toHandle(null), 0n, 'a null return must not compare equal to a real handle')
  assert.equal(toHandle(undefined), 0n)
  assert.equal(toHandle(1234n), 1234n)
  assert.equal(toHandle(1234), 1234n)
})

test('focusDesktopWindow reports a reason on every path and never throws', async () => {
  const outcome = await host.__internals.focusDesktopWindow()
  assert.equal(typeof outcome.focused, 'boolean')
  assert.equal(typeof outcome.reason, 'string')
  if (process.platform !== 'win32') {
    assert.equal(outcome.focused, false)
    assert.equal(outcome.reason, 'unsupported-platform')
  }
})

test('bindWin32 keeps the callables it binds (koffi.func returns, it does not attach)', () => {
  // This is the regression for the shipped bug: koffi.func() RETURNS the
  // callable and does not attach it to the library object, so a binding whose
  // return value was discarded left `user32.EnumWindows` undefined and every
  // raise failed as "enumeration-failed". The fake library below deliberately
  // has NO methods of its own: only the returned callables can satisfy bindWin32.
  if (process.platform !== 'win32') return
  const library = {
    func(...args) {
      // koffi's real signature: (convention, name, returnType, argTypes)
      const symbol = args[1]
      return function boundSymbol() {
        return symbol
      }
    },
  }
  const bound = host.__internals.bindWin32({
    load: () => library,
    proto: () => ({}),
    register: () => 0,
    unregister: () => {},
    pointer: () => ({}),
  })
  assert.ok(bound, 'the binding must succeed against a well-formed surface')
  assert.equal(typeof bound.enumWindows, 'function', 'enumWindows must be callable, not undefined')
  assert.equal(typeof bound.setForegroundWindow, 'function')
  assert.equal(typeof bound.getForegroundWindow, 'function')
  assert.equal(typeof bound.isIconic, 'function')
  assert.equal(typeof bound.showWindow, 'function')
  assert.equal(bound.enumWindows(), 'EnumWindows', 'the retained callable must be the real binding')
})

test('bindWin32 reports null instead of throwing when a symbol is missing', () => {
  const bound = host.__internals.bindWin32({
    load: () => ({}),
    func: () => {
      throw new Error('missing export')
    },
  })
  assert.equal(bound, null, 'a missing export is a reported reason, never a throw')
})

/* ── tray-hidden window discovery ────────────────────────────────────── */

/**
 * A fake Win32 surface whose EnumWindows visits the given window records.
 *
 * Each record: { hwnd: bigint, pid, title, visible, cls?, image? } — cls
 * defaults to Chromium's window class and image defaults to this process's
 * own executable, so a record reads as "this app" unless overridden.
 */
function fakeWin32SurfaceForWindows(initial) {
  let windows = initial
  return {
    get windows() { return windows },
    set windows(next) { windows = next },
    koffi: (() => {
      // Faithful to the real koffi: named prototypes are registered in a
      // module-global type registry, and a second registration of the same
      // name throws "Duplicate type name".
      const namedTypes = new Set()
      return {
        proto: (signature) => {
          const name = /([A-Za-z_]\w*)\s*\(/.exec(signature)?.[1]
          if (name !== undefined) {
            if (namedTypes.has(name)) throw new Error(`Duplicate type name '${name}'`)
            namedTypes.add(name)
          }
          return {}
        },
        pointer: () => ({}),
        register: (cb) => cb,
        unregister: () => {},
      }
    })(),
    enumWindows: (cb) => { for (const w of windows) cb(w.hwnd) },
    getWindowThreadProcessId: (hwnd, out) => {
      out[0] = windows.find((w) => w.hwnd === hwnd)?.pid ?? 0
      return 1
    },
    getClassNameW: (hwnd, buffer) => {
      buffer.write(windows.find((w) => w.hwnd === hwnd)?.cls ?? 'Chrome_WidgetWin_1', 0, 'utf16le')
      return 1
    },
    isWindowVisible: (hwnd) => (windows.find((w) => w.hwnd === hwnd)?.visible ? 1 : 0),
    getWindowTextW: (hwnd, buffer) => {
      const title = windows.find((w) => w.hwnd === hwnd)?.title ?? ''
      buffer.write(title, 0, 'utf16le')
      return title.length
    },
    openProcess: (_flags, _inherit, pid) => pid,
    queryFullProcessImageNameW: (handle, _flags, buffer) => {
      buffer.write(windows.find((w) => w.pid === Number(handle))?.image ?? process.execPath, 0, 'utf16le')
      return 1
    },
    closeHandle: () => 1,
  }
}

test('findAppWindow still matches a workspace hidden to the tray', () => {
  const surface = fakeWin32SurfaceForWindows([
    { hwnd: 101n, pid: 111, title: '', visible: true },                                      // untitled visible helper
    { hwnd: 202n, pid: 111, title: 'DSH', visible: false },                                  // workspace hidden to the tray
    { hwnd: 303n, pid: 111, title: 'DSH', visible: true },                                   // workspace on screen
    { hwnd: 404n, pid: 222, title: 'DSH', visible: true, image: 'C:\\other\\electron.exe' }, // another Electron app
    { hwnd: 505n, pid: 111, title: 'DSH', visible: true, cls: 'Other_Widget' },              // wrong window class
  ])
  assert.equal(host.__internals.findAppWindow(surface), 303n, 'the on-screen workspace ranks first')

  surface.windows = surface.windows.filter((w) => w.hwnd !== 303n)
  assert.equal(
    host.__internals.findAppWindow(surface),
    202n,
    'a tray-hidden workspace must still be found instead of reporting window-not-found',
  )
})

test('revealWindow restores minimized windows and un-hides tray-hidden ones', () => {
  const shown = []
  const api = {
    isIconic: (hwnd) => hwnd === 1n,
    isWindowVisible: (hwnd) => (hwnd === 3n ? 1 : 0),
    showWindow: (hwnd, command) => shown.push([hwnd, command]),
  }
  assert.equal(host.__internals.revealWindow(api, 1n), 'restored')
  assert.equal(host.__internals.revealWindow(api, 2n), 'shown')
  assert.equal(host.__internals.revealWindow(api, 3n), 'already-visible')
  assert.deepEqual(
    shown,
    [[1n, 9], [2n, 5]],
    'SW_RESTORE for minimized, SW_SHOW for tray-hidden, nothing for a visible window',
  )
})

/* ── waking a tray-hidden window through Electron ───────────────────── */

test('wakeHiddenWindow launches a second Desktop instance without the Node-mode flag', async () => {
  const calls = []
  const child = {
    once(event, callback) {
      if (event === 'exit') setImmediate(() => callback(0))
      return this
    },
  }
  const woke = await host.__internals.wakeHiddenWindow({
    platform: 'win32',
    execPath: 'C:\\DSH\\dsh.exe',
    env: { ELECTRON_RUN_AS_NODE: '1', ELECTRON_NO_ATTACH_CONSOLE: '1', PATH: 'C:\\Windows' },
    spawn: (file, args, options) => {
      calls.push({ file, args, options })
      return child
    },
  })
  assert.equal(woke, true)
  assert.equal(calls.length, 1, 'exactly one extra Desktop launch')
  assert.equal(calls[0].file, 'C:\\DSH\\dsh.exe', 'the extra launch must be the same Desktop executable')
  assert.deepEqual(calls[0].args, [], 'a bare launch is enough for second-instance activation')
  assert.equal(calls[0].options.windowsHide, true, 'no console window may flash')
  assert.equal(calls[0].options.env.ELECTRON_RUN_AS_NODE, undefined, 'inheriting Node mode would not start the shell')
  assert.equal(calls[0].options.env.ELECTRON_NO_ATTACH_CONSOLE, undefined)
  assert.equal(calls[0].options.env.PATH, 'C:\\Windows', 'the rest of the environment is preserved')
})

test('wakeHiddenWindow reports a launch failure instead of throwing', async () => {
  const woke = await host.__internals.wakeHiddenWindow({
    platform: 'win32',
    execPath: 'C:\\DSH\\dsh.exe',
    env: {},
    spawn: () => {
      throw new Error('spawn denied')
    },
  })
  assert.equal(woke, false)
})

/** A minimal Win32 surface that only models visibility and foreground state. */
function fakeFocusSurface({ visible, iconic = false }) {
  const state = { visible, iconic, foreground: 7n }
  const shown = []
  return {
    state,
    shown,
    isWindowVisible: () => (state.visible ? 1 : 0),
    isIconic: () => (state.iconic ? 1 : 0),
    isHungAppWindow: () => 0,
    showWindow: (_hwnd, command) => {
      shown.push(command)
      if (command === 5) state.visible = true
      if (command === 9) state.iconic = false
    },
    getForegroundWindow: () => state.foreground,
    getWindowThreadProcessId: () => 1,
    getCurrentThreadId: () => 2,
    attachThreadInput: () => 1,
    keybdEvent: () => undefined,
    bringWindowToTop: () => 1,
    setForegroundWindow: (hwnd) => {
      state.foreground = hwnd
      return 1
    },
  }
}

test('a tray-hidden focus wakes the Electron shell instead of only showing the HWND', async () => {
  const api = fakeFocusSurface({ visible: false })
  let wakeCalls = 0
  const outcome = await host.__internals.focusDesktopWindow({
    platform: 'win32',
    isDebugEnabled: async () => false,
    api,
    hwnd: 123n,
    wakeHiddenWindow: async () => {
      wakeCalls += 1
      api.state.visible = true
      api.state.foreground = 123n
      return true
    },
  })
  assert.equal(wakeCalls, 1, 'a tray-hidden window must go through the second-instance wake path')
  assert.deepEqual(api.shown, [], 'raw SW_SHOW alone leaves the renderer hidden and the window frozen')
  assert.equal(outcome.focused, true)
  assert.equal(outcome.reason, 'focused')
})

test('a failed wake falls back to SW_SHOW but still reports the outcome', async () => {
  const api = fakeFocusSurface({ visible: false })
  const outcome = await host.__internals.focusDesktopWindow({
    platform: 'win32',
    isDebugEnabled: async () => false,
    api,
    hwnd: 123n,
    wakeHiddenWindow: async () => false,
  })
  assert.deepEqual(api.shown, [5], 'the last-resort SW_SHOW must still run')
  assert.equal(outcome.focused, true)
})

test('a visible focus never launches a second instance', async () => {
  const api = fakeFocusSurface({ visible: true })
  let wakeCalls = 0
  const outcome = await host.__internals.focusDesktopWindow({
    platform: 'win32',
    isDebugEnabled: async () => false,
    api,
    hwnd: 123n,
    wakeHiddenWindow: async () => {
      wakeCalls += 1
      return true
    },
  })
  assert.equal(wakeCalls, 0)
  assert.deepEqual(api.shown, [])
  assert.equal(outcome.reason, 'focused')
})

test('findAppWindow is repeatable within one process (koffi proto names are single-use)', () => {
  // koffi registers named prototypes process-globally; without the per-instance
  // proto cache every call after the first failed as "enumeration-failed".
  const surface = fakeWin32SurfaceForWindows([{ hwnd: 777n, pid: 111, title: 'DSH', visible: false }])
  assert.equal(host.__internals.findAppWindow(surface), 777n)
  assert.equal(host.__internals.findAppWindow(surface), 777n, 'the second call must reuse the cached prototype')
  assert.equal(host.__internals.findAppWindow(surface), 777n, 'the third call must reuse the cached prototype')
})

test('debug route toggles logging, writes JSONL logs when enabled, and opens log dir', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ding-debug-test-'))
  let openedDir = null
  const debugRoute = {
    path: '/dsh-ding/debug',
    handler: (req, res) =>
      host.__internals.handleDebug(() => null, req, res, {
        logDir: tmpDir,
        openDir: async (dir) => {
          openedDir = dir
          return { opened: true, logDir: dir, reason: 'opened' }
        },
      }),
  }
  try {
    host.__internals.resetDebugStateForTests()
    const status0 = await callRoute(debugRoute, 'POST', JSON.stringify({ action: 'status' }))
    assert.equal(status0.status, 200)
    assert.equal(JSON.parse(status0.body).enabled, false)
    assert.equal(JSON.parse(status0.body).retentionDays, 7, 'default retention is seven days')

    const logOff = await callRoute(debugRoute, 'POST', JSON.stringify({ action: 'log', event: 'ignored-event' }))
    assert.equal(JSON.parse(logOff.body).written, false)

    const enableRes = await callRoute(debugRoute, 'POST', JSON.stringify({ action: 'set', enabled: true }))
    assert.equal(enableRes.status, 200)
    assert.equal(JSON.parse(enableRes.body).enabled, true)
    assert.equal(JSON.parse(enableRes.body).retentionDays, 7)

    const retainRes = await callRoute(
      debugRoute,
      'POST',
      JSON.stringify({ action: 'set', enabled: true, retentionDays: 3 }),
    )
    assert.equal(retainRes.status, 200)
    assert.equal(JSON.parse(retainRes.body).retentionDays, 3)
    const stored = JSON.parse(fs.readFileSync(path.join(tmpDir, 'debug-config.json'), 'utf8'))
    assert.deepEqual(stored, { enabled: true, retentionDays: 3 })

    fs.writeFileSync(path.join(tmpDir, 'dsh-ding-2020-01-01.log'), 'stale\n')
    const logOn = await callRoute(
      debugRoute,
      'POST',
      JSON.stringify({ action: 'log', event: 'notification-click-start', data: { sessionId: 's1' } }),
    )
    assert.equal(JSON.parse(logOn.body).written, true)
    assert.equal(fs.existsSync(path.join(tmpDir, 'dsh-ding-2020-01-01.log')), false, 'a write prunes stale logs')

    const openRes = await callRoute(debugRoute, 'POST', JSON.stringify({ action: 'open-dir' }))
    assert.equal(openRes.status, 200)
    assert.equal(JSON.parse(openRes.body).opened, true)
    assert.equal(openedDir, tmpDir)

    const files = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.log'))
    assert.equal(files.length, 1, 'one daily log file must be created')
    const lines = fs.readFileSync(path.join(tmpDir, files[0]), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.ok(lines.some((l) => l.event === 'debug-enabled'))
    assert.ok(lines.some((l) => l.event === 'notification-click-start' && l.sessionId === 's1'))
  } finally {
    host.__internals.resetDebugStateForTests()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('debug log retention deletes only daily files outside the window', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ding-retention-test-'))
  const names = [
    'dsh-ding-2026-11-20.log',
    'dsh-ding-2026-11-22.log',
    'dsh-ding-2026-11-23.log',
    'dsh-ding-2026-11-28.log',
    'other.log',
    'dsh-ding-2026-11-22.log.bak',
    'dsh-ding-2026-13-01.log',
  ]
  try {
    for (const name of names) fs.writeFileSync(path.join(tmpDir, name), 'x\n')
    const removed = await host.__internals.pruneDebugLogs(tmpDir, 7, new Date('2026-11-29T12:00:00Z'))
    assert.deepEqual(removed.sort(), ['dsh-ding-2026-11-20.log', 'dsh-ding-2026-11-22.log'])
    const left = fs.readdirSync(tmpDir).sort()
    assert.ok(left.includes('dsh-ding-2026-11-23.log'), 'the oldest day inside the seven-day window stays')
    assert.ok(left.includes('dsh-ding-2026-11-28.log'), 'the newest day stays')
    assert.ok(left.includes('other.log'), 'unrelated files are never touched')
    assert.ok(left.includes('dsh-ding-2026-11-22.log.bak'), 'non-daily names are never touched')
    assert.ok(left.includes('dsh-ding-2026-13-01.log'), 'malformed dates are never touched')
    assert.deepEqual(await host.__internals.pruneDebugLogs(tmpDir, 0, new Date('2026-11-29T12:00:00Z')), [])
  } finally {
    host.__internals.resetDebugStateForTests()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('activation maintenance prunes old logs even while logging is disabled', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ding-maintenance-test-'))
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'debug-config.json'),
      JSON.stringify({ enabled: false, retentionDays: 2 }),
      'utf8',
    )
    fs.writeFileSync(path.join(tmpDir, 'dsh-ding-2020-01-01.log'), 'old\n')
    host.__internals.resetDebugStateForTests()
    const removed = await host.__internals.maintainDebugLogs(tmpDir)
    assert.deepEqual(removed, ['dsh-ding-2020-01-01.log'])
    assert.equal(fs.existsSync(path.join(tmpDir, 'dsh-ding-2020-01-01.log')), false)
  } finally {
    host.__internals.resetDebugStateForTests()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

/* ── persistent settings: domain spec + /dsh-ding/settings ─────────── */

function defaultSettingsDocument() {
  return JSON.parse(JSON.stringify(host.__internals.SETTINGS_DOMAIN_SPEC.global.initial))
}

function makeSettingsDomain(document) {
  let doc = JSON.parse(JSON.stringify(document ?? defaultSettingsDocument()))
  let writes = 0
  return {
    global: {
      get: () => doc,
      set: async (next) => {
        writes += 1
        doc = JSON.parse(JSON.stringify(next))
      },
    },
    close() {},
    get writes() { return writes },
    get document() { return doc },
    setDocument(next) { doc = JSON.parse(JSON.stringify(next)) },
  }
}

function settingsRouteFor(domain, options = {}) {
  return {
    path: '/dsh-ding/settings',
    handler: (request, response) => host.__internals.handleSettings(() => null, request, response, { domain, ...options }),
  }
}

function mountHostWithStorage(storageDomain) {
  const registered = []
  const webServer = { register(route) { registered.push(route); return () => {} } }
  const ctx = {
    get(name) {
      if (name === 'webServer') return webServer
      if (name === 'storageDomain') return storageDomain
      return undefined
    },
    inject(names, cb) {
      if (names.includes('webServer')) cb({ webServer, effect(fn) { fn() } })
      if (names.includes('storageDomain')) cb({ storageDomain, effect(fn) { fn() } })
    },
  }
  host.apply(ctx)
  return registered
}

test('the settings domain spec is dsh_ding_settings v1 single/global with no tables or schemaVersion', () => {
  assert.equal(host.SETTINGS_PATH, '/dsh-ding/settings')
  assert.equal(host.SETTINGS_DOMAIN_NAME, 'dsh_ding_settings')
  const spec = host.__internals.SETTINGS_DOMAIN_SPEC
  assert.equal(spec.name, 'dsh_ding_settings')
  assert.equal(spec.version, 1)
  assert.equal(spec.layout, 'single')
  assert.deepEqual(spec.tables, {})
  assert.equal('schemaVersion' in spec, false)
  assert.deepEqual(spec.global.initial.settings, host.__internals.DEFAULT_SETTINGS)
  assert.equal(spec.global.initial.revision, 0)
  assert.equal(spec.global.schema.safeParse(null).success, false, 'null is the never-written sentinel')
  assert.equal(spec.global.schema.safeParse(spec.global.initial).success, true)
})

test('GET /dsh-ding/settings returns the canonical settings document and revision', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const res = await callRoute(settingsRouteFor(domain), 'GET')
  assert.equal(res.status, 200)
  assert.deepEqual(JSON.parse(res.body), {
    ok: true,
    settings: host.__internals.DEFAULT_SETTINGS,
    revision: 0,
  })
})

test('POST /dsh-ding/settings validates, replaces the whole document and bumps revision', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const settings = { ...host.__internals.DEFAULT_SETTINGS, toast: false, durationMs: 15000 }
  const res = await callRoute(settingsRouteFor(domain), 'POST', JSON.stringify({ settings, baseRevision: 0 }))
  assert.equal(res.status, 200)
  assert.deepEqual(JSON.parse(res.body), { ok: true, settings, revision: 1 })
  assert.equal(domain.writes, 1)
  assert.deepEqual(domain.document, { settings, revision: 1 })
  const again = await callRoute(settingsRouteFor(domain), 'GET')
  assert.deepEqual(JSON.parse(again.body), { ok: true, settings, revision: 1 })
})

test('POST settings fills missing known keys with defaults', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const res = await callRoute(settingsRouteFor(domain), 'POST', JSON.stringify({ settings: { sound: false }, baseRevision: 0 }))
  assert.equal(res.status, 200)
  assert.deepEqual(JSON.parse(res.body).settings, { ...host.__internals.DEFAULT_SETTINGS, sound: false })
})

test('POST settings rejects unknown keys without writing', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const settings = { ...host.__internals.DEFAULT_SETTINGS, bogus: true }
  const res = await callRoute(settingsRouteFor(domain), 'POST', JSON.stringify({ settings, baseRevision: 0 }))
  assert.equal(res.status, 400)
  assert.deepEqual(JSON.parse(res.body), { ok: false, error: 'invalid' })
  assert.equal(domain.writes, 0)
  assert.equal(domain.document.revision, 0)
})

test('POST settings rejects invalid value types', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  for (const settings of [
    { ...host.__internals.DEFAULT_SETTINGS, durationMs: '8000' },
    { ...host.__internals.DEFAULT_SETTINGS, debug: 1 },
    { ...host.__internals.DEFAULT_SETTINGS, durationMs: -1 },
    { ...host.__internals.DEFAULT_SETTINGS, retentionDays: 1.5 },
  ]) {
    const res = await callRoute(settingsRouteFor(domain), 'POST', JSON.stringify({ settings, baseRevision: 0 }))
    assert.equal(res.status, 400)
    assert.deepEqual(JSON.parse(res.body), { ok: false, error: 'invalid' })
  }
  assert.equal(domain.writes, 0)
})

test('POST settings answers 409 with the current document when baseRevision is stale', async () => {
  const current = { settings: { ...host.__internals.DEFAULT_SETTINGS, toast: false }, revision: 3 }
  const domain = makeSettingsDomain(current)
  const stale = await callRoute(
    settingsRouteFor(domain),
    'POST',
    JSON.stringify({ settings: host.__internals.DEFAULT_SETTINGS, baseRevision: 2 }),
  )
  assert.equal(stale.status, 409)
  assert.deepEqual(JSON.parse(stale.body), { ok: false, error: 'stale', settings: current.settings, revision: 3 })
  assert.equal(domain.writes, 0)
})

test('POST settings requires an integer baseRevision and valid JSON', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const missing = await callRoute(settingsRouteFor(domain), 'POST', JSON.stringify({ settings: host.__internals.DEFAULT_SETTINGS }))
  assert.equal(missing.status, 400)
  assert.deepEqual(JSON.parse(missing.body), { ok: false, error: 'invalid' })
  const malformed = await callRoute(settingsRouteFor(domain), 'POST', '{not json')
  assert.equal(malformed.status, 400)
  assert.equal(domain.writes, 0)
})

test('the settings route allows only GET and POST', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const res = await callRoute(settingsRouteFor(domain), 'PUT', '{}')
  assert.equal(res.status, 405)
  assert.match(String(res.headers.allow), /GET/)
  assert.match(String(res.headers.allow), /POST/)
})

test('the settings route reports 503 unavailable while no domain is open', async () => {
  const res = await callRoute(settingsRouteFor(null), 'GET')
  assert.equal(res.status, 503)
  assert.deepEqual(JSON.parse(res.body), { ok: false, error: 'unavailable' })
})

test('the settings route honours the Connection trust fence for GET and POST', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const route = {
    path: '/dsh-ding/settings',
    handler: (request, response) => host.__internals.handleSettings(() => ({ requestRejection: () => 401 }), request, response, { domain }),
  }
  const get = await callRoute(route, 'GET')
  assert.equal(get.status, 401)
  const post = await callRoute(route, 'POST', JSON.stringify({ settings: host.__internals.DEFAULT_SETTINGS, baseRevision: 0 }))
  assert.equal(post.status, 401)
  assert.equal(domain.writes, 0)
})

test('two concurrent POSTs at the same baseRevision let exactly one writer win', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const route = settingsRouteFor(domain)
  const base = host.__internals.DEFAULT_SETTINGS
  const [a, b] = await Promise.all([
    callRoute(route, 'POST', JSON.stringify({ settings: { ...base, toast: false }, baseRevision: 0 })),
    callRoute(route, 'POST', JSON.stringify({ settings: { ...base, sound: false }, baseRevision: 0 })),
  ])
  assert.deepEqual([a.status, b.status].sort(), [200, 409])
  assert.equal(domain.writes, 1, 'the stale writer must not overwrite the winner')
})

test('apply() opens dsh_ding_settings through storageDomain and serves the settings route', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const opened = []
  const storageDomain = {
    async open(spec) { opened.push(spec); return domain },
  }
  const routes = mountHostWithStorage(storageDomain)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(opened.length, 1)
  assert.equal(opened[0], host.__internals.SETTINGS_DOMAIN_SPEC)
  const settings = routes.find((route) => route.path === '/dsh-ding/settings')
  assert.ok(settings, 'the settings route is mounted')
  const res = await callRoute(settings, 'GET')
  assert.equal(res.status, 200)
  assert.equal(JSON.parse(res.body).revision, 0)
})

test('apply() survives a rejected storageDomain.open and the settings route reports unavailable', async () => {
  const storageDomain = { async open() { throw new Error('storage down') } }
  const originalWarn = console.warn
  console.warn = () => {}
  try {
    const routes = mountHostWithStorage(storageDomain)
    await new Promise((resolve) => setImmediate(resolve))
    const settings = routes.find((route) => route.path === '/dsh-ding/settings')
    assert.ok(settings)
    const res = await callRoute(settings, 'GET')
    assert.equal(res.status, 503)
    assert.deepEqual(JSON.parse(res.body), { ok: false, error: 'unavailable' })
  } finally {
    console.warn = originalWarn
  }
})


test('the settings defaults include the three event switches at true', () => {
  const defaults = host.__internals.DEFAULT_SETTINGS
  assert.equal(defaults.approval, true)
  assert.equal(defaults['plan-review'], true)
  assert.equal(defaults.question, true)
  assert.equal(typeof defaults.approval, 'boolean')
  assert.equal(typeof defaults['plan-review'], 'boolean')
  assert.equal(typeof defaults.question, 'boolean')
})

test('normalizeSettings accepts the three event switches and rejects non-boolean values', () => {
  const base = host.__internals.DEFAULT_SETTINGS
  const next = host.__internals.normalizeSettings({ ...base, approval: false, 'plan-review': false, question: false })
  assert.equal(next.approval, false)
  assert.equal(next['plan-review'], false)
  assert.equal(next.question, false)
  const filled = host.__internals.normalizeSettings({})
  assert.equal(filled.approval, true, 'a missing event switch defaults to true')
  assert.equal(filled['plan-review'], true)
  assert.equal(filled.question, true)
  for (const value of [1, 'true', null]) {
    assert.throws(() => host.__internals.normalizeSettings({ ...base, approval: value }), /invalid settings value: approval/)
    assert.throws(() => host.__internals.normalizeSettings({ ...base, question: value }), /invalid settings value: question/)
  }
})

test('the settings defaults include the longtask switch and the 600000 threshold', () => {
  const defaults = host.__internals.DEFAULT_SETTINGS
  assert.equal(defaults.longtask, true)
  assert.equal(typeof defaults.longtask, 'boolean')
  assert.equal(defaults.longtaskThresholdMs, 600000)
  assert.equal(Number.isInteger(defaults.longtaskThresholdMs), true)
})

test('normalizeSettings accepts longtaskThresholdMs only within the 60000-7200000 range', () => {
  const base = host.__internals.DEFAULT_SETTINGS
  for (const value of [60000, 600000, 7200000]) {
    assert.equal(host.__internals.normalizeSettings({ ...base, longtaskThresholdMs: value }).longtaskThresholdMs, value)
  }
  for (const value of [0, 59999, 7200001, 1.5, '600000', null]) {
    assert.throws(() => host.__internals.normalizeSettings({ ...base, longtaskThresholdMs: value }), /invalid settings value: longtaskThresholdMs/)
  }
  const filled = host.__internals.normalizeSettings({})
  assert.equal(filled.longtask, true, 'a missing longtask switch defaults to true')
  assert.equal(filled.longtaskThresholdMs, 600000, 'a missing threshold defaults to ten minutes')
  assert.throws(() => host.__internals.normalizeSettings({ ...base, longtask: 1 }), /invalid settings value: longtask/)
})
+
test('the settings defaults include templates for the five events, all blank', () => {
  const defaults = host.__internals.DEFAULT_SETTINGS
  assert.deepEqual(defaults.templates, {
    done: { title: '', body: '' },
    approval: { title: '', body: '' },
    'plan-review': { title: '', body: '' },
    question: { title: '', body: '' },
    longtask: { title: '', body: '' },
  })
})

test('normalizeSettings accepts a templates object and fills missing template slots with blanks', () => {
  const base = host.__internals.DEFAULT_SETTINGS
  const normalized = host.__internals.normalizeSettings({ ...base, templates: { done: { title: '完成 {sessionTitle}', body: '好' } } })
  assert.deepEqual(normalized.templates.done, { title: '完成 {sessionTitle}', body: '好' })
  assert.deepEqual(normalized.templates.approval, { title: '', body: '' }, 'missing event slots keep the blank default')
  assert.deepEqual(host.__internals.normalizeSettings({}).templates, base.templates)
})

test('normalizeSettings rejects malformed templates and unknown template keys', () => {
  const base = host.__internals.DEFAULT_SETTINGS
  for (const templates of [
    null,
    'x',
    [],
    { bogus: { title: '', body: '' } },
    { done: { title: 1, body: '' } },
    { done: { title: '', body: '', extra: '' } },
  ]) {
    assert.throws(() => host.__internals.normalizeSettings({ ...base, templates }), /templates/)
  }
})

test('normalizeSettings rejects unknown template variables with the same whitelist as the client', () => {
  const base = host.__internals.DEFAULT_SETTINGS
  for (const templates of [
    { done: { title: '{bogus}', body: '' } },
    { done: { title: '', body: '{bogus}' } },
    { 'plan-review': { title: 'hi {SessionTitle}', body: '' } },
  ]) {
    assert.throws(() => host.__internals.normalizeSettings({ ...base, templates }), /templates/)
  }
  const allowed = host.__internals.normalizeSettings({
    ...base,
    templates: { done: { title: '{sessionTitle} {event} {time} {projectName} {toolName} {duration} {sessionId}', body: '孤立 { 与未闭合 {' } },
  })
  assert.ok(allowed.templates.done.title.includes('{sessionTitle}'))
})

test('POST settings round-trips a templates document through the settings route', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const settings = JSON.parse(JSON.stringify(host.__internals.DEFAULT_SETTINGS))
  settings.templates.approval = { title: '{toolName} 等你', body: '审批 {sessionTitle}' }
  const res = await callRoute(settingsRouteFor(domain), 'POST', JSON.stringify({ settings, baseRevision: 0 }))
  assert.equal(res.status, 200)
  assert.deepEqual(JSON.parse(res.body).settings.templates.approval, { title: '{toolName} 等你', body: '审批 {sessionTitle}' })
  const again = await callRoute(settingsRouteFor(domain), 'GET')
  assert.deepEqual(JSON.parse(again.body).settings.templates.approval, { title: '{toolName} 等你', body: '审批 {sessionTitle}' })
})

test('POST settings rejects a template with an unknown variable and writes nothing', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const settings = JSON.parse(JSON.stringify(host.__internals.DEFAULT_SETTINGS))
  settings.templates.done.title = '{bogus}'
  const res = await callRoute(settingsRouteFor(domain), 'POST', JSON.stringify({ settings, baseRevision: 0 }))
  assert.equal(res.status, 400)
  assert.deepEqual(JSON.parse(res.body), { ok: false, error: 'invalid' })
  assert.equal(domain.writes, 0)
  assert.equal(domain.document.revision, 0)
})


/* ── #20 custom sound & volume ─────────────────────────────────────────── */

test('the settings defaults include soundVolume 100 and customSound null', () => {
  const defaults = host.__internals.DEFAULT_SETTINGS
  assert.equal(defaults.soundVolume, 100)
  assert.equal(defaults.customSound, null)
  const filled = host.__internals.normalizeSettings({})
  assert.equal(filled.soundVolume, 100)
  assert.equal(filled.customSound, null)
})

test('normalizeSettings accepts soundVolume only as an integer from 0 to 100', () => {
  const base = host.__internals.DEFAULT_SETTINGS
  for (const value of [0, 1, 50, 100]) {
    assert.equal(host.__internals.normalizeSettings({ ...base, soundVolume: value }).soundVolume, value)
  }
  for (const value of [-1, 101, 1.5, '100', null, true]) {
    assert.throws(() => host.__internals.normalizeSettings({ ...base, soundVolume: value }), /invalid settings value: soundVolume/)
  }
})

test('normalizeSettings accepts customSound only as null or a name-file object', () => {
  const base = host.__internals.DEFAULT_SETTINGS
  assert.equal(host.__internals.normalizeSettings({ ...base, customSound: null }).customSound, null)
  assert.deepEqual(host.__internals.normalizeSettings({ ...base, customSound: { name: '我的一天.wav', file: 'abcd.wav' } }).customSound, {
    name: '我的一天.wav',
    file: 'abcd.wav',
  })
  for (const customSound of [
    'x.wav',
    [],
    {},
    { name: '', file: 'abcd.wav' },
    { name: 'x.wav' },
    { name: 'x.wav', file: '' },
    { name: 'x.wav', file: '../evil.wav' },
    { name: 'x.wav', file: 'abcd.txt' },
    { name: 'x.wav', file: 'abcd.wav', extra: 1 },
  ]) {
    assert.throws(() => host.__internals.normalizeSettings({ ...base, customSound }), /customSound/)
  }
})


function buildTestWav({ sampleRate = 44100, channels = 1, bits = 16, audioFormat = 1, seconds = 1 } = {}) {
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
  for (let i = 0; i < dataBytes; i += 2) wav.writeInt16LE(1000, 44 + i)
  return wav
}

test('validateCustomSoundWav accepts 16-bit PCM WAVs at 44.1 or 48 kHz mono or stereo', () => {
  for (const options of [{}, { sampleRate: 48000 }, { channels: 2 }, { sampleRate: 48000, channels: 2 }]) {
    const result = host.__internals.validateCustomSoundWav(buildTestWav(options))
    assert.equal(result.ok, true, JSON.stringify(options))
    assert.equal(result.info.sampleRate, options.sampleRate ?? 44100)
    assert.equal(result.info.channels, options.channels ?? 1)
  }
  assert.equal(host.__internals.validateCustomSoundWav(buildTestWav({ seconds: 10 })).ok, true, 'exactly 10 seconds is allowed')
  assert.equal(host.__internals.validateCustomSoundWav(host.__internals.buildChimeWav('done')).ok, true, 'the built-in chime WAV also qualifies')
})

test('validateCustomSoundWav rejects non-PCM, wrong rates, channels, bit depth, long and large input', () => {
  assert.equal(host.__internals.validateCustomSoundWav(buildTestWav({ audioFormat: 3 })).ok, false)
  assert.equal(host.__internals.validateCustomSoundWav(buildTestWav({ sampleRate: 22050 })).ok, false)
  assert.equal(host.__internals.validateCustomSoundWav(buildTestWav({ channels: 3 })).ok, false)
  assert.equal(host.__internals.validateCustomSoundWav(buildTestWav({ bits: 8 })).ok, false)
  assert.equal(host.__internals.validateCustomSoundWav(buildTestWav({ seconds: 10.01 })).ok, false)
  assert.equal(host.__internals.validateCustomSoundWav(Buffer.alloc(1024 * 1024 + 1)).ok, false)
  assert.equal(host.__internals.validateCustomSoundWav(Buffer.from('not a wav')).ok, false)
  assert.equal(host.__internals.validateCustomSoundWav(buildTestWav({ seconds: 10.01 })).reason, 'too-long')
  assert.equal(host.__internals.validateCustomSoundWav(Buffer.alloc(1024 * 1024 + 1)).reason, 'too-large')
})

test('POST /dsh-ding/sound/custom stores a content-hashed copy under dshPath(data, dsh-ding, …)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ding-custom-test-'))
  try {
    const dshPathCalls = []
    const dshPath = (...segments) => { dshPathCalls.push(segments); return path.join(tmp, ...segments) }
    const routes = mountHost({ dshPath })
    const route = routes.find((r) => r.path === '/dsh-ding/sound/custom')
    assert.ok(route, 'the custom sound route is mounted')
    const wav = buildTestWav({ seconds: 0.2 })
    const res = await callRoute(route, 'POST', JSON.stringify({ name: '我的铃声.wav', dataBase64: wav.toString('base64') }))
    assert.equal(res.status, 200)
    const body = JSON.parse(res.body)
    assert.equal(body.ok, true)
    assert.equal(body.customSound.name, '我的铃声.wav')
    const { createHash } = await import('node:crypto')
    const expected = 'dsh-ding-sound-' + createHash('sha256').update(wav).digest('hex') + '.wav'
    assert.equal(body.customSound.file, expected)
    assert.deepEqual(dshPathCalls[0], ['data', 'dsh-ding', 'sounds'])
    const stored = path.join(tmp, 'data', 'dsh-ding', 'sounds', expected)
    assert.equal(fs.existsSync(stored), true)
    assert.deepEqual(fs.readFileSync(stored), wav)
    const get = await callRoute({ ...route, path: '/dsh-ding/sound/custom?file=' + encodeURIComponent(expected) }, 'GET')
    assert.equal(get.status, 200)
    assert.match(String(get.headers['content-type']), /audio\/wav/)
    assert.equal(Number(get.headers['content-length']), wav.length)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('the custom sound upload rejects wrong extensions, malformed WAVs and oversized files without writing', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ding-custom-test-'))
  try {
    const route = mountHost({ dshPath: (...segments) => path.join(tmp, ...segments) }).find((r) => r.path === '/dsh-ding/sound/custom')
    const wav = buildTestWav({ seconds: 0.1 })
    const text = await callRoute(route, 'POST', JSON.stringify({ name: 'sound.mp3', dataBase64: wav.toString('base64') }))
    assert.equal(text.status, 400)
    assert.equal(JSON.parse(text.body).reason, 'not-wav')
    const bad = await callRoute(route, 'POST', JSON.stringify({ name: 'bad.wav', dataBase64: Buffer.from('nope').toString('base64') }))
    assert.equal(bad.status, 400)
    assert.equal(JSON.parse(bad.body).error, 'invalid')
    const huge = await callRoute(route, 'POST', JSON.stringify({ name: 'huge.wav', dataBase64: Buffer.alloc(1024 * 1024 + 1).toString('base64') }))
    assert.equal(huge.status, 400)
    assert.equal(JSON.parse(huge.body).reason, 'too-large')
    assert.equal(fs.existsSync(path.join(tmp, 'data')), false, 'a refused upload writes nothing')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('replacing or clearing customSound deletes the old copy from the data directory', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ding-custom-test-'))
  try {
    const oldFile = path.join(tmp, 'old.wav')
    fs.writeFileSync(oldFile, Buffer.from('old'))
    const domain = makeSettingsDomain({
      settings: { ...host.__internals.DEFAULT_SETTINGS, customSound: { name: 'old.wav', file: 'old.wav' } },
      revision: 1,
    })
    const route = settingsRouteFor(domain, { soundDir: () => tmp })
    const cleared = await callRoute(route, 'POST', JSON.stringify({ settings: host.__internals.DEFAULT_SETTINGS, baseRevision: 1 }))
    assert.equal(cleared.status, 200)
    assert.equal(fs.existsSync(oldFile), false, 'clearing deletes the old copy')

    const oldFile2 = path.join(tmp, 'old2.wav')
    fs.writeFileSync(oldFile2, Buffer.from('old2'))
    domain.setDocument({ settings: { ...host.__internals.DEFAULT_SETTINGS, customSound: { name: 'old2.wav', file: 'old2.wav' } }, revision: 2 })
    const replaced = await callRoute(
      route,
      'POST',
      JSON.stringify({ settings: { ...host.__internals.DEFAULT_SETTINGS, customSound: { name: 'new.wav', file: 'new.wav' } }, baseRevision: 2 }),
    )
    assert.equal(replaced.status, 200)
    assert.equal(fs.existsSync(oldFile2), false, 'replacing deletes the old copy')
    assert.equal(JSON.parse(replaced.body).settings.customSound.file, 'new.wav')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('the sound route rejects an out-of-range volume or an unsafe custom sound name', async () => {
  const sound = mountHost().find((r) => r.path === '/dsh-ding/sound')
  const badVolume = await callRoute(sound, 'POST', JSON.stringify({ kind: 'done', volume: 101 }))
  assert.equal(badVolume.status, 400)
  assert.equal(JSON.parse(badVolume.body).reason, 'invalid-volume')
  const badName = await callRoute(sound, 'POST', JSON.stringify({ kind: 'done', customSound: '../evil.wav' }))
  assert.equal(badName.status, 400)
  assert.equal(JSON.parse(badName.body).reason, 'invalid-custom-sound')
})

test('buildChimeWav scales every sample by soundVolume and volume 0 is silent', () => {
  const full = host.__internals.buildChimeWav('done', 100)
  const half = host.__internals.buildChimeWav('done', 50)
  const zero = host.__internals.buildChimeWav('done', 0)
  const peak = (wav) => {
    let p = 0
    for (let i = 44; i + 1 < wav.length; i += 2) p = Math.max(p, Math.abs(wav.readInt16LE(i)))
    return p
  }
  assert.ok(peak(full) > 1000)
  assert.ok(Math.abs(peak(half) - peak(full) / 2) <= 2)
  assert.equal(peak(zero), 0)
})

test('playChimeSound scales the built-in WAV by soundVolume on win32', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ding-test-'))
  try {
    const calls = []
    const outcome = await host.playChimeSound('done', {
      platform: 'win32',
      cacheDir: tempRoot,
      volume: 50,
      winmm: { playSoundW: (pathBuf) => { calls.push(host.__internals.readUtf16(pathBuf)); return 1 } },
    })
    assert.equal(outcome.played, true)
    assert.ok(calls[0].endsWith('dsh-ding-done-v1-vol50.wav'))
    const wav = fs.readFileSync(calls[0])
    let p = 0
    for (let i = 44; i + 1 < wav.length; i += 2) p = Math.max(p, Math.abs(wav.readInt16LE(i)))
    assert.ok(p < 3000 && p > 1000, 'the volume-50 WAV is a scaled copy')
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('macOS afplay applies soundVolume once to the unscaled built-in WAV', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ding-test-'))
  try {
    const afplayPath = path.join(tempRoot, 'afplay')
    fs.writeFileSync(afplayPath, '')
    const spawns = []
    const spawn = (command, args, options) => {
      spawns.push({ command, args, options })
      return { on() {}, unref() {} }
    }
    const out = await host.playChimeSound('done', { platform: 'darwin', afplayPath, cacheDir: tempRoot, volume: 50, spawn })
    assert.equal(out.played, true)
    assert.equal(out.backend, 'afplay')
    assert.deepEqual(spawns[0].args.slice(0, 2), ['-v', '0.5'])
    assert.ok(spawns[0].args[2].endsWith('dsh-ding-done-v1.wav'), 'the built-in WAV is not pre-scaled when afplay applies -v')
    assert.deepEqual(fs.readFileSync(spawns[0].args[2]), host.__internals.buildChimeWav('done', 100), 'the cached WAV stays at full scale')
    assert.equal(fs.existsSync(path.join(tempRoot, 'dsh-ding-done-v1-vol50.wav')), false, 'no pre-scaled copy is written')
    await host.playChimeSound('done', { platform: 'darwin', afplayPath, cacheDir: tempRoot, volume: 100, spawn })
    assert.deepEqual(spawns[1].args.slice(0, 2), ['-v', '1'])
    assert.ok(spawns[1].args[2].endsWith('dsh-ding-done-v1.wav'))
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('macOS afplay leaves a custom sound unscaled on disk and applies volume only through -v', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ding-test-'))
  try {
    const afplayPath = path.join(tempRoot, 'afplay')
    fs.writeFileSync(afplayPath, '')
    const dataDir = path.join(tempRoot, 'data')
    fs.mkdirSync(dataDir, { recursive: true })
    const wav = buildTestWav({ seconds: 0.1 })
    const file = 'dsh-ding-sound-custom.wav'
    fs.writeFileSync(path.join(dataDir, file), wav)
    const spawns = []
    const spawn = (command, args, options) => {
      spawns.push({ command, args, options })
      return { on() {}, unref() {} }
    }
    const out = await host.playChimeSound('done', { platform: 'darwin', afplayPath, cacheDir: tempRoot, dataDir, volume: 50, customSound: { name: 'x.wav', file }, spawn })
    assert.equal(out.played, true)
    assert.deepEqual(spawns[0].args.slice(0, 2), ['-v', '0.5'])
    assert.equal(spawns[0].args[2], path.join(dataDir, file), 'the original custom copy is played in place')
    assert.deepEqual(fs.readFileSync(spawns[0].args[2]), wav)
    assert.deepEqual(fs.readdirSync(tempRoot).filter((name) => name.includes('custom')), [], 'no scaled custom copy is made on macOS')
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('playChimeSound plays a custom sound copy and scales it by volume on win32', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ding-test-'))
  try {
    const dataDir = path.join(tempRoot, 'data')
    fs.mkdirSync(dataDir, { recursive: true })
    const wav = buildTestWav({ seconds: 0.2 })
    const file = 'dsh-ding-sound-test.wav'
    fs.writeFileSync(path.join(dataDir, file), wav)
    const calls = []
    const winmm = { playSoundW: (pathBuf) => { calls.push(host.__internals.readUtf16(pathBuf)); return 1 } }
    const played = await host.playChimeSound('done', { platform: 'win32', cacheDir: tempRoot, dataDir, volume: 100, customSound: { name: 'x.wav', file }, winmm })
    assert.equal(played.played, true)
    assert.equal(calls[0], path.join(dataDir, file), 'volume 100 plays the original copy in place')
    const half = await host.playChimeSound('done', { platform: 'win32', cacheDir: tempRoot, dataDir, volume: 50, customSound: { name: 'x.wav', file }, winmm })
    assert.equal(half.played, true)
    assert.notEqual(calls[1], calls[0])
    assert.ok(calls[1].includes('dsh-ding-custom-50-'))
    let p = 0
    const scaled = fs.readFileSync(calls[1])
    for (let i = 44; i + 1 < scaled.length; i += 2) p = Math.max(p, Math.abs(scaled.readInt16LE(i)))
    assert.equal(p, 500)
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
})





test('the sound route passes volume and customSound from the settings domain to the player', async () => {
  const domain = makeSettingsDomain({
    settings: { ...host.__internals.DEFAULT_SETTINGS, soundVolume: 30, customSound: { name: 'x.wav', file: 'dsh-ding-sound-abc.wav' } },
    revision: 1,
  })
  const played = []
  const route = {
    path: '/dsh-ding/sound',
    handler: (request, response) =>
      host.__internals.handleSound(() => null, request, response, {
        domain,
        soundDir: () => path.join(os.tmpdir(), 'dsh-ding-noop'),
        play: async (kind, deps) => { played.push({ kind, deps }); return { played: true, backend: 'winmm', reason: 'played' } },
      }),
  }
  const res = await callRoute(route, 'POST', JSON.stringify({ kind: 'ask' }))
  assert.equal(res.status, 200)
  assert.equal(played.length, 1)
  assert.equal(played[0].kind, 'ask')
  assert.equal(played[0].deps.volume, 30)
  assert.deepEqual(played[0].deps.customSound, { name: 'x.wav', file: 'dsh-ding-sound-abc.wav' })
  const res2 = await callRoute(route, 'POST', JSON.stringify({ kind: 'done', volume: 7, customSound: null }))
  assert.equal(res2.status, 200)
  assert.equal(played[1].deps.volume, 7)
  assert.equal(played[1].deps.customSound, null)
})

/* ── #21 settings import / export ─────────────────────────────────────── */

function settingsExportRouteFor(domain, options = {}) {
  return {
    path: '/dsh-ding/settings/export',
    handler: (request, response) =>
      host.__internals.handleSettingsExport(() => null, request, response, { domain, ...options }),
  }
}

function settingsImportRouteFor(domain, options = {}) {
  return {
    path: '/dsh-ding/settings/import',
    handler: (request, response) =>
      host.__internals.handleSettingsImport(() => null, request, response, { domain, ...options }),
  }
}

function exportEnvelope(settings, extra = {}) {
  return {
    format: 'dsh-ding-settings',
    formatVersion: 1,
    exportedAt: '2026-12-18T03:00:00.000Z',
    settings,
    customSoundFile: null,
    ...extra,
  }
}

test('GET /dsh-ding/settings/export returns the complete v1 envelope from the current snapshot', async () => {
  const settings = JSON.parse(JSON.stringify(host.__internals.DEFAULT_SETTINGS))
  settings.toast = false
  settings.soundVolume = 37
  settings.templates.done = { title: '完成 {sessionTitle}', body: '' }
  const domain = makeSettingsDomain({ settings, revision: 5 })
  const res = await callRoute(settingsExportRouteFor(domain), 'GET')
  assert.equal(res.status, 200)
  assert.match(String(res.headers['content-type']), /application\/json; charset=utf-8/)
  const body = JSON.parse(res.body)
  assert.deepEqual(Object.keys(body), ['format', 'formatVersion', 'exportedAt', 'settings', 'customSoundFile'])
  assert.equal(body.format, 'dsh-ding-settings')
  assert.equal(body.formatVersion, 1)
  assert.match(body.exportedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'exportedAt is an ISO 8601 UTC timestamp')
  assert.deepEqual(body.settings, settings)
  assert.equal(body.customSoundFile, null)
  assert.equal('revision' in body, false, 'revision never enters the export file')
  assert.equal(domain.writes, 0, 'export only reads')
})

test('the export envelope embeds the custom sound file as base64 with its original display name', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ding-export-test-'))
  try {
    const wav = buildTestWav({ seconds: 0.1 })
    const file = 'dsh-ding-sound-0123456789abcdef.wav'
    fs.writeFileSync(path.join(tmp, file), wav)
    const settings = { ...host.__internals.DEFAULT_SETTINGS, customSound: { name: '我的铃声.wav', file } }
    const domain = makeSettingsDomain({ settings, revision: 1 })
    const res = await callRoute(settingsExportRouteFor(domain, { soundDir: () => tmp }), 'GET')
    assert.equal(res.status, 200)
    const body = JSON.parse(res.body)
    assert.deepEqual(body.customSoundFile, { name: '我的铃声.wav', dataBase64: wav.toString('base64') })
    assert.deepEqual(Buffer.from(body.customSoundFile.dataBase64, 'base64'), wav)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('the export route fails when the custom sound copy is missing', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ding-export-test-'))
  try {
    const settings = { ...host.__internals.DEFAULT_SETTINGS, customSound: { name: 'x.wav', file: 'missing.wav' } }
    const domain = makeSettingsDomain({ settings, revision: 1 })
    const res = await callRoute(settingsExportRouteFor(domain, { soundDir: () => tmp }), 'GET')
    assert.equal(res.status, 500)
    const body = JSON.parse(res.body)
    assert.equal(body.ok, false)
    assert.equal(body.error, 'failed')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('the export route answers only GET, reports 503 without a domain and honours the connection fence', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const method = await callRoute(settingsExportRouteFor(domain), 'POST', '{}')
  assert.equal(method.status, 405)
  assert.match(String(method.headers.allow), /GET/)
  const unavailable = await callRoute(settingsExportRouteFor(null), 'GET')
  assert.equal(unavailable.status, 503)
  assert.deepEqual(JSON.parse(unavailable.body), { ok: false, error: 'unavailable' })
  const fence = await callRoute({
    path: '/dsh-ding/settings/export',
    handler: (request, response) => host.__internals.handleSettingsExport(() => ({ requestRejection: () => 401 }), request, response, { domain }),
  }, 'GET')
  assert.equal(fence.status, 401)
})

test('POST /dsh-ding/settings/import replaces the whole document and bumps the revision', async () => {
  const current = JSON.parse(JSON.stringify(host.__internals.DEFAULT_SETTINGS))
  current.toast = false
  current.durationMs = 15000
  const domain = makeSettingsDomain({ settings: current, revision: 4 })
  const incoming = JSON.parse(JSON.stringify(host.__internals.DEFAULT_SETTINGS))
  incoming.sound = false
  const res = await callRoute(settingsImportRouteFor(domain), 'POST', JSON.stringify({ document: exportEnvelope(incoming), baseRevision: 4 }))
  assert.equal(res.status, 200)
  const body = JSON.parse(res.body)
  assert.equal(body.ok, true)
  assert.equal(body.revision, 5)
  assert.deepEqual(body.settings, incoming)
  assert.deepEqual(domain.document, { settings: incoming, revision: 5 })
  assert.equal(body.settings.toast, true, 'the old current value is gone: a missing key takes its default')
  assert.equal(body.settings.durationMs, 8000, 'whole replace does not keep the old value')
})

test('importing the same file twice gives the same settings', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const incoming = { ...host.__internals.DEFAULT_SETTINGS, soundVolume: 42 }
  const doc = exportEnvelope(incoming)
  const first = await callRoute(settingsImportRouteFor(domain), 'POST', JSON.stringify({ document: doc, baseRevision: 0 }))
  assert.equal(first.status, 200)
  const second = await callRoute(settingsImportRouteFor(domain), 'POST', JSON.stringify({ document: doc, baseRevision: 1 }))
  assert.equal(second.status, 200)
  assert.deepEqual(JSON.parse(first.body).settings, JSON.parse(second.body).settings)
})

test('import rejects a wrong format, a missing formatVersion and a newer version with their own messages', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const base = exportEnvelope(host.__internals.DEFAULT_SETTINGS)
  const wrongFormat = await callRoute(settingsImportRouteFor(domain), 'POST', JSON.stringify({ document: { ...base, format: 'other' }, baseRevision: 0 }))
  assert.equal(wrongFormat.status, 400)
  assert.equal(JSON.parse(wrongFormat.body).reason, '不是 dsh-ding 的设置文件')
  const missingVersion = base
  delete missingVersion.formatVersion
  const missing = await callRoute(settingsImportRouteFor(domain), 'POST', JSON.stringify({ document: missingVersion, baseRevision: 0 }))
  assert.equal(missing.status, 400)
  assert.match(JSON.parse(missing.body).reason, /formatVersion/)
  const newer = await callRoute(settingsImportRouteFor(domain), 'POST', JSON.stringify({ document: { ...base, formatVersion: 2 }, baseRevision: 0 }))
  assert.equal(newer.status, 400)
  assert.equal(JSON.parse(newer.body).reason, '文件来自更新版本的 dsh-ding，请升级后再导入')
  assert.equal(domain.writes, 0)
})

test('import rejects unknown fields and names the first offending path', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const top = await callRoute(settingsImportRouteFor(domain), 'POST', JSON.stringify({ document: { ...exportEnvelope(host.__internals.DEFAULT_SETTINGS), extra: 1 }, baseRevision: 0 }))
  assert.equal(top.status, 400)
  assert.match(JSON.parse(top.body).reason, /document\.extra/)
  const nested = JSON.parse(JSON.stringify(exportEnvelope(host.__internals.DEFAULT_SETTINGS)))
  nested.settings.bogus = true
  const inside = await callRoute(settingsImportRouteFor(domain), 'POST', JSON.stringify({ document: nested, baseRevision: 0 }))
  assert.equal(inside.status, 400)
  assert.match(JSON.parse(inside.body).reason, /settings\.bogus/)
  const templateField = JSON.parse(JSON.stringify(exportEnvelope(host.__internals.DEFAULT_SETTINGS)))
  templateField.settings.templates.done.extra = 'x'
  const template = await callRoute(settingsImportRouteFor(domain), 'POST', JSON.stringify({ document: templateField, baseRevision: 0 }))
  assert.equal(template.status, 400)
  assert.match(JSON.parse(template.body).reason, /templates\.done\.extra/)
  assert.equal(domain.writes, 0)
})

test('import rejects invalid value types and ranges with the field path, changing nothing', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  for (const [mutate, pathNeedle] of [
    [(s) => { s.soundVolume = 101 }, 'settings.soundVolume'],
    [(s) => { s.durationMs = '8000' }, 'settings.durationMs'],
    [(s) => { s.longtaskThresholdMs = 59999 }, 'settings.longtaskThresholdMs'],
    [(s) => { s.templates.done.title = '字'.repeat(81) }, 'templates.done.title'],
    [(s) => { s.templates.done.title = '{bogus}' }, 'templates.done.title'],
    [(s) => { s.customSound = 'x.wav' }, 'customSound'],
  ]) {
    const settings = JSON.parse(JSON.stringify(host.__internals.DEFAULT_SETTINGS))
    mutate(settings)
    const res = await callRoute(settingsImportRouteFor(domain), 'POST', JSON.stringify({ document: exportEnvelope(settings), baseRevision: 0 }))
    assert.equal(res.status, 400)
    assert.match(JSON.parse(res.body).reason, new RegExp(pathNeedle.replace(/\./g, '\\.')))
  }
  assert.equal(domain.writes, 0)
  assert.equal(domain.document.revision, 0)
})

test('import fills missing known settings keys with defaults instead of keeping the current values', async () => {
  const current = { ...host.__internals.DEFAULT_SETTINGS, toast: false, soundVolume: 42 }
  const domain = makeSettingsDomain({ settings: current, revision: 2 })
  const res = await callRoute(settingsImportRouteFor(domain), 'POST', JSON.stringify({ document: exportEnvelope({ sound: false }), baseRevision: 2 }))
  assert.equal(res.status, 200)
  const body = JSON.parse(res.body)
  assert.equal(body.settings.sound, false)
  assert.equal(body.settings.toast, true)
  assert.equal(body.settings.soundVolume, 100)
  assert.deepEqual(body.settings, { ...host.__internals.DEFAULT_SETTINGS, sound: false })
})

test('import rejects a non-null customSound without a usable customSoundFile', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const settings = { ...host.__internals.DEFAULT_SETTINGS, customSound: { name: 'x.wav', file: 'x.wav' } }
  const missing = await callRoute(settingsImportRouteFor(domain), 'POST', JSON.stringify({ document: exportEnvelope(settings), baseRevision: 0 }))
  assert.equal(missing.status, 400)
  assert.match(JSON.parse(missing.body).reason, /customSoundFile/)
  const bad = await callRoute(
    settingsImportRouteFor(domain),
    'POST',
    JSON.stringify({ document: exportEnvelope(settings, { customSoundFile: { name: 'x.wav', dataBase64: '!!!not-base64!!!' } }), baseRevision: 0 }),
  )
  assert.equal(bad.status, 400)
  assert.match(JSON.parse(bad.body).reason, /customSoundFile\.dataBase64/)
  const badWav = await callRoute(
    settingsImportRouteFor(domain),
    'POST',
    JSON.stringify({ document: exportEnvelope(settings, { customSoundFile: { name: 'x.wav', dataBase64: Buffer.from('nope').toString('base64') } }), baseRevision: 0 }),
  )
  assert.equal(badWav.status, 400)
  assert.equal(domain.writes, 0)
})

test('import writes a content-hash custom sound copy, restores customSound and deletes the old copy', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ding-import-test-'))
  try {
    const oldFile = path.join(tmp, 'old.wav')
    fs.writeFileSync(oldFile, Buffer.from('old'))
    const oldSettings = { ...host.__internals.DEFAULT_SETTINGS, customSound: { name: 'old.wav', file: 'old.wav' } }
    const domain = makeSettingsDomain({ settings: oldSettings, revision: 1 })
    const wav = buildTestWav({ seconds: 0.1 })
    const settings = { ...host.__internals.DEFAULT_SETTINGS, customSound: { name: '新铃声.wav', file: 'whatever.wav' } }
    const doc = exportEnvelope(settings, { customSoundFile: { name: '新铃声.wav', dataBase64: wav.toString('base64') } })
    const res = await callRoute(settingsImportRouteFor(domain, { soundDir: () => tmp }), 'POST', JSON.stringify({ document: doc, baseRevision: 1 }))
    assert.equal(res.status, 200)
    const body = JSON.parse(res.body)
    const { createHash } = await import('node:crypto')
    const expectedFile = 'dsh-ding-sound-' + createHash('sha256').update(wav).digest('hex') + '.wav'
    assert.deepEqual(body.settings.customSound, { name: '新铃声.wav', file: expectedFile })
    assert.deepEqual(fs.readFileSync(path.join(tmp, expectedFile)), wav)
    assert.equal(fs.existsSync(oldFile), false, 'the previous custom sound copy is cleaned up')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('import answers 409 with the current document when baseRevision is stale and writes nothing', async () => {
  const current = { settings: { ...host.__internals.DEFAULT_SETTINGS, toast: false }, revision: 3 }
  const domain = makeSettingsDomain(current)
  const res = await callRoute(settingsImportRouteFor(domain), 'POST', JSON.stringify({ document: exportEnvelope(host.__internals.DEFAULT_SETTINGS), baseRevision: 2 }))
  assert.equal(res.status, 409)
  assert.deepEqual(JSON.parse(res.body), { ok: false, error: 'stale', settings: current.settings, revision: 3 })
  assert.equal(domain.writes, 0)
})

test('import returns 413 for a body over 4 MiB', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const huge = JSON.stringify({ document: exportEnvelope(host.__internals.DEFAULT_SETTINGS), baseRevision: 0, padding: 'x'.repeat(4 * 1024 * 1024) })
  const res = await callRoute(settingsImportRouteFor(domain), 'POST', huge)
  assert.equal(res.status, 413)
  assert.equal(JSON.parse(res.body).error, 'invalid')
  assert.equal(domain.writes, 0)
})

test('import rejects malformed JSON and a missing or bad baseRevision with 400 invalid', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const malformed = await callRoute(settingsImportRouteFor(domain), 'POST', '{not json')
  assert.equal(malformed.status, 400)
  assert.equal(JSON.parse(malformed.body).error, 'invalid')
  const missing = await callRoute(settingsImportRouteFor(domain), 'POST', JSON.stringify({ document: exportEnvelope(host.__internals.DEFAULT_SETTINGS) }))
  assert.equal(missing.status, 400)
  const bad = await callRoute(settingsImportRouteFor(domain), 'POST', JSON.stringify({ document: exportEnvelope(host.__internals.DEFAULT_SETTINGS), baseRevision: -1 }))
  assert.equal(bad.status, 400)
  assert.equal(domain.writes, 0)
})

test('the import route answers only POST, reports 503 without a domain and honours the connection fence', async () => {
  const domain = makeSettingsDomain(defaultSettingsDocument())
  const method = await callRoute(settingsImportRouteFor(domain), 'GET')
  assert.equal(method.status, 405)
  assert.match(String(method.headers.allow), /POST/)
  const unavailable = await callRoute(settingsImportRouteFor(null), 'POST', JSON.stringify({ document: exportEnvelope(host.__internals.DEFAULT_SETTINGS), baseRevision: 0 }))
  assert.equal(unavailable.status, 503)
  assert.deepEqual(JSON.parse(unavailable.body), { ok: false, error: 'unavailable' })
  const fence = await callRoute({
    path: '/dsh-ding/settings/import',
    handler: (request, response) => host.__internals.handleSettingsImport(() => ({ requestRejection: () => 401 }), request, response, { domain }),
  }, 'POST', JSON.stringify({ document: exportEnvelope(host.__internals.DEFAULT_SETTINGS), baseRevision: 0 }))
  assert.equal(fence.status, 401)
  assert.equal(domain.writes, 0)
})

test('an export envelope round-trips through import to exactly the same settings', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ding-roundtrip-test-'))
  try {
    const settings = JSON.parse(JSON.stringify(host.__internals.DEFAULT_SETTINGS))
    settings.toast = false
    settings.templates.done.title = '完成 {sessionTitle}'
    settings.soundVolume = 66
    const source = makeSettingsDomain({ settings, revision: 7 })
    const exported = JSON.parse((await callRoute(settingsExportRouteFor(source), 'GET')).body)
    const target = makeSettingsDomain(defaultSettingsDocument())
    const imported = await callRoute(settingsImportRouteFor(target, { soundDir: () => tmp }), 'POST', JSON.stringify({ document: exported, baseRevision: 0 }))
    assert.equal(imported.status, 200)
    assert.deepEqual(JSON.parse(imported.body).settings, settings)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('import rolls back the new sound copy when global.set fails', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ding-import-test-'))
  try {
    const domain = makeSettingsDomain(defaultSettingsDocument())
    domain.global.set = async () => { throw new Error('disk full') }
    const wav = buildTestWav({ seconds: 0.1 })
    const settings = { ...host.__internals.DEFAULT_SETTINGS, customSound: { name: 'x.wav', file: 'x.wav' } }
    const res = await callRoute(
      settingsImportRouteFor(domain, { soundDir: () => tmp }),
      'POST',
      JSON.stringify({ document: exportEnvelope(settings, { customSoundFile: { name: 'x.wav', dataBase64: wav.toString('base64') } }), baseRevision: 0 }),
    )
    assert.equal(res.status, 503)
    assert.equal(domain.document.revision, 0)
    assert.deepEqual(fs.readdirSync(tmp), [])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('the settings export format constants and import validators are exported for the routes', () => {
  assert.equal(host.SETTINGS_EXPORT_PATH, '/dsh-ding/settings/export')
  assert.equal(host.SETTINGS_IMPORT_PATH, '/dsh-ding/settings/import')
  assert.equal(host.__internals.SETTINGS_EXPORT_FORMAT, 'dsh-ding-settings')
  assert.equal(host.__internals.SETTINGS_EXPORT_FORMAT_VERSION, 1)
  assert.equal(host.__internals.MAX_SETTINGS_IMPORT_BODY_BYTES, 4 * 1024 * 1024)
  assert.equal(typeof host.__internals.validateSettingsImportDocument, 'function')
  assert.equal(typeof host.__internals.buildSettingsExportDocument, 'function')
  assert.equal(typeof host.__internals.handleSettingsExport, 'function')
  assert.equal(typeof host.__internals.handleSettingsImport, 'function')
})
