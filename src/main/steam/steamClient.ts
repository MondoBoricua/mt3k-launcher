import { existsSync } from 'node:fs'
import { win32 as path } from 'node:path'
import { listRunningProcessNames } from '../powerOverlayService'
import { settingsStore } from '../settingsStore'
import { getSteamInstallPath } from './steamInstall'
import {
  isSteamDesktopModeEnabled,
  steamClientLaunchArguments,
  steamClientRunningState
} from './steamClientLaunchPolicy'

const STEAM_LIBRARY_COMMON_MARKER = '\\steamapps\\common\\'
const DEFAULT_STEAM_EXECUTABLE = 'C:\\Program Files (x86)\\Steam\\steam.exe'

/** Finds steam.exe, preferring the client that owns the game's library folder. */
export function findSteamClientExecutable(gameInstallDir?: string): string | undefined {
  const candidates: string[] = []
  const installDir = gameInstallDir?.trim()
  if (installDir) {
    const normalized = installDir.replace(/\//g, '\\')
    const markerIndex = normalized.toLowerCase().indexOf(STEAM_LIBRARY_COMMON_MARKER)
    if (markerIndex > 0) candidates.push(path.join(normalized.slice(0, markerIndex), 'steam.exe'))
  }

  const steamPath = getSteamInstallPath()
  if (steamPath) candidates.push(path.join(steamPath, 'steam.exe'))

  const programFilesX86 = process.env['ProgramFiles(x86)']
  const programFiles = process.env.ProgramFiles
  if (programFilesX86) candidates.push(path.join(programFilesX86, 'Steam', 'steam.exe'))
  if (programFiles) candidates.push(path.join(programFiles, 'Steam', 'steam.exe'))
  candidates.push(DEFAULT_STEAM_EXECUTABLE)

  return candidates.find(
    (candidate, index) => candidates.indexOf(candidate) === index && existsSync(candidate)
  )
}

export function steamDesktopModePreferred(): boolean {
  return isSteamDesktopModeEnabled(process.platform, settingsStore.get('steamDesktopModeEnabled'))
}

/**
 * Arguments for a game launch through steam.exe; the process list is only
 * read when desktop mode is on. An unknown state (tasklist failed) launches
 * as before with -nobigpicture: steam.exe forwards a second start to a
 * running client, and the game launch itself must never be skipped.
 */
export async function steamLaunchArguments(appId: number): Promise<string[]> {
  const preferDesktopMode = steamDesktopModePreferred()
  const steamRunning = preferDesktopMode
    ? steamClientRunningState(await listRunningProcessNames()) === 'running'
    : false
  return steamClientLaunchArguments({ preferDesktopMode, steamRunning, appId })
}
