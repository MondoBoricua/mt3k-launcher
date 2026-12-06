import { existsSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { win32 as path } from 'node:path'
import { listRunningProcessNames } from '../powerOverlayService'
import { settingsStore } from '../settingsStore'
import { getSteamInstallPath } from './steamInstall'
import {
  isSteamClientProcessName,
  isSteamDesktopModeEnabled,
  steamClientLaunchArguments,
  steamConsoleShowsBigPictureSince
} from './steamClientLaunchPolicy'

const STEAM_LIBRARY_COMMON_MARKER = '\\steamapps\\common\\'
const DEFAULT_STEAM_EXECUTABLE = 'C:\\Program Files (x86)\\Steam\\steam.exe'
/** Big Picture lines land seconds after a launch; the tail of the log is enough. */
const CONSOLE_LOG_TAIL_BYTES = 64 * 1024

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

/**
 * Uses the existing tasklist reader. An empty list (non-Windows, or tasklist
 * failed) reads as "not running": steam.exe forwards a second start to a
 * running client, so the worst case is the unchanged pre-existing behaviour.
 */
export async function isSteamClientRunning(): Promise<boolean> {
  return isSteamClientProcessName(await listRunningProcessNames())
}

export function steamDesktopModePreferred(): boolean {
  return isSteamDesktopModeEnabled(process.platform, settingsStore.get('steamDesktopModeEnabled'))
}

/** Arguments for a steam.exe start; the process list is only read when desktop mode is on. */
export async function steamLaunchArguments(appId?: number): Promise<string[]> {
  const preferDesktopMode = steamDesktopModePreferred()
  const steamRunning = preferDesktopMode ? await isSteamClientRunning() : false
  return steamClientLaunchArguments({ preferDesktopMode, steamRunning, appId })
}

async function readFileTail(filePath: string, maxBytes: number): Promise<string> {
  const handle = await open(filePath, 'r')
  try {
    const { size } = await handle.stat()
    const length = Math.min(size, maxBytes)
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, size - length)
    return buffer.toString('utf8')
  } finally {
    await handle.close()
  }
}

/**
 * Reads Steam's console_log.txt to tell whether Big Picture took the
 * foreground at or after `since` (for example after a client self-update
 * restart that re-reads the registry StartupMode). Missing log: false.
 */
export async function steamBigPictureShownSince(since: Date): Promise<boolean> {
  const steamPath = getSteamInstallPath()
  if (!steamPath) return false
  const logPath = path.join(steamPath, 'logs', 'console_log.txt')
  try {
    return steamConsoleShowsBigPictureSince(await readFileTail(logPath, CONSOLE_LOG_TAIL_BYTES), since)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[steam-client] Could not read console_log.txt:', error)
    }
    return false
  }
}
