import { gameLaunchActivity, launchDetached } from '../gameLauncher'
import { libraryService } from '../library/libraryService'
import { listRunningProcessNames } from '../powerOverlayService'
import { settingsStore } from '../settingsStore'
import { findSteamClientExecutable } from './steamClient'
import {
  STEAM_WARMUP_DELAY_MS,
  isGameActivityBlockingWarmup,
  isSteamDesktopModeEnabled,
  isSteamWarmupEnabled
} from './steamClientLaunchPolicy'
import { runSteamWarmupWith, type SteamWarmupDependencies } from './steamWarmupRunner'

export interface SteamWarmupOptions {
  /** MT3K was started hidden (login item, --orbit-background or the background agent). */
  startedInBackground: boolean
  /** GameSessionManager.hasActiveLaunch(): any phase other than idle. */
  isGameSessionActive: () => boolean
  /** Last xCloud launch request, which opens a browser outside the session manager. */
  lastCloudLaunchAt: () => number | undefined
  /** Main window currently shown and not minimized. */
  isLauncherVisible: () => boolean
  delayMs?: number
}

function steamWarmupDependencies(options: SteamWarmupOptions): SteamWarmupDependencies {
  return {
    platform: process.platform,
    findExecutable: () => findSteamClientExecutable(),
    readSettings: () => ({
      warmupEnabled: isSteamWarmupEnabled(process.platform, settingsStore.get('steamWarmupEnabled')),
      desktopModeEnabled: isSteamDesktopModeEnabled(process.platform, settingsStore.get('steamDesktopModeEnabled'))
    }),
    hasInstalledSteamGames: () =>
      libraryService
        .getSnapshot()
        .games.some((game) => game.provider === 'steam' && game.installed && Boolean(game.appId)),
    isGameLaunchActive: () =>
      isGameActivityBlockingWarmup(
        {
          sessionActive: options.isGameSessionActive(),
          launcher: gameLaunchActivity(),
          cloudLaunchedAt: options.lastCloudLaunchAt()
        },
        Date.now()
      ),
    isLauncherVisible: options.isLauncherVisible,
    listProcessNames: () => listRunningProcessNames(),
    spawn: (executable, args) => launchDetached(executable, args, undefined, true),
    log: (message) => console.info(message)
  }
}

/**
 * Schedules the deferred warm-up. The returned cancel function clears the
 * timer and aborts a run that is already waiting on tasklist.
 */
export function scheduleSteamWarmup(options: SteamWarmupOptions): () => void {
  if (process.platform !== 'win32') return () => undefined
  const controller = new AbortController()
  const timer = setTimeout(() => {
    void runSteamWarmupWith(steamWarmupDependencies(options), {
      startedInBackground: options.startedInBackground,
      signal: controller.signal
    }).catch((error: unknown) => {
      console.warn('[steam-warmup] Could not start the Steam client:', error)
    })
  }, options.delayMs ?? STEAM_WARMUP_DELAY_MS)
  timer.unref?.()
  return () => {
    clearTimeout(timer)
    controller.abort()
  }
}
