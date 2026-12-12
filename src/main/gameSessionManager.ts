import {
  highestOwnedRoot, launchInputReady, ownsSessionRoot, PROVIDER_WAIT_MS, RETURN_FOCUS_GUARD_MS,
  RETURN_FOCUS_MAX_RECLAIMS, returnFocusDecision, type ReturnFocusDecision, type ReturnFocusInput,
  type ReturnFocusOwner
} from '../shared/consoleSessionPolicy'
import { readForegroundProcess, type ForegroundProcess } from './foregroundWindowProbe'
import { OrphanForegroundWatch } from './orphanForegroundWatch'
import { diagnosticLog } from './diagnosticLogStartup'
import { WIN32_QUERY_FALLBACK } from '../shared/windowsWmi'
import { isRestoreInProgress } from './saveRestoreService'
import { t } from './i18n'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { win32 as path } from 'node:path'
import { createInterface, type Interface as ReadlineInterface } from 'node:readline'
import type { BrowserWindow } from 'electron'
import {
  GAME_LAUNCH_CANCEL_WINDOW_MS,
  type GameLaunchFailureReason,
  type GameLaunchStatus,
  type GameProvider,
  type GeForceNowLibraryMatch,
  type LibraryGame,
  type LocalGameBackupResult
} from '@shared/ipc'
import { launchGame } from './gameLauncher'
import {
  GAME_PROCESS_CANDIDATE_STABILITY_MS,
  LaunchStartupTracker,
  ancestryIncludesTrackedPid,
  providerSessionTimestamps,
  provisionalHandoffGraceMs,
  selectGameTrackingMethod,
  windowsExecutableInsideDirectory,
  windowsPackageIdentityMatches
} from './gameLaunchDetectionPolicy'
import { settingsStore } from './settingsStore'
import { activateExternalProcessWindow } from './externalWindowActivation'
import { isRetroArchPauseSession } from '@shared/retroArchCommands'
import { shouldRestoreLaunchProfile } from '@shared/launchProfilePolicy'
import type { GameTrackingMethod } from '@shared/gameTracking'
import { SteamGameActivityReader } from './steam/steamGameActivity'
import { getSteamInstallPath } from './steam/steamInstall'
import {
  SteamLaunchProgressMonitor,
  shouldTrackSteamLaunchProgress
} from './steam/steamLaunchProgress'
import {
  detectLibraryGamePresences,
  type DetectedGamePresence,
  type GamePresenceProcess,
  type ProviderReportedGameActivity
} from './gamePresence'
import { livingProcessRecords, processIdStillExists } from './processLiveness'
import {
  GeForceNowGameActivityReader,
  detectGeForceNowGamePresences,
  isGeForceNowGameWindow
} from './geforceNow/geforceNowGameActivity'

const WINDOWS_POWERSHELL_PATH = path.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
)

interface WindowsProcess extends GamePresenceProcess {}

/** Watches the foreground for a bounded time after ORBIT restores itself at the end of a session. */
interface ReturnFocusGuard {
  readonly token: number
  readonly provider?: GameProvider
  armedAt: number
  polls: number
  reclaims: number
  lastForeground?: string
  outcome?: ReturnFocusDecision
  /** Pending conditional native activation; aborted on yield, new launch or shutdown. */
  activation?: AbortController
}

interface ProcessSnapshot {
  sequence: number
  capturedAt: number
  processes: WindowsProcess[]
}

interface ProcessStreamMessage {
  Kind?: 'snapshot' | 'delta'
  Processes?: WindowsProcess | WindowsProcess[]
  Started?: WindowsProcess | WindowsProcess[]
  Stopped?: number | number[]
  Updated?: WindowsProcess | WindowsProcess[]
}

interface ScoredProcess {
  process: WindowsProcess
  pid: number
  key: string
  score: number
  visible: boolean
  trackingMethod: GameTrackingMethod
  trackingFallbackIndex: number
}

interface PendingLaunchDelay {
  token: number
  timer: ReturnType<typeof setTimeout>
  resolve: (shouldLaunch: boolean) => void
}

export interface CompletedGameSession {
  detectedAt: number
  endedAt: number
  durationSeconds: number
}

export interface CompletedGameSessionResult {
  totalPlaytimeSeconds?: number
}

export interface GameSessionCallbacks {
  beforeLocalLaunch?: (game: LibraryGame) => Promise<boolean>
  restoreLaunchProfile?: () => void
  /** Companion apps (Lossless Scaling) started with a local game. Returns the companion
   * launch session, if any. Failures are contained at the call site. */
  startLaunchCompanions?: (game: LibraryGame) => Promise<number | undefined>
  /** Session ended (complete, error or cancelled). Without an id, ends the active companion session. */
  stopLaunchCompanions?: (session?: number) => void
  /** La sesión ya terminó y el juego sigue en activeGame. FSR 4.1 Lite lee el log aquí. */
  noteSessionSettled?: (game: LibraryGame, startedAt: number) => void | Promise<void>
  getLibraryGames?: () => readonly LibraryGame[]
  getGeForceNowMatches?: () => readonly GeForceNowLibraryMatch[]
  onGameConfirmed?: (game: LibraryGame, detectedAt: number, source?: 'local' | 'geforce-now') => void | Promise<void>
  onSessionCompleted?: (
    game: LibraryGame,
    session: CompletedGameSession
  ) => CompletedGameSessionResult | void | Promise<CompletedGameSessionResult | void>
  onGameEnded?: (game: LibraryGame) => Promise<LocalGameBackupResult>
}

const PROCESS_SAMPLE_INTERVAL_MS = 500
const SNAPSHOT_TIMEOUT_MS = 2_000
const PROCESS_STALL_TIMEOUT_MS = 6_000
const BASELINE_TIMEOUT_MS = 3_000
const GAME_CONFIRMATION_MS = 4_000
const EARLY_SESSION_WINDOW_MS = 45_000
const EARLY_HANDOFF_GRACE_MS = 6_000
const PROCESS_EXIT_GRACE_MS = 1_200
const LAUNCH_SHIELD_TIMEOUT_MS = PROVIDER_WAIT_MS
const RETURN_SPLASH_MS = 520
const BACKUP_RESULT_SPLASH_MS = 1_400
const FOCUS_GUARD_POLL_MS = 250
const RETURN_FOCUS_ABORT_YIELD = 'yield'
const RETURN_FOCUS_ABORT_EXTERNAL_OPEN = 'external-open'
const RETURN_FOCUS_ABORT_SESSION = 'session'
const ERROR_SPLASH_MS = 5_000
const PROVIDER_PRESENCE_POLL_MS = 750
const PROVIDER_PRESENCE_EXIT_GRACE_MS = 1_500
const PROVIDER_PRESENCE_STALL_TIMEOUT_MS = 2_500
const PROVIDER_LIVENESS_POLL_MS = 500
type LauncherFamily =
  | 'steam'
  | 'epic'
  | 'ea'
  | 'ubisoft'
  | 'gog'
  | 'battlenet'
  | 'rockstar'
  | '2k'
  | 'xbox'
  | 'amazon'

const EXPECTED_LAUNCHER_FAMILIES: Record<GameProvider, ReadonlySet<LauncherFamily>> = {
  local: new Set<LauncherFamily>(),
  steam: new Set(['steam', 'ea', 'ubisoft', 'rockstar', '2k']),
  epic: new Set(['epic', 'ea', 'ubisoft', 'rockstar', '2k']),
  gog: new Set(['gog']),
  xbox: new Set(['xbox', 'ea', 'ubisoft']),
  playstation: new Set<LauncherFamily>(),
  retro: new Set<LauncherFamily>(),
  ea: new Set(['ea']),
  ubisoft: new Set(['ubisoft']),
  moonlight: new Set<LauncherFamily>(),
  amazon: new Set(['amazon'])
}

const LAUNCHER_PROCESS_FAMILIES = new Map<string, LauncherFamily>([
  ['steam.exe', 'steam'],
  ['steamwebhelper.exe', 'steam'],
  ['gameoverlayui.exe', 'steam'],
  ['epicgameslauncher.exe', 'epic'],
  ['epicwebhelper.exe', 'epic'],
  ['eadesktop.exe', 'ea'],
  ['ealauncher.exe', 'ea'],
  ['eabackgroundservice.exe', 'ea'],
  ['origin.exe', 'ea'],
  ['originwebhelperservice.exe', 'ea'],
  ['ubisoftconnect.exe', 'ubisoft'],
  ['upc.exe', 'ubisoft'],
  ['uplay.exe', 'ubisoft'],
  ['uplaywebcore.exe', 'ubisoft'],
  ['amazon games.exe', 'amazon'],
  ['amazon games ui.exe', 'amazon'],
  ['amazon games services.exe', 'amazon'],
  ['galaxyclient.exe', 'gog'],
  ['galaxyclientservice.exe', 'gog'],
  ['galaxycommunication.exe', 'gog'],
  ['battle.net.exe', 'battlenet'],
  ['agent.exe', 'battlenet'],
  ['rockstar-games-launcher.exe', 'rockstar'],
  ['launcherpatcher.exe', 'rockstar'],
  ['socialclubhelper.exe', 'rockstar'],
  ['2klauncher.exe', '2k'],
  ['xboxpcapp.exe', 'xbox'],
  ['gamingapp.exe', 'xbox']
])

const LAUNCHER_ROOT_PROCESSES = new Set([
  'steam.exe',
  'epicgameslauncher.exe',
  'eadesktop.exe',
  'ealauncher.exe',
  'origin.exe',
  'ubisoftconnect.exe',
  'upc.exe',
  'uplay.exe',
  'galaxyclient.exe',
  'battle.net.exe',
  'rockstar-games-launcher.exe',
  '2klauncher.exe',
  'xboxpcapp.exe',
  'gamingapp.exe',
  'amazon games.exe'
])

const SYSTEM_PROCESSES = new Set([
  'applicationframehost.exe',
  'conhost.exe',
  'csrss.exe',
  'dwm.exe',
  'explorer.exe',
  'fontdrvhost.exe',
  'lsass.exe',
  'powershell.exe',
  'pwsh.exe',
  'registry',
  'runtimebroker.exe',
  'searchhost.exe',
  'services.exe',
  'shellexperiencehost.exe',
  'sihost.exe',
  'smss.exe',
  'spoolsv.exe',
  'startmenuexperiencehost.exe',
  'svchost.exe',
  'system',
  'systemsettings.exe',
  'taskhostw.exe',
  'textinputhost.exe',
  'userinit.exe',
  'wininit.exe',
  'winlogon.exe',
  'wmiprvse.exe'
])

const NON_GAME_PROCESS =
  /(activationui|anti.?cheat|battleye|bootstrap|browser|cef|crash|dedicated|dxsetup|gamelaunchhelper|helper|installer|launcher|link2ea|overlay|prereq|protectedgame|redist|report|server|service|setup|startprotectedgame|telemetry|tray|unins|updat|vc_redist|watchdog|webhelper)/i

const GAME_NAME_STOP_WORDS = new Set([
  'and',
  'complete',
  'definitive',
  'deluxe',
  'edition',
  'for',
  'game',
  'gold',
  'remastered',
  'the',
  'ultimate',
  'with'
])

const PROCESS_SNAPSHOT_SCRIPT = `
${WIN32_QUERY_FALLBACK}
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$metadata = @{}
$windowState = @{}

function New-FallbackMetadata($entry) {
  $fallbackName = if ([string]$entry.ProcessName -match '\.exe$') { [string]$entry.ProcessName } else { "$($entry.ProcessName).exe" }
  [pscustomobject]@{
    ParentProcessId = 0
    Name = $fallbackName
    ExecutablePath = if ($entry.Path) { [string]$entry.Path } else { '' }
    CommandLine = ''
  }
}

function New-ProcessRow($entry, $details) {
  $fallbackName = if ([string]$entry.ProcessName -match '\.exe$') { [string]$entry.ProcessName } else { "$($entry.ProcessName).exe" }
  $startedAt = 0
  try { $startedAt = [DateTimeOffset]::new([datetime]$entry.StartTime).ToUnixTimeMilliseconds() } catch {}
  [pscustomobject]@{
    ProcessId = [int]$entry.Id
    ParentProcessId = if ($null -ne $details) { [int]$details.ParentProcessId } else { 0 }
    Name = if ($null -ne $details -and $details.Name) { [string]$details.Name } else { $fallbackName }
    ExecutablePath = if ($entry.Path) { [string]$entry.Path } elseif ($null -ne $details) { [string]$details.ExecutablePath } else { '' }
    CommandLine = if ($null -ne $details) { [string]$details.CommandLine } else { '' }
    StartedAt = [int64]$startedAt
    MainWindowHandle = [int64]$entry.MainWindowHandle
    MainWindowTitle = [string]$entry.MainWindowTitle
  }
}

$live = @(Get-Process)
foreach ($entry in $live) {
  $metadata[[int]$entry.Id] = New-FallbackMetadata $entry
}
$initialRows = @($live | ForEach-Object {
  $windowState[[int]$_.Id] = "$( [int64]$_.MainWindowHandle ):$([string]$_.MainWindowTitle)"
  New-ProcessRow $_ $metadata[[int]$_.Id]
})
[Console]::Out.WriteLine((ConvertTo-Json -InputObject ([pscustomobject]@{
  Kind = 'snapshot'
  Processes = [object[]]$initialRows
}) -Compress -Depth 3))
[Console]::Out.Flush()

# A slow or damaged WMI provider must never delay launch dispatch or lifetime
# monitoring. New processes receive targeted CIM metadata in the loop; the
# baseline already has PID, executable path and window state from Get-Process.

while ($true) {
  Start-Sleep -Milliseconds ${PROCESS_SAMPLE_INTERVAL_MS}
  $live = @(Get-Process)
  $liveIds = @{}
  foreach ($entry in $live) { $liveIds[[int]$entry.Id] = $true }

  $stopped = @($metadata.Keys | Where-Object { -not $liveIds.ContainsKey([int]$_) } | ForEach-Object { [int]$_ })
  foreach ($stoppedId in $stopped) {
    $metadata.Remove($stoppedId)
    $windowState.Remove($stoppedId)
  }

  $newEntries = @($live | Where-Object { -not $metadata.ContainsKey([int]$_.Id) })
  $newIds = @($newEntries | ForEach-Object { [int]$_.Id })
  if ($newIds.Count -gt 0) {
    $filter = ($newIds | ForEach-Object { "ProcessId = $_" }) -join ' OR '
    $rows = @(Get-Mt3kWin32Rows Win32_Process -Filter $filter)
    foreach ($cim in $rows) {
      $metadata[[int]$cim.ProcessId] = [pscustomobject]@{
        ParentProcessId = [int]$cim.ParentProcessId
        Name = [string]$cim.Name
        ExecutablePath = [string]$cim.ExecutablePath
        CommandLine = [string]$cim.CommandLine
      }
    }
    foreach ($entry in $newEntries) {
      if (-not $metadata.ContainsKey([int]$entry.Id)) {
        $metadata[[int]$entry.Id] = New-FallbackMetadata $entry
      }
    }
  }

  $newLookup = @{}
  $started = @($newEntries | ForEach-Object {
    $newLookup[[int]$_.Id] = $true
    $windowState[[int]$_.Id] = "$( [int64]$_.MainWindowHandle ):$([string]$_.MainWindowTitle)"
    New-ProcessRow $_ $metadata[[int]$_.Id]
  })

  $updated = @($live | Where-Object { -not $newLookup.ContainsKey([int]$_.Id) } | ForEach-Object {
    $windowIdentity = "$( [int64]$_.MainWindowHandle ):$([string]$_.MainWindowTitle)"
    $details = $metadata[[int]$_.Id]
    $metadataChanged = $false
    if ($null -ne $details -and -not $details.ExecutablePath -and $_.Path) {
      $details.ExecutablePath = [string]$_.Path
      $metadataChanged = $true
    }
    if ($windowState[[int]$_.Id] -ne $windowIdentity -or $metadataChanged) {
      $windowState[[int]$_.Id] = $windowIdentity
      [pscustomobject]@{
        ProcessId = [int]$_.Id
        Name = if ($null -ne $details) { [string]$details.Name } else { '' }
        ExecutablePath = if ($null -ne $details) { [string]$details.ExecutablePath } else { '' }
        MainWindowHandle = [int64]$_.MainWindowHandle
        MainWindowTitle = [string]$_.MainWindowTitle
      }
    }
  })

  [Console]::Out.WriteLine((ConvertTo-Json -InputObject ([pscustomobject]@{
    Kind = 'delta'
    Started = [object[]]$started
    Stopped = [int[]]$stopped
    Updated = [object[]]$updated
  }) -Compress -Depth 3))
  [Console]::Out.Flush()
}`

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function encodedPowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

function processId(candidate: WindowsProcess): number {
  return candidate.ProcessId ?? 0
}

function processName(candidate: WindowsProcess): string {
  return (candidate.Name ?? '').trim().toLowerCase()
}

function normalizedPath(value?: string): string {
  return (value ?? '').trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

function processKey(candidate: WindowsProcess): string {
  return normalizedPath(candidate.ExecutablePath) || processName(candidate)
}

function executableHintName(value?: string): string {
  const name = normalizedPath(value).split('\\').pop() ?? ''
  return name.length <= 260 && /^[a-z0-9_.+() -]+\.exe$/i.test(name) ? name : ''
}

function expectedExecutablePath(game: LibraryGame): string {
  const importedExecutable = game.local?.executablePath ?? game.retro?.emulatorPath
  if (importedExecutable) return normalizedPath(importedExecutable)

  const providerExecutable = game.metadata.launchExecutable?.trim()
  if (!providerExecutable) return ''
  if (path.isAbsolute(providerExecutable)) return normalizedPath(providerExecutable)
  return game.installDir
    ? normalizedPath(path.resolve(game.installDir, providerExecutable))
    : ''
}

function hasVisibleWindow(candidate: WindowsProcess): boolean {
  return Boolean(candidate.MainWindowHandle)
}

function launcherFamily(candidate: WindowsProcess): LauncherFamily | undefined {
  const knownFamily = LAUNCHER_PROCESS_FAMILIES.get(processName(candidate))
  if (knownFamily) return knownFamily
  const executable = normalizedPath(candidate.ExecutablePath)
  if (executable.includes('\\rockstar games\\launcher\\')) return 'rockstar'
  if (executable.includes('\\2klauncher\\') || executable.includes('\\2k launcher\\')) return '2k'
  return undefined
}

// When a game exits Windows often hands the foreground to the bare desktop. Explorer folders
// (CabinetWClass) share the process and are user windows, so only these classes count.
const BARE_DESKTOP_WINDOW_CLASSES = new Set(['Progman', 'WorkerW'])
const VIRTUAL_KEYBOARD_PROCESSES = new Set(['tabtip.exe', 'textinputhost.exe'])
// Steam reopens Big Picture after any provider's game when StartupMode is Big Picture.
const ALWAYS_RECLAIMABLE_LAUNCHERS = new Set<LauncherFamily>(['steam'])

/** Classifies the foreground owner for the post-session guard of a session from `provider`. */
function foregroundOwner(owner: ForegroundProcess | null, provider: GameProvider | undefined): ReturnFocusOwner {
  if (!owner) return 'unknown'
  if (owner.pid === process.pid) return 'orbit'
  if (VIRTUAL_KEYBOARD_PROCESSES.has(owner.name)) return 'input'
  if (owner.name === 'explorer.exe') {
    return BARE_DESKTOP_WINDOW_CLASSES.has(owner.className) ? 'reclaimable' : 'other'
  }
  const family = launcherFamily({ Name: owner.name })
  if (!family) return 'other'
  const sessionFamilies = provider ? EXPECTED_LAUNCHER_FAMILIES[provider] : undefined
  return ALWAYS_RECLAIMABLE_LAUNCHERS.has(family) || sessionFamilies?.has(family) ? 'reclaimable' : 'other'
}

function isLauncherRootProcess(candidate: WindowsProcess): boolean {
  const name = processName(candidate)
  if (LAUNCHER_ROOT_PROCESSES.has(name)) return true
  const family = launcherFamily(candidate)
  return Boolean(family && (name === 'launcher.exe' || name === 'launcherpatcher.exe'))
}

function baselineInstance(
  candidate: WindowsProcess,
  baselineByPid: ReadonlyMap<number, WindowsProcess>
): boolean {
  const baseline = baselineByPid.get(processId(candidate))
  if (!baseline) return false
  const baselineStartedAt = baseline.StartedAt ?? 0
  const candidateStartedAt = candidate.StartedAt ?? 0
  const sameInstance =
    baselineStartedAt <= 0 || candidateStartedAt <= 0 || baselineStartedAt === candidateStartedAt
  return (
    sameInstance &&
    processName(baseline) === processName(candidate) &&
    processKey(baseline) === processKey(candidate)
  )
}

function ancestorMatches(
  candidate: WindowsProcess,
  processesByPid: ReadonlyMap<number, WindowsProcess>,
  predicate: (ancestor: WindowsProcess) => boolean
): boolean {
  let parentId = candidate.ParentProcessId ?? 0
  const visited = new Set<number>()
  for (let depth = 0; depth < 14 && parentId > 0 && !visited.has(parentId); depth += 1) {
    visited.add(parentId)
    const parent = processesByPid.get(parentId)
    if (!parent) return false
    if (predicate(parent)) return true
    parentId = parent.ParentProcessId ?? 0
  }
  return false
}

function ancestorPidMatches(
  candidate: WindowsProcess,
  processesByPid: ReadonlyMap<number, WindowsProcess>,
  processIds: ReadonlySet<number>
): boolean {
  return ancestryIncludesTrackedPid(
    candidate.ParentProcessId,
    processIds,
    (pid) => processesByPid.get(pid)?.ParentProcessId
  )
}

function hasExpectedLauncherAncestor(
  candidate: WindowsProcess,
  provider: GameProvider,
  processesByPid: ReadonlyMap<number, WindowsProcess>
): boolean {
  const expectedFamilies = EXPECTED_LAUNCHER_FAMILIES[provider]
  if (expectedFamilies.size === 0) return false
  return ancestorMatches(candidate, processesByPid, (ancestor) => {
    const family = launcherFamily(ancestor)
    return Boolean(family && expectedFamilies.has(family))
  })
}

function gameNameTokens(game: LibraryGame): string[] {
  return game.name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 3 && !GAME_NAME_STOP_WORDS.has(token))
}

function scoreGameProcess(
  candidate: WindowsProcess,
  game: LibraryGame,
  baselineByPid: ReadonlyMap<number, WindowsProcess>,
  processesByPid: ReadonlyMap<number, WindowsProcess>,
  trackedPids: ReadonlySet<number>,
  directlySpawnedGamePids: ReadonlySet<number>,
  providerReportedGamePids: ReadonlySet<number>
): ScoredProcess | null {
  const pid = processId(candidate)
  const name = processName(candidate)
  const executable = normalizedPath(candidate.ExecutablePath)
  const importedExecutable = game.local?.executablePath ?? game.retro?.emulatorPath
  const expectedExecutable = expectedExecutablePath(game)
  const visible = hasVisibleWindow(candidate)
  const providerExecutableHint = executableHintName(game.metadata.launchExecutable)
  const importedExecutableHint = executableHintName(importedExecutable)
  const executableHintMatches =
    (Boolean(providerExecutableHint) && name === providerExecutableHint) ||
    (Boolean(importedExecutableHint) && name === importedExecutableHint)
  const directlySpawnedGame = directlySpawnedGamePids.has(pid)
  const providerReportedGame = providerReportedGamePids.has(pid)
  const exactExecutable = Boolean(executable && expectedExecutable && executable === expectedExecutable)
  const insideInstallDir = windowsExecutableInsideDirectory(
    candidate.ExecutablePath,
    game.installDir
  )
  const commandLine = (candidate.CommandLine ?? '').toLowerCase()
  const packageFamilyMatches = windowsPackageIdentityMatches(
    game.metadata.launchUri,
    executable,
    commandLine,
    game.metadata.providerPackageFamilyName
  )
  const reusableRemotePlayProcess =
    (game.provider === 'playstation' || game.provider === 'moonlight') && executableHintMatches && visible
  const reusableBaselineProcess =
    exactExecutable ||
    packageFamilyMatches ||
    (executableHintMatches && insideInstallDir) ||
    reusableRemotePlayProcess
  if (
    pid <= 0 ||
    !name.endsWith('.exe') ||
    (baselineInstance(candidate, baselineByPid) && !reusableBaselineProcess) ||
    launcherFamily(candidate) ||
    SYSTEM_PROCESSES.has(name) ||
    (NON_GAME_PROCESS.test(name) &&
      !directlySpawnedGame &&
      !providerReportedGame &&
      !exactExecutable &&
      !executableHintMatches)
  ) {
    return null
  }

  const fromLauncher = hasExpectedLauncherAncestor(candidate, game.provider, processesByPid)
  const fromTrackedGame = ancestorPidMatches(candidate, processesByPid, trackedPids)
  const nameMatches = gameNameTokens(game).some((token) => name.includes(token))
  const providerIds = [game.providerGameId, game.appId ? String(game.appId) : '']
    .map((value) => value.trim().toLowerCase())
    .filter((value) => value.length >= 4)
  const idMatches = providerIds.some(
    (value) => commandLine.includes(value) || executable.includes(value)
  )
  const windowsAppsProcess = executable.includes('\\windowsapps\\')

  const selectedTracking = selectGameTrackingMethod(game.provider, {
    providerReportedGame,
    directlySpawnedGame,
    exactExecutable,
    insideInstallDir,
    packageFamilyMatches,
    idMatches,
    executableHintMatches,
    fromTrackedGame,
    fromLauncher,
    visible,
    nameMatches,
    windowsAppsProcess
  })
  if (!selectedTracking) return null

  // Provider order dominates presentation hints. A Steam process inside the
  // game's install folder must beat a coincidentally similar visible process.
  let score = 10_000 - selectedTracking.fallbackIndex * 1_000
  if (providerReportedGame) score += 500
  if (directlySpawnedGame) score += 400
  if (exactExecutable) score += 320
  if (insideInstallDir) score += 140
  if (packageFamilyMatches) score += 260
  if (visible) score += 85
  if (fromLauncher) score += 70
  if (fromTrackedGame) score += 130
  if (nameMatches) score += 35
  if (idMatches) score += 110
  if (executableHintMatches) score += 220
  if (game.provider === 'xbox' && visible) score += 25
  if (windowsAppsProcess) score += 20

  return {
    process: candidate,
    pid,
    key: processKey(candidate),
    score,
    visible,
    trackingMethod: selectedTracking.method,
    trackingFallbackIndex: selectedTracking.fallbackIndex
  }
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

class WindowsProcessSampler extends EventEmitter {
  private child: ChildProcess | null = null
  private reader: ReadlineInterface | null = null
  private processesByPid = new Map<number, WindowsProcess>()
  private latest: ProcessSnapshot = { sequence: 0, capturedAt: 0, processes: [] }
  private failure: Error | null = null
  private stopping = false

  start(): void {
    if (process.platform !== 'win32' || this.child) return
    // A launch can inherit an idle sampler whose child already exited.
    // Only a live child can supply a reusable baseline.
    this.processesByPid.clear()
    this.latest = { sequence: 0, capturedAt: 0, processes: [] }
    this.failure = null
    this.stopping = false
    const child = spawn(
      WINDOWS_POWERSHELL_PATH,
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        encodedPowerShell(PROCESS_SNAPSHOT_SCRIPT)
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    )
    this.child = child
    const fail = (error: Error): void => {
      if (this.stopping || this.failure || this.child !== child) return
      this.failure = error
      this.reader?.close()
      this.reader = null
      this.child = null
      this.emit('failed', error)
    }
    child.once('error', (error) => fail(new Error(`Process monitor failed: ${error.message}`)))
    child.once('exit', (code, signal) => {
      if (!this.stopping) {
        fail(new Error(`Process monitor stopped (${code ?? signal ?? 'unknown'})`))
      }
    })
    if (!child.stdout) {
      fail(new Error('Process monitor has no output stream'))
      child.kill()
      return
    }
    const reader = createInterface({ input: child.stdout })
    this.reader = reader
    reader.once('error', (error) => {
      if (this.child !== child) return
      fail(new Error(`Process monitor stream failed: ${error.message}`))
      child.kill()
    })
    reader.on('line', (line) => {
      if (!line.trim()) return
      try {
        const message = JSON.parse(line) as ProcessStreamMessage
        if (message.Kind === 'snapshot') {
          this.processesByPid = new Map(
            asArray(message.Processes)
              .filter((candidate) => processId(candidate) > 0)
              .map((candidate) => [processId(candidate), candidate] as const)
          )
        } else if (message.Kind === 'delta') {
          for (const pid of asArray(message.Stopped)) this.processesByPid.delete(pid)
          for (const candidate of asArray(message.Started)) {
            if (processId(candidate) > 0) this.processesByPid.set(processId(candidate), candidate)
          }
          for (const update of asArray(message.Updated)) {
            const pid = processId(update)
            const current = this.processesByPid.get(pid)
            if (current) this.processesByPid.set(pid, { ...current, ...update })
          }
        } else {
          return
        }
        this.latest = {
          sequence: this.latest.sequence + 1,
          capturedAt: Date.now(),
          processes: [...this.processesByPid.values()]
        }
        this.emit('snapshot', this.latest)
      } catch {
        // A single malformed snapshot is ignored; the persistent sampler keeps running.
      }
    })
  }

  getLatest(): ProcessSnapshot {
    return this.latest
  }

  waitForNext(afterSequence: number, timeoutMs: number): Promise<ProcessSnapshot> {
    if (this.failure) return Promise.reject(this.failure)
    if (this.latest.sequence > afterSequence) return Promise.resolve(this.latest)
    return new Promise((resolve, reject) => {
      let settled = false
      const cleanup = (): void => {
        clearTimeout(timer)
        this.removeListener('snapshot', onSnapshot)
        this.removeListener('failed', onFailure)
      }
      const finish = (snapshot: ProcessSnapshot): void => {
        if (settled) return
        settled = true
        cleanup()
        resolve(snapshot)
      }
      const onSnapshot = (snapshot: ProcessSnapshot): void => {
        if (snapshot.sequence > afterSequence) finish(snapshot)
      }
      const onFailure = (error: Error): void => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
      const timer = setTimeout(() => finish(this.latest), timeoutMs)
      this.on('snapshot', onSnapshot)
      this.once('failed', onFailure)
    })
  }

  stop(): void {
    this.stopping = true
    this.emit('failed', new Error('Process monitor stopped'))
    this.reader?.close()
    this.reader = null
    this.child?.kill()
    this.child = null
    this.failure = null
    this.removeAllListeners()
  }
}

function closeLauncherProcesses(
  processes: WindowsProcess[],
  ownedFamilies: ReadonlySet<LauncherFamily>,
  startedAt: number
): Promise<void> {
  if (process.platform !== 'win32' || ownedFamilies.size === 0) return Promise.resolve()
  const targets = processes.filter(candidate =>
    isLauncherRootProcess(candidate) && ownedFamilies.has(launcherFamily(candidate) as LauncherFamily) &&
    Number.isSafeInteger(candidate.StartedAt) && candidate.StartedAt! >= startedAt &&
    Number.isSafeInteger(processId(candidate)) && processId(candidate) > 0 && processId(candidate) !== process.pid
  )
  if (targets.length === 0) return Promise.resolve()
  const identities = targets.map(row => `@{ Id=${processId(row)}; Created=${row.StartedAt} }`).join(',')
  const script = `
$ErrorActionPreference = 'Stop'
$pinned = @()
$failed = $false
try {
  foreach ($target in @(${identities})) {
    $client = $null
    try {
      $client = Get-Process -Id $target.Id -ErrorAction SilentlyContinue
      if ($null -eq $client) { continue }
      $null = $client.Handle
      if ([DateTimeOffset]::new($client.StartTime).ToUnixTimeMilliseconds() -ne $target.Created) { continue }
      $pinned += $client
      if ($client.MainWindowHandle -ne 0) { $null = $client.CloseMainWindow() }
    } catch { $failed = $true } finally { if ($null -ne $client -and $client -notin $pinned) { $client.Dispose() } }
  }
  Start-Sleep -Milliseconds 1200
  foreach ($client in $pinned) {
    try { if (-not $client.HasExited) { $client.Kill() } } catch { $failed = $true }
  }
  if ($failed) { exit 1 }
} finally { foreach ($client in $pinned) { $client.Dispose() } }`

  return new Promise((resolve) => {
    execFile(
      WINDOWS_POWERSHELL_PATH,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedPowerShell(script)],
      { windowsHide: true, encoding: 'utf8', timeout: 6000 },
      (error) => {
        if (error) console.warn('[session] launcher-cleanup-failed')
        resolve()
      }
    )
  })
}

function focusExternalProcess(pid: number, ensureFullscreenWithHotkey = false): Promise<boolean> {
  if (process.platform !== 'win32' || pid <= 0) return Promise.resolve(false)
  const fullscreenFallback = ensureFullscreenWithHotkey
    ? `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class OrbitExternalFullscreen {
  [StructLayout(LayoutKind.Sequential)] public struct RECT {
    public int Left; public int Top; public int Right; public int Bottom;
  }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO {
    public int Size; public RECT Monitor; public RECT Work; public int Flags;
  }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out RECT rect);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr window, int flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);

  public static bool IsFullscreen(IntPtr window) {
    RECT rect;
    if (window == IntPtr.Zero || !GetWindowRect(window, out rect)) return false;
    IntPtr monitor = MonitorFromWindow(window, 2);
    MONITORINFO info = new MONITORINFO();
    info.Size = Marshal.SizeOf(info);
    if (monitor == IntPtr.Zero || !GetMonitorInfo(monitor, ref info)) return false;
    return Math.Abs(rect.Left - info.Monitor.Left) <= 2 &&
      Math.Abs(rect.Top - info.Monitor.Top) <= 2 &&
      Math.Abs(rect.Right - info.Monitor.Right) <= 2 &&
      Math.Abs(rect.Bottom - info.Monitor.Bottom) <= 2;
  }
}
'@
Start-Sleep -Milliseconds 250
$target.Refresh()
if ($target.MainWindowHandle -ne 0 -and -not [OrbitExternalFullscreen]::IsFullscreen($target.MainWindowHandle)) {
  $shell.SendKeys('%{ENTER}')
}`
    : ''
  const script = `
$target = Get-Process -Id ${pid} -ErrorAction SilentlyContinue
if ($null -ne $target) {
  $shell = New-Object -ComObject WScript.Shell
  if (-not $shell.AppActivate($target.Id)) { exit 1 }
  ${fullscreenFallback}
  exit 0
}
exit 1`
  return new Promise(resolve => execFile(
    WINDOWS_POWERSHELL_PATH,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedPowerShell(script)],
    { windowsHide: true, encoding: 'utf8', timeout: 4000 },
    error => resolve(!error)
  ))
}

function nativeWindowHandle(window: BrowserWindow): bigint | null {
  if (process.platform !== 'win32' || window.isDestroyed()) return null
  const handle = window.getNativeWindowHandle()
  if (handle.length >= 8) return handle.readBigUInt64LE(0)
  if (handle.length >= 4) return BigInt(handle.readUInt32LE(0))
  return null
}

export function activateOrbitWindow(window: BrowserWindow): Promise<void> {
  const handle = nativeWindowHandle(window)
  if (handle === null || handle <= 0n) return Promise.resolve()

  // BrowserWindow.focus() alone is best-effort on Windows. In particular,
  // Steam can remain the foreground owner after its game child exits. Attach
  // this helper's input queue to both windows before activating ORBIT so the
  // focus hand-off is accepted instead of merely flashing the taskbar entry.
  const script = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class OrbitWindowActivation {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, IntPtr processId);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint attach, uint attachTo, bool value);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hWnd, int command);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern IntPtr SetFocus(IntPtr hWnd);

  public static bool Activate(IntPtr target) {
    IntPtr foreground = GetForegroundWindow();
    uint currentThread = GetCurrentThreadId();
    uint foregroundThread = GetWindowThreadProcessId(foreground, IntPtr.Zero);
    uint targetThread = GetWindowThreadProcessId(target, IntPtr.Zero);
    bool foregroundAttached = foregroundThread != 0 && foregroundThread != currentThread &&
      AttachThreadInput(currentThread, foregroundThread, true);
    bool targetAttached = targetThread != 0 && targetThread != currentThread &&
      AttachThreadInput(currentThread, targetThread, true);

    try {
      ShowWindowAsync(target, 9);
      BringWindowToTop(target);
      SetForegroundWindow(target);
      SetFocus(target);
      return GetForegroundWindow() == target;
    } finally {
      if (targetAttached) AttachThreadInput(currentThread, targetThread, false);
      if (foregroundAttached) AttachThreadInput(currentThread, foregroundThread, false);
    }
  }
}
'@

$target = [IntPtr]::new([Int64]${handle.toString()})
for ($attempt = 0; $attempt -lt 3; $attempt++) {
  if ([OrbitWindowActivation]::Activate($target)) { break }
  Start-Sleep -Milliseconds 120
}
`

  return new Promise((resolve) => {
    execFile(
      WINDOWS_POWERSHELL_PATH,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedPowerShell(script)],
      { windowsHide: true, encoding: 'utf8', timeout: 2_000 },
      () => resolve()
    )
  })
}


export type GuardedActivationResult = 'activated' | 'rejected' | 'error'

function powerShellUtf8Literal(value: string): string {
  return `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(value, 'utf8').toString('base64')}'))`
}

/**
 * Conditional activation for the post-session guard. The helper re-reads the
 * foreground immediately before each attempt and activates ORBIT only while the
 * sampled window (same HWND, owner PID and class) still holds it; ORBIT's window
 * is not touched before that check. The helper never changes the native z-order
 * style (no TOPMOST), so killing it can leave nothing behind. `signal` cancels a pending helper.
 */
export function activateOrbitWindowIfForeground(
  window: BrowserWindow, expected: ForegroundProcess, signal?: AbortSignal
): Promise<GuardedActivationResult> {
  return runGuardedActivation(window, expected, signal, false).then((result) => result === 'already' ? 'activated' : result)
}

/**
 * Orphan watch: the same guarded activation, allowed only while the sampled window is still
 * hidden or zero-sized at activation time. 'already' means ORBIT had the foreground before
 * the helper did anything, so the helper reclaimed nothing.
 */
export function activateOrbitWindowOverUnseen(
  window: BrowserWindow, expected: ForegroundProcess, signal?: AbortSignal
): Promise<GuardedActivationResult | 'already'> {
  return runGuardedActivation(window, expected, signal, true)
}

function runGuardedActivation(
  window: BrowserWindow, expected: ForegroundProcess, signal: AbortSignal | undefined, onlyIfUnseen: boolean
): Promise<GuardedActivationResult | 'already'> {
  const handle = nativeWindowHandle(window)
  if (handle === null || handle <= 0n || !/^\d+$/.test(expected.windowHandle) ||
    !Number.isSafeInteger(expected.pid) || expected.pid <= 0) return Promise.resolve('rejected')
  const script = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class OrbitGuardedActivation {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder name, int capacity);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint attach, uint attachTo, bool value);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hWnd, int command);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern IntPtr SetFocus(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out Rect rect);

  [StructLayout(LayoutKind.Sequential)]
  public struct Rect { public int Left, Top, Right, Bottom; }

  // A window nobody can see: hidden, or measured with no area. An unreadable size counts as seen.
  static bool Unseen(IntPtr window) {
    if (!IsWindowVisible(window)) return true;
    Rect rect;
    if (!GetWindowRect(window, out rect)) return false;
    return rect.Right - rect.Left <= 0 || rect.Bottom - rect.Top <= 0;
  }

  // 1: ORBIT is already in front; 0: the sampled window still holds the foreground; -1: anything else.
  public static int Check(IntPtr target, IntPtr expectedWindow, uint expectedOwner, string expectedClass, bool onlyIfUnseen) {
    IntPtr foreground = GetForegroundWindow();
    if (foreground == target) return 1;
    if (foreground == IntPtr.Zero || foreground != expectedWindow) return -1;
    uint owner;
    GetWindowThreadProcessId(foreground, out owner);
    if (owner != expectedOwner) return -1;
    StringBuilder name = new StringBuilder(256);
    GetClassName(foreground, name, name.Capacity);
    if (name.ToString() != expectedClass) return -1;
    return onlyIfUnseen && !Unseen(foreground) ? -1 : 0;
  }

  // The foreground is read once more here: nothing is attached or activated if it moved after Check,
  // or if the window became visible in between. 1: this call put ORBIT in front; 2: ORBIT was
  // already in front, nothing was done; 0: nothing was done or the activation did not take.
  public static int Activate(IntPtr target, IntPtr expectedWindow, bool onlyIfUnseen) {
    IntPtr foreground = GetForegroundWindow();
    if (foreground != expectedWindow) return foreground == target ? 2 : 0;
    if (onlyIfUnseen && !Unseen(foreground)) return 0;
    uint currentThread = GetCurrentThreadId();
    uint ignored;
    uint foregroundThread = GetWindowThreadProcessId(foreground, out ignored);
    uint targetThread = GetWindowThreadProcessId(target, out ignored);
    bool foregroundAttached = foregroundThread != 0 && foregroundThread != currentThread &&
      AttachThreadInput(currentThread, foregroundThread, true);
    bool targetAttached = targetThread != 0 && targetThread != currentThread &&
      AttachThreadInput(currentThread, targetThread, true);
    try {
      ShowWindowAsync(target, 9);
      BringWindowToTop(target);
      SetForegroundWindow(target);
      SetFocus(target);
      return GetForegroundWindow() == target ? 1 : 0;
    } finally {
      if (targetAttached) AttachThreadInput(currentThread, targetThread, false);
      if (foregroundAttached) AttachThreadInput(currentThread, foregroundThread, false);
    }
  }
}
'@

$target = [IntPtr]::new([Int64]${handle.toString()})
$expectedWindow = [IntPtr]::new([Int64]${expected.windowHandle})
$expectedPid = ${expected.pid}
$expectedClass = ${powerShellUtf8Literal(expected.className)}
$onlyIfUnseen = $${onlyIfUnseen ? 'true' : 'false'}
for ($attempt = 0; $attempt -lt 3; $attempt++) {
  $state = [OrbitGuardedActivation]::Check($target, $expectedWindow, [uint32]$expectedPid, $expectedClass, $onlyIfUnseen)
  if ($state -eq 1) { [Console]::Out.Write('ORBIT_ACTIVATED_ALREADY'); exit 0 }
  if ($state -lt 0) { [Console]::Out.Write('ORBIT_REJECTED'); exit 0 }
  $done = [OrbitGuardedActivation]::Activate($target, $expectedWindow, $onlyIfUnseen)
  if ($done -eq 2) { [Console]::Out.Write('ORBIT_ACTIVATED_ALREADY'); exit 0 }
  if ($done -eq 1) { [Console]::Out.Write('ORBIT_ACTIVATED'); exit 0 }
  Start-Sleep -Milliseconds 120
}
[Console]::Out.Write('ORBIT_FAILED')
`

  return new Promise((resolve) => {
    execFile(
      WINDOWS_POWERSHELL_PATH,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedPowerShell(script)],
      { windowsHide: true, encoding: 'utf8', timeout: 2_000, maxBuffer: 1_024, signal },
      (error, stdout) => {
        if (error) {
          if (error.name !== 'AbortError') console.warn('[return-guard] native activation failed:', error.message)
          resolve('error')
          return
        }
        const output = String(stdout)
        resolve(output.includes('ORBIT_ACTIVATED_ALREADY') ? 'already'
          : output.includes('ORBIT_ACTIVATED') ? 'activated' : output.includes('ORBIT_REJECTED') ? 'rejected' : 'error')
      }
    )
  })
}

/**
 * Provider-neutral session detection for store and third-party hand-offs.
 * A snapshot taken before launch prevents existing clients from being mistaken
 * for the game. The monitor then combines install paths, process ancestry,
 * provider IDs and visible top-level windows, while launcher/helper processes
 * are explicitly excluded from the game lifetime.
 */
export class GameSessionManager extends EventEmitter {
  private status: GameLaunchStatus = { phase: 'idle' }
  private closeRoot?: { pid: number; created: number }
  private recoveryOpen = false
  // A delayed provider handoff can generate play history without taking the foreground session.
  private readonly dismissedHandoffs = new Map<string, {
    game: LibraryGame
    dispatchedAt: number
    detectedAt?: number
    missingSince?: number
    candidateSince?: number
    pids: number[]
  }>()
  private closeInFlight = false
  private closeRequested = false

  private trace(event: string, detail = '', failed = false): void {
    const elapsed = Date.now() - (this.status.requestedAt ?? this.status.startedAt ?? Date.now())
    void diagnosticLog.write(failed ? 'warn' : 'info',
      `[session] ${event} session=${this.activeToken} provider=${this.activeGame?.provider ?? this.status.provider ?? 'none'} elapsedMs=${Math.max(0, elapsed)} ${detail}`.trim())
  }

  private activeToken = 0
  private returnFocusGuard: ReturnFocusGuard | null = null
  private externalOpensInFlight = 0
  private readonly orphanForegroundWatch: OrphanForegroundWatch
  private sampler: WindowsProcessSampler | null = null
  private launchTargetRevealed = false
  private pendingLaunchDelay: PendingLaunchDelay | null = null
  private activeGame: LibraryGame | null = null
  private readonly steamActivityReader = new SteamGameActivityReader()
  /** undefined until first needed; null when Steam is not installed. */
  private steamInstallPath: string | null | undefined
  private readonly geForceNowActivityReader = new GeForceNowGameActivityReader()
  private geForceNowLaunchIntent: {
    game: LibraryGame
    match: GeForceNowLibraryMatch
    expiresAt: number
  } | undefined
  private geForceNowSessionIdentity: {
    game: LibraryGame
    match: GeForceNowLibraryMatch
  } | undefined
  private providerPresenceTimer: ReturnType<typeof setTimeout> | null = null
  private providerLivenessTimer: ReturnType<typeof setInterval> | null = null
  private providerSamplerStartedAt = 0
  private providerPresenceSampler: WindowsProcessSampler | null = null
  private providerPresenceDisposed = false
  private providerAttachedGameId: string | undefined
  private providerPresenceMissingSince: number | undefined
  private providerPresenceCandidateKey: string | undefined
  private providerPresenceCandidateSince: number | undefined
  private readonly providerAttachedProcessIds = new Set<number>()
  private providerReturnInFlight = false
  private readonly suppressedProviderGameIds = new Set<string>()
  /** Pid de la ventana de RetroArch para devolverle el foco al reanudar. */
  private runningGamePid: number | undefined

  constructor(
    private readonly mainWindow: BrowserWindow,
    private readonly callbacks: GameSessionCallbacks = {}
  ) {
    super()
    this.orphanForegroundWatch = new OrphanForegroundWatch({
      window: mainWindow,
      sessionIdle: () => this.status.phase === 'idle',
      busy: () => this.externalOpensInFlight > 0 ||
        Boolean(this.returnFocusGuard && !this.returnFocusGuard.outcome && this.returnFocusGuard.token === this.activeToken),
      readForeground: readForegroundProcess,
      activate: (owner, signal) => activateOrbitWindowOverUnseen(this.mainWindow, owner, signal),
      trace: (event, detail, failed) => this.trace(event, detail, failed),
      orbitProcessId: process.pid
    })
    // Windows only: an invisible vendor dialog can keep the foreground after boot (measured on the Ally).
    if (process.platform === 'win32') this.orphanForegroundWatch.start()
    if (callbacks.getLibraryGames) {
      this.ensureProviderPresenceSampler()
      this.scheduleProviderPresencePoll()
      this.providerLivenessTimer = setInterval(
        () => this.checkProviderAttachedProcessLiveness(),
        PROVIDER_LIVENESS_POLL_MS
      )
      this.providerLivenessTimer.unref()
    }
  }

  getStatus(): GameLaunchStatus {
    const game = this.activeGame
    return {
      ...this.status,
      waitingForWindow: this.status.phase === 'running' && Boolean(this.sampler) && !this.runningGamePid,
      recoveryId: this.recoveryOpen ? this.activeToken : undefined,
      canCloseGame: this.recoveryOpen && Boolean(this.closeRoot),
      // El renderer usa esto para no pintar el menú en un emulador suelto.
      retroArchSession: isRetroArchPauseSession({
        phase: this.status.phase,
        provider: game?.provider,
        emulatorId: game?.retro?.emulatorId
      })
    }
  }

  /** Any launch or session in progress: cancelable splash, provider wait, GeForce NOW, running. */
  hasActiveLaunch(): boolean {
    return this.status.phase !== 'idle'
  }

  /** Sesión confirmada de RetroArch, no un emulador independiente. */
  isRetroArchSession(): boolean {
    return this.getStatus().retroArchSession === true
  }

  /**
   * Devuelve el foco a la ventana del juego. En macOS no hay API de
   * ventana de Windows, así que responde false sin minimizar el launcher.
   */
  async returnToRunningGame(): Promise<boolean> {
    if (!this.isRetroArchSession()) return false
    const pid = this.runningGamePid
    if (!pid || process.platform !== 'win32') return false
    const focused = await activateExternalProcessWindow(pid)
    if (!focused) {
      console.warn('[retro-pause-menu] no se pudo activar la ventana de RetroArch')
      return false
    }
    this.releaseLaunchShield(true)
    return true
  }

  expectGeForceNowGame(game: LibraryGame, match: GeForceNowLibraryMatch): () => void {
    if (this.providerPresenceDisposed) throw new Error('Game session manager is closed')
    const cloudHandoff = this.status.phase === 'launching' &&
      this.status.trackingMethod === 'geforce-now-window' &&
      this.status.gameId === game.id && !this.status.cancelableUntil
    if (this.status.phase !== 'idle' && !cloudHandoff) {
      throw new Error('A game session is already active')
    }
    const intent = { game, match, expiresAt: Date.now() + 30 * 60_000 }
    this.geForceNowLaunchIntent = intent
    return () => {
      if (this.geForceNowLaunchIntent === intent) this.geForceNowLaunchIntent = undefined
    }
  }

  async startGeForceNow(game: LibraryGame, launch: () => Promise<void>): Promise<void> {
    if (this.status.phase !== 'idle') throw new Error('A game session is already active')
    const token = ++this.activeToken
    const requestedAt = Date.now()
    const cancelableUntil = requestedAt + GAME_LAUNCH_CANCEL_WINDOW_MS
    this.activeGame = game
    this.launchTargetRevealed = false
    this.update({
      phase: 'launching', gameId: game.id, gameName: game.name, provider: game.provider,
      trackingMethod: 'geforce-now-window', requestedAt, cancelableUntil
    })
    this.maintainLaunchShield(token)
    const shouldLaunch = await this.waitForLaunchWindow(token, cancelableUntil)
    if (!shouldLaunch || token !== this.activeToken) return
    this.update({ ...this.status, startedAt: Date.now(), cancelableUntil: undefined })
    try {
      await launch()
      this.trace('launcher-handoff', 'target=geforce-now')
    } catch (error) {
      await this.fail(token, error instanceof Error ? error.message : 'Launch failed', 'launch-rejected')
      return
    }
    if (token !== this.activeToken) return
    this.releaseLaunchShield(false)
    // NVIDIA handles its login/queue. Only a confirmed stream becomes a played
    // session; the existing provider monitor owns running, return and history.
    this.update({ phase: 'idle' })
    this.scheduleProviderPresencePoll(0)
  }

  openRecovery(focused = true): boolean {
    if (process.platform !== 'win32' || !settingsStore.store.consoleRecoveryEnabled ||
      !['launching', 'running'].includes(this.status.phase)) return false
    this.recoveryOpen = true
    this.trace(focused ? 'launcher-restored' : 'recovery-pending-focus', 'method=controller', !focused)
    this.update(this.status)
    return true
  }

  async closeOwnedGame(recoveryId: number): Promise<boolean> {
    const root = this.closeRoot
    if (!root || this.closeInFlight || !this.recoveryOpen || recoveryId !== this.activeToken ||
        this.status.phase !== 'running' || process.platform !== 'win32' ||
        !settingsStore.store.consoleRecoveryEnabled) return false
    this.closeInFlight = true
    const script = `
$ErrorActionPreference = 'Stop'
$p = Get-Process -Id ${root.pid}
try {
  $null = $p.Handle
  if ([DateTimeOffset]::new($p.StartTime).ToUnixTimeMilliseconds() -ne ${root.created} -or $p.HasExited) { exit 1 }
  & "$env:SystemRoot\\System32\\taskkill.exe" /PID ${root.pid} /T /F
  if ($LASTEXITCODE -ne 0 -or -not $p.WaitForExit(1500)) { exit 1 }
  exit 0
} finally { $p.Dispose() }`
    const ok = await new Promise<boolean>(resolve => execFile(WINDOWS_POWERSHELL_PATH,
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedPowerShell(script)],
      { windowsHide: true, timeout: 6000 }, error => resolve(!error)))
    if (recoveryId !== this.activeToken) return ok
    this.closeInFlight = false
    if (ok) this.closeRequested = true
    this.trace(ok ? 'close-requested' : 'close-failed', `pid=${root.pid}`, !ok)
    return ok
  }

  async revealLauncher(): Promise<boolean> {
    const { provider, phase, cancelableUntil } = this.status
    if (!provider || !['launching', 'running'].includes(phase) || cancelableUntil) return false
    const rows = (this.sampler ?? this.providerPresenceSampler)?.getLatest().processes ?? []
    // A store may start a second client (e.g. Steam -> EA) for login or consent.
    const secondary = rows.find(row => {
      const family = launcherFamily(row)
      return family && family !== provider && EXPECTED_LAUNCHER_FAMILIES[provider].has(family) &&
        (row.StartedAt ?? 0) >= (this.status.startedAt ?? Infinity) && hasVisibleWindow(row)
    })
    const launcher = secondary ?? rows.find(row => launcherFamily(row) === provider && hasVisibleWindow(row)) ??
      rows.find(row => {
        const family = launcherFamily(row)
        return family && EXPECTED_LAUNCHER_FAMILIES[provider].has(family) && hasVisibleWindow(row)
      }) ?? rows.find(row => launcherFamily(row) === provider && isLauncherRootProcess(row))
    const pid = phase === 'running' && !this.recoveryOpen ? this.runningGamePid : undefined
    const target = pid ?? (launcher && processId(launcher))
    const token = this.activeToken
    if (!target) {
      this.trace('launcher-unavailable', '', true)
      return false
    }
    this.launchTargetRevealed = true
    this.releaseLaunchShield(true)
    const focused = await activateExternalProcessWindow(target, 1500)
    if (token !== this.activeToken) return false
    this.trace(focused ? 'foreground-given' : 'foreground-failed', `target=launcher pid=${target}`, !focused)
    if (!focused && this.mainWindow.isMinimized() && (!this.runningGamePid || this.recoveryOpen)) await this.focusOrbit(token)
    return focused
  }

  async resumeRecoveredGame(): Promise<boolean> {
    if (!this.runningGamePid || !this.recoveryOpen || this.status.phase !== 'running') return false
    this.releaseLaunchShield(true)
    const token = this.activeToken
    const ok = await activateExternalProcessWindow(this.runningGamePid, 1000)
    if (token !== this.activeToken) return false
    if (ok) {
      this.recoveryOpen = false
      this.update(this.status)
    } else {
      this.trace('foreground-failed', 'target=resume', true)
      await this.focusOrbit(token)
    }
    return ok
  }

  cancelPendingLaunch(): boolean {
    if (this.status.phase === 'launching' && this.status.providerWait && !this.runningGamePid) {
      if (this.activeGame) this.dismissedHandoffs.set(this.activeGame.id, {
        game: this.activeGame, dispatchedAt: this.status.startedAt ?? Date.now(), pids: []
      })
      this.trace('launch-wait-dismissed')
      ++this.activeToken
      this.sampler?.stop()
      this.sampler = null
      this.releaseLaunchShield(false)
      this.update({ phase: 'idle' })
      return true
    }
    const pending = this.pendingLaunchDelay
    const cancelableUntil = this.status.cancelableUntil
    if (
      !pending ||
      pending.token !== this.activeToken ||
      this.status.phase !== 'launching' ||
      !cancelableUntil ||
      !launchInputReady(this.status.requestedAt, Date.now()) ||
      Date.now() >= cancelableUntil
    ) {
      return false
    }

    const token = pending.token
    this.settlePendingLaunchDelay(token, false)
    this.sampler?.stop()
    this.sampler = null
    this.releaseLaunchShield(false)
    this.update({ phase: 'idle' })
    this.activeToken++
    return true
  }

  async stopTracking(): Promise<boolean> {
    const status = this.getStatus()
    const game = this.activeGame
    if (
      status.phase !== 'running' ||
      !game ||
      !status.startedAt ||
      !status.detectedAt
    ) {
      return false
    }

    // Invalidate the monitor before its next process snapshot. This stops only
    // ORBIT's bookkeeping; the game and its launcher remain untouched.
    const token = ++this.activeToken
    this.suppressedProviderGameIds.add(game.id)
    this.sampler?.stop()
    this.sampler = null
    this.releaseLaunchShield(false)

    const endedAt = Date.now()
    const completedSession = {
      detectedAt: status.detectedAt,
      endedAt,
      durationSeconds: Math.max(1, Math.round((endedAt - status.detectedAt) / 1_000))
    }
    this.update({
      phase: 'returning',
      gameId: game.id,
      gameName: game.name,
      provider: game.provider,
      startedAt: status.startedAt,
      detectedAt: status.detectedAt,
      endedAt,
      sessionDurationSeconds: completedSession.durationSeconds,
      trackingMethod: status.trackingMethod,
      trackingFallbackIndex: status.trackingFallbackIndex,
      returnTask: 'tracking-stopped'
    })
    await this.restoreOrbitAfterSession(token)
    try {
      const result = await this.callbacks.onSessionCompleted?.(game, completedSession)
      if (token === this.activeToken) {
        this.update({
          ...this.status,
          sessionDurationSeconds: completedSession.durationSeconds,
          totalPlaytimeSeconds: result?.totalPlaytimeSeconds
        })
      }
    } catch {
      // The manual escape hatch must still release the UI if persistence fails.
    }

    await wait(RETURN_SPLASH_MS)
    if (token === this.activeToken) {
      this.update({ phase: 'idle' })
      this.armReturnFocusGuard(token)
    }
    return true
  }

  async start(game: LibraryGame): Promise<void> {
    if (this.status.phase !== 'idle') throw new Error('A game session is already active')

    if (this.dismissedHandoffs.get(game.id)?.detectedAt) throw new Error('A game session is already active')
    const token = ++this.activeToken
    this.activeGame = game
    if (isRestoreInProgress(game.id)) {
      await this.fail(token, t('saveRestoreLaunchBlocked'), 'restore-in-progress', game)
      return
    }
    this.dismissedHandoffs.delete(game.id)
    const requestedAt = Date.now()
    const cancelableUntil = requestedAt + GAME_LAUNCH_CANCEL_WINDOW_MS
    this.launchTargetRevealed = false
    this.update({
      phase: 'launching',
      gameId: game.id,
      gameName: game.name,
      provider: game.provider,
      requestedAt,
      cancelableUntil
    })
    this.maintainLaunchShield(token)

    const sampler = this.takeProviderPresenceSampler() ?? new WindowsProcessSampler()
    this.sampler = sampler
    let baseline: ProcessSnapshot | undefined
    let monitorFailureMessage = 'Game process monitor did not provide an initial snapshot'
    let baselineAttempt: Promise<{ snapshot?: ProcessSnapshot; error?: unknown }>
    try {
      sampler.start()
      baselineAttempt = sampler
        .waitForNext(0, BASELINE_TIMEOUT_MS)
        .then((snapshot) => ({ snapshot }), (error: unknown) => ({ error }))
    } catch (error) {
      baselineAttempt = Promise.resolve({ error })
    }

    const [baselineResult, shouldLaunch] = await Promise.all([
      baselineAttempt,
      this.waitForLaunchWindow(token, cancelableUntil)
    ])
    if (!shouldLaunch || token !== this.activeToken) return
    if (baselineResult.snapshot) {
      const latestBaseline = sampler.getLatest()
      const candidateBaseline =
        latestBaseline.sequence > baselineResult.snapshot.sequence
          ? latestBaseline
          : baselineResult.snapshot
      if (candidateBaseline.sequence > 0) baseline = candidateBaseline
    }
    if (!baseline) {
      if (baselineResult.error instanceof Error) {
        monitorFailureMessage = baselineResult.error.message
      }
      // Process tracking improves automatic focus return and playtime, but it
      // must never be a prerequisite for dispatching a game. This also keeps
      // launches working when PowerShell/WMI is restricted by local policy.
      sampler.stop()
      if (this.sampler === sampler) this.sampler = null
    }

    if (token !== this.activeToken) return
    const startedAt = Date.now()
    this.update({
      phase: 'launching',
      gameId: game.id,
      gameName: game.name,
      provider: game.provider,
      requestedAt,
      startedAt
    })
    const steamProgress = await this.primeSteamLaunchProgress(game, startedAt)

    const directlySpawnedGamePids = new Set<number>()
    let ensureFullscreenWithHotkey = false
    try {
      if (token !== this.activeToken) return
      const profileReady = (await this.callbacks.beforeLocalLaunch?.(game)) ?? true
      if (token !== this.activeToken) return
      if (!profileReady) {
        sampler.stop()
        if (this.sampler === sampler) this.sampler = null
        this.releaseLaunchShield(false)
        this.update({ phase: 'idle' })
        return
      }
      const companionSession = await this.startCompanions(game)
      if (token !== this.activeToken) {
        this.stopCompanions(companionSession)
        return
      }
      const receipt = await launchGame(game, () => {
        if (token !== this.activeToken) return
        this.trace('system-consent-requested')
        this.releaseLaunchShield(false)
      })
      this.trace('launcher-handoff')
      if (token !== this.activeToken) return
      if (receipt.spawnedGamePid) directlySpawnedGamePids.add(receipt.spawnedGamePid)
      // Guardamos el pid desde el arranque por si el handoff todavía no vio la ventana.
      if (
        receipt.spawnedGamePid &&
        game.provider === 'retro' &&
        game.retro?.emulatorId === 'retroarch'
      ) {
        this.runningGamePid = receipt.spawnedGamePid
      }
      ensureFullscreenWithHotkey = receipt.ensureFullscreenWithHotkey === true
    } catch (error) {
      sampler.stop()
      if (this.sampler === sampler) this.sampler = null
      await this.fail(
        token,
        error instanceof Error ? error.message : 'Launch failed',
        'launch-rejected'
      )
      return
    }

    if (!baseline) {
      void this.fail(token, monitorFailureMessage, 'monitor-unavailable')
      return
    }

    // The provider-neutral launch shield keeps this in-app splash in front while
    // Steam/Epic/Xbox/EA/Ubisoft hand off. The monitor releases it only for the
    // detected game's own visible process (or the explicit timeout/Y fallback).
    void this.monitor(
      token,
      game,
      startedAt,
      sampler,
      baseline,
      directlySpawnedGamePids,
      ensureFullscreenWithHotkey,
      steamProgress
    )
  }

  /** Starts following Steam's own logs before the hand-off so no line is missed. */
  private async primeSteamLaunchProgress(
    game: LibraryGame,
    startedAt: number
  ): Promise<SteamLaunchProgressMonitor | undefined> {
    if (!shouldTrackSteamLaunchProgress(process.platform, game.provider, game.appId)) return undefined
    if (this.steamInstallPath === undefined) this.steamInstallPath = getSteamInstallPath()
    if (!this.steamInstallPath || !game.appId) return undefined
    const monitor = new SteamLaunchProgressMonitor(
      this.steamInstallPath,
      game.appId,
      startedAt,
      (detail) => this.trace('steam-progress-unavailable', detail, true)
    )
    await monitor.prime()
    return monitor
  }

  /** Fresh Steam progress extends the not-started window and names the stage. */
  private async followSteamLaunchProgress(
    token: number,
    progress: SteamLaunchProgressMonitor,
    startupTracker: LaunchStartupTracker,
    now: number
  ): Promise<void> {
    const reading = await progress.poll(now)
    if (reading.progressAt !== undefined) startupTracker.noteProviderProgress(reading.progressAt)
    if (
      token !== this.activeToken ||
      this.status.phase !== 'launching' ||
      !reading.stage ||
      this.status.steamStage === reading.stage
    ) return
    this.trace('steam-progress', `stage=${reading.stage} task=${reading.state.task ?? 'none'}`)
    this.update({ ...this.status, steamStage: reading.stage })
  }

  private async monitor(
    token: number,
    game: LibraryGame,
    startedAt: number,
    sampler: WindowsProcessSampler,
    baseline: ProcessSnapshot,
    directlySpawnedGamePids: Set<number>,
    ensureFullscreenWithHotkey: boolean,
    steamProgress?: SteamLaunchProgressMonitor
  ): Promise<void> {
    const baselineByPid = new Map(
      baseline.processes.map((candidate) => [processId(candidate), candidate] as const)
    )
    const baselineLauncherFamilies = new Set<LauncherFamily>(
      baseline.processes
        .filter(isLauncherRootProcess)
        .map(launcherFamily)
        .filter((family): family is LauncherFamily => Boolean(family))
    )
    const ownedLauncherFamilies = new Set<LauncherFamily>()
    const trackedPids = new Set<number>()
    const providerReportedGamePids = new Set<number>()
    const trackedProcessKeysByPid = new Map<number, string>()
    const primaryProcessKeys = new Set<string>()
    const candidateSeenAt = new Map<string, number>()
    const startupTracker = new LaunchStartupTracker(startedAt, game.provider)
    if (directlySpawnedGamePids.size > 0) startupTracker.noteCandidateSeen()
    const observedDirectGamePids = new Set<number>()
    let sequence = baseline.sequence
    let lastFreshSnapshotAt = Date.now()
    let detectedAt: number | undefined
    let primaryStableSince: number | undefined
    let activeTrackingMethod: GameTrackingMethod | undefined
    let activeTrackingFallbackIndex: number | undefined
    let sessionConfirmed = false
    let gameFocusHandedOff = false
    let missingSince: number | undefined
    let lastProcesses = baseline.processes

    try {
      while (token === this.activeToken) {
        const snapshot = await sampler.waitForNext(sequence, SNAPSHOT_TIMEOUT_MS)
        const now = Date.now()

        if (token !== this.activeToken) return
        if (!gameFocusHandedOff && !this.launchTargetRevealed && !this.recoveryOpen) {
          if (now - startedAt < LAUNCH_SHIELD_TIMEOUT_MS) this.maintainLaunchShield(token)
          else if (!this.status.providerWait) this.update({ ...this.status, providerWait: true })
        }
        if (snapshot.sequence <= sequence) {
          if (now - lastFreshSnapshotAt >= PROCESS_STALL_TIMEOUT_MS) {
            await this.fail(
              token,
              'Game process monitor stopped responding',
              'monitor-unavailable'
            )
            return
          }
          continue
        }
        sequence = snapshot.sequence
        lastFreshSnapshotAt = now
        const previousProcesses = lastProcesses
        lastProcesses = snapshot.processes
        const processesByPid = new Map(
          lastProcesses.map((candidate) => [processId(candidate), candidate] as const)
        )
        const ancestryProcessesByPid = new Map(
          previousProcesses.map((candidate) => [processId(candidate), candidate] as const)
        )
        for (const [pid, process] of processesByPid) ancestryProcessesByPid.set(pid, process)
        providerReportedGamePids.clear()
        if (game.provider === 'steam' && game.appId) {
          const activeSteamPids = await this.steamActivityReader.getActiveProcessIds(game.appId)
          for (const pid of activeSteamPids) {
            if (processesByPid.has(pid)) providerReportedGamePids.add(pid)
          }
        }
        if (token !== this.activeToken) return
        for (const pid of directlySpawnedGamePids) {
          if (processesByPid.has(pid)) observedDirectGamePids.add(pid)
          else if (observedDirectGamePids.has(pid)) directlySpawnedGamePids.delete(pid)
        }

        for (const candidate of lastProcesses) {
          if (!isLauncherRootProcess(candidate)) continue
          const family = launcherFamily(candidate)
          if (family && EXPECTED_LAUNCHER_FAMILIES[game.provider].has(family) &&
              !baselineLauncherFamilies.has(family)) ownedLauncherFamilies.add(family)
        }

        const candidates = lastProcesses
          .map((candidate) =>
            scoreGameProcess(
              candidate,
              game,
              baselineByPid,
              ancestryProcessesByPid,
              trackedPids,
              directlySpawnedGamePids,
              providerReportedGamePids
            )
          )
          .filter((candidate): candidate is ScoredProcess => Boolean(candidate))
          .sort((left, right) => right.score - left.score)

        if (!detectedAt) {
          if (steamProgress) {
            await this.followSteamLaunchProgress(token, steamProgress, startupTracker, now)
            if (token !== this.activeToken) return
          }
          const currentCandidateKeys = new Set(candidates.map((candidate) => candidate.key))
          for (const key of candidateSeenAt.keys()) {
            if (!currentCandidateKeys.has(key)) candidateSeenAt.delete(key)
          }

          const best = candidates[0]
          if (best) {
            startupTracker.noteCandidateSeen()
            const seenAt = candidateSeenAt.get(best.key) ?? now
            candidateSeenAt.set(best.key, seenAt)
            if (now - seenAt >= GAME_PROCESS_CANDIDATE_STABILITY_MS) {
              startupTracker.noteCandidateStabilized()
              detectedAt = seenAt
              primaryStableSince = now
              activeTrackingMethod = best.trackingMethod
              activeTrackingFallbackIndex = best.trackingFallbackIndex
              sessionConfirmed = false
              this.trace('process-detected', `pid=${best.pid} exe=${executableHintName(best.process.Name) || 'unknown'} method=${best.trackingMethod}`)
              trackedPids.add(best.pid)
              trackedProcessKeysByPid.set(best.pid, best.key)
              primaryProcessKeys.add(best.key)
              missingSince = undefined
              if (best.visible) {
                this.handoffToGame(token, best.pid, ensureFullscreenWithHotkey)
                gameFocusHandedOff = true
              }
              continue
            }

            const failureReason = startupTracker.failureReason(now, seenAt)
            if (failureReason) {
              await this.fail(
                token,
                failureReason === 'startup-ended'
                  ? 'Game process exited before startup completed'
                  : 'No game process was detected',
                failureReason
              )
              return
            }
          } else {
            candidateSeenAt.clear()
            startupTracker.noteCandidateMissing(now)
            const failureReason = startupTracker.failureReason(now)
            if (failureReason) {
              await this.fail(
                token,
                failureReason === 'startup-ended'
                  ? 'Game process exited before startup completed'
                  : 'No game process was detected',
                failureReason
              )
              return
            }
          }

          continue
        }

        // Once a process is identified, PID + executable identity is the life
        // signal. Re-scoring it on every snapshot could falsely end a running
        // game after its launcher parent or window disappears.
        const activePrimaryByPid = new Map<number, ScoredProcess>()
        for (const process of lastProcesses) {
          const pid = processId(process)
          const key = processKey(process)
          const expectedKey = trackedProcessKeysByPid.get(pid)
          const pinnedProcess = Boolean(expectedKey && key === expectedKey)
          const sameExecutableSuccessor = Boolean(
            !expectedKey &&
              key.includes('\\') &&
              primaryProcessKeys.has(key) &&
              !baselineInstance(process, baselineByPid) &&
              processName(process).endsWith('.exe') &&
              !launcherFamily(process) &&
              !SYSTEM_PROCESSES.has(processName(process)) &&
              !NON_GAME_PROCESS.test(processName(process))
          )
          if (!pinnedProcess && !sameExecutableSuccessor) continue
          activePrimaryByPid.set(pid, {
            process,
            pid,
            key,
            score: Number.MAX_SAFE_INTEGER,
            visible: hasVisibleWindow(process),
            trackingMethod: activeTrackingMethod ?? 'executable',
            trackingFallbackIndex: activeTrackingFallbackIndex ?? 0
          })
        }

        for (const candidate of candidates) {
          if (activePrimaryByPid.has(candidate.pid)) continue
          if (primaryProcessKeys.has(candidate.key)) {
            activePrimaryByPid.set(candidate.pid, candidate)
            continue
          }
          const inherited = ancestorPidMatches(
            candidate.process,
            ancestryProcessesByPid,
            trackedPids
          )
          if (inherited) {
            primaryProcessKeys.add(candidate.key)
            activePrimaryByPid.set(candidate.pid, candidate)
            continue
          }
          if (missingSince) {
            primaryProcessKeys.add(candidate.key)
            activePrimaryByPid.set(candidate.pid, candidate)
          }
        }
        const activePrimary = [...activePrimaryByPid.values()]

        trackedPids.clear()
        trackedProcessKeysByPid.clear()
        for (const candidate of activePrimary) {
          trackedPids.add(candidate.pid)
          trackedProcessKeysByPid.set(candidate.pid, candidate.key)
        }

        const previousRoot = this.closeRoot
        // A provider may report both the game and its child; the scorer may pin the child first.
        const potentialRoots = new Map(candidates.map(candidate => [candidate.pid, candidate]))
        for (const candidate of activePrimary) potentialRoots.set(candidate.pid, candidate)
        const owned = [...potentialRoots.values()].filter(candidate => {
          const created = candidate.process.StartedAt ?? 0
          return (candidate.pid === previousRoot?.pid && created === previousRoot.created) ||
            ownsSessionRoot({
              pid: candidate.pid, created, dispatch: startedAt,
              inBaseline: baselineInstance(candidate.process, baselineByPid),
              direct: directlySpawnedGamePids.has(candidate.pid),
              providerReported: providerReportedGamePids.has(candidate.pid),
              exactPath: Boolean(candidate.process.ExecutablePath) &&
                normalizedPath(candidate.process.ExecutablePath) === expectedExecutablePath(game)
            })
        }).map(candidate => ({ pid: candidate.pid, created: candidate.process.StartedAt! }))
        this.closeRoot = highestOwnedRoot(owned, processesByPid, previousRoot)
        if (this.recoveryOpen && (previousRoot?.pid !== this.closeRoot?.pid ||
            previousRoot?.created !== this.closeRoot?.created)) this.update(this.status)

        if (activePrimary.length > 0) {
          if (!gameFocusHandedOff) {
            const visibleGame = activePrimary.find((candidate) => candidate.visible)
            if (visibleGame) {
              this.handoffToGame(token, visibleGame.pid, ensureFullscreenWithHotkey)
              gameFocusHandedOff = true
            }
          }
          primaryStableSince ??= now
          const confirmationMs =
            activeTrackingMethod === 'provider-handoff' ? GAME_CONFIRMATION_MS : 0
          if (now - primaryStableSince >= confirmationMs && !sessionConfirmed) {
            sessionConfirmed = true
            directlySpawnedGamePids.clear()
            this.update({
              phase: 'running',
              gameId: game.id,
              gameName: game.name,
              provider: game.provider,
              requestedAt: this.status.requestedAt,
              startedAt,
              detectedAt,
              trackingMethod: activeTrackingMethod,
              trackingFallbackIndex: activeTrackingFallbackIndex
            })
            try {
              await this.callbacks.onGameConfirmed?.(game, detectedAt)
            } catch {
              // Recency persistence must never break session monitoring.
            }
          }
          missingSince = undefined
        } else {
          if (!sessionConfirmed) {
            // Short-lived launch shims (EA/Ubisoft/Xbox bootstrap processes,
            // anti-cheat hand-offs, etc.) are provisional. Losing one returns
            // to launch detection, but the startup tracker keeps a bounded
            // hand-off grace instead of restarting the full wait.
            startupTracker.noteCandidateMissing(now)
            this.runningGamePid = undefined
            this.closeRoot = undefined
            detectedAt = undefined
            primaryStableSince = undefined
            activeTrackingMethod = undefined
            activeTrackingFallbackIndex = undefined
            gameFocusHandedOff = false
            missingSince = undefined
            trackedPids.clear()
            trackedProcessKeysByPid.clear()
            primaryProcessKeys.clear()
            candidateSeenAt.clear()
            this.update({
              phase: 'launching',
              gameId: game.id,
              gameName: game.name,
              provider: game.provider,
              requestedAt: this.status.requestedAt,
              startedAt
            })
            if (!this.launchTargetRevealed && now - startedAt < LAUNCH_SHIELD_TIMEOUT_MS) {
              this.maintainLaunchShield(token)
            }
            continue
          }
          missingSince ??= now
          const exitGrace =
            now - detectedAt < EARLY_SESSION_WINDOW_MS
              ? Math.max(EARLY_HANDOFF_GRACE_MS, provisionalHandoffGraceMs(game.provider))
              : PROCESS_EXIT_GRACE_MS
          if (now - missingSince >= exitGrace) {
            await this.returnToOrbit(
              token,
              game,
              startedAt,
              detectedAt,
              missingSince,
              lastProcesses,
              ownedLauncherFamilies
            )
            return
          }
        }
      }
    } catch (error) {
      if (token === this.activeToken) {
        await this.fail(
          token,
          error instanceof Error ? error.message : 'Game process monitor unavailable',
          'monitor-unavailable'
        )
      }
    } finally {
      sampler.stop()
      if (this.sampler === sampler) this.sampler = null
    }
  }

  finalizeForShutdown(): { gameId: string; durationSeconds: number; endedAt: number } | null {
    const status = this.getStatus()
    const endedAt = status.endedAt ?? Date.now()
    const durationSeconds =
      status.sessionDurationSeconds ??
      (status.detectedAt ? Math.max(1, Math.round((endedAt - status.detectedAt) / 1_000)) : 0)
    const completed =
      Boolean(status.gameId && status.detectedAt) &&
      (status.phase === 'running' || status.phase === 'returning') &&
      durationSeconds * 1_000 >= GAME_CONFIRMATION_MS
        ? { gameId: status.gameId as string, durationSeconds, endedAt }
        : null

    const token = this.activeToken
    if (status.phase !== 'idle') this.trace('session-ended', 'reason=shutdown')
    this.activeToken++
    this.cancelReturnFocusActivation()
    this.orphanForegroundWatch.dispose()
    this.providerPresenceDisposed = true
    if (this.providerPresenceTimer) clearTimeout(this.providerPresenceTimer)
    this.providerPresenceTimer = null
    if (this.providerLivenessTimer) clearInterval(this.providerLivenessTimer)
    this.providerLivenessTimer = null
    this.providerPresenceSampler?.stop()
    this.providerPresenceSampler = null
    this.settlePendingLaunchDelay(token, false)
    this.sampler?.stop()
    this.sampler = null
    this.releaseLaunchShield(false)
    this.activeGame = null
    this.geForceNowLaunchIntent = undefined
    this.geForceNowSessionIdentity = undefined
    this.callbacks.restoreLaunchProfile?.()
    this.stopCompanions()
    this.status = { phase: 'idle' }
    this.removeAllListeners()
    return completed
  }

  private async returnToOrbit(
    token: number,
    game: LibraryGame,
    startedAt: number,
    detectedAt: number,
    endedAt: number,
    processes: WindowsProcess[],
    ownedLauncherFamilies: ReadonlySet<LauncherFamily>
  ): Promise<void> {
    if (token !== this.activeToken) return
    const completedSession = {
      detectedAt,
      endedAt,
      durationSeconds: Math.max(1, Math.round((endedAt - detectedAt) / 1_000))
    }
    const shouldBackup = Boolean(
      this.status.trackingMethod !== 'geforce-now-window' &&
      game.local?.backupEnabled && game.local.savePath && this.callbacks.onGameEnded
    )
    this.update({
      phase: 'returning',
      gameId: game.id,
      gameName: game.name,
      provider: game.provider,
      startedAt,
      detectedAt,
      endedAt,
      sessionDurationSeconds: completedSession.durationSeconds,
      requestedAt: this.status.requestedAt,
      trackingMethod: this.status.trackingMethod,
      trackingFallbackIndex: this.status.trackingFallbackIndex,
      returnTask: shouldBackup ? 'backing-up' : undefined
    })
    await this.restoreOrbitAfterSession(token)
    try {
      const result = await this.callbacks.onSessionCompleted?.(game, completedSession)
      if (token === this.activeToken) {
        this.update({
          ...this.status,
          sessionDurationSeconds: completedSession.durationSeconds,
          totalPlaytimeSeconds: result?.totalPlaytimeSeconds
        })
      }
    } catch {
      // Playtime persistence failure must not trap the user outside ORBIT.
    }
    if (this.status.trackingMethod !== 'geforce-now-window' && settingsStore.store.closeLaunchersAfterGame) {
      await closeLauncherProcesses(processes, ownedLauncherFamilies, startedAt)
      if (token !== this.activeToken) return
    }
    if (shouldBackup && this.callbacks.onGameEnded) {
      let result: LocalGameBackupResult
      try {
        result = await this.callbacks.onGameEnded(game)
      } catch {
        result = { state: 'failed', completedAt: Date.now() }
      }
      if (token !== this.activeToken) return
      this.update({
        ...this.status,
        returnTask: result.state === 'success' ? 'backup-complete' : 'backup-failed'
      })
    }
    await wait(shouldBackup ? BACKUP_RESULT_SPLASH_MS : RETURN_SPLASH_MS)
    if (token === this.activeToken) {
      this.update({ phase: 'idle' })
      this.armReturnFocusGuard(token)
    }
  }

  private async fail(
    token: number,
    message: string,
    failureReason: GameLaunchFailureReason,
    rejectedGame?: LibraryGame
  ): Promise<void> {
    if (token !== this.activeToken) return
    const waitingInLauncher = this.launchTargetRevealed && !this.runningGamePid
    this.update({
      ...this.status,
      ...(rejectedGame && { gameId: rejectedGame.id, gameName: rejectedGame.name,
        provider: rejectedGame.provider, requestedAt: Date.now() }),
      phase: 'error',
      cancelableUntil: undefined,
      failureReason,
      message,
      endedAt: Date.now()
    })
    // A rejected dispatch is definitive. Process-based negative evidence is
    // not: protected or unusually structured games may still be running. Do
    // not steal focus back from a game after ORBIT already handed it off.
    const launchWasAcceptedWithoutMonitoring =
      failureReason === 'monitor-unavailable' && Boolean(this.status.startedAt)
    const shouldRestoreOrbit =
      failureReason === 'launch-rejected' || failureReason === 'restore-in-progress' ||
      (!launchWasAcceptedWithoutMonitoring && (waitingInLauncher || !this.mainWindow.isMinimized()))
    // A monitoring failure happens after the OS accepted the launch request.
    // Yield to that game instead of covering it with an error screen.
    this.releaseLaunchShield(launchWasAcceptedWithoutMonitoring)
    if (shouldRestoreOrbit) await this.restoreOrbitAfterSession(token)
    await wait(ERROR_SPLASH_MS)
    if (token === this.activeToken) {
      this.releaseLaunchShield(false)
      this.update({ phase: 'idle' })
    }
  }

  private scheduleProviderPresencePoll(delay = PROVIDER_PRESENCE_POLL_MS): void {
    if (this.providerPresenceDisposed || this.providerPresenceTimer) return
    this.providerPresenceTimer = setTimeout(() => {
      this.providerPresenceTimer = null
      void this.pollProviderPresence().finally(() => this.scheduleProviderPresencePoll())
    }, delay)
  }

  private ensureProviderPresenceSampler(): WindowsProcessSampler | null {
    if (this.providerPresenceDisposed || process.platform !== 'win32') return null
    if (this.providerPresenceSampler) return this.providerPresenceSampler
    const sampler = new WindowsProcessSampler()
    try {
      sampler.start()
      this.providerSamplerStartedAt = Date.now()
      this.providerPresenceSampler = sampler
      return sampler
    } catch {
      sampler.stop()
      return null
    }
  }

  private takeProviderPresenceSampler(): WindowsProcessSampler | null {
    const sampler = this.providerPresenceSampler
    this.providerPresenceSampler = null
    return sampler
  }

  private async getProviderPresenceSnapshot(): Promise<ProcessSnapshot | undefined> {
    let sampler = this.ensureProviderPresenceSampler()
    if (!sampler) return undefined
    const current = sampler.getLatest()
    if (
      current.sequence > 0 &&
      Date.now() - current.capturedAt <= PROVIDER_PRESENCE_STALL_TIMEOUT_MS
    ) {
      return current
    }
    // A hung PowerShell startup never advances sequence, so it has no capture time.
    if (current.sequence > 0 || Date.now() - this.providerSamplerStartedAt >= PROCESS_STALL_TIMEOUT_MS) {
      sampler.stop()
      if (this.providerPresenceSampler === sampler) this.providerPresenceSampler = null
      sampler = this.ensureProviderPresenceSampler()
      if (!sampler) return undefined
    }
    try {
      const snapshot = await sampler.waitForNext(0, SNAPSHOT_TIMEOUT_MS)
      return snapshot.sequence > 0 &&
        Date.now() - snapshot.capturedAt <= PROVIDER_PRESENCE_STALL_TIMEOUT_MS
        ? snapshot
        : undefined
    } catch {
      if (this.providerPresenceSampler === sampler) {
        sampler.stop()
        this.providerPresenceSampler = null
      }
      return undefined
    }
  }

  private checkProviderAttachedProcessLiveness(): void {
    if (
      this.providerPresenceDisposed ||
      !this.providerAttachedGameId ||
      this.status.phase !== 'running' ||
      !this.activeGame ||
      this.providerReturnInFlight
    ) {
      return
    }
    if ([...this.providerAttachedProcessIds].some(processIdStillExists)) {
      // The NVIDIA streamer can remain alive on the post-session screen.
      if (this.status.trackingMethod !== 'geforce-now-window') {
        this.providerPresenceMissingSince = undefined
      }
      return
    }
    const now = Date.now()
    this.providerPresenceMissingSince ??= now
    if (now - this.providerPresenceMissingSince < PROVIDER_PRESENCE_EXIT_GRACE_MS) return
    void this.finishProviderAttachedSession(this.providerPresenceMissingSince)
  }

  private async finishProviderAttachedSession(endedAt: number): Promise<void> {
    if (
      this.providerReturnInFlight ||
      !this.providerAttachedGameId ||
      this.status.phase !== 'running' ||
      !this.activeGame
    ) {
      return
    }
    this.providerReturnInFlight = true
    try {
      await this.returnToOrbit(
        this.activeToken,
        this.activeGame,
        this.status.startedAt ?? endedAt,
        this.status.detectedAt ?? endedAt,
        endedAt,
        [],
        new Set<LauncherFamily>()
      )
    } finally {
      this.providerReturnInFlight = false
    }
  }

  private reconcileDismissedHandoffs(
    presences: readonly DetectedGamePresence[], games: readonly LibraryGame[], snapshot?: ProcessSnapshot
  ): void {
    const now = Date.now()
    for (const [id, handoff] of this.dismissedHandoffs) {
      const found = presences.find(({ game, startedAt }) =>
        game.id === id && (startedAt === undefined || startedAt >= handoff.dispatchedAt))
      if (found) {
        if (found.trackingMethod !== 'provider-process' &&
            !found.processIds.some(pid => handoff.pids.includes(pid))) handoff.candidateSince = now
        handoff.pids = found.processIds
        handoff.missingSince = undefined
        if (handoff.detectedAt || (handoff.candidateSince !== undefined &&
            now - handoff.candidateSince < GAME_PROCESS_CANDIDATE_STABILITY_MS)) continue
        handoff.detectedAt = now
        void diagnosticLog.write('info', `[session] external-game-detected provider=${found.game.provider} method=${found.trackingMethod}`)
        void Promise.resolve().then(() => this.callbacks.onGameConfirmed?.(found.game, now, 'local'))
          .catch(() => console.warn('[session] external-game-history-failed'))
        continue
      }
      if (!handoff.detectedAt) {
        handoff.pids = []
        handoff.candidateSince = undefined
        if (!games.some(game => game.id === id)) this.dismissedHandoffs.delete(id)
        continue
      }
      if (!snapshot || snapshot.processes.some(row => handoff.pids.includes(processId(row)))) {
        handoff.missingSince = undefined
        continue
      }
      handoff.missingSince ??= now
      if (now - handoff.missingSince < PROVIDER_PRESENCE_EXIT_GRACE_MS) continue
      this.dismissedHandoffs.delete(id)
      const game = games.find(entry => entry.id === id)
      if (!game) continue
      const endedAt = handoff.missingSince
      void diagnosticLog.write('info', `[session] external-game-ended provider=${game.provider}`)
      const detectedAt = handoff.detectedAt
      void Promise.resolve().then(() => this.callbacks.onSessionCompleted?.(game, {
        detectedAt, endedAt, durationSeconds: Math.max(1, Math.round((endedAt - detectedAt) / 1000))
      })).catch(() => console.warn('[session] external-game-history-failed'))
    }
  }

  /**
   * Provider-native activity is preferred, then the live process table is
   * reconciled with every installed library identity. This lets externally
   * started games use the same authoritative session as ORBIT-launched games.
   */
  private async pollProviderPresence(): Promise<void> {
    if (
      this.providerPresenceDisposed ||
      (!this.providerAttachedGameId && !this.dismissedHandoffs.size && this.status.phase !== 'idle')
    ) {
      return
    }

    const pollToken = this.activeToken
    const passiveOnly = !this.providerAttachedGameId && this.status.phase !== 'idle'
    const libraryGames = passiveOnly
      ? Array.from(this.dismissedHandoffs.values(), handoff => handoff.game)
      : this.callbacks.getLibraryGames?.() ?? []
    const [activeSteamGames, sample] = await Promise.all([
      passiveOnly && !libraryGames.some(game => game.provider === 'steam') ? [] : this.steamActivityReader.getActiveGames(),
      this.sampler ? this.sampler.getLatest() : this.getProviderPresenceSnapshot()
    ])
    if (this.providerPresenceDisposed || pollToken !== this.activeToken) return
    const processSnapshot = sample && Date.now() - sample.capturedAt <= PROVIDER_PRESENCE_STALL_TIMEOUT_MS
      ? sample : undefined
    const providerActivities = new Map<string, ProviderReportedGameActivity>()
    const rows = processSnapshot?.processes ?? []
    const processes = passiveOnly ? rows.slice() : livingProcessRecords(rows)
    const knownProcessIds = new Set(processes.map((candidate) => processId(candidate)))
    for (const activity of activeSteamGames) {
      const game = libraryGames.find(
        (candidate) =>
          candidate.provider === 'steam' &&
          (candidate.appId === activity.appId ||
            candidate.providerGameId === String(activity.appId))
      )
      if (!game) continue
      providerActivities.set(game.id, {
        processIds: new Set(activity.processIds),
        startedAt: activity.startedAt
      })
      // Steam's native registry remains useful if WMI cannot inspect a
      // protected process. A synthetic row carries only the already validated
      // PID and cannot make a heuristic match for another provider.
      for (const pid of activity.processIds) {
        if (knownProcessIds.has(pid)) continue
        processes.push({
          ProcessId: pid,
          Name: 'provider-game.exe',
          StartedAt: activity.startedAt
        })
        knownProcessIds.add(pid)
      }
    }
    const activeLibraryGames = detectLibraryGamePresences(
      processes,
      libraryGames,
      providerActivities
    )

    this.reconcileDismissedHandoffs(activeLibraryGames, libraryGames, processSnapshot)
    if (!this.providerAttachedGameId && this.status.phase !== 'idle') return

    const cloudSession = this.status.trackingMethod === 'geforce-now-window'
    const cloudIdentities = new Map<string, { game: LibraryGame; match: GeForceNowLibraryMatch }>()
    let cloudEndedAt: number | undefined
    if (processes.some(isGeForceNowGameWindow) || cloudSession) {
      const stream = await this.geForceNowActivityReader.getStreamState()
      if (this.providerPresenceDisposed || pollToken !== this.activeToken) return
      cloudEndedAt = stream.endedAt
      // Rotation or a temporary file lock must not end an already confirmed stream.
      if (cloudSession && !stream.startedAt && !stream.endedAt) {
        stream.startedAt = this.status.startedAt
      }
      if (this.geForceNowLaunchIntent && Date.now() > this.geForceNowLaunchIntent.expiresAt) {
        this.geForceNowLaunchIntent = undefined
      }
      const identity = this.geForceNowSessionIdentity ?? this.geForceNowLaunchIntent
      const cloudGames = identity
        ? [identity.game, ...libraryGames.filter((game) => game.id !== identity.game.id)]
        : libraryGames
      const matches = this.callbacks.getGeForceNowMatches?.() ?? []
      const cloudMatches = identity
        ? [identity.match, ...matches.filter((match) => match.gameId !== identity.game.id)]
        : matches
      const cloudPresences = detectGeForceNowGamePresences(
        processes, cloudGames, cloudMatches, stream,
        this.geForceNowLaunchIntent?.game.id ?? identity?.game.id
      )
      activeLibraryGames.push(...cloudPresences)
      if (cloudPresences.length === 0 && !cloudSession) this.geForceNowSessionIdentity = undefined
      for (const presence of cloudPresences) {
        const match = cloudMatches.find((candidate) => candidate.gameId === presence.game.id)
        if (match) cloudIdentities.set(presence.game.id, { game: presence.game, match })
      }
    }

    const activeGameIds = new Set(activeLibraryGames.map(({ game }) => game.id))
    for (const gameId of this.suppressedProviderGameIds) {
      if (!activeGameIds.has(gameId)) this.suppressedProviderGameIds.delete(gameId)
    }

    if (this.providerAttachedGameId) {
      if (
        this.status.phase !== 'running' ||
        this.status.gameId !== this.providerAttachedGameId ||
        !this.activeGame
      ) {
        return
      }
      const activePresence = activeLibraryGames.find(
        ({ game, trackingMethod }) => game.id === this.providerAttachedGameId &&
          (trackingMethod === 'geforce-now-window') === cloudSession
      )
      if (activePresence) {
        this.providerAttachedProcessIds.clear()
        for (const pid of activePresence?.processIds ?? []) {
          this.providerAttachedProcessIds.add(pid)
        }
        this.providerPresenceMissingSince = undefined
        return
      }
      const trackedPidStillAlive = [...this.providerAttachedProcessIds].some(
        processIdStillExists
      )
      // Once confirmed, PID lifetime remains authoritative even when a protected
      // process temporarily loses its path/package metadata in the next sample.
      if (trackedPidStillAlive && (!cloudSession || (!processSnapshot && !cloudEndedAt))) {
        this.providerPresenceMissingSince = undefined
        return
      }
      const now = Date.now()
      this.providerPresenceMissingSince ??= cloudSession && cloudEndedAt
        ? Math.max(this.status.detectedAt ?? now, Math.min(now, cloudEndedAt)) : now
      if (now - this.providerPresenceMissingSince < PROVIDER_PRESENCE_EXIT_GRACE_MS) return
      await this.finishProviderAttachedSession(this.providerPresenceMissingSince)
      return
    }

    if (this.status.phase !== 'idle') {
      this.providerPresenceCandidateKey = undefined
      this.providerPresenceCandidateSince = undefined
      return
    }
    const latest = activeLibraryGames
      .filter(({ game }) => !this.suppressedProviderGameIds.has(game.id) && !this.dismissedHandoffs.has(game.id))
      .sort(
        (left, right) =>
          (right.startedAt ?? 0) - (left.startedAt ?? 0)
      )[0]
    if (!latest || this.status.phase !== 'idle') {
      this.providerPresenceCandidateKey = undefined
      this.providerPresenceCandidateSince = undefined
      return
    }

    const now = Date.now()
    const candidateKey = `${latest.game.id}:${latest.trackingMethod}:${latest.processIds
      .slice()
      .sort((left, right) => left - right)
      .join(',')}`
    if (latest.trackingMethod !== 'provider-process') {
      if (this.providerPresenceCandidateKey !== candidateKey) {
        this.providerPresenceCandidateKey = candidateKey
        this.providerPresenceCandidateSince = now
        return
      }
      if (
        !this.providerPresenceCandidateSince ||
        now - this.providerPresenceCandidateSince < GAME_PROCESS_CANDIDATE_STABILITY_MS
      ) {
        return
      }
    }
    this.providerPresenceCandidateKey = undefined
    this.providerPresenceCandidateSince = undefined
    const { startedAt: providerStartedAt, detectedAt } = providerSessionTimestamps(
      now,
      latest.startedAt
    )
    const token = ++this.activeToken
    this.activeGame = latest.game
    const visible = processes.find(row => latest.processIds.includes(processId(row)) && hasVisibleWindow(row))
    if (visible) this.runningGamePid = processId(visible)
    this.providerAttachedGameId = latest.game.id
    this.providerAttachedProcessIds.clear()
    for (const pid of latest.processIds) this.providerAttachedProcessIds.add(pid)
    this.providerPresenceMissingSince = undefined
    this.update({
      phase: 'running',
      gameId: latest.game.id,
      gameName: latest.game.name,
      provider: latest.game.provider,
      requestedAt: providerStartedAt,
      startedAt: providerStartedAt,
      detectedAt,
      trackingMethod: latest.trackingMethod,
      trackingFallbackIndex: latest.trackingFallbackIndex
    })
    if (latest.trackingMethod === 'geforce-now-window') {
      this.geForceNowSessionIdentity = cloudIdentities.get(latest.game.id)
      this.geForceNowLaunchIntent = undefined
    }
    try {
      await this.callbacks.onGameConfirmed?.(
        latest.game, detectedAt, latest.trackingMethod === 'geforce-now-window' ? 'geforce-now' : 'local'
      )
    } catch {
      // Provider presence remains authoritative even when recency persistence fails.
    }
    if (token !== this.activeToken) return
  }

  private async focusOrbit(token: number): Promise<void> {
    if (token !== this.activeToken || this.mainWindow.isDestroyed()) return
    if (this.mainWindow.isFocused() && !this.mainWindow.isMinimized()) {
      this.trace('launcher-restored', 'method=already-foreground')
      return
    }
    const focused = await this.activateOrbit(token)
    if (focused === undefined) return
    this.trace(focused ? 'launcher-restored' : 'foreground-failed', 'method=native-activation', !focused)
  }

  /** Forces ORBIT to the foreground. Resolves undefined when the session token went stale meanwhile. */
  private async activateOrbit(token: number): Promise<boolean | undefined> {
    if (this.mainWindow.isMinimized()) this.mainWindow.restore()
    // Keep ORBIT above a launcher until the OS-level activation has completed.
    // Dropping this flag first creates a race in which Steam wins the z-order.
    this.mainWindow.setAlwaysOnTop(true, 'screen-saver')
    this.mainWindow.show()
    this.mainWindow.setFullScreen(true)
    this.mainWindow.moveTop()
    this.mainWindow.focus()
    await activateOrbitWindow(this.mainWindow)
    if (token !== this.activeToken || this.mainWindow.isDestroyed()) return undefined
    this.mainWindow.show()
    this.mainWindow.moveTop()
    this.mainWindow.focus()
    return this.mainWindow.isFocused()
  }

  /** End-of-session restore: bring ORBIT back, then guard against a launcher taking the foreground right after. */
  private async restoreOrbitAfterSession(token: number): Promise<void> {
    await this.focusOrbit(token)
    this.armReturnFocusGuard(token)
  }

  /**
   * Steam Big Picture, the Xbox app and other launchers can come to the front
   * seconds after the game exits, when ORBIT was already restored. Starts (or
   * extends) a bounded watch for this session; a settled guard is not restarted.
   */
  private armReturnFocusGuard(token: number): void {
    if (token !== this.activeToken || this.mainWindow.isDestroyed()) return
    const current = this.returnFocusGuard
    if (current?.token === token && current.outcome !== 'expired') {
      if (!current.outcome) {
        current.armedAt = Date.now()
        current.polls = 0
      }
      return
    }
    const sameSession = current?.token === token
    const guard: ReturnFocusGuard = {
      token,
      provider: this.activeGame?.provider ?? this.status.provider ?? (sameSession ? current.provider : undefined),
      armedAt: Date.now(),
      polls: 0,
      reclaims: sameSession ? current.reclaims : 0
    }
    this.returnFocusGuard = guard
    this.trace('return-guard-armed', `windowMs=${RETURN_FOCUS_GUARD_MS} maxReclaims=${RETURN_FOCUS_MAX_RECLAIMS}`)
    void this.runReturnFocusGuard(guard)
  }

  /**
   * The user deliberately opened another window from ORBIT: stop guarding the
   * foreground for this session, cancel a pending native activation and drop
   * the guard's z-order shield right away so the new window is not covered.
   */
  yieldReturnFocus(reason: string): void {
    const guard = this.returnFocusGuard
    if (guard) this.yieldGuard(guard, reason)
  }

  private yieldGuard(guard: ReturnFocusGuard, reason: string): void {
    if (guard.outcome || this.returnFocusGuard !== guard) return
    guard.outcome = 'yielded'
    guard.lastForeground = `requested:${reason}`
    guard.activation?.abort(RETURN_FOCUS_ABORT_YIELD)
    if (guard.token === this.activeToken) this.releaseLaunchShield(false)
  }

  /**
   * Runs an explicit external open requested from the UI (link, store, folder,
   * launcher). Reclaims pause while it runs; the guard yields only when the
   * action succeeded (resolved and did not report `false`), so a rejected or
   * failed action keeps the protection.
   */
  async runExternalOpen<T>(reason: string, open: () => T | Promise<T>): Promise<T> {
    // Scope the action to the guard that was live when it started: an old action never yields a newer guard.
    const guard = this.returnFocusGuard && !this.returnFocusGuard.outcome ? this.returnFocusGuard : undefined
    this.externalOpensInFlight++
    // Stop a pending native activation now, not when the open settles; the attempt is refunded.
    guard?.activation?.abort(RETURN_FOCUS_ABORT_EXTERNAL_OPEN)
    this.orphanForegroundWatch.cancel()
    try {
      const result = await open()
      if (guard && result !== false) this.yieldGuard(guard, reason)
      return result
    } finally {
      this.externalOpensInFlight--
    }
  }

  private cancelReturnFocusActivation(): void {
    this.returnFocusGuard?.activation?.abort(RETURN_FOCUS_ABORT_SESSION)
    this.orphanForegroundWatch.cancel()
  }

  private async runReturnFocusGuard(guard: ReturnFocusGuard): Promise<void> {
    try {
      while (!guard.outcome) {
        await wait(FOCUS_GUARD_POLL_MS)
        if (guard.outcome) break
        guard.polls++
        const decision = await this.returnFocusStep(guard)
        if (decision !== 'hold' && decision !== 'reclaim' && !guard.outcome) guard.outcome = decision
      }
    } catch (error) {
      guard.outcome = 'cancelled'
      this.trace('return-guard-failed', `error=${error instanceof Error ? error.message : String(error)}`, true)
    }
    this.trace('return-guard-ended',
      `reason=${guard.outcome} reclaims=${guard.reclaims} foreground=${guard.lastForeground ?? 'orbit'} guard=${guard.token}`)
    // The temporary z-order shield belongs to this session; a new launch manages its own.
    if (guard.token === this.activeToken) this.releaseLaunchShield(false)
  }

  /** Fresh guard facts: recomputed after every await so no decision outlives the window, a yield or a new session. */
  private returnFocusFacts(guard: ReturnFocusGuard): Omit<ReturnFocusInput, 'foreground'> {
    return {
      elapsedMs: Math.max(Date.now() - guard.armedAt, guard.polls * FOCUS_GUARD_POLL_MS),
      reclaims: guard.reclaims,
      sessionActive: this.returnFocusGuard !== guard || guard.token !== this.activeToken ||
        this.status.phase === 'launching' || this.status.phase === 'running',
      windowAvailable: !this.mainWindow.isDestroyed() && this.mainWindow.isVisible()
    }
  }

  private returnFocusGuardLive(guard: ReturnFocusGuard): boolean {
    if (guard.outcome) return false
    const facts = this.returnFocusFacts(guard)
    return !facts.sessionActive && facts.windowAvailable && facts.elapsedMs < RETURN_FOCUS_GUARD_MS &&
      this.externalOpensInFlight === 0
  }

  private async returnFocusStep(guard: ReturnFocusGuard): Promise<ReturnFocusDecision> {
    const settled = returnFocusDecision({ ...this.returnFocusFacts(guard), foreground: 'orbit' })
    if (settled !== 'hold' || (this.mainWindow.isFocused() && !this.mainWindow.isMinimized())) return settled
    // An explicit open from the UI is in flight: never compete with it.
    if (this.externalOpensInFlight > 0) return 'hold'
    const owner = await readForegroundProcess()
    if (guard.outcome) return guard.outcome
    guard.lastForeground = owner ? `${owner.name}(${owner.className})` : 'unknown'
    const decision = returnFocusDecision({
      ...this.returnFocusFacts(guard), foreground: foregroundOwner(owner, guard.provider)
    })
    if (decision === 'reclaim' && owner && this.externalOpensInFlight === 0) await this.reclaimForeground(guard, owner)
    return decision
  }

  /**
   * Conditional reclaim: ORBIT's window is not touched until the native helper
   * confirms the sampled window still holds the foreground and has activated
   * ORBIT. That native activation is the only focus: no Electron show/focus
   * follows it, and the shield goes up only if ORBIT still holds the foreground.
   * A rejection, an error, an abort or a guard that went stale means no effect.
   */
  private async reclaimForeground(guard: ReturnFocusGuard, owner: ForegroundProcess): Promise<void> {
    guard.reclaims++
    const detail = `method=native-activation attempt=${guard.reclaims}/${RETURN_FOCUS_MAX_RECLAIMS} foreground=${guard.lastForeground}`
    const activation = new AbortController()
    guard.activation = activation
    let result: GuardedActivationResult
    try {
      result = await activateOrbitWindowIfForeground(this.mainWindow, owner, activation.signal)
    } finally {
      if (guard.activation === activation) guard.activation = undefined
    }
    if (activation.signal.aborted) {
      // An explicit open interrupted the attempt: it does not count against the reclaim budget.
      if (activation.signal.reason === RETURN_FOCUS_ABORT_EXTERNAL_OPEN) guard.reclaims--
      this.trace('launcher-reclaim-aborted', `${detail} cause=${String(activation.signal.reason)}`)
      return
    }
    if (result !== 'activated') {
      this.trace(result === 'rejected' ? 'launcher-reclaim-rejected' : 'launcher-reclaim-failed', detail, result === 'error')
      return
    }
    if (guard.token !== this.activeToken || !this.returnFocusGuardLive(guard)) {
      this.trace('launcher-reclaim-aborted', detail)
      return
    }
    const focused = this.mainWindow.isFocused() && !this.mainWindow.isMinimized()
    // Keep ORBIT above the launcher for the rest of the guard, but only while it really holds the foreground.
    if (focused) this.mainWindow.setAlwaysOnTop(true, 'screen-saver')
    this.trace('launcher-reclaimed', `${detail} focused=${focused}`, !focused)
  }

  private waitForLaunchWindow(token: number, cancelableUntil: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => this.settlePendingLaunchDelay(token, true),
        Math.max(0, cancelableUntil - Date.now())
      )
      this.pendingLaunchDelay = { token, timer, resolve }
    })
  }

  private settlePendingLaunchDelay(token: number, shouldLaunch: boolean): void {
    const pending = this.pendingLaunchDelay
    if (!pending || pending.token !== token) return
    clearTimeout(pending.timer)
    this.pendingLaunchDelay = null
    pending.resolve(shouldLaunch)
  }

  private maintainLaunchShield(token: number): void {
    if (token !== this.activeToken || this.launchTargetRevealed || this.mainWindow.isDestroyed()) {
      return
    }
    if (this.mainWindow.isMinimized()) this.mainWindow.restore()
    this.mainWindow.setFullScreen(true)
    this.mainWindow.setAlwaysOnTop(true, 'screen-saver')
    this.mainWindow.show()
    this.mainWindow.moveTop()
    this.mainWindow.focus()
  }

  private handoffToGame(token: number, pid: number, ensureFullscreenWithHotkey = false): void {
    if (token !== this.activeToken) return
    // El pid visible es el que Resume tiene que traer al frente.
    this.runningGamePid = pid
    this.update(this.status)
    this.trace('window-detected', `pid=${pid}`)
    if (this.recoveryOpen) return
    this.releaseLaunchShield(true)
    const focus = ensureFullscreenWithHotkey
      ? focusExternalProcess(pid, true)
      : activateExternalProcessWindow(pid, 1500)
    void focus.then(focused => {
      if (token !== this.activeToken || this.runningGamePid !== pid) return
      this.trace(focused ? 'foreground-given' : 'foreground-failed', `target=game pid=${pid}`, !focused)
    })
  }

  /** Optional companions must never abort or fail a game launch. */
  private async startCompanions(game: LibraryGame): Promise<number | undefined> {
    try {
      return await this.callbacks.startLaunchCompanions?.(game)
    } catch (error) {
      console.warn('[launch-companions] Startup failed; launching the game anyway:', error)
      return undefined
    }
  }

  private stopCompanions(session?: number): void {
    try {
      this.callbacks.stopLaunchCompanions?.(session)
    } catch (error) {
      console.warn('[launch-companions] Cleanup failed:', error)
    }
  }

  private releaseLaunchShield(minimize: boolean): void {
    if (this.mainWindow.isDestroyed()) return
    this.mainWindow.setAlwaysOnTop(false)
    if (minimize && !this.mainWindow.isMinimized()) this.mainWindow.minimize()
  }

  private update(status: GameLaunchStatus): void {
    const previous = this.status
    if (status.phase === 'launching' || status.phase === 'running') this.cancelReturnFocusActivation()
    if (status.providerWait && !previous.providerWait) this.trace('launcher-waiting')
    if (status.phase === 'idle' && previous.phase === 'launching') {
      this.trace('session-ended', previous.trackingMethod === 'geforce-now-window' && previous.startedAt
        ? 'reason=cloud-handoff' : 'reason=launch-dismissed')
    }
    if (status.phase === 'idle') {
      this.closeRequested = false
      this.closeInFlight = false
    }
    if (status.phase === 'idle' || status.phase === 'error' || status.phase === 'returning') {
      this.runningGamePid = undefined
      this.closeRoot = undefined
      this.recoveryOpen = false
    }
    // idle cierra la sesión bien; error también, por si el splash no llega a idle.
    if (shouldRestoreLaunchProfile(status.phase) && status.phase !== previous.phase) {
      this.callbacks.restoreLaunchProfile?.()
      this.stopCompanions()
      // El juego sigue asignado: así se puede leer OptiScaler.log antes de limpiar la sesión.
      const settled = this.activeGame
      const startedAt = previous.startedAt ?? status.startedAt ?? 0
      if (settled) {
        // La promesa se atrapa aquí: el try de esta función no ve un rechazo async.
        void Promise.resolve(this.callbacks.noteSessionSettled?.(settled, startedAt)).catch((error) => {
          console.warn('[fsr4-lite] no se pudo anotar el cierre de sesión', error)
        })
      }
    }
    if (status.phase === 'idle') {
      this.activeGame = null
      this.providerAttachedGameId = undefined
      this.providerPresenceMissingSince = undefined
      this.providerAttachedProcessIds.clear()
      this.providerReturnInFlight = false
      this.providerPresenceCandidateKey = undefined
      this.providerPresenceCandidateSince = undefined
    }
    this.status = status
    if (
      previous.phase !== status.phase ||
      previous.gameId !== status.gameId ||
      previous.trackingMethod !== status.trackingMethod
    ) {
      if (status.phase === 'launching') this.trace('launch-requested')
      else if (status.phase === 'returning') this.trace('session-ended', `reason=${status.returnTask === 'tracking-stopped' ? 'tracking-stopped' : this.closeRequested ? 'close-requested' : 'process-exited'}`)
      else if (status.phase === 'running') this.trace('session-confirmed', `method=${status.trackingMethod ?? 'unknown'}`)
    }
    if (status.failureReason && previous.failureReason !== status.failureReason) {
      this.trace('session-ended', `reason=${status.failureReason}`, true)
    }
    this.emit('updated', this.getStatus())
  }
}
