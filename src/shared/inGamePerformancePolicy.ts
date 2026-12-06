import type { GameLaunchPhase } from './ipc'

/**
 * Default enabled because baseline ORBIT already paused background services and
 * renderer motion during gameplay; turning it off lets users opt out (e.g. for
 * live dual-monitor dashboards) without regressing default resource efficiency.
 */
export const IN_GAME_LIGHTWEIGHT_MODE_DEFAULT = true

/** Initial settle delay after returning from a game before background work resumes. */
export const IN_GAME_RESUME_BASE_DELAY_MS = 1_500

/** Spacing between resumed non-essential services so they never burst at once. */
export const IN_GAME_RESUME_STEP_MS = 900

/** Discord Social SDK native callback interval when interactive vs in-game. */
export const DEFAULT_DISCORD_CALLBACK_INTERVAL_MS = 50
export const IN_GAME_DISCORD_CALLBACK_INTERVAL_MS = 1_000
export const MIN_DISCORD_CALLBACK_INTERVAL_MS = 50
export const MAX_DISCORD_CALLBACK_INTERVAL_MS = 5_000

/** Delay before hibernating hidden renderer visuals once a game is confirmed running. */
export const IN_GAME_RENDERER_HIBERNATION_DELAY_MS = 1_500

export type InGameResumeTaskId =
  | 'steam-controller-input'
  | 'discord-callbacks'
  | 'downloads'
  | 'system-status'
  | 'steam-local-monitor'
  | 'library-refresh-scheduler'
  | 'library-enrichment'
  | 'artwork-queue'
  | 'geforce-now-catalog'
  | 'store-refresh'
  | 'app-update-checks'

export const IN_GAME_IMMEDIATE_RESUME_TASKS: readonly InGameResumeTaskId[] = [
  'steam-controller-input',
  'discord-callbacks'
]

export const IN_GAME_STAGGERED_RESUME_ORDER: readonly InGameResumeTaskId[] = [
  'downloads',
  'system-status',
  'steam-local-monitor',
  'library-refresh-scheduler',
  'library-enrichment',
  'artwork-queue',
  'geforce-now-catalog',
  'store-refresh',
  'app-update-checks'
]

export interface InGamePerformanceInput {
  enabled: boolean
  launchPhase: GameLaunchPhase
  windowFocused: boolean
  windowVisible: boolean
  windowMinimized: boolean
  hasActiveDownloads: boolean
}

export interface InGamePerformancePlan {
  /** Lightweight mode is currently active (session launching/running and launcher unattended). */
  active: boolean
  /** Renderer must suspend CSS/JS animations, videos, carousels, and idle polling. */
  rendererPerformanceMode: boolean
  /** Renderer should hibernate heavy DOM surfaces when hidden/minimized during running game. */
  hibernateRendererVisuals: boolean
  /** Pause idle download polling; always false while active downloads exist (essential). */
  pauseIdleDownloadPolling: boolean
  /** Pause SystemStatusService (PowerShell CIM battery/network/Bluetooth scan). */
  pauseSystemStatus: boolean
  /** Pause StoreService periodic background price refresh. */
  pauseStoreRefresh: boolean
  /** Pause UnifiedLibraryService background enrichment and deferred full sync. */
  pauseLibraryEnrichment: boolean
  /** Defer LibraryRefreshScheduler flushes while in-game. */
  pauseLibraryRefreshScheduler: boolean
  /** Pause ArtworkService background download queue and retry timer. */
  pauseArtworkQueue: boolean
  /** Pause SteamLibrary 1 s local volume poll and defer manifest rescans. */
  pauseSteamLocalMonitor: boolean
  /** Defer GeForce NOW stale catalog refreshes while in-game. */
  pauseGeForceNowCatalog: boolean
  /** Defer automatic AppUpdate network checks while in-game (manual checks stay allowed). */
  pauseAppUpdateChecks: boolean
  /** Pause Steam Controller Raw Input forwarding to an unattended launcher window. */
  pauseSteamControllerForwarding: boolean
  /** Target interval for Discord Social SDK native callback pump. */
  discordCallbackIntervalMs: number
  /** Release Blink in-memory decoded image cache (webFrame.clearCache, never disk cache). */
  releaseRendererMemoryCache: boolean
}

export interface InGamePerformanceState {
  enabled: boolean
  active: boolean
  rendererPerformanceMode: boolean
  hibernateRendererVisuals: boolean
  releaseRendererMemoryCache: boolean
  launchPhase: GameLaunchPhase
  /** Monotonic revision incremented whenever a memory-cache release is requested. */
  cacheReleaseGeneration: number
}

export interface InGameResumeScheduledStep {
  taskId: InGameResumeTaskId
  delayMs: number
}

export function normalizeInGameLightweightMode(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  return IN_GAME_LIGHTWEIGHT_MODE_DEFAULT
}

export function isGameSessionPerformancePhase(phase: GameLaunchPhase): boolean {
  return phase === 'launching' || phase === 'running'
}

export function clampDiscordCallbackIntervalMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_DISCORD_CALLBACK_INTERVAL_MS
  }
  return Math.round(
    Math.max(MIN_DISCORD_CALLBACK_INTERVAL_MS, Math.min(MAX_DISCORD_CALLBACK_INTERVAL_MS, value))
  )
}

export function evaluateInGamePerformancePlan(
  input: InGamePerformanceInput
): InGamePerformancePlan {
  const sessionActive = isGameSessionPerformancePhase(input.launchPhase)
  const windowUnattended = !input.windowFocused || !input.windowVisible || input.windowMinimized
  const active = input.enabled && sessionActive && windowUnattended
  const windowHidden = !input.windowVisible || input.windowMinimized

  return {
    active,
    rendererPerformanceMode: active,
    hibernateRendererVisuals: active && input.launchPhase === 'running' && windowHidden,
    // Active downloads are essential during gameplay; only idle polling pauses.
    pauseIdleDownloadPolling: active && !input.hasActiveDownloads,
    pauseSystemStatus: active,
    pauseStoreRefresh: active,
    pauseLibraryEnrichment: active,
    pauseLibraryRefreshScheduler: active,
    pauseArtworkQueue: active,
    pauseSteamLocalMonitor: active,
    pauseGeForceNowCatalog: active,
    pauseAppUpdateChecks: active,
    pauseSteamControllerForwarding: active,
    discordCallbackIntervalMs: active
      ? IN_GAME_DISCORD_CALLBACK_INTERVAL_MS
      : DEFAULT_DISCORD_CALLBACK_INTERVAL_MS,
    releaseRendererMemoryCache: active && input.launchPhase === 'running'
  }
}

export function buildStaggeredResumeSchedule(
  taskIds: readonly InGameResumeTaskId[],
  baseDelayMs = IN_GAME_RESUME_BASE_DELAY_MS,
  stepMs = IN_GAME_RESUME_STEP_MS
): InGameResumeScheduledStep[] {
  const unique = [...new Set(taskIds)]
  const safeBase = Math.max(0, Math.round(Number.isFinite(baseDelayMs) ? baseDelayMs : IN_GAME_RESUME_BASE_DELAY_MS))
  const safeStep = Math.max(0, Math.round(Number.isFinite(stepMs) ? stepMs : IN_GAME_RESUME_STEP_MS))

  const immediateSet = new Set<InGameResumeTaskId>(IN_GAME_IMMEDIATE_RESUME_TASKS)
  const orderIndex = new Map<InGameResumeTaskId, number>()
  IN_GAME_IMMEDIATE_RESUME_TASKS.forEach((id, idx) => orderIndex.set(id, idx))
  IN_GAME_STAGGERED_RESUME_ORDER.forEach((id, idx) =>
    orderIndex.set(id, IN_GAME_IMMEDIATE_RESUME_TASKS.length + idx)
  )

  unique.sort((left, right) => {
    const l = orderIndex.get(left) ?? Number.MAX_SAFE_INTEGER
    const r = orderIndex.get(right) ?? Number.MAX_SAFE_INTEGER
    return l - r
  })

  const schedule: InGameResumeScheduledStep[] = []
  let staggeredSlot = 0
  for (const taskId of unique) {
    if (immediateSet.has(taskId)) {
      schedule.push({ taskId, delayMs: 0 })
    } else {
      schedule.push({ taskId, delayMs: safeBase + staggeredSlot * safeStep })
      staggeredSlot += 1
    }
  }
  return schedule
}
