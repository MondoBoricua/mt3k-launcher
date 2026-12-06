import { EventEmitter } from 'node:events'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { shell } from 'electron'
import type {
  LibraryGame,
  MoonlightHostStatus,
  MoonlightStatusSnapshot
} from '@shared/ipc'
import { safeExternalHttpsUrl } from '@shared/externalUrl'
import {
  MOONLIGHT_EXECUTABLE_NAME,
  MOONLIGHT_OFFICIAL_URL,
  classifyMoonlightCliError,
  isMoonlightSupportedPlatform,
  isMoonlightUnknownCsvOptionError,
  isValidMoonlightAppName,
  moonlightListArguments,
  moonlightProviderGameId,
  moonlightStreamArguments,
  normalizeMoonlightHost,
  normalizeMoonlightHosts,
  parseMoonlightListOutput,
  type MoonlightHostApp
} from '@shared/moonlight'
import { gameRepository, type MoonlightGameDelta } from '../library/gameRepository'
import { settingsStore } from '../settingsStore'

const execFileAsync = promisify(execFile)
const DETECTION_CACHE_MS = 15_000
// moonlight-qt ComputerSeeker waits up to 30s before timing out; keep CLI budget above that.
const CLI_LIST_TIMEOUT_MS = 35_000

function uniqueExistingExecutables(paths: Iterable<string | undefined>): string[] {
  return [...new Set([...paths].filter((value): value is string => Boolean(value?.trim())))]
    .map((value) => value.replace(/^"|"$/g, '').trim())
    .filter((value) => value.toLowerCase().endsWith('.exe') && existsSync(value))
}

function directCandidates(): string[] {
  const programFiles = process.env.ProgramFiles
  const programFilesX86 = process.env['ProgramFiles(x86)']
  const localAppData = process.env.LOCALAPPDATA
  const userProfile = process.env.USERPROFILE
  const chocolateyInstall = process.env.ChocolateyInstall ?? 'C:\\ProgramData\\chocolatey'
  return uniqueExistingExecutables([
    programFiles && join(programFiles, 'Moonlight Game Streaming', MOONLIGHT_EXECUTABLE_NAME),
    programFilesX86 && join(programFilesX86, 'Moonlight Game Streaming', MOONLIGHT_EXECUTABLE_NAME),
    localAppData && join(localAppData, 'Programs', 'Moonlight Game Streaming', MOONLIGHT_EXECUTABLE_NAME),
    localAppData && join(localAppData, 'Moonlight Game Streaming', MOONLIGHT_EXECUTABLE_NAME),
    userProfile && join(userProfile, 'scoop', 'apps', 'moonlight', 'current', MOONLIGHT_EXECUTABLE_NAME),
    join(chocolateyInstall, 'bin', MOONLIGHT_EXECUTABLE_NAME)
  ])
}

async function runWindowsUtility(executable: string, args: string[]): Promise<string> {
  if (!isMoonlightSupportedPlatform(process.platform)) return ''
  try {
    const result = await execFileAsync(executable, args, {
      windowsHide: true,
      timeout: 5_000,
      maxBuffer: 2 * 1024 * 1024
    })
    return result.stdout
  } catch {
    return ''
  }
}

function registryKeys(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^HKEY_(?:CURRENT_USER|LOCAL_MACHINE)\\/i.test(line))
}

function registryValue(output: string, name: string): string | undefined {
  const pattern = new RegExp(`^\\s*${name}\\s+REG_(?:SZ|EXPAND_SZ)\\s+(.+)$`, 'im')
  return pattern.exec(output)?.[1]?.trim().replace(/^"|"$/g, '')
}

async function registryCandidates(): Promise<string[]> {
  const roots = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
  ]
  const searches = await Promise.all(
    roots.map((root) => runWindowsUtility('reg.exe', ['query', root, '/s', '/f', 'Moonlight', '/d']))
  )
  const keys = [...new Set(searches.flatMap(registryKeys))].slice(0, 12)
  const entries = await Promise.all(keys.map((key) => runWindowsUtility('reg.exe', ['query', key])))
  return uniqueExistingExecutables(
    entries.flatMap((entry) => {
      const displayIcon = registryValue(entry, 'DisplayIcon')?.replace(/,\s*-?\d+$/, '')
      const installLocation = registryValue(entry, 'InstallLocation')
      return [
        displayIcon && displayIcon.toLowerCase().endsWith(MOONLIGHT_EXECUTABLE_NAME.toLowerCase())
          ? displayIcon
          : undefined,
        installLocation ? join(installLocation, MOONLIGHT_EXECUTABLE_NAME) : undefined
      ]
    })
  )
}

async function pathCandidates(): Promise<string[]> {
  const stdout = await runWindowsUtility('where.exe', [MOONLIGHT_EXECUTABLE_NAME])
  return uniqueExistingExecutables(stdout.split(/\r?\n/))
}

async function detectMoonlightExecutable(): Promise<string | undefined> {
  if (!isMoonlightSupportedPlatform(process.platform)) return undefined
  const direct = directCandidates()
  if (direct.length > 0) return direct[0]
  const [fromRegistry, fromPath] = await Promise.all([registryCandidates(), pathCandidates()])
  return uniqueExistingExecutables([...fromRegistry, ...fromPath])[0]
}

async function listAppsOnHost(
  executablePath: string,
  host: string
): Promise<MoonlightHostApp[]> {
  const runList = async (csv: boolean): Promise<string> => {
    const args = moonlightListArguments(host, csv)
    const { stdout } = await execFileAsync(executablePath, args, {
      windowsHide: true,
      timeout: CLI_LIST_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024
    })
    return String(stdout ?? '')
  }

  try {
    const stdout = await runList(true)
    return parseMoonlightListOutput(stdout)
  } catch (error) {
    const stderr =
      typeof (error as { stderr?: unknown })?.stderr === 'string'
        ? (error as { stderr: string }).stderr
        : ''
    if (isMoonlightUnknownCsvOptionError(stderr)) {
      const fallbackStdout = await runList(false)
      return parseMoonlightListOutput(fallbackStdout)
    }
    throw error
  }
}

export class MoonlightService extends EventEmitter {
  private executablePath: string | undefined
  private detectedAt = 0
  private checkedAt = 0
  private hostStatuses = new Map<string, MoonlightHostStatus>()
  private refreshGeneration = 0
  private refreshInFlight: Promise<MoonlightStatusSnapshot> | null = null

  private isSupported(): boolean {
    return isMoonlightSupportedPlatform(process.platform)
  }

  private isEnabled(): boolean {
    return this.isSupported() && settingsStore.get('moonlightEnabled') === true
  }

  private configuredHosts(): string[] {
    return normalizeMoonlightHosts(settingsStore.get('moonlightHosts'))
  }

  getStatus(): MoonlightStatusSnapshot {
    const supported = this.isSupported()
    const enabled = this.isEnabled()
    const installed = supported && Boolean(this.executablePath && existsSync(this.executablePath))
    const hosts = supported
      ? this.configuredHosts().map((host) => {
          const existing = this.hostStatuses.get(host.toLocaleLowerCase('en-US'))
          return (
            existing ?? {
              host,
              state: 'idle' as const,
              appCount: 0
            }
          )
        })
      : []
    const appCount = hosts.reduce((sum, item) => sum + item.appCount, 0)
    return {
      supported,
      enabled,
      installed,
      hosts,
      appCount,
      checkedAt: this.checkedAt
    }
  }

  async ensureDetection(force = false): Promise<MoonlightStatusSnapshot> {
    if (!this.isSupported()) return this.getStatus()
    if (!force && this.detectedAt > 0 && Date.now() - this.detectedAt < DETECTION_CACHE_MS) {
      return this.getStatus()
    }
    this.executablePath = await detectMoonlightExecutable()
    this.detectedAt = Date.now()
    this.checkedAt = this.detectedAt
    return this.getStatus()
  }

  clearLibrary(): void {
    this.refreshGeneration++
    this.refreshInFlight = null
    this.hostStatuses.clear()
    gameRepository.replaceMoonlightGames([])
    this.emit('updated')
  }

  async refresh(force = false): Promise<MoonlightStatusSnapshot> {
    if (!this.isSupported()) return this.getStatus()
    if (this.refreshInFlight && !force) return this.refreshInFlight

    const generation = ++this.refreshGeneration
    const hosts = this.configuredHosts()
    const isCurrent = (): boolean =>
      generation === this.refreshGeneration &&
      this.isEnabled() &&
      JSON.stringify(hosts) === JSON.stringify(this.configuredHosts())

    if (!this.isEnabled()) {
      this.clearLibrary()
      return this.getStatus()
    }
    if (gameRepository.hideUnconfiguredMoonlightGames(hosts)) this.emit('updated')

    const run = (async (): Promise<MoonlightStatusSnapshot> => {
      await this.ensureDetection(force)
      if (!isCurrent()) return this.getStatus()

      const executablePath = this.executablePath
      if (!executablePath || !existsSync(executablePath)) {
        this.hostStatuses.clear()
        gameRepository.replaceMoonlightGames([])
        this.emit('updated')
        return this.getStatus()
      }

      const nextStatuses = new Map<string, MoonlightHostStatus>()
      const deltas: MoonlightGameDelta[] = []

      await Promise.all(hosts.map(async (host) => {
        const key = host.toLocaleLowerCase('en-US')
        const checkedAt = Date.now()
        try {
          const apps = await listAppsOnHost(executablePath, host)
          nextStatuses.set(key, {
            host,
            state: 'ready',
            appCount: apps.length,
            checkedAt
          })
          for (const app of apps) {
            deltas.push({
              providerGameId: moonlightProviderGameId(host, app.name),
              name: app.name,
              moonlight: {
                host,
                appName: app.name,
                appId: app.appId,
                hdrSupported: app.hdrSupported
              },
              metadata: {
                launchExecutable: executablePath,
                developers: [host],
                artwork: app.boxArtUrl ? { vertical: [app.boxArtUrl] } : undefined
              }
            })
          }
          console.info(`[moonlight] Listed ${apps.length} app(s) on host ${host}`)
        } catch (error) {
          const err = error as { stderr?: unknown; killed?: boolean; message?: string }
          const stderr = typeof err?.stderr === 'string' ? err.stderr : String(err?.message ?? '')
          const issue = classifyMoonlightCliError(stderr, err?.killed === true)
          nextStatuses.set(key, {
            host,
            state: 'error',
            appCount: 0,
            issue,
            checkedAt
          })
          console.warn(`[moonlight] Could not list apps on host ${host} (${issue}):`, stderr.trim() || error)
        }
      }))

      if (!isCurrent()) return this.getStatus()
      this.hostStatuses = nextStatuses
      this.checkedAt = Date.now()
      gameRepository.replaceMoonlightGames(deltas)
      this.emit('updated')
      return this.getStatus()
    })().finally(() => {
      if (this.refreshInFlight === run) this.refreshInFlight = null
    })

    this.refreshInFlight = run
    return run
  }

  async addHost(rawHost: unknown): Promise<MoonlightStatusSnapshot> {
    if (!this.isSupported()) {
      throw new Error('Moonlight streaming is only available on Windows')
    }
    const host = normalizeMoonlightHost(rawHost)
    if (!host) throw new Error('Invalid Moonlight host address')

    const current = this.configuredHosts()
    const key = host.toLocaleLowerCase('en-US')
    if (!current.some((existing) => existing.toLocaleLowerCase('en-US') === key)) {
      const next = normalizeMoonlightHosts([...current, host])
      if (next.length === current.length) {
        throw new Error('Maximum number of Moonlight hosts reached')
      }
      settingsStore.set('moonlightHosts', next)
    }

    return this.refresh(true)
  }

  async removeHost(rawHost: unknown): Promise<MoonlightStatusSnapshot> {
    if (!this.isSupported()) {
      throw new Error('Moonlight streaming is only available on Windows')
    }
    const host = normalizeMoonlightHost(rawHost)
    if (!host) throw new Error('Invalid Moonlight host address')

    const key = host.toLocaleLowerCase('en-US')
    const current = this.configuredHosts()
    const next = current.filter((existing) => existing.toLocaleLowerCase('en-US') !== key)
    settingsStore.set('moonlightHosts', next)
    this.hostStatuses.delete(key)

    return this.refresh(true)
  }

  async launch(game: LibraryGame): Promise<number> {
    if (!this.isSupported()) {
      throw new Error('Moonlight streaming is only available on Windows')
    }
    if (!this.isEnabled()) {
      throw new Error('Moonlight streaming is disabled')
    }
    await this.ensureDetection(false)
    const executablePath = this.executablePath
    if (!executablePath || !existsSync(executablePath)) {
      throw new Error('Moonlight is not installed')
    }
    const config = game.moonlight
    if (
      !this.isEnabled() ||
      !config ||
      !normalizeMoonlightHost(config.host) ||
      !this.configuredHosts().some((host) => host.toLowerCase() === config.host.toLowerCase()) ||
      !isValidMoonlightAppName(config.appName)
    ) {
      throw new Error('Invalid Moonlight stream configuration')
    }
    const args = moonlightStreamArguments(config.host, config.appName)

    return new Promise<number>((resolve, reject) => {
      const child = spawn(executablePath, args, {
        cwd: dirname(executablePath),
        detached: true,
        shell: false,
        stdio: 'ignore',
        windowsHide: false
      })
      child.once('error', (error) => {
        console.warn(`[moonlight] Failed to stream "${config.appName}" on ${config.host}:`, error)
        reject(error)
      })
      child.once('spawn', () => {
        child.unref()
        console.info(`[moonlight] Streaming "${config.appName}" from ${config.host} (pid=${child.pid ?? 0})`)
        resolve(child.pid ?? 0)
      })
    })
  }

  async openOfficialDownload(): Promise<void> {
    const safeUrl = safeExternalHttpsUrl(MOONLIGHT_OFFICIAL_URL)
    if (!safeUrl) throw new Error('Invalid Moonlight download URL')
    await shell.openExternal(safeUrl)
  }
}

export const moonlightService = new MoonlightService()
