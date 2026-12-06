import type { BrowserWindow } from 'electron'
import { IPC, type GameLaunchPhase, type GameLaunchStatus } from '../shared/ipc'
import {
  DEFAULT_DISCORD_CALLBACK_INTERVAL_MS,
  IN_GAME_RESUME_BASE_DELAY_MS,
  IN_GAME_RESUME_STEP_MS,
  buildStaggeredResumeSchedule,
  evaluateInGamePerformancePlan,
  type InGamePerformancePlan,
  type InGamePerformanceState,
  type InGameResumeTaskId
} from '../shared/inGamePerformancePolicy'

export interface InGamePerformanceTargets {
  hasActiveDownloads: () => boolean
  setDownloadPollingPaused: (paused: boolean) => void
  setSystemStatusPaused: (paused: boolean) => void
  setStoreRefreshPaused: (paused: boolean) => void
  setLibraryEnrichmentPaused: (paused: boolean) => void
  setLibraryRefreshSchedulerPaused: (paused: boolean) => void
  handleWindowFocused: (now: number, allowPassiveRefresh: boolean) => void
  handleWindowBlurred: () => void
  requestPostGameXboxRefresh: () => void
  setArtworkQueuePaused: (paused: boolean) => void
  setSteamLocalMonitorPaused: (paused: boolean) => void
  setGeForceNowCatalogPaused: (paused: boolean) => void
  setAppUpdateChecksPaused: (paused: boolean) => void
  setSteamControllerPaused: (paused: boolean) => void
  setDiscordCallbackIntervalMs: (intervalMs: number) => void
}

export interface InGamePerformanceCoordinatorOptions {
  mainWindow: BrowserWindow
  initialEnabled: boolean
  initialPhase?: GameLaunchPhase
  targets: InGamePerformanceTargets
  resumeBaseDelayMs?: number
  resumeStepMs?: number
  log?: (level: 'info' | 'warn', message: string) => void
}

function sameRendererState(
  left: InGamePerformanceState,
  right: InGamePerformanceState
): boolean {
  return (
    left.enabled === right.enabled &&
    left.active === right.active &&
    left.rendererPerformanceMode === right.rendererPerformanceMode &&
    left.hibernateRendererVisuals === right.hibernateRendererVisuals &&
    left.releaseRendererMemoryCache === right.releaseRendererMemoryCache &&
    left.launchPhase === right.launchPhase &&
    left.cacheReleaseGeneration === right.cacheReleaseGeneration
  )
}

/**
 * Coordinates main-process background throttling and renderer lightweight mode
 * strictly from GameSessionManager phase updates, BrowserWindow visibility/focus
 * events, and active download state. Uses no polling timers of its own.
 */
export class InGamePerformanceCoordinator {
  private enabled: boolean
  private launchPhase: GameLaunchPhase
  private returningFromGame = false
  private disposed = false
  private active = false
  private cacheReleaseGeneration = 0
  private previousReleaseMemoryCache = false
  private pausedDownloads = false
  private pendingXboxPostGameRefresh = false
  private readonly pausedTasks = new Set<InGameResumeTaskId>()
  private readonly resumeTimers = new Map<InGameResumeTaskId, ReturnType<typeof setTimeout>>()
  private state: InGamePerformanceState
  private readonly resumeBaseDelayMs: number
  private readonly resumeStepMs: number
  private readonly mainWindow: BrowserWindow
  private readonly targets: InGamePerformanceTargets
  private readonly log: (level: 'info' | 'warn', message: string) => void

  private readonly onWindowFocus = (): void => {
    this.targets.handleWindowFocused(Date.now(), !this.returningFromGame)
    this.returningFromGame = false
    this.reconcile('window-focus')
  }

  private readonly onWindowBlur = (): void => {
    this.targets.handleWindowBlurred()
    this.reconcile('window-blur')
  }

  private readonly onWindowVisibilityChange = (): void => {
    this.reconcile('window-visibility')
  }

  constructor(options: InGamePerformanceCoordinatorOptions) {
    this.mainWindow = options.mainWindow
    this.enabled = options.initialEnabled
    this.launchPhase = options.initialPhase ?? 'idle'
    this.targets = options.targets
    this.resumeBaseDelayMs = options.resumeBaseDelayMs ?? IN_GAME_RESUME_BASE_DELAY_MS
    this.resumeStepMs = options.resumeStepMs ?? IN_GAME_RESUME_STEP_MS
    this.log = options.log ?? (() => undefined)

    this.state = {
      enabled: this.enabled,
      active: false,
      rendererPerformanceMode: false,
      hibernateRendererVisuals: false,
      releaseRendererMemoryCache: false,
      launchPhase: this.launchPhase,
      cacheReleaseGeneration: 0
    }

    if (!this.mainWindow.isDestroyed() && !this.mainWindow.webContents.isDestroyed()) {
      // Ensure Chromium background throttling remains enabled for the main window.
      this.mainWindow.webContents.setBackgroundThrottling(true)
    }

    this.mainWindow.on('focus', this.onWindowFocus)
    this.mainWindow.on('blur', this.onWindowBlur)
    this.mainWindow.on('hide', this.onWindowVisibilityChange)
    this.mainWindow.on('show', this.onWindowVisibilityChange)
    this.mainWindow.on('minimize', this.onWindowVisibilityChange)
    this.mainWindow.on('restore', this.onWindowVisibilityChange)
    this.reconcile('initial')
  }

  getState(): InGamePerformanceState {
    return { ...this.state }
  }

  setEnabled(enabled: boolean): void {
    if (this.disposed || this.enabled === enabled) return
    this.enabled = enabled
    this.log('info', `[ingame-performance] setting enabled=${enabled}`)
    this.reconcile('setting-changed')
  }

  handleGameSessionUpdate(status: GameLaunchStatus): void {
    if (this.disposed) return
    if (status.phase === 'returning') this.returningFromGame = true
    this.launchPhase = status.phase
    this.reconcile(`session-${status.phase}`)
  }

  handleDownloadsUpdated(): void {
    if (this.disposed || !this.active) return
    this.reconcile('downloads-updated')
  }

  dispose(restoreTargets = true): void {
    if (this.disposed) return
    this.disposed = true
    this.clearResumeTimers()
    if (!this.mainWindow.isDestroyed()) {
      this.mainWindow.off('focus', this.onWindowFocus)
      this.mainWindow.off('blur', this.onWindowBlur)
      this.mainWindow.off('hide', this.onWindowVisibilityChange)
      this.mainWindow.off('show', this.onWindowVisibilityChange)
      this.mainWindow.off('minimize', this.onWindowVisibilityChange)
      this.mainWindow.off('restore', this.onWindowVisibilityChange)
    }
    if (restoreTargets) {
      for (const taskId of [...this.pausedTasks]) {
        try {
          this.resumeTask(taskId)
        } catch (error) {
          this.log('warn', `[ingame-performance] failed to restore ${taskId}: ${String(error)}`)
        }
      }
    }
    this.pausedTasks.clear()
    this.pausedDownloads = false
    this.pendingXboxPostGameRefresh = false
    this.active = false
  }

  private clearResumeTimers(): void {
    for (const timer of this.resumeTimers.values()) clearTimeout(timer)
    this.resumeTimers.clear()
  }

  private cancelResumeTimer(taskId: InGameResumeTaskId): void {
    const timer = this.resumeTimers.get(taskId)
    if (!timer) return
    clearTimeout(timer)
    this.resumeTimers.delete(taskId)
  }

  private currentWindowState(): {
    windowFocused: boolean
    windowVisible: boolean
    windowMinimized: boolean
  } {
    if (this.mainWindow.isDestroyed()) {
      return { windowFocused: false, windowVisible: false, windowMinimized: true }
    }
    return {
      windowFocused: this.mainWindow.isFocused(),
      windowVisible: this.mainWindow.isVisible(),
      windowMinimized: this.mainWindow.isMinimized()
    }
  }

  private reconcile(reason: string): void {
    if (this.disposed) return
    const windowState = this.currentWindowState()
    const hasActiveDownloads = this.targets.hasActiveDownloads()
    const plan = evaluateInGamePerformancePlan({
      enabled: this.enabled,
      launchPhase: this.launchPhase,
      ...windowState,
      hasActiveDownloads
    })

    if (plan.active) {
      this.applyActivePlan(plan, reason, hasActiveDownloads)
    } else if (this.active || this.pausedTasks.size > 0) {
      this.scheduleResumeAll(reason)
    }

    if (plan.releaseRendererMemoryCache && !this.previousReleaseMemoryCache) {
      this.cacheReleaseGeneration += 1
    }
    this.previousReleaseMemoryCache = plan.releaseRendererMemoryCache

    const nextState: InGamePerformanceState = {
      enabled: this.enabled,
      active: plan.active,
      rendererPerformanceMode: plan.rendererPerformanceMode,
      hibernateRendererVisuals: plan.hibernateRendererVisuals,
      releaseRendererMemoryCache: plan.releaseRendererMemoryCache,
      launchPhase: this.launchPhase,
      cacheReleaseGeneration: this.cacheReleaseGeneration
    }

    if (!sameRendererState(this.state, nextState)) {
      this.state = nextState
      this.broadcastState()
    }
  }

  private applyActivePlan(
    plan: InGamePerformancePlan,
    reason: string,
    hasActiveDownloads: boolean
  ): void {
    const entering = !this.active
    this.active = true
    this.clearResumeTimers()

    if (plan.pauseIdleDownloadPolling) {
      this.pauseTask('downloads', () => {
        this.pausedDownloads = true
        this.pendingXboxPostGameRefresh = true
        this.targets.setDownloadPollingPaused(true)
      })
    } else if (this.pausedDownloads) {
      // An active download started while playing: restore download monitoring immediately.
      this.pausedDownloads = false
      this.pausedTasks.delete('downloads')
      this.targets.setDownloadPollingPaused(false)
      this.log(
        'info',
        '[ingame-performance] active download detected mid-session; keeping download monitor live'
      )
    }

    if (plan.pauseSystemStatus) {
      this.pauseTask('system-status', () => this.targets.setSystemStatusPaused(true))
    }
    if (plan.pauseStoreRefresh) {
      this.pauseTask('store-refresh', () => this.targets.setStoreRefreshPaused(true))
    }
    if (plan.pauseLibraryEnrichment) {
      this.pauseTask('library-enrichment', () => this.targets.setLibraryEnrichmentPaused(true))
    }
    if (plan.pauseLibraryRefreshScheduler) {
      this.pauseTask('library-refresh-scheduler', () =>
        this.targets.setLibraryRefreshSchedulerPaused(true)
      )
    }
    if (plan.pauseArtworkQueue) {
      this.pauseTask('artwork-queue', () => this.targets.setArtworkQueuePaused(true))
    }
    if (plan.pauseSteamLocalMonitor) {
      this.pauseTask('steam-local-monitor', () => this.targets.setSteamLocalMonitorPaused(true))
    }
    if (plan.pauseGeForceNowCatalog) {
      this.pauseTask('geforce-now-catalog', () => this.targets.setGeForceNowCatalogPaused(true))
    }
    if (plan.pauseAppUpdateChecks) {
      this.pauseTask('app-update-checks', () => this.targets.setAppUpdateChecksPaused(true))
    }
    if (plan.pauseSteamControllerForwarding) {
      this.pauseTask('steam-controller-input', () => this.targets.setSteamControllerPaused(true))
    }
    if (plan.discordCallbackIntervalMs !== DEFAULT_DISCORD_CALLBACK_INTERVAL_MS) {
      this.pauseTask('discord-callbacks', () =>
        this.targets.setDiscordCallbackIntervalMs(plan.discordCallbackIntervalMs)
      )
    }

    if (entering) {
      this.log(
        'info',
        `[ingame-performance] entered lightweight mode (${reason}) phase=${this.launchPhase} activeDownloads=${hasActiveDownloads} paused=${[...this.pausedTasks].join(',')}`
      )
    }
  }

  private pauseTask(taskId: InGameResumeTaskId, apply: () => void): void {
    this.cancelResumeTimer(taskId)
    if (this.pausedTasks.has(taskId)) return
    this.pausedTasks.add(taskId)
    apply()
  }

  private scheduleResumeAll(reason: string): void {
    const wasActive = this.active
    this.active = false
    const toResume = [...this.pausedTasks].filter((taskId) => !this.resumeTimers.has(taskId))
    if (toResume.length === 0) return

    const schedule = buildStaggeredResumeSchedule(
      toResume,
      this.resumeBaseDelayMs,
      this.resumeStepMs
    )
    if (wasActive) {
      this.log(
        'info',
        `[ingame-performance] leaving lightweight mode (${reason}); resuming ${schedule.length} services (staggered ${this.resumeBaseDelayMs}ms + ${this.resumeStepMs}ms)`
      )
    }

    for (const step of schedule) {
      if (step.delayMs === 0) {
        this.resumeTask(step.taskId)
      } else {
        const timer = setTimeout(() => {
          this.resumeTimers.delete(step.taskId)
          if (this.disposed || this.active) return
          this.resumeTask(step.taskId)
        }, step.delayMs)
        timer.unref()
        this.resumeTimers.set(step.taskId, timer)
      }
    }
  }

  private resumeTask(taskId: InGameResumeTaskId): void {
    if (!this.pausedTasks.delete(taskId)) return
    switch (taskId) {
      case 'steam-controller-input':
        this.targets.setSteamControllerPaused(false)
        break
      case 'discord-callbacks':
        this.targets.setDiscordCallbackIntervalMs(DEFAULT_DISCORD_CALLBACK_INTERVAL_MS)
        break
      case 'downloads':
        this.pausedDownloads = false
        this.targets.setDownloadPollingPaused(false)
        break
      case 'system-status':
        this.targets.setSystemStatusPaused(false)
        break
      case 'steam-local-monitor':
        this.targets.setSteamLocalMonitorPaused(false)
        break
      case 'library-refresh-scheduler':
        this.targets.setLibraryRefreshSchedulerPaused(false)
        if (this.pendingXboxPostGameRefresh) {
          this.pendingXboxPostGameRefresh = false
          this.targets.requestPostGameXboxRefresh()
        }
        break
      case 'library-enrichment':
        this.targets.setLibraryEnrichmentPaused(false)
        break
      case 'artwork-queue':
        this.targets.setArtworkQueuePaused(false)
        break
      case 'geforce-now-catalog':
        this.targets.setGeForceNowCatalogPaused(false)
        break
      case 'store-refresh':
        this.targets.setStoreRefreshPaused(false)
        break
      case 'app-update-checks':
        this.targets.setAppUpdateChecksPaused(false)
        break
    }
  }

  private broadcastState(): void {
    if (this.mainWindow.isDestroyed() || this.mainWindow.webContents.isDestroyed()) return
    this.mainWindow.webContents.send(IPC.performanceModeUpdated, this.getState())
  }
}
