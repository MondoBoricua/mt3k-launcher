import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  launchInputReady, ownsSessionRoot, musicRetryDelay, returnFocusDecision, RETURN_FOCUS_GUARD_MS,
  RETURN_FOCUS_MAX_RECLAIMS, RETURN_FOCUS_UNKNOWN_OWNER_MS
} from '../src/shared/consoleSessionPolicy.ts'
import { parseForegroundProbeOutput } from '../src/main/foregroundWindowProbe.ts'
import {
  ORPHAN_FOCUS_MAX_RECLAIMS_PER_WINDOW,
  orphanCheckDelay,
  orphanForegroundDecision
} from '../src/main/orphanForegroundWatch.ts'
import {
  handleTitleMusicMediaRequest, musicCoolingDown, recordMusicFailure, prepareWithMusicBackoff, registerTitleMusicStream, setTitleMusicSessionActive
} from '../src/main/titleMusic/titleMusicProtocol.ts'

assert.equal(launchInputReady(100, 1599), false)
assert.equal(launchInputReady(100, 1600), true)
assert.equal(launchInputReady(undefined, 3000), false)
const root = { pid: 52, created: 101, dispatch: 100, inBaseline: false,
  direct: false, providerReported: false, exactPath: false }
assert.equal(ownsSessionRoot(root), false)
for (const key of ['direct', 'providerReported', 'exactPath']) {
  const owned = { ...root, [key]: true }
  assert.equal(ownsSessionRoot(owned), true)
  assert.equal(ownsSessionRoot({ ...owned, pid: -1 }), false)
  assert.equal(ownsSessionRoot({ ...owned, created: 99 }), false)
  assert.equal(ownsSessionRoot({ ...owned, inBaseline: true }), false)
}
assert.deepEqual([1, 2, 3, 20].map(musicRetryDelay), [30000, 60000, 120000, 900000])
let aborted = 0
let opened = 0
const source = {
  videoId: 'test', mimeType: 'audio/webm',
  open: async () => {
    opened++
    return { mimeType: 'audio/webm', abort: () => { aborted++ }, stream: new ReadableStream<Uint8Array>() }
  }
}
const request = new Request(registerTitleMusicStream(source))
const response = await handleTitleMusicMediaRequest(request)
assert.equal(response?.status, 200)
setTitleMusicSessionActive(true)
assert.equal(aborted, 1)
assert.equal((await handleTitleMusicMediaRequest(request))?.status, 503)
assert.equal(opened, 1)
setTitleMusicSessionActive(false)
const broken = registerTitleMusicStream({ ...source, open: async () => { throw new Error() } })
assert.equal((await handleTitleMusicMediaRequest(new Request(broken)))?.status, 502)
assert.equal((await handleTitleMusicMediaRequest(request))?.status, 503)
assert.equal(opened, 1)
console.log('Console loop: input guard, process ownership, retry bounds, stream cancellation and per-video cooldown passed.')

const { default: verifySessionManager } = await import('./verify-session-manager.cjs')
await verifySessionManager(await import('../src/shared/consoleSessionPolicy.ts'))
const { highestOwnedRoot } = await import('../src/shared/consoleSessionPolicy.ts')
const child = { pid: 34, created: 120 }, parent = { pid: 32, created: 100 }
const rows = new Map([[34, { ParentProcessId: 33, StartedAt: 120 }],
  [33, { ParentProcessId: 32, StartedAt: 110 }], [32, { ParentProcessId: 1, StartedAt: 100 }]])
assert.equal(highestOwnedRoot([child, parent], rows, child), parent)
assert.equal(highestOwnedRoot([child], rows), child)
rows.set(33, { ParentProcessId: 32, StartedAt: 140 })
assert.equal(highestOwnedRoot([child, parent], rows), child)
console.log('Manager close retry, concurrent exclusion and highest owned root passed.')

const tick = { elapsedMs: 3_000, reclaims: 0, sessionActive: false, windowAvailable: true, foreground: 'reclaimable' as const }
assert.equal(returnFocusDecision(tick), 'reclaim')
assert.equal(returnFocusDecision({ ...tick, foreground: 'orbit' }), 'hold')
assert.equal(returnFocusDecision({ ...tick, foreground: 'other' }), 'yielded')
assert.equal(returnFocusDecision({ ...tick, foreground: 'input' }), 'hold')
assert.equal(returnFocusDecision({ ...tick, sessionActive: true }), 'cancelled')
assert.equal(returnFocusDecision({ ...tick, windowAvailable: false }), 'cancelled')
assert.equal(returnFocusDecision({ ...tick, elapsedMs: RETURN_FOCUS_GUARD_MS }), 'expired')
assert.equal(returnFocusDecision({ ...tick, reclaims: RETURN_FOCUS_MAX_RECLAIMS }), 'exhausted')
assert.equal(returnFocusDecision({ ...tick, foreground: 'unknown', elapsedMs: RETURN_FOCUS_UNKNOWN_OWNER_MS - 1 }), 'hold',
  'an unreadable owner is never reclaimed blind')
assert.equal(returnFocusDecision({ ...tick, foreground: 'unknown', elapsedMs: RETURN_FOCUS_UNKNOWN_OWNER_MS }), 'yielded')
assert.deepEqual(parseForegroundProbeOutput('3148|SteamWebHelper.exe|SDL_app|131234\r\n'),
  { pid: 3148, name: 'steamwebhelper.exe', className: 'SDL_app', windowHandle: '131234' })
assert.deepEqual(parseForegroundProbeOutput('77|Amazon Games UI.exe|Chrome_WidgetWin_1|42'),
  { pid: 77, name: 'amazon games ui.exe', className: 'Chrome_WidgetWin_1', windowHandle: '42' })
assert.deepEqual(parseForegroundProbeOutput('5|explorer.exe|Progman|65552'),
  { pid: 5, name: 'explorer.exe', className: 'Progman', windowHandle: '65552' })
assert.equal(parseForegroundProbeOutput('3148|steam.exe|SDL_app'), null, 'the window handle is required')
assert.equal(parseForegroundProbeOutput('3148|steam.exe|SDL_app|0'), null)
assert.equal(parseForegroundProbeOutput(''), null)
assert.equal(parseForegroundProbeOutput('0|steam.exe|SDL_app|42'), null)
assert.equal(parseForegroundProbeOutput('garbage'), null)
assert.deepEqual(parseForegroundProbeOutput('16736|asus_framework.exe|#32770|3311|0|300|120'),
  { pid: 16736, name: 'asus_framework.exe', className: '#32770', windowHandle: '3311', visible: false, width: 300, height: 120 })
assert.deepEqual(parseForegroundProbeOutput('9|chrome.exe|Chrome_WidgetWin_1|42|1|1920|1080'),
  { pid: 9, name: 'chrome.exe', className: 'Chrome_WidgetWin_1', windowHandle: '42', visible: true, width: 1920, height: 1080 })
assert.equal(parseForegroundProbeOutput('9|chrome.exe|Chrome_WidgetWin_1|42|2|1|1'), null)

const orphanBase = { windowReady: true, orbitFocused: false, sessionIdle: true, busy: false, orbitProcessId: 1, reclaimsFromWindow: 0 }
const owner = (extra: Record<string, unknown>) => ({ pid: 16736, name: 'asus_framework.exe', className: '#32770', windowHandle: '3311', ...extra })
assert.equal(orphanForegroundDecision({ ...orphanBase, owner: owner({ visible: false, width: 300, height: 120 }) }), 'reclaim')
assert.equal(orphanForegroundDecision({ ...orphanBase, owner: owner({ visible: true, width: 0, height: 120 }) }), 'reclaim')
assert.equal(orphanForegroundDecision({ ...orphanBase, owner: owner({ visible: true, width: 800, height: 600 }) }), 'leave')
assert.equal(orphanForegroundDecision({ ...orphanBase, owner: owner({}) }), 'leave', 'unknown visibility is treated as visible')
assert.equal(orphanForegroundDecision({ ...orphanBase, owner: owner({ name: 'tabtip.exe', visible: false }) }), 'done')
assert.equal(orphanForegroundDecision({ ...orphanBase, sessionIdle: false, owner: owner({ visible: false }) }), 'done')
assert.equal(orphanForegroundDecision({ ...orphanBase, windowReady: false, owner: owner({ visible: false }) }), 'done')
assert.equal(orphanForegroundDecision({ ...orphanBase, busy: true, owner: owner({ visible: false }) }), 'wait')
assert.equal(orphanForegroundDecision({ ...orphanBase, owner: null }), 'wait')
assert.equal(orphanForegroundDecision({ ...orphanBase, reclaimsFromWindow: ORPHAN_FOCUS_MAX_RECLAIMS_PER_WINDOW,
  owner: owner({ visible: false }) }), 'exhausted')
assert.deepEqual([0, 1, 2, 3].map(orphanCheckDelay), [1_500, 3_000, 6_000, 12_000])
console.log('Orphan foreground policy: invisible/zero-sized only, visible and unknown left alone, keyboard, session, tray, busy and per-window cap passed.')
console.log('Return focus policy: launcher reclaim, user window, new session, expiry, retry limit and unreadable owner passed.')

// Every explicit hand-off to another app, page or folder must release the post-session focus guard.
const ipcSource = readFileSync(new URL('../src/main/ipcHandlers.ts', import.meta.url), 'utf8')
const externalOpenChannels = [
  'capturesOpen', 'capturesOpenFolder', 'orbitPlusPatreonConnect', 'orbitPlusCheckoutOpen', 'appOpenLogFolder', 'appOpenLegalDocument',
  'launcherDownloadsControl', 'applicationsLaunch', 'geforceNowOpenBrowser', 'xcloudGameLaunch', 'moonlightOpenDownload',
  'systemOpenUpdateSettings', 'systemOpenSettings', 'friendsConnect', 'friendsOpenProvider', 'discordServerOpen',
  'retroSystemDirectoryOpen', 'retroEmulatorDownloadOpen', 'gameInstall', 'gameUninstall', 'openExternal',
  'appUpdateRevealInstaller'
]
for (const channel of externalOpenChannels) {
  assert.match(ipcSource, new RegExp(`handleExternalOpen\\(\\s*IPC\\.${channel},`), `${channel} yields the return focus guard`)
  assert.doesNotMatch(ipcSource, new RegExp(`ipcMain\\.handle\\(\\s*IPC\\.${channel},`), `${channel} is registered once`)
}
assert.match(ipcSource, /gameSessionManager\.runExternalOpen\(channel, /, 'the guard yields only after the open succeeded')
console.log(`Return focus guard: ${externalOpenChannels.length} external-open IPC handlers yield the guard.`)

let prepares = 0
const failPreparation = async () => { prepares++; throw new Error('unavailable') }
assert.equal(await prepareWithMusicBackoff('audio-1', failPreparation), null)
assert.equal(await prepareWithMusicBackoff('audio-1', failPreparation), null)
assert.equal(prepares, 1, 'preparation uses the same per-video cooldown as playback')
setTitleMusicSessionActive(true)
assert.equal(await prepareWithMusicBackoff('audio-2', failPreparation), null)
assert.equal(prepares, 1)
setTitleMusicSessionActive(false)
console.log('Title music: preparation failure cooldown and session suspension passed.')

const realNow = Date.now
let clock = realNow()
try {
  Date.now = () => clock
  for (let attempt = 0; attempt < 3; attempt++) {
    recordMusicFailure('game:offline', 'resolve')
    assert.equal(musicCoolingDown('game:offline'), true)
    clock += 30_000
    assert.equal(musicCoolingDown('game:offline'), false)
  }
} finally {
  Date.now = realNow
}
console.log('Game music resolution retries after 30 seconds even after repeated network failures.')
