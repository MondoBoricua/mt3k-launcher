import {
  decideSteamWarmup,
  steamClientLaunchArguments,
  steamClientRunningState,
  steamWarmupStaticSkipReason,
  type SteamWarmupStaticInput
} from './steamClientLaunchPolicy'

/**
 * Runs one Steam warm-up with injected effects, so the race checks in
 * scripts/verify-steam-warmup.ts can drive it with deferred promises.
 */

export interface SteamWarmupSettings {
  warmupEnabled: boolean
  desktopModeEnabled: boolean
}

export interface SteamWarmupDependencies {
  platform: NodeJS.Platform
  findExecutable: () => string | undefined
  /** Read on every call: the user may change the settings while tasklist runs. */
  readSettings: () => SteamWarmupSettings
  hasInstalledSteamGames: () => boolean
  /** Real session state plus launchGame and xCloud activity, read at call time. */
  isGameLaunchActive: () => boolean
  isLauncherVisible: () => boolean
  listProcessNames: () => Promise<readonly string[]>
  spawn: (executable: string, args: readonly string[]) => Promise<number>
  log: (message: string) => void
}

export interface SteamWarmupRunOptions {
  startedInBackground: boolean
  /** Aborted on app shutdown; checked again right before the spawn. */
  signal: AbortSignal
}

function currentInput(
  deps: SteamWarmupDependencies,
  options: SteamWarmupRunOptions,
  executable: string | undefined
): SteamWarmupStaticInput {
  return {
    platform: deps.platform,
    cancelled: options.signal.aborted,
    enabled: deps.readSettings().warmupEnabled,
    startedInBackground: options.startedInBackground,
    launcherVisible: deps.isLauncherVisible(),
    gameLaunchActive: deps.isGameLaunchActive(),
    hasInstalledSteamGames: deps.hasInstalledSteamGames(),
    steamExecutableFound: executable !== undefined
  }
}

export async function runSteamWarmupWith(
  deps: SteamWarmupDependencies,
  options: SteamWarmupRunOptions
): Promise<void> {
  const executable = deps.findExecutable()
  const earlyReason = steamWarmupStaticSkipReason(currentInput(deps, options, executable))
  if (earlyReason || !executable) {
    deps.log(`[steam-warmup] skipped reason=${earlyReason ?? 'steam-not-found'}`)
    return
  }

  const steamState = steamClientRunningState(await deps.listProcessNames())
  // Everything that could change while tasklist ran is read again here,
  // with no await between this check and the spawn.
  const decision = decideSteamWarmup({ ...currentInput(deps, options, executable), steamState })
  if (!decision.warmUp) {
    deps.log(`[steam-warmup] skipped reason=${decision.reason}`)
    return
  }
  const args = steamClientLaunchArguments({
    preferDesktopMode: deps.readSettings().desktopModeEnabled,
    steamRunning: false
  })
  const pid = await deps.spawn(executable, args)
  deps.log(`[steam-warmup] started pid=${pid} args=${args.join(' ')}`)
}
