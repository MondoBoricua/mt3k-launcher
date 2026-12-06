import type { GameLaunchFailureReason, GameProvider } from '@shared/ipc'
import { win32 as path } from 'node:path'
import {
  gameTrackingMethodsForProvider,
  type GameTrackingMethod
} from '../shared/gameTracking'

const NO_EVIDENCE_TIMEOUT_MS: Record<GameProvider, number> = {
  local: 20_000,
  steam: 60_000,
  epic: 75_000,
  xbox: 75_000,
  playstation: 45_000,
  retro: 20_000,
  ea: 90_000,
  ubisoft: 90_000,
  gog: 60_000,
  moonlight: 35_000,
  amazon: 90_000
}

const PROVISIONAL_HANDOFF_GRACE_MS: Record<GameProvider, number> = {
  local: 8_000,
  steam: 8_000,
  epic: 15_000,
  xbox: 15_000,
  playstation: 8_000,
  retro: 8_000,
  ea: 15_000,
  ubisoft: 15_000,
  gog: 12_000,
  moonlight: 8_000,
  amazon: 15_000
}

export const GAME_PROCESS_CANDIDATE_STABILITY_MS = 650
/** Provider progress newer than this keeps the startup wait open. */
export const PROVIDER_PROGRESS_FRESH_MS = 60_000
/** No amount of provider progress waits longer than this after the hand-off. */
export const PROVIDER_PROGRESS_MAX_WAIT_MS = 10 * 60_000
const ABSOLUTE_DEADLINE_SLACK_MS = 5_000
const PROCESS_SAMPLE_GRACE_MS = 1_500
const MAX_PROVIDER_SESSION_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1_000

export interface GameProcessIdentitySignals {
  providerReportedGame: boolean
  directlySpawnedGame: boolean
  exactExecutable: boolean
  insideInstallDir: boolean
  packageFamilyMatches: boolean
  idMatches: boolean
  executableHintMatches: boolean
  fromTrackedGame: boolean
  fromLauncher: boolean
  visible: boolean
  nameMatches: boolean
  windowsAppsProcess: boolean
}

export interface SelectedGameTrackingMethod {
  method: GameTrackingMethod
  fallbackIndex: number
}

/**
 * Selects one authoritative identity for the candidate using the provider's
 * ordered tracking plan. All applicable fallbacks are evaluated on every
 * sample, so a store client changing its hand-off shape cannot strand ORBIT.
 */
export function selectGameTrackingMethod(
  provider: GameProvider,
  signals: GameProcessIdentitySignals
): SelectedGameTrackingMethod | undefined {
  const methods = gameTrackingMethodsForProvider(provider)
  for (let fallbackIndex = 0; fallbackIndex < methods.length; fallbackIndex += 1) {
    const method = methods[fallbackIndex]
    const matches =
      (method === 'provider-process' && signals.providerReportedGame) ||
      (method === 'process-tree' &&
        (signals.directlySpawnedGame || signals.fromTrackedGame)) ||
      (method === 'install-directory' && signals.insideInstallDir) ||
      (method === 'package-identity' && signals.packageFamilyMatches) ||
      (method === 'executable' &&
        (signals.exactExecutable || signals.executableHintMatches)) ||
      (method === 'provider-handoff' &&
        (signals.idMatches ||
          (signals.fromLauncher &&
            signals.visible &&
            (signals.nameMatches || signals.windowsAppsProcess))))
    if (matches) return { method, fallbackIndex }
  }
  return undefined
}

/** A window by itself is never enough to identify a game process. */
export function hasEligibleGameProcessIdentity(signals: GameProcessIdentitySignals): boolean {
  const hasStrongIdentity =
    signals.providerReportedGame ||
    signals.directlySpawnedGame ||
    signals.exactExecutable ||
    signals.insideInstallDir ||
    signals.packageFamilyMatches ||
    signals.idMatches ||
    signals.executableHintMatches ||
    signals.fromTrackedGame
  const hasCorroboratedIdentity =
    (signals.fromLauncher &&
      (signals.visible || signals.nameMatches || signals.windowsAppsProcess)) ||
    (signals.visible && signals.nameMatches)

  return hasStrongIdentity || hasCorroboratedIdentity
}

export function ancestryIncludesTrackedPid(
  initialParentId: number | undefined,
  trackedProcessIds: ReadonlySet<number>,
  parentProcessIdOf: (processId: number) => number | undefined
): boolean {
  let parentId = initialParentId ?? 0
  const visited = new Set<number>()
  for (let depth = 0; depth < 14 && parentId > 0 && !visited.has(parentId); depth += 1) {
    if (trackedProcessIds.has(parentId)) return true
    visited.add(parentId)
    parentId = parentProcessIdOf(parentId) ?? 0
  }
  return false
}

/** Segment-safe Windows directory match used by provider folder tracking. */
export function windowsExecutableInsideDirectory(
  executablePath: string | undefined,
  installDirectory: string | undefined
): boolean {
  const normalize = (value: string | undefined): string =>
    (value ?? '').trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
  const executable = normalize(executablePath)
  const directory = normalize(installDirectory)
  const directoryRoot = normalize(path.parse(directory).root)
  return Boolean(
    executable &&
      directory &&
      path.isAbsolute(directory) &&
      directory !== directoryRoot &&
      executable.startsWith(`${directory}\\`)
  )
}

/**
 * Keeps provider history useful for presentation without claiming unobserved
 * time as an ORBIT-tracked session. The returned start is bounded because logs
 * and provider caches may survive crashes or contain corrupt timestamps.
 */
export function providerSessionTimestamps(
  observedAt: number,
  providerStartedAt: number | undefined
): { startedAt: number; detectedAt: number } {
  const startedAt =
    Number.isFinite(providerStartedAt) && (providerStartedAt ?? 0) > 0
      ? Math.min(
          observedAt,
          Math.max(observedAt - MAX_PROVIDER_SESSION_LOOKBACK_MS, providerStartedAt as number)
        )
      : observedAt
  return { startedAt, detectedAt: observedAt }
}

export function launchNoEvidenceTimeoutMs(provider: GameProvider): number {
  return NO_EVIDENCE_TIMEOUT_MS[provider]
}

export function provisionalHandoffGraceMs(provider: GameProvider): number {
  return PROVISIONAL_HANDOFF_GRACE_MS[provider]
}

/**
 * Matches a packaged Windows process without relying on its versioned
 * WindowsApps install directory. Package family identity survives game updates,
 * while the full installation path changes with every package version.
 */
export function windowsPackageIdentityMatches(
  launchUri: string | undefined,
  executablePath: string | undefined,
  commandLine = '',
  packageFamilyName?: string
): boolean {
  const match = /^shell:appsfolder\\([^!\\]+)!/i.exec(launchUri?.trim() ?? '')
  const family = (match?.[1] ?? packageFamilyName?.trim() ?? '').toLowerCase()
  if (!family) return false

  const normalizedCommandLine = commandLine.toLowerCase()
  if (normalizedCommandLine.includes(family)) return true

  const separator = family.lastIndexOf('_')
  if (separator <= 0 || separator >= family.length - 1) return false
  const packageName = family.slice(0, separator)
  const publisherId = family.slice(separator + 1)
  const executable = (executablePath ?? '').trim().replace(/\//g, '\\').toLowerCase()
  return (
    executable.includes(`\\windowsapps\\${packageName}_`) &&
    executable.includes(`__${publisherId}\\`)
  )
}

/**
 * Keeps negative startup evidence separate from the process scorer. A short-lived
 * launcher/anti-cheat hand-off may be replaced, but it must not reset ORBIT to a
 * fresh multi-minute wait.
 */
export class LaunchStartupTracker {
  readonly deadline: number
  readonly absoluteDeadline: number
  private readonly handoffGraceMs: number
  private readonly progressCap: number
  private sawCandidate = false
  private provisionalMissingSince: number | undefined
  private progressDeadline: number | undefined

  constructor(startedAt: number, provider: GameProvider) {
    this.deadline = startedAt + launchNoEvidenceTimeoutMs(provider)
    this.handoffGraceMs = provisionalHandoffGraceMs(provider)
    this.absoluteDeadline = this.deadline + this.handoffGraceMs + ABSOLUTE_DEADLINE_SLACK_MS
    this.progressCap = startedAt + PROVIDER_PROGRESS_MAX_WAIT_MS
  }

  /**
   * Records provider-reported launch progress (e.g. Steam updating the game or
   * running its install script). Fresh progress keeps the no-evidence window
   * open up to a fixed cap; it never shortens the provider's original window.
   */
  noteProviderProgress(at: number): void {
    if (!Number.isFinite(at)) return
    const extended = Math.min(at + PROVIDER_PROGRESS_FRESH_MS, this.progressCap)
    this.progressDeadline = Math.max(this.progressDeadline ?? extended, extended)
  }

  private effectiveDeadline(): number {
    return Math.max(this.deadline, this.progressDeadline ?? this.deadline)
  }

  private effectiveAbsoluteDeadline(): number {
    return this.progressDeadline === undefined
      ? this.absoluteDeadline
      : Math.max(
          this.absoluteDeadline,
          this.progressDeadline + this.handoffGraceMs + ABSOLUTE_DEADLINE_SLACK_MS
        )
  }

  noteCandidateSeen(): void {
    this.sawCandidate = true
  }

  noteCandidateStabilized(): void {
    this.sawCandidate = true
    this.provisionalMissingSince = undefined
  }

  noteCandidateMissing(now: number): void {
    if (!this.sawCandidate) return
    this.provisionalMissingSince ??= now
  }

  failureReason(now: number, candidateSeenAt?: number): GameLaunchFailureReason | undefined {
    const absoluteFailure = this.absoluteFailureReason(now)
    if (absoluteFailure) return absoluteFailure

    // A short-lived helper is positive evidence that the launch request is
    // progressing, not a reason to shorten the provider's original startup
    // window. Slow anti-cheat and store hand-offs therefore retain at least the
    // full no-evidence timeout, while a late helper can still receive its small
    // bounded replacement grace.
    const deadline = this.effectiveDeadline()
    const evidenceDeadline = this.provisionalMissingSince
      ? Math.max(deadline, this.provisionalMissingSince + this.handoffGraceMs)
      : deadline
    const candidateCanStillStabilize =
      candidateSeenAt !== undefined &&
      candidateSeenAt <= evidenceDeadline + PROCESS_SAMPLE_GRACE_MS &&
      now < candidateSeenAt + GAME_PROCESS_CANDIDATE_STABILITY_MS

    if (candidateCanStillStabilize) return undefined

    if (this.provisionalMissingSince !== undefined) {
      return now >= evidenceDeadline ? 'startup-ended' : undefined
    }

    if (now < deadline) return undefined
    return this.sawCandidate ? 'startup-ended' : 'not-started'
  }

  absoluteFailureReason(now: number): GameLaunchFailureReason | undefined {
    if (now < this.effectiveAbsoluteDeadline()) return undefined
    return this.sawCandidate ? 'startup-ended' : 'not-started'
  }
}
