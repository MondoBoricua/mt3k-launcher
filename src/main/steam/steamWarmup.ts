import { launchDetached } from '../gameLauncher'
import { libraryService } from '../library/libraryService'
import { settingsStore } from '../settingsStore'
import {
  findSteamClientExecutable,
  isSteamClientRunning,
  steamLaunchArguments
} from './steamClient'
import {
  STEAM_WARMUP_DELAY_MS,
  decideSteamWarmup,
  isSteamWarmupEnabled,
  steamWarmupStaticSkipReason
} from './steamClientLaunchPolicy'

export interface SteamWarmupOptions {
  /** MT3K was started hidden (login item, --orbit-background or the background agent). */
  startedInBackground: boolean
  delayMs?: number
}

function hasInstalledSteamGames(): boolean {
  return libraryService
    .getSnapshot()
    .games.some((game) => game.provider === 'steam' && game.installed && Boolean(game.appId))
}

/** Starts the Steam client minimized so the first Steam game skips its cold start. */
export async function runSteamWarmup(startedInBackground: boolean): Promise<void> {
  const executable = findSteamClientExecutable()
  const staticInput = {
    platform: process.platform,
    enabled: isSteamWarmupEnabled(process.platform, settingsStore.get('steamWarmupEnabled')),
    startedInBackground,
    hasInstalledSteamGames: hasInstalledSteamGames(),
    steamExecutableFound: executable !== undefined
  }
  const staticReason = steamWarmupStaticSkipReason(staticInput)
  if (staticReason || !executable) {
    console.info(`[steam-warmup] skipped reason=${staticReason ?? 'steam-not-found'}`)
    return
  }
  const decision = decideSteamWarmup({ ...staticInput, steamRunning: await isSteamClientRunning() })
  if (!decision.warmUp) {
    console.info(`[steam-warmup] skipped reason=${decision.reason}`)
    return
  }
  const args = await steamLaunchArguments()
  const pid = await launchDetached(executable, args, undefined, true)
  console.info(`[steam-warmup] started pid=${pid} args=${args.join(' ')}`)
}

/** Schedules the deferred warm-up; returns a cancel function for app shutdown. */
export function scheduleSteamWarmup(options: SteamWarmupOptions): () => void {
  if (process.platform !== 'win32') return () => undefined
  const timer = setTimeout(() => {
    void runSteamWarmup(options.startedInBackground).catch((error: unknown) => {
      console.warn('[steam-warmup] Could not start the Steam client:', error)
    })
  }, options.delayMs ?? STEAM_WARMUP_DELAY_MS)
  timer.unref?.()
  return () => clearTimeout(timer)
}
