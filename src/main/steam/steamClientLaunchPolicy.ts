/**
 * Pure rules for starting the Steam client from MT3K Launcher: command-line
 * arguments, the background warm-up decision and the Big Picture console marker.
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
/** console_log.txt line written when Big Picture takes over (App ID 769 is Big Picture). */
export const STEAM_BIG_PICTURE_CONSOLE_MARKER = 'Loaded Config for Last Resort Path for App ID 769'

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

export type SteamWarmupSkipReason =
  | 'unsupported-platform'
  | 'disabled'
  | 'started-in-background'
  | 'no-installed-steam-games'
  | 'steam-not-found'
  | 'steam-running'

export interface SteamWarmupStaticInput {
  platform: NodeJS.Platform
  enabled: boolean
  startedInBackground: boolean
  hasInstalledSteamGames: boolean
  steamExecutableFound: boolean
}

export interface SteamWarmupInput extends SteamWarmupStaticInput {
  steamRunning: boolean
}

export type SteamWarmupDecision =
  | { warmUp: true }
  | { warmUp: false; reason: SteamWarmupSkipReason }

/** Checks that need no process listing; evaluated before asking whether Steam runs. */
export function steamWarmupStaticSkipReason(
  input: SteamWarmupStaticInput
): SteamWarmupSkipReason | undefined {
  if (input.platform !== 'win32') return 'unsupported-platform'
  if (!input.enabled) return 'disabled'
  if (input.startedInBackground) return 'started-in-background'
  if (!input.hasInstalledSteamGames) return 'no-installed-steam-games'
  if (!input.steamExecutableFound) return 'steam-not-found'
  return undefined
}

export function decideSteamWarmup(input: SteamWarmupInput): SteamWarmupDecision {
  const staticReason = steamWarmupStaticSkipReason(input)
  if (staticReason) return { warmUp: false, reason: staticReason }
  if (input.steamRunning) return { warmUp: false, reason: 'steam-running' }
  return { warmUp: true }
}

export function isSteamClientProcessName(processNames: readonly string[]): boolean {
  return processNames.some(
    (name) => name.trim().toLocaleLowerCase('en-US') === STEAM_CLIENT_PROCESS_NAME
  )
}

const CONSOLE_LINE_TIMESTAMP = /^\[(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\]/

/** Steam writes console_log.txt timestamps in the machine's local time. */
function consoleLineTime(line: string): Date | undefined {
  const match = CONSOLE_LINE_TIMESTAMP.exec(line)
  if (!match) return undefined
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number)
  return new Date(year, month - 1, day, hour, minute, second)
}

/** True when the console log shows Big Picture taking over at or after `since`. */
export function steamConsoleShowsBigPictureSince(logText: string, since: Date): boolean {
  return logText.split(/\r?\n/).some((line) => {
    if (!line.includes(STEAM_BIG_PICTURE_CONSOLE_MARKER)) return false
    const time = consoleLineTime(line)
    return time !== undefined && time.getTime() >= since.getTime()
  })
}
