/**
 * Pure rules for starting the Steam client from MT3K Launcher: command-line
 * arguments and the background warm-up decision.
 * Kept free of Electron imports so scripts/verify-steam-warmup.ts can run it in Node.
 */

const MAX_STEAM_APP_ID = 0xffff_ffff

export const STEAM_SILENT_ARGUMENT = '-silent'
/**
 * Measured on the Ally X (2026-12-06): with this argument console_log.txt reads
 * "CStartupModeManager::ComputeStartupMode: forcing desktopui via -nobigpicture"
 * even when HKCU\\Software\\Valve\\Steam\\StartupMode is 4 or 7. It only covers the
 * instance MT3K starts: a self-restart after a client update reads the registry
 * again. The user's StartupMode is never written.
 */
export const STEAM_DESKTOP_MODE_ARGUMENT = '-nobigpicture'
export const STEAM_APP_LAUNCH_ARGUMENT = '-applaunch'
export const STEAM_CLIENT_PROCESS_NAME = 'steam.exe'
/** Wait after the window is ready so the warm-up never competes with MT3K's own startup. */
export const STEAM_WARMUP_DELAY_MS = 20_000
/** A game launched this recently still owns the machine: the warm-up stays out of its way. */
export const RECENT_GAME_LAUNCH_WINDOW_MS = 120_000

export interface SteamClientLaunchOptions {
  /** The "open Steam in desktop mode" setting. */
  preferDesktopMode: boolean
  /** Steam already running: its own mode is left alone and the arguments stay as before. */
  steamRunning: boolean
  /** Omitted for the warm-up, which only starts the client. */
  appId?: number
}

function validatedSteamAppId(appId: number): number {
  if (!Number.isSafeInteger(appId) || appId <= 0 || appId > MAX_STEAM_APP_ID) {
    throw new Error('Invalid Steam app identifier')
  }
  return appId
}

/** Builds `-silent [-nobigpicture] [-applaunch N]` for steam.exe. */
export function steamClientLaunchArguments(options: SteamClientLaunchOptions): string[] {
  const desktopMode =
    options.preferDesktopMode && !options.steamRunning ? [STEAM_DESKTOP_MODE_ARGUMENT] : []
  const appLaunch =
    options.appId === undefined
      ? []
      : [STEAM_APP_LAUNCH_ARGUMENT, String(validatedSteamAppId(options.appId))]
  return [STEAM_SILENT_ARGUMENT, ...desktopMode, ...appLaunch]
}

/** On by default on Windows; reads as off on every other platform. */
export function isSteamWarmupEnabled(platform: NodeJS.Platform, value: unknown): boolean {
  return platform === 'win32' && value !== false
}

/** On by default on Windows; reads as off on every other platform. */
export function isSteamDesktopModeEnabled(platform: NodeJS.Platform, value: unknown): boolean {
  return platform === 'win32' && value !== false
}

export type SteamRunningState = 'running' | 'not-running' | 'unknown'

/**
 * A working tasklist always lists at least "System Idle Process", so an empty
 * list means the query failed (or is not available) and the state is unknown.
 */
export function steamClientRunningState(processNames: readonly string[]): SteamRunningState {
  if (processNames.length === 0) return 'unknown'
  const running = processNames.some(
    (name) => name.trim().toLocaleLowerCase('en-US') === STEAM_CLIENT_PROCESS_NAME
  )
  return running ? 'running' : 'not-running'
}

export interface GameLaunchActivity {
  /** launchGame calls that have not returned yet. */
  inFlight: number
  lastStartedAt: number | undefined
}

export function isGameLaunchActive(activity: GameLaunchActivity, now: number): boolean {
  if (activity.inFlight > 0) return true
  return activity.lastStartedAt !== undefined && now - activity.lastStartedAt < RECENT_GAME_LAUNCH_WINDOW_MS
}

export interface GameActivitySnapshot {
  /** GameSessionManager phase is not idle: cancelable splash, provider wait, GeForce NOW, running. */
  sessionActive: boolean
  /** gameLauncher.launchGame calls, including direct installs that skip the session manager. */
  launcher: GameLaunchActivity
  /** xCloud opens a browser without a session; its last launch request counts as recent activity. */
  cloudLaunchedAt: number | undefined
}

export function isGameActivityBlockingWarmup(activity: GameActivitySnapshot, now: number): boolean {
  if (activity.sessionActive || isGameLaunchActive(activity.launcher, now)) return true
  return activity.cloudLaunchedAt !== undefined && now - activity.cloudLaunchedAt < RECENT_GAME_LAUNCH_WINDOW_MS
}

export type SteamWarmupSkipReason =
  | 'unsupported-platform'
  | 'cancelled'
  | 'disabled'
  | 'started-in-background'
  | 'launcher-hidden'
  | 'game-launch-active'
  | 'no-installed-steam-games'
  | 'steam-not-found'
  | 'steam-running'
  | 'steam-state-unknown'

export interface SteamWarmupStaticInput {
  platform: NodeJS.Platform
  /** App shutdown or an explicit cancel. */
  cancelled: boolean
  enabled: boolean
  startedInBackground: boolean
  /** Main window shown and not minimized; hidden in the tray or background means no warm-up. */
  launcherVisible: boolean
  gameLaunchActive: boolean
  hasInstalledSteamGames: boolean
  steamExecutableFound: boolean
}

export interface SteamWarmupInput extends SteamWarmupStaticInput {
  steamState: SteamRunningState
}

export type SteamWarmupDecision =
  | { warmUp: true }
  | { warmUp: false; reason: SteamWarmupSkipReason }

/** Checks that need no process listing; evaluated before asking whether Steam runs. */
export function steamWarmupStaticSkipReason(
  input: SteamWarmupStaticInput
): SteamWarmupSkipReason | undefined {
  if (input.platform !== 'win32') return 'unsupported-platform'
  if (input.cancelled) return 'cancelled'
  if (!input.enabled) return 'disabled'
  if (input.startedInBackground) return 'started-in-background'
  if (!input.launcherVisible) return 'launcher-hidden'
  if (input.gameLaunchActive) return 'game-launch-active'
  if (!input.hasInstalledSteamGames) return 'no-installed-steam-games'
  if (!input.steamExecutableFound) return 'steam-not-found'
  return undefined
}

export function decideSteamWarmup(input: SteamWarmupInput): SteamWarmupDecision {
  const staticReason = steamWarmupStaticSkipReason(input)
  if (staticReason) return { warmUp: false, reason: staticReason }
  if (input.steamState === 'running') return { warmUp: false, reason: 'steam-running' }
  // Only a confirmed "not running" warms up; a failed tasklist never starts Steam.
  if (input.steamState === 'unknown') return { warmUp: false, reason: 'steam-state-unknown' }
  return { warmUp: true }
}
