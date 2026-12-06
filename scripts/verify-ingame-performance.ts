import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { createRequire } from 'node:module'
import * as downloadParsers from '../src/main/downloads/launcherDownloadParsers.ts'
import * as downloadMetrics from '../src/shared/launcherDownloads.ts'
import {
  DEFAULT_DISCORD_CALLBACK_INTERVAL_MS,
  IN_GAME_DISCORD_CALLBACK_INTERVAL_MS,
  IN_GAME_LIGHTWEIGHT_MODE_DEFAULT,
  IN_GAME_RESUME_BASE_DELAY_MS,
  IN_GAME_RESUME_STEP_MS,
  buildStaggeredResumeSchedule,
  clampDiscordCallbackIntervalMs,
  evaluateInGamePerformancePlan,
  isGameSessionPerformancePhase,
  normalizeInGameLightweightMode,
  type InGamePerformanceInput
} from '../src/shared/inGamePerformancePolicy.ts'
import { LibraryRefreshScheduler } from '../src/main/library/libraryRefreshScheduler.ts'

// 1. Pure policy defaults and normalization
assert.equal(IN_GAME_LIGHTWEIGHT_MODE_DEFAULT, false)
assert.equal(normalizeInGameLightweightMode(undefined), false)
assert.equal(normalizeInGameLightweightMode(null), false)
assert.equal(normalizeInGameLightweightMode('false'), false)
assert.equal(normalizeInGameLightweightMode(false), false)
assert.equal(normalizeInGameLightweightMode(true), true)

assert.equal(isGameSessionPerformancePhase('idle'), false)
assert.equal(isGameSessionPerformancePhase('returning'), false)
assert.equal(isGameSessionPerformancePhase('error'), false)
assert.equal(isGameSessionPerformancePhase('launching'), true)
assert.equal(isGameSessionPerformancePhase('running'), true)

assert.equal(clampDiscordCallbackIntervalMs(undefined), DEFAULT_DISCORD_CALLBACK_INTERVAL_MS)
assert.equal(clampDiscordCallbackIntervalMs(10), 50)
assert.equal(clampDiscordCallbackIntervalMs(1_000), 1_000)
assert.equal(clampDiscordCallbackIntervalMs(99_999), 5_000)

// 2. Plan evaluation matrix
const runningHidden: InGamePerformanceInput = {
  enabled: true,
  launchPhase: 'running',
  windowFocused: false,
  windowVisible: false,
  windowMinimized: true,
  hasActiveDownloads: false
}

const fullPlan = evaluateInGamePerformancePlan(runningHidden)
assert.equal(fullPlan.active, true)
assert.equal(fullPlan.rendererPerformanceMode, true)
assert.equal(fullPlan.hibernateRendererVisuals, true)
assert.equal(fullPlan.pauseIdleDownloadPolling, true)
assert.equal(fullPlan.pauseSystemStatus, true)
assert.equal(fullPlan.pauseStoreRefresh, true)
assert.equal(fullPlan.pauseLibraryEnrichment, true)
assert.equal(fullPlan.pauseLibraryRefreshScheduler, true)
assert.equal(fullPlan.pauseArtworkQueue, true)
assert.equal(fullPlan.pauseSteamLocalMonitor, true)
assert.equal(fullPlan.pauseGeForceNowCatalog, true)
assert.equal(fullPlan.pauseAppUpdateChecks, true)
assert.equal(fullPlan.pauseSteamControllerForwarding, true)
assert.equal(fullPlan.discordCallbackIntervalMs, IN_GAME_DISCORD_CALLBACK_INTERVAL_MS)
assert.equal(fullPlan.releaseRendererMemoryCache, true)

// Disabled setting turns off every throttle cleanly.
const disabledPlan = evaluateInGamePerformancePlan({ ...runningHidden, enabled: false })
assert.equal(disabledPlan.active, false)
assert.equal(disabledPlan.rendererPerformanceMode, false)
assert.equal(disabledPlan.hibernateRendererVisuals, false)
assert.equal(disabledPlan.pauseIdleDownloadPolling, false)
assert.equal(disabledPlan.pauseSystemStatus, false)
assert.equal(disabledPlan.pauseArtworkQueue, false)
assert.equal(disabledPlan.pauseSteamLocalMonitor, false)
assert.equal(disabledPlan.discordCallbackIntervalMs, DEFAULT_DISCORD_CALLBACK_INTERVAL_MS)
assert.equal(disabledPlan.releaseRendererMemoryCache, false)

// Essential rule: active downloads MUST NOT be paused during gameplay.
const activeDownloadsPlan = evaluateInGamePerformancePlan({
  ...runningHidden,
  hasActiveDownloads: true
})
assert.equal(activeDownloadsPlan.active, true)
assert.equal(activeDownloadsPlan.pauseIdleDownloadPolling, false, 'active downloads stay live')
assert.equal(activeDownloadsPlan.pauseSystemStatus, true, 'non-essential services still pause')
assert.equal(activeDownloadsPlan.pauseArtworkQueue, true)
assert.equal(activeDownloadsPlan.pauseSteamLocalMonitor, true)

// Visible + blurred (multi-monitor / windowed game): performance mode active, no DOM hibernation.
const visibleBlurredPlan = evaluateInGamePerformancePlan({
  ...runningHidden,
  windowVisible: true,
  windowMinimized: false
})
assert.equal(visibleBlurredPlan.active, true)
assert.equal(visibleBlurredPlan.rendererPerformanceMode, true)
assert.equal(visibleBlurredPlan.hibernateRendererVisuals, false)
assert.equal(visibleBlurredPlan.releaseRendererMemoryCache, true)

// Launching + blurred: pauses non-essential services, does not hibernate or drop image cache yet.
const launchingBlurredPlan = evaluateInGamePerformancePlan({
  ...runningHidden,
  launchPhase: 'launching'
})
assert.equal(launchingBlurredPlan.active, true)
assert.equal(launchingBlurredPlan.hibernateRendererVisuals, false)
assert.equal(launchingBlurredPlan.releaseRendererMemoryCache, false)

// Focused launcher window during running game (user alt-tabbed back): resumes interactivity.
const focusedDuringGame = evaluateInGamePerformancePlan({
  ...runningHidden,
  windowFocused: true,
  windowVisible: true,
  windowMinimized: false
})
assert.equal(focusedDuringGame.active, false)

for (const nonActivePhase of ['idle', 'returning', 'error'] as const) {
  const plan = evaluateInGamePerformancePlan({ ...runningHidden, launchPhase: nonActivePhase })
  assert.equal(plan.active, false, `phase ${nonActivePhase} must not pause services`)
}

// 3. Staggered resume ordering (immediate input/discord, then spaced non-essential tasks)
const schedule = buildStaggeredResumeSchedule(
  [
    'store-refresh',
    'downloads',
    'steam-controller-input',
    'artwork-queue',
    'discord-callbacks',
    'downloads'
  ],
  IN_GAME_RESUME_BASE_DELAY_MS,
  IN_GAME_RESUME_STEP_MS
)
assert.deepEqual(
  schedule,
  [
    { taskId: 'steam-controller-input', delayMs: 0 },
    { taskId: 'discord-callbacks', delayMs: 0 },
    { taskId: 'downloads', delayMs: IN_GAME_RESUME_BASE_DELAY_MS },
    { taskId: 'artwork-queue', delayMs: IN_GAME_RESUME_BASE_DELAY_MS + IN_GAME_RESUME_STEP_MS },
    { taskId: 'store-refresh', delayMs: IN_GAME_RESUME_BASE_DELAY_MS + IN_GAME_RESUME_STEP_MS * 2 }
  ]
)

// 4. LibraryRefreshScheduler.setPaused defers flushes while paused and coalesces on resume
async function verifySchedulerPause(): Promise<void> {
  const batches: unknown[] = []
  const scheduler = new LibraryRefreshScheduler(async (targets) => {
    batches.push(targets)
  }, 15)
  scheduler.setPaused(true)
  scheduler.request({ provider: 'steam', providerGameId: '10' }, 5)
  scheduler.request({ provider: 'xbox' }, 5)
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(batches.length, 0, 'paused scheduler must not flush requests')
  scheduler.setPaused(false)
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(batches.length, 1, 'resumed scheduler flushes coalesced targets once')
  scheduler.dispose()
}

// 5. Coordinator behavior with fake window (without requiring Electron runtime)
async function verifyCoordinatorLifecycle(): Promise<void> {
  // Dynamically test the coordinator state transitions using a mock BrowserWindow + spies.
  const { InGamePerformanceCoordinator } = await import('../src/main/inGamePerformance.ts')
  class FakeWindow extends EventEmitter {
    focused = true
    visible = true
    minimized = false
    destroyed = false
    backgroundThrottling: boolean | undefined
    sent: Array<{ channel: string; payload: unknown }> = []
    webContents = {
      isDestroyed: () => this.destroyed,
      setBackgroundThrottling: (allowed: boolean) => {
        this.backgroundThrottling = allowed
      },
      send: (channel: string, payload: unknown) => {
        this.sent.push({ channel, payload })
      }
    }
    isDestroyed(): boolean {
      return this.destroyed
    }
    isFocused(): boolean {
      return this.focused
    }
    isVisible(): boolean {
      return this.visible
    }
    isMinimized(): boolean {
      return this.minimized
    }
  }

  const win = new FakeWindow()
  let activeDownloads = false
  const events: string[] = []
  const options: ConstructorParameters<typeof InGamePerformanceCoordinator>[0] = {
    mainWindow: win as unknown as import('electron').BrowserWindow,
    initialEnabled: true,
    resumeBaseDelayMs: 30,
    resumeStepMs: 15,
    targets: {
      hasActiveDownloads: () => activeDownloads,
      setDownloadPollingPaused: (p) => events.push(`downloads:${p}`),
      setSystemStatusPaused: (p) => events.push(`system:${p}`),
      setStoreRefreshPaused: (p) => events.push(`store:${p}`),
      setLibraryEnrichmentPaused: (p) => events.push(`enrichment:${p}`),
      setLibraryRefreshSchedulerPaused: (p) => events.push(`scheduler:${p}`),
      handleWindowFocused: () => events.push('win:focus'),
      handleWindowBlurred: () => events.push('win:blur'),
      requestPostGameXboxRefresh: () => events.push('xbox:post-game'),
      setArtworkQueuePaused: (p) => events.push(`artwork:${p}`),
      setSteamLocalMonitorPaused: (p) => events.push(`steam-local:${p}`),
      setGeForceNowCatalogPaused: (p) => events.push(`gfn:${p}`),
      setAppUpdateChecksPaused: (p) => events.push(`updates:${p}`),
      setSteamControllerPaused: (p) => events.push(`steam-ctrl:${p}`),
      setDiscordCallbackIntervalMs: (ms) => events.push(`discord:${ms}`)
    }
  }
  const coordinator = new InGamePerformanceCoordinator(options)

  assert.equal(win.backgroundThrottling, true, 'backgroundThrottling explicitly enabled')

  // Enter running game + blurred
  win.focused = false
  coordinator.handleGameSessionUpdate({ phase: 'running', gameId: 'local:test' })
  assert.equal(coordinator.getState().active, true)
  assert.equal(coordinator.getState().cacheReleaseGeneration, 1)
  assert.ok(events.includes('downloads:true'))
  assert.ok(events.includes('artwork:true'))
  assert.ok(events.includes('steam-local:true'))
  assert.ok(events.includes('discord:1000'))

  // Active download starts mid-game -> download polling immediately resumes while others stay paused.
  activeDownloads = true
  coordinator.handleDownloadsUpdated()
  assert.ok(events.includes('downloads:false'), 'mid-game active download restores monitor immediately')
  assert.equal(events.includes('system:false'), false, 'non-essential system status remains paused')

  // Repeated update during same running session must NOT spam cacheReleaseGeneration.
  coordinator.handleGameSessionUpdate({ phase: 'running', gameId: 'local:test' })
  assert.equal(coordinator.getState().cacheReleaseGeneration, 1)

  // Return to launcher -> input & discord resume immediately, others stagger.
  events.length = 0
  win.focused = true
  coordinator.handleGameSessionUpdate({ phase: 'returning', gameId: 'local:test' })
  assert.equal(coordinator.getState().active, false)
  assert.ok(events.includes('steam-ctrl:false'), 'steam controller input resumes at 0ms')
  assert.ok(events.includes('discord:50'), 'discord callbacks resume at 0ms')
  assert.equal(events.includes('store:false'), false, 'store refresh waits for staggered slot')

  // Re-entering a second game before stagger finishes must cancel pending resume timers.
  win.focused = false
  coordinator.handleGameSessionUpdate({ phase: 'running', gameId: 'local:test-2' })
  await new Promise((r) => setTimeout(r, 120))
  assert.equal(events.includes('store:false'), false, 'cancelled staggered resume must not fire mid-game')
  assert.equal(coordinator.getState().cacheReleaseGeneration, 2)

  // Now exit cleanly and verify full staggered resume completes including deferred Xbox check.
  events.length = 0
  activeDownloads = false
  win.focused = true
  coordinator.handleGameSessionUpdate({ phase: 'idle' })
  await new Promise((r) => setTimeout(r, 240))
  for (const expected of [
    'steam-ctrl:false',
    'discord:50',
    'system:false',
    'steam-local:false',
    'scheduler:false',
    'xbox:post-game',
    'enrichment:false',
    'artwork:false',
    'gfn:false',
    'store:false',
    'updates:false'
  ]) {
    assert.ok(events.includes(expected), `expected staggered resume event ${expected}, got ${events.join(', ')}`)
  }

  coordinator.dispose()
  // Initial running phase must reconcile without waiting for an event.
  // Closing while active or during a stagger must release every target.
  for (const duringReturn of [false, true]) {
    events.length = 0
    win.focused = false
    const reopened = new InGamePerformanceCoordinator({ ...options, initialPhase: 'running' })
    assert.equal(reopened.getState().active, true)
    if (duringReturn) reopened.handleGameSessionUpdate({ phase: 'returning' })
    reopened.dispose()
    for (const target of ['downloads', 'system', 'store', 'enrichment', 'scheduler', 'artwork', 'steam-local', 'gfn', 'updates', 'steam-ctrl']) {
      assert.ok(events.includes(target + ':false'), 'dispose must restore ' + target)
    }
    assert.ok(events.includes('discord:50'))
    const count = events.length
    await new Promise((r) => setTimeout(r, 240))
    assert.equal(events.length, count, 'disposed stagger must not fire later')
  }
}

// Exercise the real monitor scheduling methods with isolated provider boundaries.
async function verifyDownloadDiscovery(): Promise<void> {
  const source = readFileSync('src/main/downloads/launcherDownloadMonitor.ts', 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
  }}).outputText
  const module = { exports: {} as Record<string, any> }
  const bridge = new EventEmitter() as EventEmitter & { start: () => void; stop: () => void }
  let bridgeRunning = false
  bridge.start = () => { bridgeRunning = true }
  bridge.stop = () => { bridgeRunning = false }
  const provider = new EventEmitter()
  let scheduled: (() => Promise<void>) | undefined
  let delay = 0
  let manifest = false
  const requireNative = createRequire(import.meta.url)
  const requireStub = (id: string) => {
    if (id === 'node:fs/promises') return {
      readdir: async (path: string) => path === '/steamapps' && manifest
        ? [{ name: 'appmanifest_10.acf', isFile: () => true }] : [],
      stat: async () => ({ size: 100, mtimeMs: 1 }),
      readFile: async () => '"AppState" { "appid" "10" "name" "Fixture" "StateFlags" "1048578" "BytesToDownload" "1000" "BytesDownloaded" "250" }'
    }
    if (id === '../steam/steamInstall') return { getSteamAppsDirectories: () => ['/steamapps'] }
    if (id === './launcherDownloadParsers') return downloadParsers
    if (id === '../../shared/launcherDownloads') return downloadMetrics
    if (id.startsWith('node:')) return requireNative(id)
    return { xboxPackageActivityMonitor: bridge, xboxLibraryService: provider,
      xboxProductInstallService: provider }
  }
  new Function('require', 'module', 'exports', 'setTimeout', 'clearTimeout', js)(
    requireStub, module, module.exports,
    (cb: () => Promise<void>, ms: number) => { scheduled = cb; delay = ms; return 1 },
    () => { scheduled = undefined }
  )
  const monitor = new module.exports.LauncherDownloadMonitor()
  monitor.start()
  monitor.setPollingPaused(true)
  assert.ok(scheduled, 'idle in-game monitor must retain a discovery scan')
  assert.equal(delay, 15_000)
  assert.equal(bridgeRunning, true, 'Xbox external events must remain connected')
  await scheduled()
  assert.equal(monitor.hasActiveDownloads(), false)
  assert.ok(scheduled, 'idle discovery must repeat')
  // External Steam manifest appears without any IPC or simulated updated event.
  manifest = true
  await scheduled()
  assert.equal(monitor.hasActiveDownloads(), true)
  assert.equal(monitor.getSnapshot().activities[0].phase, 'downloading')
  assert.equal(delay, 1_250, 'active scan cadence restored')

}

// 6. Static wiring & localization checks
const preloadSrc = readFileSync('src/preload/index.ts', 'utf8')
assert.match(preloadSrc, /webFrame\.clearCache\(\)/, 'preload clears only Blink memory cache via webFrame')
assert.equal(preloadSrc.includes('session.clearCache'), false, 'must never clear disk HTTP cache')

const ipcSrc = readFileSync('src/main/ipcHandlers.ts', 'utf8')
assert.match(ipcSrc, /inGameLightweightMode/, 'ipcHandlers validates and wires inGameLightweightMode')
assert.match(ipcSrc, /guestModeService\.assertActionAllowed\('change-settings'\)/, 'guest mode guards settingsSet')

for (const file of [
  'src/renderer/src/i18n/translations.ts',
  'src/renderer/src/i18n/en.ts',
  'src/renderer/src/i18n/es.ts',
  'src/renderer/src/i18n/ru.ts'
]) {
  const text = readFileSync(file, 'utf8')
  assert.match(text, /settings\.launchBehavior\.inGameLightweight['"]/, `${file} missing toggle title`)
  assert.match(text, /settings\.launchBehavior\.inGameLightweightBody['"]/, `${file} missing toggle body`)
}

await verifyDownloadDiscovery()
await verifySchedulerPause()
await verifyCoordinatorLifecycle()
console.log('PASS: in-game performance policy, staggered resume, active-download preservation, scheduler pause, and i18n wiring verified.')
